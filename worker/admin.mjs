// Owner-only dashboard handler. The caller supplies a session that has already
// been validated against D1; no player identity is read from the request body.
import { AppError, errorJson, json, readJson } from '../functions/http.mjs';
import { boundedInt, isUuid, validatePlayerAction } from '../functions/validate.mjs';
import { readSettings, writeSettings } from './controls.mjs';
import { iso, playerState } from './db.mjs';
import { listSessions, revokeAllSessions } from './sessions.mjs';
import { leaderboardDashboard, scheduleLeaderboards } from './leaderboard.mjs';
import {
  DAY_MS, ONLINE_WINDOW_MS, activitySeries, findPlayer, listOnline, listPlayers, listRaces,
  listVisitors, overview, purgeSuspended, setPlayerState,
} from './track.mjs';

const LIST_DEFAULT = 100;
const LIST_MAX = 200;
const OFFSET_MAX = 1000000;

function publicUser(row, admin) {
  return {
    id: row.id,
    username: row.username,
    real_name: typeof row.real_name === 'string' ? row.real_name : '',
    admin: admin === true,
    state: playerState(row),
    created_at: iso(row.created_at),
    last_seen_at: iso(row.last_seen_at),
    visits: row.visits,
    races: row.races,
    last_device: row.last_device,
    play_ms: Number.isSafeInteger(row.play_ms) ? row.play_ms : 0,
  };
}

async function routeAdmin(db, request, session, ownerId, now) {
  if (!ownerId || session?.playerId !== ownerId) return errorJson('admin_required', 403);
  const { pathname, searchParams } = new URL(request.url);
  if (!pathname.startsWith('/api/admin/')) throw new AppError('not_found', 404);

  if (request.method === 'GET') {
    const limit = boundedInt(searchParams.get('limit'), LIST_DEFAULT, LIST_MAX);
    const offset = boundedInt(searchParams.get('offset'), 0, OFFSET_MAX);

    if (pathname === '/api/admin/leaderboard') return json({ ok: true, ...(await leaderboardDashboard(db, now)) });
    if (pathname === '/api/admin/overview') {
      const purged = await purgeSuspended(db, now, ownerId);
      const stats = await overview(db, now, ownerId);
      return json(purged && (purged.deleted || purged.stamped) ? { ...stats, suspendedPurged: purged } : stats);
    }
    if (pathname === '/api/admin/players') {
      const sort = searchParams.get('sort') === 'newest' ? 'newest' : 'last_seen';
      const page = await listPlayers(db, sort, limit, offset, ownerId, now);
      return json({
        ...page,
        items: page.items.map(({ best_lap_ms, ...row }) => ({ ...row, admin: row.id === ownerId })),
      });
    }
    if (pathname === '/api/admin/visitors') return json(await listVisitors(db, limit, offset, ownerId));
    if (pathname === '/api/admin/activity') {
      const wanted = Number(searchParams.get('days'));
      const days = [7, 14, 30].includes(wanted) ? wanted : 14;
      const since = now - days * DAY_MS;
      return json({ days, ...(await activitySeries(db, now, since, ownerId)) });
    }
    if (pathname === '/api/admin/live') {
      const [items, settings] = await Promise.all([listOnline(db, now), readSettings(db)]);
      return json({
        windowSeconds: Math.round(ONLINE_WINDOW_MS / 1000),
        maintenance: settings.access.maintenance,
        items: items.map((row) => ({
          id: row.id,
          username: row.username,
          admin: row.id === ownerId,
          state: playerState(row),
          last_seen_at: iso(row.last_seen_at),
          races: row.races,
          last_device: row.last_device,
        })),
      });
    }
    if (pathname === '/api/admin/player') {
      const playerId = searchParams.get('playerId');
      if (!isUuid(playerId)) throw new AppError('invalid_input', 400);
      const row = await findPlayer(db, playerId);
      if (row === null) throw new AppError('not_found', 404);
      const [races, sessions] = await Promise.all([listRaces(db, playerId, 25), listSessions(db, playerId)]);
      return json({
        player: publicUser(row, playerId === ownerId),
        races,
        // A session row is only ever timestamps; digests and clear-text tokens stay private.
        sessions: sessions.map((item) => ({
          created_at: iso(item.created_at),
          expires_at: iso(item.expires_at),
          revoked_at: item.revoked_at === null ? null : iso(item.revoked_at),
        })),
      });
    }
    throw new AppError('not_found', 404);
  }

  if (request.method === 'POST') {
    const body = await readJson(request);
    if (pathname === '/api/admin/leaderboard') {
      return json({ ok: true, ...(await scheduleLeaderboards(db, body, now)) });
    }
    if (pathname === '/api/admin/settings') return json({ ok: true, ...(await writeSettings(db, body, now)) });
    if (pathname === '/api/admin/player') {
      const playerId = body?.playerId;
      if (!isUuid(playerId)) throw new AppError('invalid_input', 400);
      if (playerId === ownerId) return errorJson('owner_protected', 403);
      const action = validatePlayerAction(body?.action);
      if (action === 'signout') {
        const sweep = await revokeAllSessions(db, playerId, now);
        return json({ ok: true, action, ...sweep });
      }
      if (await findPlayer(db, playerId) === null) throw new AppError('not_found', 404);
      const applied = await setPlayerState(db, playerId, action === 'suspend' ? 'suspended' : 'active', now);
      if (!applied) throw new AppError('database_unavailable', 503);
      const sweep = action === 'suspend' ? await revokeAllSessions(db, playerId, now) : null;
      return json({
        ok: true,
        action,
        state: action === 'suspend' ? 'suspended' : 'active',
        sessionsRevoked: sweep ? sweep.revoked : 0,
        capped: sweep ? sweep.capped : false,
      });
    }
    throw new AppError('not_found', 404);
  }

  throw new AppError('method_not_allowed', 405);
}

export async function handleAdmin(db, request, session, ownerId, now = Date.now()) {
  try {
    return await routeAdmin(db, request, session, ownerId, now);
  } catch (error) {
    if (error instanceof AppError) return errorJson(error.code, error.status);
    console.error(`[portal] admin request failed: ${String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 160)}`);
    return errorJson('service_unavailable', 503);
  }
}
