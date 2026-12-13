import { AppError, errorJson, json, readJson, requireTrustedOrigin, resolveOrigin } from '../functions/http.mjs';
import {
  canonicalUsername, describeDevice, validateEvent, validateFinishPos, validateLapMs,
  validateNewUsername, validatePassword, validateRaceId, validateRealName,
} from '../functions/validate.mjs';
import { hashPassword, sha256Hex, verifyPassword, verifyPasswordAgainstDummy } from '../functions/passwords.mjs';
import { CLIENT_ERROR_LIMIT_BYTES, validateClientError } from '../functions/client-error.mjs';

import { first, playerState, run } from './db.mjs';
import { consume } from './limiter.mjs';
import { verifyTurnstile } from './turnstile.mjs';
import { readSettings } from './controls.mjs';
import {
  clearSessionCookie, createSession, revokeSession, sessionCookie, validateSession, visitorKey,
} from './sessions.mjs';
import { readCareerSave, SAVE_LIMIT_BYTES, writeCareerSave } from './saves.mjs';
import { createRoom, proxyRoom } from './rooms.mjs';
import { handleAdmin } from './admin.mjs';
import { handleHelper } from './helper.mjs';
import {
  leaderboardMetadata, listLeaderboard, listLeaderboardRaces,
} from './leaderboard.mjs';
import {
  applyPlayerEvent, browserAccounts, claimOwner, deleteAccount, linkBrowser, loadPlayer,
  ownerPlayerId, recordHit, recordRace, recordVisit,
} from './track.mjs';

export { RaceRoom } from './room.mjs';

class SessionRequired extends Error {
  constructor(state) {
    super('login_required');
    this.state = state;
  }
}

const encoder = new TextEncoder();
const retryAfter = (result) => ({ 'retry-after': String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))) });
const unauthorized = (state) => errorJson('login_required', 401,
  state === 'invalid' ? { 'set-cookie': clearSessionCookie() } : {});

async function requireSession(db, request, now) {
  const result = await validateSession(db, request, now);
  if (result.state !== 'valid') throw new SessionRequired(result.state);
  if (playerState(result.session) === 'suspended') throw new AppError('account_suspended', 403);
  return result.session;
}

function publicUser(row, admin) {
  return {
    id: row.id,
    username: row.username,
    real_name: row.real_name || '',
    admin,
    state: playerState(row),
    created_at: new Date(row.created_at).toISOString(),
    last_seen_at: new Date(row.last_seen_at).toISOString(),
    visits: row.visits,
    races: row.races,
    last_device: row.last_device,
    play_ms: row.play_ms || 0,
  };
}

function deviceLabel(request, body) {
  const ua = describeDevice(request.headers.get('user-agent'));
  const w = body?.screenWidth;
  const h = body?.screenHeight;
  return Number.isSafeInteger(w) && w >= 320 && w <= 7680 && Number.isSafeInteger(h) && h >= 240 && h <= 4320
    ? `${ua} ${w}x${h}`.slice(0, 80) : ua;
}

async function verifyAccountChallenge(env, body, action) {
  // The open demo Worker deliberately disables Turnstile at its own origin.
  // The production Worker has no such variable and remains challenge-protected.
  if (env.DISABLE_TURNSTILE === 'true') return;
  await verifyTurnstile({
    secret: env.TURNSTILE_SECRET_KEY,
    token: body?.turnstileToken,
    action,
    hostname: new URL(resolveOrigin(env.PUBLIC_ORIGIN)).hostname,
  });
}

async function createAccount(env, request, now, action) {
  const db = env.DB;
  const body = await readJson(request);
  const username = validateNewUsername(canonicalUsername(body?.username));
  const password = validatePassword(body?.password);
  const realName = validateRealName(body?.realName);
  const limit = await consume(db, 'register', username, now);
  if (!limit.allowed) return { error: errorJson('rate_limited', 429, retryAfter(limit)) };
  await verifyAccountChallenge(env, body, action);
  const visit = await visitorKey(request);
  const previous = visit.issued === null ? await browserAccounts(db, visit.key) : [];
  if (previous.length > 0 && body?.replaceAccount !== true) {
    return { error: json({ error: 'existing_account', accounts: previous.map((row) => row.username) }, 409) };
  }
  if (await first(db, 'SELECT id FROM players WHERE username = ?', username)) return { error: errorJson('username_taken', 409) };
  const derived = await hashPassword(password);
  const id = crypto.randomUUID();
  try {
    const inserted = await run(db, `INSERT INTO players
      (id, username, real_name, password_salt, password_hash, password_iterations, created_at, last_seen_at, last_device)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, username, realName, derived.salt, derived.hash, derived.iterations, now, now, deviceLabel(request, body));
    if (inserted.meta.changes !== 1) return { error: errorJson('registration_unconfirmed', 503) };
  } catch (error) {
    if (error instanceof AppError && await first(db, 'SELECT id FROM players WHERE username = ?', username)) {
      return { error: errorJson('username_taken', 409) };
    }
    throw error;
  }
  const { token } = await createSession(db, id, now);
  const owner = await ownerPlayerId(db);
  for (const row of previous) if (row.id !== owner) await deleteAccount(db, row.id);
  if (visit.issued === null) await linkBrowser(db, visit.key, id);
  return { user: { id, username }, token, replaced: previous.length };
}

async function login(env, request, now) {
  const db = env.DB;
  const body = await readJson(request);
  const username = canonicalUsername(body?.username);
  const limit = await consume(db, 'login', username, now);
  if (!limit.allowed) return { error: errorJson('rate_limited', 429, retryAfter(limit)) };
  if (typeof body?.password !== 'string' || !body.password || encoder.encode(body.password).length > 256) {
    throw new AppError('invalid_input', 400);
  }
  await verifyAccountChallenge(env, body, 'login');
  const user = await first(db, `SELECT id, username, password_salt, password_hash, password_iterations, state
    FROM players WHERE username = ?`, username);
  if (!user) {
    await verifyPasswordAgainstDummy(body.password);
    return { error: errorJson('invalid_credentials', 401) };
  }
  const valid = await verifyPassword(body.password, {
    salt: user.password_salt, hash: user.password_hash, iterations: user.password_iterations,
  });
  if (!valid) return { error: errorJson('invalid_credentials', 401) };
  if (playerState(user) === 'suspended') return { error: errorJson('account_suspended', 403) };
  const { token } = await createSession(db, user.id, now);
  return { user: { id: user.id, username: user.username }, token };
}

async function recordClientError(env, request, now) {
  const diagnostic = validateClientError(await readJson(request, CLIENT_ERROR_LIMIT_BYTES));
  const visit = await visitorKey(request);
  const [visitorLimit, globalLimit] = await Promise.all([
    consume(env.DB, 'client_error', visit.key, now),
    consume(env.DB, 'client_error_global', 'global', now),
  ]);
  if (!visitorLimit.allowed || !globalLimit.allowed) {
    const retryAfterMs = Math.max(visitorLimit.retryAfterMs || 0, globalLimit.retryAfterMs || 0);
    return errorJson('rate_limited', 429, retryAfter({ retryAfterMs }));
  }
  console.log(JSON.stringify({
    event: 'client_error',
    receivedAt: new Date(now).toISOString(),
    ...diagnostic,
  }));
  return json({ ok: true }, 200, visit.issued ? { 'set-cookie': visit.issued } : {});
}

async function route(request, env) {
  requireTrustedOrigin(request, resolveOrigin(env.PUBLIC_ORIGIN));
  const { pathname } = new URL(request.url);
  const now = Date.now();
  if (pathname === '/api/health' && request.method === 'GET') return json({ ok: true });

  if (pathname === '/api/helper' || pathname === '/api/helper/message') {
    return handleHelper(request, env, now);
  }

  if (pathname === '/api/status' && request.method === 'GET') {
    const [owner, signed, settings, counted, leaderboard] = await Promise.all([
      ownerPlayerId(env.DB), validateSession(env.DB, request, now), readSettings(env.DB),
      first(env.DB, 'SELECT COUNT(*) AS count FROM players'), leaderboardMetadata(env.DB),
    ]);
    const user = signed.state === 'valid'
      ? publicUser(await loadPlayer(env.DB, signed.session.playerId), owner === signed.session.playerId) : null;
    return json({
      ok: true, ownerClaimed: owner !== null, playersTotal: counted.count,
      access: settings.access, tuning: settings.tuning, leaderboard, user,
    });
  }

  if (pathname === '/api/leaderboard' || pathname === '/api/leaderboard/races') {
    if (request.method !== 'GET') throw new AppError('method_not_allowed', 405);
    const sourceIp = request.headers.get('cf-connecting-ip')?.trim().slice(0, 64);
    const identity = sourceIp ? `ip:${await sha256Hex(sourceIp)}` : 'global';
    const readLimit = await consume(env.DB, 'leaderboard_read', identity, now);
    if (!readLimit.allowed) return errorJson('rate_limited', 429, retryAfter(readLimit));
    const params = new URL(request.url).searchParams;
    const data = pathname === '/api/leaderboard'
      ? await listLeaderboard(env.DB, params.get('board'), params.get('limit'), now)
      : await listLeaderboardRaces(env.DB, params.get('username'), params.get('offset'), params.get('limit'), now);
    return json({ ok: true, ...data });
  }

  if (pathname === '/api/client-error') {
    if (request.method !== 'POST') throw new AppError('method_not_allowed', 405);
    return recordClientError(env, request, now);
  }

  if (pathname === '/api/register' && request.method === 'POST') {
    if (!(await readSettings(env.DB)).access.signupsOpen) return errorJson('signups_closed', 403);
    const out = await createAccount(env, request, now, 'register');
    return out.error || json({ user: out.user }, 201, { 'set-cookie': sessionCookie(out.token) });
  }

  if (pathname === '/api/claim-owner' && request.method === 'POST') {
    if (await ownerPlayerId(env.DB) !== null) return errorJson('owner_claimed', 409);
    const out = await createAccount(env, request, now, 'claim');
    if (out.error) return out.error;
    const won = await claimOwner(env.DB, out.user.id, now);
    return json({ user: out.user, admin: won }, 201, { 'set-cookie': sessionCookie(out.token) });
  }

  if (pathname === '/api/login' && request.method === 'POST') {
    const out = await login(env, request, now);
    if (out.error) return out.error;
    return json({ user: { ...out.user, admin: await ownerPlayerId(env.DB) === out.user.id } }, 200,
      { 'set-cookie': sessionCookie(out.token) });
  }

  if (pathname === '/api/logout' && request.method === 'POST') {
    const signed = await validateSession(env.DB, request, now);
    if (signed.state === 'valid') {
      try {
        await revokeSession(env.DB, signed.session.digest, now);
      } catch {
        return errorJson('logout_unconfirmed', 503);
      }
    }
    return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });
  }

  if (pathname === '/api/visit' && request.method === 'POST') {
    const body = await readJson(request);
    const label = deviceLabel(request, body);
    const visit = await visitorKey(request);
    const signed = await validateSession(env.DB, request, now);
    const playerId = signed.state === 'valid' ? signed.session.playerId : '';
    const record = await recordVisit(env.DB, visit.key, playerId, label, now);
    await recordHit(env.DB, visit.key, playerId, now);
    if (playerId) await applyPlayerEvent(env.DB, playerId, 'open', null, label, now);
    return json({ ok: true, signedIn: !!playerId, visits: record.device.visits }, 200,
      visit.issued ? { 'set-cookie': visit.issued } : {});
  }

  if (pathname === '/api/account/browser' && request.method === 'GET') {
    const visit = await visitorKey(request);
    const found = visit.issued === null ? await browserAccounts(env.DB, visit.key) : [];
    return json({ ok: true, accounts: found.map((row) => row.username) });
  }

  if (pathname === '/api/account/delete' && request.method === 'POST') {
    await readJson(request);
    const session = await requireSession(env.DB, request, now);
    if (await ownerPlayerId(env.DB) === session.playerId) throw new AppError('owner_protected', 403);
    if (!(await deleteAccount(env.DB, session.playerId))) throw new AppError('login_required', 401);
    return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });
  }

  const roomMatch = pathname.match(/^\/api\/rooms(?:\/([A-HJ-NP-Z2-9]{6})(?:\/(live|voice))?)?$/);
  if (roomMatch) {
    if (!roomMatch[1] && pathname === '/api/rooms' && request.method === 'POST') {
      const session = await requireSession(env.DB, request, now);
      const player = await loadPlayer(env.DB, session.playerId);
      if ((await readSettings(env.DB)).access.maintenance && await ownerPlayerId(env.DB) !== session.playerId) {
        throw new AppError('maintenance', 503);
      }
      return createRoom(env, session, player);
    }
    if (roomMatch[1] && !roomMatch[2] && request.method === 'GET') {
      const session = await requireSession(env.DB, request, now);
      const player = await loadPlayer(env.DB, session.playerId);
      return proxyRoom(env, request, session, player, roomMatch[1], 'snapshot');
    }
    if (roomMatch[1] && roomMatch[2] === 'voice' && request.method === 'POST') {
      const session = await requireSession(env.DB, request, now);
      const player = await loadPlayer(env.DB, session.playerId);
      if ((await readSettings(env.DB)).access.maintenance && await ownerPlayerId(env.DB) !== session.playerId) {
        throw new AppError('maintenance', 503);
      }
      return proxyRoom(env, request, session, player, roomMatch[1], 'voice');
    }
    if (roomMatch[1] && roomMatch[2] && request.method === 'GET') {
      if (request.headers.get('origin') !== resolveOrigin(env.PUBLIC_ORIGIN)) throw new AppError('origin_forbidden', 403);
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') throw new AppError('upgrade_required', 426);
      const session = await requireSession(env.DB, request, now);
      const player = await loadPlayer(env.DB, session.playerId);
      if ((await readSettings(env.DB)).access.maintenance && await ownerPlayerId(env.DB) !== session.playerId) {
        throw new AppError('maintenance', 503);
      }
      return proxyRoom(env, request, session, player, roomMatch[1], 'live');
    }
    throw new AppError('method_not_allowed', 405);
  }

  if (pathname === '/api/save') {
    const session = await requireSession(env.DB, request, now);
    if (request.method === 'GET') return json({ ok: true, save: await readCareerSave(env.DB, session.playerId) });
    if (request.method === 'POST') {
      const body = await readJson(request, SAVE_LIMIT_BYTES);
      if (!body || Object.keys(body).some((key) => !['revision', 'save'].includes(key))
        || !(body.revision === null || (Number.isSafeInteger(body.revision) && body.revision >= 1))) {
        throw new AppError('invalid_input', 400);
      }
      const written = await writeCareerSave(env.DB, session.playerId, body.revision, body.save, now);
      if (written) return json({ ok: true, save: written }, body.revision === null ? 201 : 200);
      return json({ error: 'save_conflict', save: await readCareerSave(env.DB, session.playerId) }, 409);
    }
    throw new AppError('method_not_allowed', 405);
  }

  if (pathname === '/api/me' && request.method === 'GET') {
    const session = await requireSession(env.DB, request, now);
    return json({ user: publicUser(await loadPlayer(env.DB, session.playerId), await ownerPlayerId(env.DB) === session.playerId) });
  }

  if (pathname === '/api/ping' && request.method === 'POST') {
    const session = await requireSession(env.DB, request, now);
    const body = await readJson(request);
    const event = validateEvent(body?.event);
    const lapMs = validateLapMs(body?.bestLapMs);
    const raceId = event === 'race' ? validateRaceId(body?.raceId) : '';
    const finishPos = event === 'race' ? validateFinishPos(body?.position) : 0;
    const [settings, owner] = await Promise.all([readSettings(env.DB), ownerPlayerId(env.DB)]);
    if (settings.access.maintenance && owner !== session.playerId) throw new AppError('game_closed', 403);
    const applied = await applyPlayerEvent(env.DB, session.playerId, event, lapMs, null, now);
    let logged = false;
    if (event === 'race' && lapMs !== null) {
      try {
        logged = await recordRace(env.DB, session.playerId, raceId, lapMs, finishPos, now);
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

  if (pathname.startsWith('/api/admin/')) {
    const signed = await validateSession(env.DB, request, now);
    if (signed.state !== 'valid') throw new SessionRequired(signed.state);
    return handleAdmin(env.DB, request, signed.session, await ownerPlayerId(env.DB), now);
  }

  if (['/api/status', '/api/me', '/api/health'].includes(pathname)) throw new AppError('method_not_allowed', 405);
  throw new AppError('not_found', 404);
}

export default {
  async fetch(request, env) {
    try {
      return new URL(request.url).pathname.startsWith('/api/') ? await route(request, env) : await env.ASSETS.fetch(request);
    } catch (error) {
      if (error instanceof SessionRequired) return unauthorized(error.state);
      if (error instanceof AppError) return errorJson(error.code, error.status);
      console.error(`[portal] request failed: ${String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 160)}`);
      return errorJson('service_unavailable', 503);
    }
  },
};
