// Application routes: create an account, sign in, sign out, record that someone
// visited, and the owner-only reads for the admin dashboard.
//
// Identity always comes from this app's own session check against the database.
// ctx.user, platform identity, the Host header and any browser-supplied player id
// are never used to decide access.
import {
  AppError, applicationPath, errorJson, exactCount, json, readJson, requireTrustedOrigin, resolveOrigin, rows,
} from './http.mjs';
import {
  boundedInt, canonicalUsername, describeDevice, validateEvent, validateFinishPos, validateLapMs,
  validatePassword, validatePlayerAction, validateRaceId, validateRealName, isUuid,
} from './validate.mjs';
import { hashPassword, verifyPassword, verifyPasswordAgainstDummy } from './passwords.mjs';
import {
  SESSION_TTL_MS, clearSessionCookie, createSession, listSessions, revokeAllSessions, revokeSession, sessionCookie,
  validateSession, visitorKey,
} from './sessions.mjs';
import { consume } from './limiter.mjs';
import { readSettings, writeSettings } from './controls.mjs';
import {
  ONLINE_WINDOW_MS, activitySeries, applyPlayerEvent, claimOwner, DAY_MS, findPlayer, listOnline, listPlayers,
  listRaces, listVisitors, loadPlayer, overview, ownerPlayerId, playerState, recordHit, recordRace, recordVisit,
  setPlayerState,
} from './track.mjs';

const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
const encoder = new TextEncoder();
const LIST_DEFAULT = 100;
const LIST_MAX = 200;
const OFFSET_MAX = 1000000;

class SessionRequired extends Error {
  constructor(state) {
    super('login_required');
    this.state = state;
  }
}

// A cookie that is present but dead (expired, revoked, forged) is cleared on the
// way out so the browser stops carrying a stale credential.
function unauthorized(state) {
  return state === 'invalid'
    ? errorJson('login_required', 401, { 'set-cookie': clearSessionCookie() })
    : errorJson('login_required', 401);
}

async function requireSession(db, request) {
  const result = await validateSession(db, request);
  if (result.state !== 'valid') throw new SessionRequired(result.state);
  return result.session;
}

async function requireAdmin(db, request) {
  const session = await requireSession(db, request);
  const owner = await ownerPlayerId(db);
  if (!owner || owner !== session.playerId) throw new AppError('admin_required', 403);
  return session;
}

function boundedPassword(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || encoder.encode(raw).length > 256) {
    throw new AppError('invalid_input', 400);
  }
  return raw;
}

const retryAfter = (result) => ({ 'retry-after': String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))) });

// A short, non-identifying label for the admin list: the browser's own user
// agent plus the screen size the page reported, both bounded. Rendered again on
// the client, which escapes it.
function deviceLabel(request, body) {
  const ua = describeDevice(request.headers.get('user-agent'));
  const w = body?.screenWidth;
  const h = body?.screenHeight;
  const shaped = Number.isSafeInteger(w) && w >= 320 && w <= 7680
    && Number.isSafeInteger(h) && h >= 240 && h <= 4320;
  return shaped ? `${ua} ${w}x${h}`.slice(0, 80) : ua;
}

function publicUser(row, isAdmin) {
  return {
    id: row.id,
    username: row.username,
    real_name: typeof row.real_name === 'string' ? row.real_name : '',
    admin: isAdmin === true,
    state: playerState(row),
    created_at: row.created_at,
    last_seen_at: row.last_seen_at,
    visits: row.visits,
    races: row.races,
    best_lap_ms: row.best_lap_ms,
    last_device: row.last_device,
  };
}

async function createAccount(db, request, now) {
  const body = await readJson(request);
  const username = canonicalUsername(body?.username);
  const password = validatePassword(body?.password);
  const realName = validateRealName(body?.realName);
  const limit = await consume(db, 'register', username, now);
  if (!limit.allowed) return { error: errorJson('rate_limited', 429, retryAfter(limit)) };

  const existing = rows(await db.from('players').select('id').eq('username', username).limit(1));
  if (existing.length > 0) return { error: errorJson('username_taken', 409) };

  const derived = await hashPassword(password);
  const id = crypto.randomUUID();
  // Uniqueness is decided by the database on username: of two simultaneous
  // registrations for the same name exactly one writer wins.
  const created = rows(await db.from('players').insertIfAbsent({
    id,
    username,
    real_name: realName,
    password_salt: derived.salt,
    password_hash: derived.hash,
    password_iterations: derived.iterations,
    created_at: new Date(now).toISOString(),
    last_seen_at: new Date(now).toISOString(),
    visits: 0,
    races: 0,
    best_lap_ms: 0,
    last_device: deviceLabel(request, body),
  }, { onConflict: 'username' }).select('id,username'));

  if (created.length !== 1) {
    const winner = rows(await db.from('players').select('id').eq('username', username).limit(1));
    if (winner.length === 1) return { error: errorJson('username_taken', 409) };
    // Neither written nor readable: the outcome is unknown, so nothing is replayed.
    return { error: errorJson('registration_unconfirmed', 503) };
  }

  const { token } = await createSession(db, id, now);
  return { user: { id, username }, token, isAdmin: false };
}

async function login(db, request, now) {
  const body = await readJson(request);
  const username = canonicalUsername(body?.username);
  // The budget is consumed before the lookup, so failed attempts against a
  // non-existent account are counted too and cannot be used to enumerate names.
  const limit = await consume(db, 'login', username, now);
  if (!limit.allowed) return { error: errorJson('rate_limited', 429, retryAfter(limit)) };

  const password = boundedPassword(body?.password);
  const found = rows(await db.from('players')
    .select('id,username,password_salt,password_hash,password_iterations,state').eq('username', username).limit(1));

  if (found.length !== 1) {
    await verifyPasswordAgainstDummy(password);
    return { error: errorJson('invalid_credentials', 401) };
  }

  const user = found[0];
  const ok = await verifyPassword(password, {
    salt: user.password_salt, hash: user.password_hash, iterations: user.password_iterations,
  });
  if (!ok) return { error: errorJson('invalid_credentials', 401) };
  // Checked after the password, so the lock message only ever reaches someone who
  // actually holds the credentials — and no session row is created for them.
  if (playerState(user) === 'suspended') return { error: errorJson('account_suspended', 403) };

  const { token } = await createSession(db, user.id, now);
  return { user: { id: user.id, username: user.username }, token, isAdmin: false };
}

async function route(db, request, origin, now) {
  requireTrustedOrigin(request, origin());
  const path = applicationPath(request);
  const url = new URL(request.url);

  if (path === '/api/health' && request.method === 'GET') return json({ ok: true });

  if (path === '/api/status' && request.method === 'GET') {
    const claim = await ownerPlayerId(db);
    const signed = await validateSession(db, request);
    // The gate reads these before it decides whether to boot the renderer:
    // `access` to know the site is open, `tuning` to know how the city is set up.
    const [settings, counted] = await Promise.all([
      readSettings(db),
      db.from('players').select('id', { count: 'exact' }).limit(1),
    ]);
    let user = null;
    if (signed.state === 'valid') {
      user = publicUser(await loadPlayer(db, signed.session.playerId), claim === signed.session.playerId);
    }
    return json({
      ok: true,
      ownerClaimed: claim !== null,
      playersTotal: exactCount(counted),
      access: settings.access,
      tuning: settings.tuning,
      user,
    });
  }

  if (path === '/api/register' && request.method === 'POST') {
    if (!(await readSettings(db)).access.signupsOpen) return errorJson('signups_closed', 403);
    const out = await createAccount(db, request, now);
    if (out.error) return out.error;
    return json({ user: out.user }, 201, { 'set-cookie': sessionCookie(out.token, SESSION_TTL_SECONDS) });
  }

  if (path === '/api/claim-owner' && request.method === 'POST') {
    if (await ownerPlayerId(db) !== null) return errorJson('owner_claimed', 409);
    const out = await createAccount(db, request, now);
    if (out.error) return out.error;
    // First writer on claims('owner') wins the privilege outright. Anyone who
    // loses that race is left with an ordinary player account and gains nothing.
    const won = await claimOwner(db, out.user.id, now);
    return json({ user: out.user, admin: won }, 201, {
      'set-cookie': sessionCookie(out.token, SESSION_TTL_SECONDS),
    });
  }

  if (path === '/api/login' && request.method === 'POST') {
    const out = await login(db, request, now);
    if (out.error) return out.error;
    const owner = await ownerPlayerId(db);
    return json({ user: { ...out.user, admin: owner === out.user.id } }, 200, {
      'set-cookie': sessionCookie(out.token, SESSION_TTL_SECONDS),
    });
  }

  if (path === '/api/logout' && request.method === 'POST') {
    const result = await validateSession(db, request);
    if (result.state === 'valid' && result.session) {
      try {
        await revokeSession(db, result.session.digest, now);
      } catch {
        // Revocation is unconfirmed: keep the cookie so the user can retry while
        // the session may still be live. No replay, no false success.
        return errorJson('logout_unconfirmed', 503);
      }
    }
    return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });
  }

  // Anyone may be counted, signed in or not. This is what makes "who visited the
  // site" answerable for people who never created an account.
  if (path === '/api/visit' && request.method === 'POST') {
    const body = await readJson(request);
    const label = deviceLabel(request, body);
    const visit = await visitorKey(request, now);
    const signed = await validateSession(db, request);
    const playerId = signed.state === 'valid' ? signed.session.playerId : '';
    const record = await recordVisit(db, visit.key, playerId, label, now);
    // One row per arrival is what the nightly visitor line is drawn from; the
    // device counter above only says how many times this browser has ever come.
    await recordHit(db, visit.key, playerId, now);
    if (playerId) await applyPlayerEvent(db, playerId, 'open', null, label, now);
    const headers = visit.issued ? { 'set-cookie': visit.issued } : {};
    return json({ ok: true, signedIn: !!playerId, visits: record.device.visits }, 200, headers);
  }

  if (path === '/api/me' && request.method === 'GET') {
    const session = await requireSession(db, request);
    const owner = await ownerPlayerId(db);
    return json({ user: publicUser(await loadPlayer(db, session.playerId), owner === session.playerId) });
  }

  if (path === '/api/ping' && request.method === 'POST') {
    const session = await requireSession(db, request);
    const body = await readJson(request);
    const event = validateEvent(body?.event);
    const lapMs = validateLapMs(body?.bestLapMs);
    // Validated up front: a malformed race payload must not bump the counter first.
    const raceId = event === 'race' ? validateRaceId(body?.raceId) : '';
    const finishPos = event === 'race' ? validateFinishPos(body?.position) : 0;
    const [settings, row, owner] = await Promise.all([
      readSettings(db), loadPlayer(db, session.playerId), ownerPlayerId(db),
    ]);
    if (playerState(row) === 'suspended') return errorJson('account_suspended', 403);
    // A closed grid stops the game for drivers; the owner stays exempt so the
    // dashboard's test drive still works while the site is under maintenance.
    if (settings.access.maintenance && owner !== session.playerId) return errorJson('game_closed', 403);
    const applied = await applyPlayerEvent(db, session.playerId, event, lapMs, null, now);
    let logged = false;
    if (event === 'race' && lapMs !== null) {
      try {
        logged = await recordRace(db, session.playerId, raceId, lapMs, finishPos, now);
      } catch (error) {
        console.error(`[portal] race log failed: ${String(error?.code ?? error?.message ?? error).slice(0, 80)}`);
      }
    }
    return json({
      ok: true,
      counted: applied.counted,
      logged,
      tuning: settings.tuning,
      player: publicUser(applied.player, owner === session.playerId),
    });
  }

  if (path.startsWith('/api/admin/')) {
    await requireAdmin(db, request);
    const owner = await ownerPlayerId(db);

    if (request.method === 'GET') {
      const limit = boundedInt(url.searchParams.get('limit'), LIST_DEFAULT, LIST_MAX);
      const offset = boundedInt(url.searchParams.get('offset'), 0, OFFSET_MAX);

      if (path === '/api/admin/overview') return json(await overview(db, now));
      if (path === '/api/admin/players') {
        const sort = url.searchParams.get('sort') === 'newest' ? 'newest' : 'last_seen';
        const page = await listPlayers(db, sort, limit, offset);
        return json({ ...page, items: page.items.map((row) => ({ ...row, admin: row.id === owner })) });
      }
      if (path === '/api/admin/visitors') return json(await listVisitors(db, limit, offset));
      if (path === '/api/admin/activity') {
        // Only these three windows exist, so a hand-edited query string cannot ask
        // for an unbounded scan.
        const wanted = Number(url.searchParams.get('days'));
        const days = [7, 14, 30].includes(wanted) ? wanted : 14;
        const since = new Date(now - days * DAY_MS).toISOString();
        return json({ days, ...(await activitySeries(db, now, since)) });
      }
      if (path === '/api/admin/live') {
        const [items, settings] = await Promise.all([listOnline(db, now), readSettings(db)]);
        return json({
          windowSeconds: Math.round(ONLINE_WINDOW_MS / 1000),
          maintenance: settings.access.maintenance,
          items: items.map((row) => ({
            id: row.id,
            username: row.username,
            admin: row.id === owner,
            state: playerState(row),
            last_seen_at: row.last_seen_at,
            races: row.races,
            best_lap_ms: row.best_lap_ms,
            last_device: row.last_device,
          })),
        });
      }
      if (path === '/api/admin/player') {
        const playerId = url.searchParams.get('playerId');
        if (!isUuid(playerId)) throw new AppError('invalid_input', 400);
        const row = await findPlayer(db, playerId);
        if (row === null) throw new AppError('not_found', 404);
        const [races, sessions] = await Promise.all([listRaces(db, playerId, 25), listSessions(db, playerId)]);
        return json({
          player: { ...publicUser(row, playerId === owner), last_device: row.last_device },
          races,
          // Only ever timestamps: the clear-text token is not stored and the digest
          // is not returned, so a session row reveals nothing usable.
          sessions: sessions.map((item) => ({
            created_at: item.created_at, expires_at: item.expires_at, revoked_at: item.revoked_at,
          })),
        });
      }
      throw new AppError('not_found', 404);
    }

    if (request.method === 'POST') {
      const body = await readJson(request);
      if (path === '/api/admin/settings') return json({ ok: true, ...(await writeSettings(db, body, now)) });
      if (path === '/api/admin/player') {
        const playerId = body?.playerId;
        if (!isUuid(playerId)) throw new AppError('invalid_input', 400);
        // The owner seat is never suspendable or force-signable-out from here: the
        // only way to move it is a fresh database claim.
        if (playerId === owner) return errorJson('owner_protected', 403);
        const action = validatePlayerAction(body?.action);
        if (action === 'signout') {
          const sweep = await revokeAllSessions(db, playerId, now);
          return json({ ok: true, action, ...sweep });
        }
        if (await findPlayer(db, playerId) === null) throw new AppError('not_found', 404);
        const applied = await setPlayerState(db, playerId, action === 'suspend' ? 'suspended' : 'active');
        if (!applied) throw new AppError('database_unavailable', 503);
        // Suspending also ends the live tabs: the state alone only bites at the next
        // sign-in, and a driver already out on the grid would keep playing.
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

  if (['/api/status', '/api/me', '/api/health'].includes(path)) throw new AppError('method_not_allowed', 405);
  throw new AppError('not_found', 404);
}

// Dependencies are injected only for local tests; index.ts keeps Deno.serve.
export function createApplication({ db, origin }) {
  return async function handle(ctx) {
    const now = Date.now();
    try {
      return await route(db, ctx.request, () => resolveOrigin(typeof origin === 'function' ? origin() : origin), now);
    } catch (error) {
      if (error instanceof SessionRequired) return unauthorized(error.state);
      if (error instanceof AppError) return errorJson(error.code, error.status);
      return errorJson('service_unavailable', 503);
    }
  };
}
