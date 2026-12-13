import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { newToken, sha256Hex } from '../functions/passwords.mjs';
import { SESSION_COOKIE, VISITOR_COOKIE, createSession } from '../worker/sessions.mjs';
import { turnstileToken } from './turnstile-token.js';

const ORIGIN = 'https://apex-nights.test';
const PASSWORD = 'correct horse battery';

function requestFor(path, method = 'GET', body, cookie, headers = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const call = (path, method = 'GET', body, cookie, headers) =>
  exports.default.fetch(requestFor(path, method, body, cookie, headers));
const cookieFrom = (response, name = SESSION_COOKIE) => response.headers.get('set-cookie')?.split(';')[0];

async function register(username, cookie, extra = {}) {
  const response = await call('/api/register', 'POST', {
    username, realName: 'Test Driver', password: PASSWORD, turnstileToken: turnstileToken('register'), ...extra,
  }, cookie);
  expect(response.status).toBe(201);
  const body = await response.json();
  return { id: body.user.id, cookie: cookieFrom(response) };
}

async function seedPlayer({
  id = crypto.randomUUID(), username, createdAt = Date.now() - 2000, lastSeenAt = Date.now() - 1000,
  visits = 0, races = 0, bestLapMs = 0, lastDevice = '', state = 'active',
  playMs = null, playFromAt = null, suspendedAt = null,
}) {
  await env.DB.prepare(`INSERT INTO players
    (id, username, password_salt, password_hash, password_iterations, real_name,
      created_at, last_seen_at, visits, races, best_lap_ms, last_device, state,
      play_ms, play_from_at, suspended_at)
    VALUES (?, ?, 'seed-salt', 'seed-hash', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, username, username, createdAt, lastSeenAt, visits, races, bestLapMs,
      lastDevice, state, playMs, playFromAt, suspendedAt).run();
  return id;
}

async function sessionFor(playerId, now = Date.now()) {
  const session = await createSession(env.DB, playerId, now);
  return { ...session, cookie: `${SESSION_COOKIE}=${session.token}` };
}

async function seedOwner(username = 'owner') {
  const id = await seedPlayer({ username, lastDevice: 'Owner Browser' });
  await env.DB.prepare("INSERT INTO claims (key, player_id, created_at) VALUES ('owner', ?, ?)")
    .bind(id, Date.now()).run();
  return { id, ...(await sessionFor(id)) };
}

async function seedBrowser() {
  const token = newToken();
  const key = await sha256Hex(token);
  return { key, cookie: `${VISITOR_COOKIE}=${token}` };
}

async function seedDevice(key, playerId, {
  firstSeenAt = Date.now() - 5000, lastSeenAt = Date.now() - 1000, visits = 1, lastDevice = 'Seed Browser',
} = {}) {
  await env.DB.prepare(`INSERT INTO devices
    (visitor_key, player_id, first_seen_at, last_seen_at, visits, last_device)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(key, playerId, firstSeenAt, lastSeenAt, visits, lastDevice).run();
}

async function seedHit(key, playerId, recordedAt = Date.now()) {
  await env.DB.prepare('INSERT INTO hits (id, visitor_key, player_id, recorded_at) VALUES (?, ?, ?, ?)')
    .bind(crypto.randomUUID(), key, playerId, recordedAt).run();
}

async function seedRace(playerId, raceId = 'seed-race', runMs = 50000, finishPos = 1) {
  await env.DB.prepare(`INSERT INTO races (id, player_id, race_id, run_ms, finish_pos, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), playerId, raceId, runMs, finishPos, Date.now()).run();
}

async function count(sql, ...bindings) {
  const row = await env.DB.prepare(sql).bind(...bindings).first();
  return row.count;
}

describe('APEX NIGHTS main Worker portal routes', () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM player_saves'),
      env.DB.prepare('DELETE FROM sessions'),
      env.DB.prepare('DELETE FROM races'),
      env.DB.prepare('DELETE FROM hits'),
      env.DB.prepare('DELETE FROM devices'),
      env.DB.prepare('DELETE FROM claims'),
      env.DB.prepare('DELETE FROM players'),
      env.DB.prepare('DELETE FROM settings'),
      env.DB.prepare('DELETE FROM auth_limiter'),
    ]);
  });

  it('keeps one owner under concurrent claims and exposes the winner dashboard', async () => {
    const responses = await Promise.all([
      call('/api/claim-owner', 'POST', {
        username: 'claimfirst', realName: 'First Owner', password: PASSWORD, turnstileToken: turnstileToken('claim'),
      }),
      call('/api/claim-owner', 'POST', {
        username: 'claimsecond', realName: 'Second Owner', password: PASSWORD, turnstileToken: turnstileToken('claim'),
      }),
    ]);
    const results = await Promise.all(responses.map(async (response) => ({
      status: response.status, body: await response.json(), cookie: cookieFrom(response),
    })));
    expect(results.every((result) => [201, 409].includes(result.status))).toBe(true);
    expect(results.filter((result) => result.status === 201).length).toBeGreaterThanOrEqual(1);
    for (const result of results.filter((item) => item.status === 409)) {
      expect(result.body).toEqual({ error: 'owner_claimed' });
    }
    const created = results.filter((result) => result.status === 201);
    expect(created.filter((result) => result.body.admin === true)).toHaveLength(1);
    expect(created.filter((result) => result.body.admin === false)).toHaveLength(created.length - 1);

    const winner = created.find((result) => result.body.admin === true);
    const claim = await env.DB.prepare("SELECT player_id FROM claims WHERE key = 'owner'").first();
    expect(claim.player_id).toBe(winner.body.user.id);
    expect(await count("SELECT COUNT(*) AS count FROM claims WHERE key = 'owner'")).toBe(1);
    for (const result of created) {
      const me = await call('/api/me', 'GET', undefined, result.cookie);
      expect(me.status).toBe(200);
      expect((await me.json()).user.admin).toBe(result.body.admin);
    }
    const overview = await call('/api/admin/overview', 'GET', undefined, winner.cookie);
    expect(overview.status).toBe(200);
    expect((await overview.json()).playersTotal).toBe(created.length - 1);
  });

  it('rejects later owner claims and protects the seated owner from admin actions', async () => {
    const owner = await seedOwner('protectedowner');
    const driverId = await seedPlayer({ username: 'protecteddriver' });
    const driver = await sessionFor(driverId);

    const later = await call('/api/claim-owner', 'POST', {
      username: 'lateowner', realName: 'Late Owner', password: PASSWORD, turnstileToken: turnstileToken('claim'),
    });
    expect(later.status).toBe(409);
    expect(await later.json()).toEqual({ error: 'owner_claimed' });
    expect(await count("SELECT COUNT(*) AS count FROM players WHERE username = 'lateowner'")).toBe(0);

    for (const action of ['suspend', 'reinstate', 'signout']) {
      const response = await call('/api/admin/player', 'POST', { playerId: owner.id, action }, owner.cookie);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'owner_protected' });
    }
    const blockedSettings = await call('/api/admin/settings', 'POST', {
      access: { maintenance: true },
    }, driver.cookie);
    expect(blockedSettings.status).toBe(403);
    expect(await blockedSettings.json()).toEqual({ error: 'admin_required' });

    const ownerRow = await env.DB.prepare('SELECT state FROM players WHERE id = ?').bind(owner.id).first();
    expect(ownerRow.state).toBe('active');
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ? AND revoked_at IS NULL', owner.id)).toBe(1);
    expect((await (await call('/api/me', 'GET', undefined, owner.cookie)).json()).user.admin).toBe(true);
  });

  it('rejects bad logins, revokes logout sessions, and accepts a fresh session at ping', async () => {
    const account = await register('logindriver');
    const unknown = await call('/api/login', 'POST', {
      username: 'missingdriver', password: PASSWORD, turnstileToken: turnstileToken('login'),
    });
    expect(unknown.status).toBe(401);
    expect(await unknown.json()).toEqual({ error: 'invalid_credentials' });
    const wrong = await call('/api/login', 'POST', {
      username: 'logindriver', password: 'wrong password', turnstileToken: turnstileToken('login'),
    });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: 'invalid_credentials' });

    const login = await call('/api/login', 'POST', {
      username: 'logindriver', password: PASSWORD, turnstileToken: turnstileToken('login'),
    });
    expect(login.status).toBe(200);
    expect(await login.json()).toEqual({ user: { id: account.id, username: 'logindriver', admin: false } });
    const cookie = cookieFrom(login);
    expect((await (await call('/api/me', 'GET', undefined, cookie)).json()).user.id).toBe(account.id);

    const logout = await call('/api/logout', 'POST', {}, cookie);
    expect(logout.status).toBe(200);
    expect(await logout.json()).toEqual({ ok: true });
    expect(logout.headers.get('set-cookie')).toMatch(/^__Host-apex\.session=;.*Max-Age=0$/);
    const revoked = await call('/api/me', 'GET', undefined, cookie);
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toEqual({ error: 'login_required' });
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ? AND revoked_at IS NOT NULL', account.id)).toBe(1);

    const fresh = await call('/api/login', 'POST', {
      username: 'logindriver', password: PASSWORD, turnstileToken: turnstileToken('login'),
    });
    expect(fresh.status).toBe(200);
    const ping = await call('/api/ping', 'POST', { event: 'open' }, cookieFrom(fresh));
    expect(ping.status).toBe(200);
    expect(await ping.json()).toMatchObject({ ok: true, counted: true, logged: false });
  });

  it('rate limits failed and successful logins until the window resets', async () => {
    const account = await register('ratedriver');
    const now = Date.now();
    await env.DB.prepare('INSERT INTO auth_limiter (key, window_started_at, attempt_count) VALUES (?, ?, ?)')
      .bind('login:ratedriver', now, 9).run();

    const wrong = await call('/api/login', 'POST', {
      username: '  RATEDRIVER  ', password: 'wrong password', turnstileToken: turnstileToken('login'),
    });
    expect(wrong.status).toBe(401);
    const limited = await call('/api/login', 'POST', {
      username: 'ratedriver', password: PASSWORD, turnstileToken: turnstileToken('login'),
    });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate_limited' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect((await call('/api/login', 'POST', {
      username: 'ratedriver', password: 'wrong password', turnstileToken: turnstileToken('login'),
    })).status).toBe(429);
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ?', account.id)).toBe(1);

    await env.DB.prepare('UPDATE auth_limiter SET window_started_at = ? WHERE key = ?')
      .bind(now - 15 * 60 * 1000, 'login:ratedriver').run();
    const reset = await call('/api/login', 'POST', {
      username: 'ratedriver', password: PASSWORD, turnstileToken: turnstileToken('login'),
    });
    expect(reset.status).toBe(200);
    const limiter = await env.DB.prepare('SELECT attempt_count FROM auth_limiter WHERE key = ?')
      .bind('login:ratedriver').first();
    expect(limiter.attempt_count).toBe(1);
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ?', account.id)).toBe(2);

    const ping = await call('/api/ping', 'POST', { event: 'enter' }, cookieFrom(reset));
    expect(ping.status).toBe(200);
    expect((await ping.json()).player.id).toBe(account.id);
  });

  it('rate limits registrations per canonical name and resets the window', async () => {
    const now = Date.now();
    await env.DB.prepare('INSERT INTO auth_limiter (key, window_started_at, attempt_count) VALUES (?, ?, ?)')
      .bind('register:ratejoin', now, 4).run();
    const account = await register('  RateJoin  ');
    const limited = await call('/api/register', 'POST', {
      username: 'ratejoin', realName: 'Second Driver', password: PASSWORD, turnstileToken: turnstileToken('register'),
    });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate_limited' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(await count("SELECT COUNT(*) AS count FROM players WHERE username = 'ratejoin'")).toBe(1);

    await env.DB.prepare('UPDATE auth_limiter SET window_started_at = ? WHERE key = ?')
      .bind(now - 60 * 60 * 1000, 'register:ratejoin').run();
    const reset = await call('/api/register', 'POST', {
      username: 'ratejoin', realName: 'Second Driver', password: PASSWORD, turnstileToken: turnstileToken('register'),
    });
    expect(reset.status).toBe(409);
    expect(await reset.json()).toEqual({ error: 'username_taken' });

    const ping = await call('/api/ping', 'POST', { event: 'enter' }, account.cookie);
    expect(ping.status).toBe(200);
    expect((await ping.json()).player.id).toBe(account.id);
  });

  it('requires replacement before a browser can register a second account', async () => {
    const browser = await seedBrowser();
    const now = Date.now();
    const older = await seedPlayer({ username: 'browserolder', lastSeenAt: now - 20000 });
    const newer = await seedPlayer({ username: 'browsernewer', lastSeenAt: now - 10000 });
    await seedDevice(browser.key, older);
    await seedHit(browser.key, newer, now - 5000);
    await seedHit(browser.key, older, now - 10000);

    const response = await call('/api/register', 'POST', {
      username: 'browserthird', realName: 'Third Driver', password: PASSWORD, turnstileToken: turnstileToken('register'),
    }, browser.cookie);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'existing_account', accounts: ['browsernewer', 'browserolder'],
    });
    expect(await count("SELECT COUNT(*) AS count FROM players WHERE username = 'browserthird'")).toBe(0);
    expect(await count('SELECT COUNT(*) AS count FROM players WHERE id IN (?, ?)', older, newer)).toBe(2);
    const visit = await call('/api/visit', 'POST', {
      screenWidth: 1280, screenHeight: 720,
    }, browser.cookie);
    expect(visit.status).toBe(200);
    expect(await visit.json()).toEqual({ ok: true, signedIn: false, visits: 2 });
  });

  it('replacement removes the old save, sessions, and races and binds the new account', async () => {
    const browser = await seedBrowser();
    const oldId = await seedPlayer({ username: 'replaceddriver' });
    const oldSession = await sessionFor(oldId);
    await env.DB.prepare('INSERT INTO player_saves (player_id, payload, revision, updated_at) VALUES (?, ?, 1, ?)')
      .bind(oldId, '{}', Date.now()).run();
    await seedRace(oldId, 'old-race');
    await seedDevice(browser.key, oldId);
    await seedHit(browser.key, oldId);

    const account = await register('replacementdriver', browser.cookie, { replaceAccount: true });
    expect(account.id).not.toBe(oldId);
    expect(await count('SELECT COUNT(*) AS count FROM players WHERE id = ?', oldId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS count FROM player_saves WHERE player_id = ?', oldId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ?', oldId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS count FROM races WHERE player_id = ?', oldId)).toBe(0);
    const device = await env.DB.prepare('SELECT player_id, visits FROM devices WHERE visitor_key = ?')
      .bind(browser.key).first();
    expect(device).toEqual({ player_id: account.id, visits: 1 });
    expect((await env.DB.prepare('SELECT player_id FROM hits WHERE visitor_key = ?').bind(browser.key).first()).player_id).toBe('');
    expect((await call('/api/me', 'GET', undefined, oldSession.cookie)).status).toBe(401);

    const ping = await call('/api/ping', 'POST', { event: 'enter' }, account.cookie);
    expect(ping.status).toBe(200);
    expect((await ping.json()).player).toMatchObject({ id: account.id, visits: 1, races: 0 });
  });

  it('records anonymous visits and upserts one device without moving its first arrival', async () => {
    const first = await call('/api/visit', 'POST', {
      screenWidth: 1920, screenHeight: 1080,
    }, undefined, { 'user-agent': 'Anonymous Browser' });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, signedIn: false, visits: 1 });
    const browserCookie = cookieFrom(first, VISITOR_COOKIE);
    expect(browserCookie).toMatch(/^__Host-apex\.visit=/);
    const before = await env.DB.prepare('SELECT * FROM devices').first();
    expect(before).toMatchObject({
      player_id: '', visits: 1, last_device: 'Anonymous Browser 1920x1080',
    });
    expect(await count('SELECT COUNT(*) AS count FROM hits')).toBe(1);

    const second = await call('/api/visit', 'POST', {
      screenWidth: 1280, screenHeight: 720,
    }, browserCookie, { 'user-agent': 'Returning Browser' });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, signedIn: false, visits: 2 });
    expect(second.headers.get('set-cookie')).toBeNull();
    const after = await env.DB.prepare('SELECT * FROM devices').first();
    expect(after).toMatchObject({
      visitor_key: before.visitor_key,
      player_id: '',
      first_seen_at: before.first_seen_at,
      visits: 2,
      last_device: 'Returning Browser 1280x720',
    });
    expect(after.last_seen_at).toBeGreaterThanOrEqual(before.last_seen_at);
    expect(await count('SELECT COUNT(*) AS count FROM devices')).toBe(1);
    expect(await count('SELECT COUNT(*) AS count FROM hits')).toBe(2);
  });

  it('links an optional signed session to an anonymous device and counts the player open', async () => {
    const browser = await seedBrowser();
    const firstSeenAt = Date.now() - 5000;
    await seedDevice(browser.key, '', { firstSeenAt, visits: 2, lastDevice: 'Anonymous Browser' });
    await seedHit(browser.key, '');
    const playerId = await seedPlayer({ username: 'signedvisitor', visits: 4, lastDevice: 'Old Device' });
    const session = await sessionFor(playerId);

    const response = await call('/api/visit', 'POST', {
      screenWidth: 1366, screenHeight: 768,
    }, `${browser.cookie}; ${session.cookie}`, { 'user-agent': 'Signed Browser' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, signedIn: true, visits: 3 });
    const device = await env.DB.prepare('SELECT * FROM devices WHERE visitor_key = ?').bind(browser.key).first();
    expect(device).toMatchObject({
      player_id: playerId,
      first_seen_at: firstSeenAt,
      visits: 3,
      last_device: 'Signed Browser 1366x768',
    });
    const player = await env.DB.prepare('SELECT visits, last_device FROM players WHERE id = ?').bind(playerId).first();
    expect(player).toEqual({ visits: 4, last_device: 'Signed Browser 1366x768' });
    expect(await count('SELECT COUNT(*) AS count FROM hits WHERE visitor_key = ? AND player_id = ?', browser.key, playerId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS count FROM hits WHERE visitor_key = ? AND player_id = ''", browser.key)).toBe(1);
  });

  it('handles enter, tick, and leave with bounded play-time slices', async () => {
    const anchor = Date.now() - 30000;
    const playerId = await seedPlayer({
      username: 'playclock', visits: 2, playMs: 1000, playFromAt: anchor,
    });
    const session = await sessionFor(playerId);

    const enter = await call('/api/ping', 'POST', { event: 'enter' }, session.cookie);
    expect(enter.status).toBe(200);
    expect(await enter.json()).toMatchObject({ ok: true, counted: true, logged: false });
    let player = await env.DB.prepare('SELECT visits, play_ms, play_from_at FROM players WHERE id = ?').bind(playerId).first();
    expect(player).toEqual({ visits: 3, play_ms: 1000, play_from_at: anchor });

    const tick = await call('/api/ping', 'POST', { event: 'tick' }, session.cookie);
    expect(tick.status).toBe(200);
    player = await env.DB.prepare('SELECT play_ms, play_from_at FROM players WHERE id = ?').bind(playerId).first();
    expect(player.play_ms).toBeGreaterThanOrEqual(30000);
    expect(player.play_ms).toBeLessThan(60000);
    expect(player.play_from_at).toBeGreaterThan(anchor);
    const paid = player.play_ms;

    await env.DB.prepare('UPDATE players SET play_from_at = ? WHERE id = ?')
      .bind(Date.now() - 10 * 60 * 1000, playerId).run();
    const staleTick = await call('/api/ping', 'POST', { event: 'tick' }, session.cookie);
    expect(staleTick.status).toBe(200);
    player = await env.DB.prepare('SELECT play_ms, play_from_at FROM players WHERE id = ?').bind(playerId).first();
    expect(player.play_ms).toBe(paid);
    expect(player.play_from_at).toBeGreaterThan(Date.now() - 5000);

    await env.DB.prepare('UPDATE players SET play_from_at = ? WHERE id = ?')
      .bind(Date.now() - 45000, playerId).run();
    const leave = await call('/api/ping', 'POST', { event: 'leave' }, session.cookie);
    expect(leave.status).toBe(200);
    player = await env.DB.prepare('SELECT play_ms, play_from_at, last_seen_at FROM players WHERE id = ?').bind(playerId).first();
    expect(player.play_ms).toBeGreaterThan(paid + 44000);
    expect(player.play_ms).toBeLessThan(paid + 60000);
    expect(player.play_from_at).toBeNull();
    expect(Number.isFinite(Date.parse(new Date(player.last_seen_at).toISOString()))).toBe(true);
  });

  it('records race counters, bounded best laps, and race history through ping', async () => {
    const playerId = await seedPlayer({
      username: 'racedriver', races: 2, bestLapMs: 50000,
    });
    const session = await sessionFor(playerId);
    const first = await call('/api/ping', 'POST', {
      event: 'race', bestLapMs: 45000, raceId: 'night-run', position: 3,
    }, session.cookie);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, counted: true, logged: true });
    let player = await env.DB.prepare('SELECT races, best_lap_ms FROM players WHERE id = ?').bind(playerId).first();
    expect(player).toEqual({ races: 3, best_lap_ms: 45000 });
    expect(await env.DB.prepare('SELECT race_id, run_ms, finish_pos FROM races WHERE player_id = ?')
      .bind(playerId).first()).toEqual({ race_id: 'night-run', run_ms: 45000, finish_pos: 3 });

    const slower = await call('/api/ping', 'POST', {
      event: 'race', bestLapMs: 60000, raceId: 'slow-run', position: 5,
    }, session.cookie);
    expect(slower.status).toBe(200);
    expect((await slower.json()).logged).toBe(true);
    player = await env.DB.prepare('SELECT races, best_lap_ms FROM players WHERE id = ?').bind(playerId).first();
    expect(player).toEqual({ races: 4, best_lap_ms: 45000 });
    expect(await count('SELECT COUNT(*) AS count FROM races WHERE player_id = ?', playerId)).toBe(2);

    const invalid = await call('/api/ping', 'POST', {
      event: 'race', bestLapMs: 999, raceId: 'invalid-run', position: 1,
    }, session.cookie);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: 'invalid_lap' });
    player = await env.DB.prepare('SELECT races, best_lap_ms FROM players WHERE id = ?').bind(playerId).first();
    expect(player).toEqual({ races: 4, best_lap_ms: 45000 });
    expect(await count('SELECT COUNT(*) AS count FROM races WHERE player_id = ?', playerId)).toBe(2);
  });

  it('deletes an authenticated account and all related career rows', async () => {
    const browser = await seedBrowser();
    const playerId = await seedPlayer({ username: 'selfdeleting' });
    const session = await sessionFor(playerId);
    await env.DB.prepare('INSERT INTO player_saves (player_id, payload, revision, updated_at) VALUES (?, ?, 1, ?)')
      .bind(playerId, '{}', Date.now()).run();
    await seedRace(playerId, 'delete-race');
    await seedDevice(browser.key, playerId);
    await seedHit(browser.key, playerId);

    // The Function has no self-delete route yet; this is the Worker endpoint the port must expose.
    const response = await call('/api/account/delete', 'POST', {}, session.cookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(await count('SELECT COUNT(*) AS count FROM players WHERE id = ?', playerId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS count FROM player_saves WHERE player_id = ?', playerId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ?', playerId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS count FROM races WHERE player_id = ?', playerId)).toBe(0);
    expect((await env.DB.prepare('SELECT player_id FROM devices WHERE visitor_key = ?').bind(browser.key).first()).player_id).toBe('');
    expect((await env.DB.prepare('SELECT player_id FROM hits WHERE visitor_key = ?').bind(browser.key).first()).player_id).toBe('');
    const revoked = await call('/api/me', 'GET', undefined, session.cookie);
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toEqual({ error: 'login_required' });
  });

  it('protects the owner seat from self-deletion', async () => {
    const owner = await seedOwner('survivingowner');
    const response = await call('/api/account/delete', 'POST', {}, owner.cookie);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'owner_protected' });
    expect(await count('SELECT COUNT(*) AS count FROM players WHERE id = ?', owner.id)).toBe(1);
    expect((await env.DB.prepare("SELECT player_id FROM claims WHERE key = 'owner'").first()).player_id).toBe(owner.id);
  });

  it('blocks normal drivers in maintenance but lets the owner ping', async () => {
    const owner = await seedOwner('maintenanceowner');
    const driverId = await seedPlayer({ username: 'maintenancedriver' });
    const driver = await sessionFor(driverId);
    await env.DB.prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('access', ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .bind(JSON.stringify({ maintenance: true, signupsOpen: true }), Date.now()).run();

    const blocked = await call('/api/ping', 'POST', { event: 'enter' }, driver.cookie);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ error: 'game_closed' });
    expect((await env.DB.prepare('SELECT visits FROM players WHERE id = ?').bind(driverId).first()).visits).toBe(0);

    const allowed = await call('/api/ping', 'POST', { event: 'enter' }, owner.cookie);
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({
      ok: true, counted: true, player: { id: owner.id, admin: true, visits: 1 },
    });
  });

  it('rejects a suspended session before applying ping events', async () => {
    const now = Date.now();
    const playerId = await seedPlayer({
      username: 'suspendeddriver', lastSeenAt: now - 1000,
      state: 'suspended', suspendedAt: now - 1000,
    });
    const session = await sessionFor(playerId);
    const response = await call('/api/ping', 'POST', { event: 'enter' }, session.cookie);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'account_suspended' });
    const player = await env.DB.prepare('SELECT visits, races, last_seen_at FROM players WHERE id = ?').bind(playerId).first();
    expect(player.visits).toBe(0);
    expect(player.races).toBe(0);
    expect(player.last_seen_at).toBe(now - 1000);
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ? AND revoked_at IS NULL', playerId)).toBe(1);
  });

  it('serves owner overview and roster reads with the owner excluded', async () => {
    const now = Date.now();
    const owner = await seedOwner('overviewowner');
    const driverId = await seedPlayer({
      username: 'overviewdriver', createdAt: now - 2000, lastSeenAt: now - 1000,
      visits: 3, races: 2, bestLapMs: 43000,
    });
    await seedDevice('owner-device', owner.id, { lastSeenAt: now });
    await seedDevice('driver-device', driverId, { lastSeenAt: now });
    await seedDevice('guest-device', '', { lastSeenAt: now });

    const overview = await call('/api/admin/overview', 'GET', undefined, owner.cookie);
    expect(overview.status).toBe(200);
    expect(await overview.json()).toEqual({
      playersTotal: 1,
      playersLast24h: 2,
      playersLast7d: 2,
      visitorsTotal: 2,
      visitorsUnlinked: 1,
      visitorsUnlinkedLast24h: 1,
    });
    const roster = await call('/api/admin/players?sort=newest&limit=10&offset=0', 'GET', undefined, owner.cookie);
    expect(roster.status).toBe(200);
    const body = await roster.json();
    expect(body).toMatchObject({ total: 1, limit: 10, offset: 0 });
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      id: driverId, username: 'overviewdriver', admin: false, visits: 3, races: 2,
    });
    expect(body.items[0]).not.toHaveProperty('best_lap_ms');
  });

  it('serves player detail and persists owner settings through admin routes', async () => {
    const now = Date.now();
    const owner = await seedOwner('settingsowner');
    const driverId = await seedPlayer({ username: 'settingsdriver', visits: 4, races: 1 });
    const first = await sessionFor(driverId, now);
    const second = await sessionFor(driverId, now + 1000);
    await env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE token_digest = ?')
      .bind(now + 2000, second.digest).run();
    await seedRace(driverId, 'detail-race', 47000, 2);

    const detail = await call(`/api/admin/player?playerId=${driverId}`, 'GET', undefined, owner.cookie);
    expect(detail.status).toBe(200);
    const body = await detail.json();
    expect(body.player).toMatchObject({
      id: driverId, username: 'settingsdriver', admin: false, state: 'active', visits: 4, races: 1,
    });
    expect(body.races).toEqual([{
      id: expect.any(String), race_id: 'detail-race', run_ms: 47000, finish_pos: 2,
      recorded_at: expect.any(String),
    }]);
    expect(body.races[0]).not.toHaveProperty('player_id');
    expect(body.sessions).toHaveLength(2);
    for (const session of body.sessions) {
      expect(Object.keys(session).sort()).toEqual(['created_at', 'expires_at', 'revoked_at']);
      expect(Number.isFinite(Date.parse(session.created_at))).toBe(true);
      expect(Number.isFinite(Date.parse(session.expires_at))).toBe(true);
    }
    expect(body.sessions.filter((session) => session.revoked_at !== null)).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain(first.token);
    expect(JSON.stringify(body)).not.toContain(first.digest);

    const access = { maintenance: true, signupsOpen: false };
    const tuning = { rewardMultiplier: 2.5, trafficScale: 1.25, weather: 'rain' };
    const settings = await call('/api/admin/settings', 'POST', { access, tuning }, owner.cookie);
    expect(settings.status).toBe(200);
    expect(await settings.json()).toEqual({ ok: true, access, tuning });
    const status = await call('/api/status', 'GET', undefined, owner.cookie);
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ access, tuning });
  });
});
