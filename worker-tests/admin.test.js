import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import adminMarkup from '../admin.html?raw';
import adminController from '../src/admin.js?raw';
import { turnstileToken } from './turnstile-token.js';
import { RACE_IDS } from '../functions/races.mjs';
import { handleAdmin } from '../worker/admin.mjs';
import { readSettings } from '../worker/controls.mjs';
import { createSession, validateSession } from '../worker/sessions.mjs';
import {
  DAY_MS, ONLINE_WINDOW_MS, PURGE_COOLDOWN_MS, SUSPENDED_TTL_MS,
  applyPlayerEvent, browserAccounts, claimOwner, deleteAccount, expiredHold, findPlayer,
  linkBrowser, listOnline, listRaces, loadPlayer, ownerPlayerId, playerState, purgeSuspended,
  recordHit, recordRace, recordVisit,
} from '../worker/track.mjs';

const ORIGIN = 'https://apex-nights.test';
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
const PASSWORD = 'correct horse battery';
const REAL_NOW = Date.now();
const idFor = (value) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;

function requestFor(path, method = 'GET', body, cookie) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const portalCall = (path, method = 'GET', body, cookie) =>
  exports.default.fetch(requestFor(path, method, body, cookie));
const sessionCookie = (response) => response.headers.get('set-cookie').split(';')[0];

async function register(name) {
  const response = await portalCall('/api/register', 'POST', {
    username: name, realName: 'Test Driver', password: PASSWORD, turnstileToken: turnstileToken('register'),
  });
  expect(response.status).toBe(201);
  const body = await response.json();
  return { id: body.user.id, cookie: sessionCookie(response) };
}

async function claimOwnerAccount(name = 'owner') {
  const response = await portalCall('/api/claim-owner', 'POST', {
    username: name, realName: 'Site Owner', password: PASSWORD, turnstileToken: turnstileToken('claim'),
  });
  expect(response.status).toBe(201);
  const body = await response.json();
  expect(body.admin).toBe(true);
  return { id: body.user.id, cookie: sessionCookie(response) };
}

async function adminJson(path, ownerId, method = 'GET', body, now = NOW, session = { playerId: ownerId }) {
  const response = await handleAdmin(env.DB, requestFor(path, method, body), session, ownerId, now);
  return { response, status: response.status, body: await response.json() };
}

async function seedPlayer({
  id = crypto.randomUUID(), username, createdAt = NOW, lastSeenAt = NOW,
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

async function seedDevice(key, playerId, lastSeenAt = NOW, visits = 1) {
  await env.DB.prepare(`INSERT INTO devices
    (visitor_key, player_id, first_seen_at, last_seen_at, visits, last_device)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(key, playerId, lastSeenAt, lastSeenAt, visits, 'Seed Browser').run();
}

async function seedHit(id, key, playerId, recordedAt = NOW) {
  await env.DB.prepare('INSERT INTO hits (id, visitor_key, player_id, recorded_at) VALUES (?, ?, ?, ?)')
    .bind(id, key, playerId, recordedAt).run();
}

async function count(sql, ...bindings) {
  const row = await env.DB.prepare(sql).bind(...bindings).first();
  return row.count;
}

describe('APEX NIGHTS owner leaderboard dashboard source', () => {
  it('exposes labelled schedule controls, UTC metadata, and both-board period markup', () => {
    expect(adminMarkup).toContain('<label class="ctl" for="leaderboardRefreshAt">');
    expect(adminMarkup).toContain('type="datetime-local" id="leaderboardRefreshAt" step="60" required');
    expect(adminMarkup).toContain('id="leaderboardPublishedAt"');
    expect(adminMarkup).toContain('id="leaderboardNextRefreshAt"');
    expect(adminMarkup).toContain('id="leaderboardScheduleStatus" role="status" aria-live="polite"');
    expect(adminMarkup).toContain('<button type="button" id="leaderboardSave"');
    expect(adminMarkup).toContain('<button type="button" id="leaderboardCancel"');
    expect(adminMarkup).toContain('id="leaderboardPeriods" role="list"');
    expect(adminMarkup).toContain('TOP THREE · BOTH BOARDS');
    expect(adminMarkup).toContain('RACE AVERAGE · LOWER IS BETTER');
    expect(adminMarkup).not.toContain('RACE AVERAGE · LONGER IS FASTER');
    expect(adminMarkup).toContain('<h3>DRIVERS PER DAY</h3>');
  });

  it('converts local input to UTC, bounds names, and rejects stale leaderboard responses', () => {
    const start = adminController.indexOf('const LEADERBOARD_DAY_MS');
    const end = adminController.indexOf('async function refreshLive()', start);
    const source = adminController.slice(start, end);
    expect(source).toContain("request('/api/admin/leaderboard')");
    expect(source).toContain("request('/api/admin/leaderboard', { refreshAt })");
    expect(source).toContain('return local.toISOString();');
    expect(source).toContain("LEADERBOARD_USERNAME = /^[a-z0-9][a-z0-9_-]{2,23}$/");
    for (const key of ['today', '7d', '30d', 'all']) {
      expect(source).toContain(`key: '${key}'`);
    }
    expect(source).toContain('if (ticket !== leaderboardTicket || !owner) return;');
    expect(source).toContain('row.style.setProperty');
    expect(source).toContain('row.title =');
    expect(source).toContain('.textContent =');
    expect(source).not.toContain('.innerHTML');
    expect(adminController).toMatch(/function showDashboard\([\s\S]*?resetLeaderboardDashboard\(\);/);
    expect(adminController).toMatch(/async function refresh\(\)[\s\S]*?void refreshLeaderboards\(\);/);
  });
});

describe('APEX NIGHTS D1 telemetry and owner dashboard', () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM player_saves'),
      env.DB.prepare('DELETE FROM leaderboard_snapshot_races'),
      env.DB.prepare('DELETE FROM leaderboard_snapshot_entries'),
      env.DB.prepare('DELETE FROM player_play_days'),
      env.DB.prepare('DELETE FROM leaderboard_state'),
      env.DB.prepare("INSERT INTO leaderboard_state (id, published_at, refresh_at, publication_id) VALUES (1, ?, NULL, 'admin-test')")
        .bind(NOW),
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

  it('keeps portal status and user shapes while the admin gate rejects non-owners', async () => {
    const anonymous = await portalCall('/api/status');
    expect(anonymous.status).toBe(200);
    expect(await anonymous.json()).toEqual({
      ok: true,
      ownerClaimed: false,
      playersTotal: 0,
      access: { maintenance: false, signupsOpen: true },
      tuning: { rewardMultiplier: 1, trafficScale: 1, weather: 'clear' },
      leaderboard: { publishedAt: new Date(NOW).toISOString(), nextRefreshAt: null },
      user: null,
    });

    const owner = await claimOwnerAccount('shapeowner');
    const driver = await register('shapedriver');
    const blocked = await portalCall('/api/admin/overview', 'GET', undefined, driver.cookie);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ error: 'admin_required' });
    const anonymousBlocked = await portalCall('/api/admin/overview');
    expect(anonymousBlocked.status).toBe(401);
    expect(await anonymousBlocked.json()).toEqual({ error: 'login_required' });

    const status = await portalCall('/api/status', 'GET', undefined, owner.cookie);
    expect(status.status).toBe(200);
    const statusBody = await status.json();
    expect(statusBody.ownerClaimed).toBe(true);
    expect(statusBody.playersTotal).toBe(2);
    expect(statusBody.user).toEqual({
      id: owner.id,
      username: 'shapeowner',
      real_name: 'Site Owner',
      admin: true,
      state: 'active',
      created_at: new Date(statusBody.user.created_at).toISOString(),
      last_seen_at: new Date(statusBody.user.last_seen_at).toISOString(),
      visits: 0,
      races: 0,
      last_device: 'unknown',
      play_ms: 0,
    });
    expect(Number.isFinite(Date.parse(statusBody.user.created_at))).toBe(true);

    const me = await portalCall('/api/me', 'GET', undefined, driver.cookie);
    expect(me.status).toBe(200);
    expect((await me.json()).user).toMatchObject({
      id: driver.id, username: 'shapedriver', admin: false, state: 'active', visits: 0, races: 0,
    });
  });

  it('keeps owner leaderboard scheduling exact, owner-only, and within 366 days', async () => {
    const owner = await claimOwnerAccount('scheduleowner');
    const driver = await register('scheduledriver');
    expect((await adminJson('/api/admin/leaderboard', owner.id, 'GET', undefined, NOW, {})).status).toBe(403);
    expect((await adminJson('/api/admin/leaderboard', owner.id, 'GET', undefined, NOW, {
      playerId: driver.id,
    })).status).toBe(403);

    const initial = await adminJson('/api/admin/leaderboard', owner.id);
    expect(initial.status).toBe(200);
    expect(initial.body).toEqual({
      ok: true,
      publishedAt: new Date(NOW).toISOString(),
      nextRefreshAt: null,
      periods: ['today', '7d', '30d', 'all'].map((key, index) => ({
        key,
        label: ['Today', 'Last 7 days', 'Last 30 days', 'All-time'][index],
        playTime: [],
        raceAverage: [],
      })),
    });

    for (const body of [{}, [], { refreshAt: NOW }, { refreshAt: '' }, { refreshAt: null, extra: true }]) {
      expect((await adminJson('/api/admin/leaderboard', owner.id, 'POST', body)).status).toBe(400);
    }
    const refreshAt = NOW + 366 * DAY_MS;
    const saved = await adminJson('/api/admin/leaderboard', owner.id, 'POST', { refreshAt: new Date(refreshAt).toISOString() });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({
      ok: true,
      publishedAt: new Date(NOW).toISOString(),
      nextRefreshAt: new Date(refreshAt).toISOString(),
    });
    expect((await adminJson('/api/admin/leaderboard', owner.id, 'POST', {
      refreshAt: new Date(refreshAt + 1).toISOString(),
    })).status).toBe(400);

    const cancelled = await adminJson('/api/admin/leaderboard', owner.id, 'POST', { refreshAt: null });
    expect(cancelled.body).toEqual({
      ok: true,
      publishedAt: new Date(NOW).toISOString(),
      nextRefreshAt: null,
    });
    const status = await portalCall('/api/status', 'GET', undefined, owner.cookie);
    expect((await status.json()).leaderboard).toEqual({
      publishedAt: new Date(NOW).toISOString(), nextRefreshAt: null,
    });
  });

  it('returns bounded top-three comparisons at inclusive UTC period boundaries', async () => {
    const owner = await claimOwnerAccount('periodowner');
    const today = Math.floor(NOW / DAY_MS) * DAY_MS;
    const alpha = await seedPlayer({ username: 'utcalpha', playMs: 420000 });
    const beta = await seedPlayer({ username: 'utcbeta', playMs: 300000 });
    const charlie = await seedPlayer({ username: 'utccharlie', playMs: 200000 });
    const delta = await seedPlayer({ username: 'utcdelta', playMs: 100000 });
    await seedPlayer({ username: 'utcecho', playMs: 50000 });
    await env.DB.batch([
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(alpha, today, 30000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(alpha, today - 2 * DAY_MS, 60000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(alpha, today - 6 * DAY_MS, 10000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(alpha, today - 7 * DAY_MS, 100000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(alpha, today - 29 * DAY_MS, 20000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(alpha, today - 30 * DAY_MS, 200000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(beta, today, 20000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(beta, today - 2 * DAY_MS, 50000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(beta, today - 6 * DAY_MS, 5000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(beta, today - 7 * DAY_MS, 90000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(beta, today - 29 * DAY_MS, 10000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(beta, today - 30 * DAY_MS, 125000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(charlie, today, 10000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(charlie, today - 2 * DAY_MS, 40000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(charlie, today - 6 * DAY_MS, 5000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(charlie, today - 7 * DAY_MS, 80000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(charlie, today - 29 * DAY_MS, 15000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(charlie, today - 30 * DAY_MS, 50000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)').bind(delta, today - 7 * DAY_MS, 100000),
    ]);

    const raceRows = [
      [alpha, today + 1000, [30000, 30000, 60000]],
      [alpha, today - 7 * DAY_MS + 1000, [40000, 40000, 40000]],
      [alpha, today - 30 * DAY_MS + 1000, [20000, 20000, 20000]],
      [beta, today + 1000, [20000, 20000, 40000]],
      [beta, today - 2 * DAY_MS + 1000, [40000, 40000, 40000]],
      [beta, today - 6 * DAY_MS + 1000, [30000, 30000, 30000]],
      [beta, today - 7 * DAY_MS + 1000, [90000, 90000, 90000]],
      [beta, today - 29 * DAY_MS + 1000, [100000, 100000, 100000]],
      [beta, today - 30 * DAY_MS + 1000, [125000, 125000, 125000]],
      [charlie, today + 1000, [10000, 10000, 10000]],
      [charlie, today - 2 * DAY_MS + 1000, [50000, 50000, 50000]],
      [charlie, today - 6 * DAY_MS + 1000, [60000, 60000, 60000]],
      [charlie, today - 7 * DAY_MS + 1000, [70000, 70000, 70000]],
      [charlie, today - 29 * DAY_MS + 1000, [15000, 15000, 15000]],
      [charlie, today - 30 * DAY_MS + 1000, [50000, 50000, 50000]],
      [delta, today - 7 * DAY_MS + 1000, [45000, 45000, 45000]],
    ];
    const statements = [];
    for (const [driver, recordedAt, times] of raceRows) {
      for (const [index, runMs] of times.entries()) {
        statements.push(env.DB.prepare(`INSERT INTO races
          (id, player_id, race_id, run_ms, finish_pos, recorded_at) VALUES (?, ?, ?, ?, 1, ?)`)
          .bind(crypto.randomUUID(), driver, RACE_IDS[index], runMs, recordedAt));
      }
    }
    await env.DB.batch(statements);

    const dashboard = await adminJson('/api/admin/leaderboard', owner.id);
    expect(dashboard.status).toBe(200);
    expect(dashboard.body).toEqual({
      ok: true,
      publishedAt: new Date(NOW).toISOString(),
      nextRefreshAt: null,
      periods: [
        {
          key: 'today', label: 'Today',
          playTime: [
            { rank: 1, username: 'utcalpha', playMs: 30000 },
            { rank: 2, username: 'utcbeta', playMs: 20000 },
            { rank: 3, username: 'utccharlie', playMs: 10000 },
          ],
          raceAverage: [
            { rank: 1, username: 'utccharlie', averageMs: 10000, raceCount: 3 },
            { rank: 2, username: 'utcbeta', averageMs: 26667, raceCount: 3 },
            { rank: 3, username: 'utcalpha', averageMs: 40000, raceCount: 3 },
          ],
        },
        {
          key: '7d', label: 'Last 7 days',
          playTime: [
            { rank: 1, username: 'utcalpha', playMs: 100000 },
            { rank: 2, username: 'utcbeta', playMs: 75000 },
            { rank: 3, username: 'utccharlie', playMs: 55000 },
          ],
          raceAverage: [
            { rank: 1, username: 'utcbeta', averageMs: 32222, raceCount: 9 },
            { rank: 2, username: 'utccharlie', averageMs: 40000, raceCount: 9 },
            { rank: 3, username: 'utcalpha', averageMs: 40000, raceCount: 3 },
          ],
        },
        {
          key: '30d', label: 'Last 30 days',
          playTime: [
            { rank: 1, username: 'utcalpha', playMs: 220000 },
            { rank: 2, username: 'utcbeta', playMs: 175000 },
            { rank: 3, username: 'utccharlie', playMs: 150000 },
          ],
          raceAverage: [
            { rank: 1, username: 'utcalpha', averageMs: 40000, raceCount: 6 },
            { rank: 2, username: 'utccharlie', averageMs: 41000, raceCount: 15 },
            { rank: 3, username: 'utcdelta', averageMs: 45000, raceCount: 3 },
          ],
        },
        {
          key: 'all', label: 'All-time',
          playTime: [
            { rank: 1, username: 'utcalpha', playMs: 420000 },
            { rank: 2, username: 'utcbeta', playMs: 300000 },
            { rank: 3, username: 'utccharlie', playMs: 200000 },
          ],
          raceAverage: [
            { rank: 1, username: 'utcalpha', averageMs: 33333, raceCount: 9 },
            { rank: 2, username: 'utccharlie', averageMs: 42500, raceCount: 18 },
            { rank: 3, username: 'utcdelta', averageMs: 45000, raceCount: 3 },
          ],
        },
      ],
    });
  });

  it('applies concurrent enter/race events without losing counters and caps play slices', async () => {
    const driver = await register('eventdriver');
    await Promise.all(Array.from({ length: 8 }, () =>
      applyPlayerEvent(env.DB, driver.id, 'enter', null, 'Race Browser', NOW)));
    await Promise.all(Array.from({ length: 6 }, (_, index) =>
      applyPlayerEvent(env.DB, driver.id, 'race', 51000 - index * 1000, null, NOW + index)));

    const raced = await findPlayer(env.DB, driver.id);
    expect(raced.visits).toBe(8);
    expect(raced.races).toBe(6);
    expect(raced.best_lap_ms).toBe(46000);
    expect(raced.last_device).toBe('Race Browser');
    expect(raced.play_from_at).toBe(new Date(NOW).toISOString());

    const ticked = await applyPlayerEvent(env.DB, driver.id, 'tick', null, null, NOW + 90000);
    expect(ticked.counted).toBe(true);
    expect(ticked.player.play_ms).toBe(90000);
    expect(ticked.player.play_from_at).toBe(new Date(NOW + 90000).toISOString());

    const staleLeave = await applyPlayerEvent(env.DB, driver.id, 'leave', null, null, NOW + 200000);
    expect(staleLeave.player.play_ms).toBe(90000);
    expect(staleLeave.player.play_from_at).toBeNull();

    await applyPlayerEvent(env.DB, driver.id, 'tick', null, null, NOW + 201000);
    const closed = await applyPlayerEvent(env.DB, driver.id, 'leave', null, null, NOW + 211000);
    expect(closed.player.play_ms).toBe(100000);
    expect(closed.player.play_from_at).toBeNull();
    expect(closed.player.last_seen_at).toBe(new Date(NOW + 211000).toISOString());

    await expect(loadPlayer(env.DB, idFor(999))).rejects.toMatchObject({ code: 'login_required', status: 401 });
  });

  it('records concurrent visits, hits, browser history, and browser links', async () => {
    const driver = await register('visitdriver');
    const first = await recordVisit(env.DB, 'visit-digest', '', 'Anonymous Browser', NOW - 1000);
    expect(first.counted).toBe(true);
    expect(first.device).toMatchObject({
      visitor_key: 'visit-digest', player_id: '', visits: 1,
      first_seen_at: new Date(NOW - 1000).toISOString(),
    });

    const arrivals = await Promise.all(Array.from({ length: 4 }, () =>
      recordVisit(env.DB, 'visit-digest', driver.id, 'Signed Browser', NOW)));
    expect(arrivals.every((item) => item.counted)).toBe(true);
    const device = await env.DB.prepare('SELECT * FROM devices WHERE visitor_key = ?').bind('visit-digest').first();
    expect(device.visits).toBe(5);
    expect(device.player_id).toBe(driver.id);
    expect(device.first_seen_at).toBe(NOW - 1000);
    expect(device.last_seen_at).toBe(NOW);

    expect(await recordHit(env.DB, 'visit-digest', '', NOW - 1000)).toBe(true);
    expect(await recordHit(env.DB, 'visit-digest', driver.id, NOW)).toBe(true);
    expect((await browserAccounts(env.DB, 'visit-digest')).map((row) => row.id)).toEqual([driver.id]);
    expect(await linkBrowser(env.DB, 'visit-digest', driver.id)).toBe(true);
    expect(await linkBrowser(env.DB, 'missing-digest', driver.id)).toBe(false);
  });

  it('resolves browser accounts newest first and drops deleted identities', async () => {
    const older = await seedPlayer({ username: 'browserolder', lastSeenAt: NOW - 5000 });
    const newer = await seedPlayer({ username: 'browsernewer', lastSeenAt: NOW - 1000 });
    const deleted = idFor(8100);
    await seedDevice('history-digest', older);
    await seedHit('history-1', 'history-digest', deleted, NOW - 100);
    await seedHit('history-2', 'history-digest', newer, NOW - 200);
    await seedHit('history-3', 'history-digest', older, NOW - 300);

    const accounts = await browserAccounts(env.DB, 'history-digest');
    expect(accounts.map((row) => row.id)).toEqual([newer, older]);
    expect(await linkBrowser(env.DB, 'history-digest', newer)).toBe(true);
    expect((await browserAccounts(env.DB, 'history-digest')).map((row) => row.id)).toEqual([newer, older]);
  });

  it('claims the owner atomically and excludes the owner from dashboard headlines', async () => {
    const first = await seedPlayer({ username: 'claimfirst' });
    const second = await seedPlayer({ username: 'claimsecond' });
    const claims = await Promise.all([
      claimOwner(env.DB, first, NOW), claimOwner(env.DB, second, NOW),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect([first, second]).toContain(await ownerPlayerId(env.DB));
    expect(await claimOwner(env.DB, first, NOW + 1)).toBe([first, second].includes(first));

    const ordinary = await seedPlayer({ username: 'headlinedriver', lastSeenAt: NOW - 1000 });
    await seedDevice('owner-device', first);
    await seedDevice('driver-device', ordinary);
    await seedDevice('guest-device', '');
    const overview = await adminJson('/api/admin/overview', first);
    expect(overview.status).toBe(200);
    expect(overview.body).toEqual({
      playersTotal: 2,
      playersLast24h: 3,
      playersLast7d: 3,
      visitorsTotal: 2,
      visitorsUnlinked: 1,
      visitorsUnlinkedLast24h: 1,
    });

    const players = await adminJson('/api/admin/players', first);
    expect(players.status).toBe(200);
    expect(players.body.total).toBe(2);
    expect(players.body.items.map((row) => row.id).sort()).toEqual([ordinary, second].sort());
    expect(players.body.items.every((row) => !('best_lap_ms' in row))).toBe(true);

    const visitors = await adminJson('/api/admin/visitors', first);
    expect(visitors.status).toBe(200);
    expect(visitors.body.total).toBe(2);
    expect(visitors.body.items.map((row) => row.visitor_key).sort()).toEqual(['driver-device', 'guest-device']);
  });

  it('bounds roster and visitor reads and validates pagination', async () => {
    const owner = await claimOwnerAccount('pageowner');
    await env.DB.prepare('UPDATE players SET created_at = ?, last_seen_at = ? WHERE id = ?')
      .bind(NOW + 10000, NOW + 10000, owner.id).run();
    const statements = [];
    for (let index = 0; index < 205; index += 1) {
      const expired = index === 2;
      const held = index === 1;
      statements.push(env.DB.prepare(`INSERT INTO players
        (id, username, password_salt, password_hash, password_iterations, real_name,
          created_at, last_seen_at, state, suspended_at)
        VALUES (?, ?, 'seed-salt', 'seed-hash', 1, ?, ?, ?, ?, ?)`)
        .bind(idFor(index), `bulk${String(index).padStart(3, '0')}`, `Bulk ${index}`,
          NOW - index * 1000, NOW - index * 2000,
          expired || held ? 'suspended' : 'active',
          expired ? NOW - SUSPENDED_TTL_MS - 1 : held ? NOW - 1000 : null));
    }
    await env.DB.batch(statements);

    const roster = await adminJson('/api/admin/players?sort=newest&limit=200', owner.id);
    expect(roster.status).toBe(200);
    expect(roster.body).toMatchObject({ total: 204, limit: 200, offset: 0 });
    expect(roster.body.items.length).toBeLessThanOrEqual(200);
    expect(roster.body.items[0].id).toBe(idFor(0));
    expect(roster.body.items.at(-1).id).toBe(idFor(1));
    expect(roster.body.items.some((row) => row.id === owner.id || row.id === idFor(2))).toBe(false);

    const page = await adminJson('/api/admin/players?sort=newest&limit=2&offset=1', owner.id);
    expect(page.body).toMatchObject({ total: 204, limit: 2, offset: 1 });
    expect(page.body.items.map((row) => row.id)).toEqual([idFor(3), idFor(4)]);
    expect((await adminJson('/api/admin/players?limit=201', owner.id)).status).toBe(400);
    expect((await adminJson('/api/admin/players?offset=1000001', owner.id)).status).toBe(400);

    const deviceStatements = [];
    for (let index = 0; index < 205; index += 1) {
      deviceStatements.push(env.DB.prepare(`INSERT INTO devices
        (visitor_key, player_id, first_seen_at, last_seen_at, visits, last_device)
        VALUES (?, ?, ?, ?, 1, 'Bulk Browser')`)
        .bind(`bulk-device-${index}`, index === 0 ? owner.id : '', NOW - index, NOW - index));
    }
    await env.DB.batch(deviceStatements);
    const visitors = await adminJson('/api/admin/visitors?limit=200&offset=1', owner.id);
    expect(visitors.status).toBe(200);
    expect(visitors.body).toMatchObject({ total: 204, limit: 200, offset: 1 });
    expect(visitors.body.items).toHaveLength(198);
    expect(visitors.body.items[0].visitor_key).toBe('bulk-device-2');
    expect((await adminJson('/api/admin/visitors?limit=-1', owner.id)).status).toBe(400);
  });

  it('returns bounded activity series with ISO timestamps and allowed day windows', async () => {
    const owner = await claimOwnerAccount('activityowner');
    const driver = await register('activitydriver');
    await env.DB.prepare('UPDATE players SET created_at = ?, last_seen_at = ? WHERE id = ?')
      .bind(NOW - DAY_MS, NOW - 3000, driver.id).run();
    await env.DB.prepare('UPDATE players SET created_at = ?, last_seen_at = ? WHERE id = ?')
      .bind(NOW - 40 * DAY_MS, NOW - 4000, owner.id).run();
    await seedHit('activity-owner', 'owner-arrival', owner.id, NOW - 2000);
    await seedHit('activity-guest', 'guest-arrival', '', NOW - 2000);
    await seedHit('activity-driver', 'driver-arrival', driver.id, NOW - 1000);

    const activity = await adminJson('/api/admin/activity?days=7', owner.id);
    expect(activity.status).toBe(200);
    expect(activity.body).toEqual({
      days: 7,
      since: new Date(NOW - 7 * DAY_MS).toISOString(),
      drivers: [new Date(NOW - DAY_MS).toISOString()],
      lastSeen: [{ id: driver.id, at: new Date(NOW - 3000).toISOString() }],
      arrivals: [{ id: driver.id, at: new Date(NOW - 1000).toISOString() }],
    });
    expect((await adminJson('/api/admin/activity?days=999', owner.id)).body.days).toBe(14);
    expect((await adminJson('/api/admin/activity?days=30', owner.id)).body.days).toBe(30);

    const hitStatements = [];
    for (let index = 0; index < 201; index += 1) {
      hitStatements.push(env.DB.prepare(`INSERT INTO hits (id, visitor_key, player_id, recorded_at)
        VALUES (?, 'bulk-arrivals', ?, ?)`)
        .bind(`activity-bulk-${index}`, driver.id, NOW - index));
    }
    await env.DB.batch(hitStatements);
    const bounded = await adminJson('/api/admin/activity?days=7', owner.id);
    expect(bounded.body.arrivals).toHaveLength(200);
  });

  it('uses the live window boundary and persists owner settings', async () => {
    const owner = await claimOwnerAccount('liveowner');
    const inside = await seedPlayer({ username: 'liveinside', lastSeenAt: NOW - ONLINE_WINDOW_MS + 1 });
    const boundary = await seedPlayer({
      username: 'liveboundary', lastSeenAt: NOW - ONLINE_WINDOW_MS, state: 'suspended', suspendedAt: NOW - 1000,
    });
    await seedPlayer({ username: 'liveexpired', lastSeenAt: NOW - ONLINE_WINDOW_MS - 1 });
    await env.DB.prepare('UPDATE players SET last_seen_at = ? WHERE id = ?').bind(NOW - 1000000, owner.id).run();

    const settings = await adminJson('/api/admin/settings', owner.id, 'POST', {
      access: { maintenance: true, signupsOpen: false },
      tuning: { rewardMultiplier: 2.5, trafficScale: 1.25, weather: 'rain' },
    });
    expect(settings.status).toBe(200);
    expect(settings.body).toEqual({
      ok: true,
      access: { maintenance: true, signupsOpen: false },
      tuning: { rewardMultiplier: 2.5, trafficScale: 1.25, weather: 'rain' },
    });
    expect(await readSettings(env.DB)).toEqual({
      access: settings.body.access, tuning: settings.body.tuning,
    });
    const stored = await env.DB.prepare("SELECT updated_at FROM settings WHERE key = 'access'").first();
    expect(stored.updated_at).toBe(NOW);
    expect((await adminJson('/api/admin/settings', owner.id, 'POST', {})).status).toBe(400);

    const live = await adminJson('/api/admin/live', owner.id);
    expect(live.status).toBe(200);
    expect(live.body).toEqual({
      windowSeconds: 150,
      maintenance: true,
      items: [
        {
          id: inside, username: 'liveinside', admin: false, state: 'active',
          last_seen_at: new Date(NOW - ONLINE_WINDOW_MS + 1).toISOString(), races: 0, last_device: '',
        },
        {
          id: boundary, username: 'liveboundary', admin: false, state: 'suspended',
          last_seen_at: new Date(NOW - ONLINE_WINDOW_MS).toISOString(), races: 0, last_device: '',
        },
      ],
    });
    expect((await listOnline(env.DB, NOW)).map((row) => row.id)).toEqual([inside, boundary]);

    const status = await portalCall('/api/status', 'GET', undefined, owner.cookie);
    expect((await status.json()).access).toEqual({ maintenance: true, signupsOpen: false });
  });

  it('returns player detail with 25 races and timestamp-only sessions', async () => {
    const owner = await claimOwnerAccount('detailowner');
    const driver = await register('detaildriver');
    for (let index = 0; index < 30; index += 1) {
      expect(await recordRace(env.DB, driver.id, `race${index}`, 50000 + index, index % 5, NOW + index)).toBe(true);
    }
    for (let index = 0; index < 22; index += 1) {
      await createSession(env.DB, driver.id, REAL_NOW + index * 1000);
    }
    const latest = await env.DB.prepare('SELECT token_digest FROM sessions WHERE player_id = ? ORDER BY created_at DESC LIMIT 1')
      .bind(driver.id).first();
    await env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE token_digest = ?')
      .bind(REAL_NOW + 22000, latest.token_digest).run();

    const detail = await adminJson(`/api/admin/player?playerId=${driver.id}`, owner.id, 'GET', undefined, REAL_NOW + 30000);
    expect(detail.status).toBe(200);
    expect(detail.body.player).toMatchObject({
      id: driver.id, username: 'detaildriver', admin: false, state: 'active', visits: 0, races: 0,
    });
    expect(detail.body.races).toHaveLength(25);
    expect(detail.body.races[0]).toMatchObject({
      race_id: 'race29', run_ms: 50029, finish_pos: 4, recorded_at: new Date(NOW + 29).toISOString(),
    });
    expect(detail.body.races.every((row) => !('player_id' in row))).toBe(true);
    expect(detail.body.sessions).toHaveLength(20);
    expect(Object.keys(detail.body.sessions[0]).sort()).toEqual(['created_at', 'expires_at', 'revoked_at']);
    expect(detail.body.sessions[0]).toEqual({
      created_at: new Date(REAL_NOW + 21000).toISOString(),
      expires_at: new Date(REAL_NOW + 21000 + 12 * 60 * 60 * 1000).toISOString(),
      revoked_at: new Date(REAL_NOW + 22000).toISOString(),
    });
    expect((await listRaces(env.DB, driver.id, 25))).toHaveLength(25);
    expect((await adminJson('/api/admin/player?playerId=bad', owner.id)).status).toBe(400);
    expect((await adminJson(`/api/admin/player?playerId=${idFor(999)}`, owner.id)).status).toBe(404);
  });

  it('suspends with full session revocation, reinstates, and force-signs out', async () => {
    const owner = await claimOwnerAccount('actionowner');
    const driver = await register('actiondriver');
    const first = await createSession(env.DB, driver.id, REAL_NOW);
    const second = await createSession(env.DB, driver.id, REAL_NOW + 1000);

    const suspended = await adminJson('/api/admin/player', owner.id, 'POST', {
      playerId: driver.id, action: 'suspend',
    }, REAL_NOW + 2000);
    expect(suspended.status).toBe(200);
    expect(suspended.body).toEqual({
      ok: true, action: 'suspend', state: 'suspended', sessionsRevoked: 3, capped: false,
    });
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ? AND revoked_at IS NULL', driver.id)).toBe(0);
    const revokedStates = await Promise.all([first, second].map((item) => validateSession(env.DB,
      requestFor('/api/me', 'GET', undefined, `__Host-apex.session=${item.token}`), REAL_NOW + 2000)));
    expect(revokedStates.map((result) => result.state)).toEqual(['invalid', 'invalid']);
    expect((await findPlayer(env.DB, driver.id)).suspended_at).toBe(new Date(REAL_NOW + 2000).toISOString());
    const deniedLogin = await portalCall('/api/login', 'POST', {
      username: 'actiondriver', password: PASSWORD, turnstileToken: turnstileToken('login'),
    });
    expect(deniedLogin.status).toBe(403);
    expect(await deniedLogin.json()).toEqual({ error: 'account_suspended' });

    const reinstated = await adminJson('/api/admin/player', owner.id, 'POST', {
      playerId: driver.id, action: 'reinstate',
    }, REAL_NOW + 3000);
    expect(reinstated.body).toEqual({
      ok: true, action: 'reinstate', state: 'active', sessionsRevoked: 0, capped: false,
    });
    expect((await findPlayer(env.DB, driver.id)).suspended_at).toBeNull();
    const login = await portalCall('/api/login', 'POST', {
      username: 'actiondriver', password: PASSWORD, turnstileToken: turnstileToken('login'),
    });
    expect(login.status).toBe(200);

    const signedOut = await adminJson('/api/admin/player', owner.id, 'POST', {
      playerId: driver.id, action: 'signout',
    }, REAL_NOW + 4000);
    expect(signedOut.status).toBe(200);
    expect(signedOut.body).toEqual({ ok: true, action: 'signout', revoked: 1, checked: 1, capped: false });
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ? AND revoked_at IS NULL', driver.id)).toBe(0);
    expect((await adminJson('/api/admin/player', owner.id, 'POST', {
      playerId: idFor(999), action: 'suspend',
    })).status).toBe(404);
    expect((await adminJson('/api/admin/player', owner.id, 'POST', {
      playerId: driver.id, action: 'delete',
    })).status).toBe(400);
    expect(first.digest).not.toBe(second.digest);
  });

  it('protects the owner from suspension, reinstatement, and forced signout', async () => {
    const owner = await claimOwnerAccount('protectedowner');
    for (const action of ['suspend', 'reinstate', 'signout']) {
      const result = await adminJson('/api/admin/player', owner.id, 'POST', { playerId: owner.id, action });
      expect(result.status).toBe(403);
      expect(result.body).toEqual({ error: 'owner_protected' });
    }
    expect(playerState(await findPlayer(env.DB, owner.id))).toBe('active');
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ? AND revoked_at IS NULL', owner.id)).toBe(1);
  });

  it('purges expired suspensions atomically with their saves and related data', async () => {
    const owner = await claimOwnerAccount('purgeowner');
    const expired = await register('purgedriver');
    await env.DB.prepare('INSERT INTO player_saves (player_id, payload, revision, updated_at) VALUES (?, ?, 1, ?)')
      .bind(expired.id, '{}', NOW).run();
    await createSession(env.DB, expired.id, NOW);
    await recordRace(env.DB, expired.id, 'purge-race', 45000, 1, NOW);
    await recordVisit(env.DB, 'purge-device', expired.id, 'Purge Browser', NOW);
    await recordHit(env.DB, 'purge-device', expired.id, NOW);
    await env.DB.prepare("UPDATE players SET state = 'suspended', suspended_at = ? WHERE id = ?")
      .bind(NOW - SUSPENDED_TTL_MS - 1, expired.id).run();

    const unstamped = await seedPlayer({ username: 'unstampeddriver', state: 'suspended' });
    const held = await seedPlayer({ username: 'helddriver', state: 'suspended', suspendedAt: NOW - 1000 });
    const purged = await purgeSuspended(env.DB, NOW, owner.id);
    expect(purged).toEqual({ deleted: 1, stamped: 1 });
    expect(await findPlayer(env.DB, expired.id)).toBeNull();
    expect(await count('SELECT COUNT(*) AS count FROM player_saves WHERE player_id = ?', expired.id)).toBe(0);
    expect(await count('SELECT COUNT(*) AS count FROM sessions WHERE player_id = ?', expired.id)).toBe(0);
    expect(await count('SELECT COUNT(*) AS count FROM races WHERE player_id = ?', expired.id)).toBe(0);
    expect((await env.DB.prepare('SELECT player_id FROM devices WHERE visitor_key = ?').bind('purge-device').first()).player_id).toBe('');
    expect((await env.DB.prepare('SELECT player_id FROM hits WHERE visitor_key = ?').bind('purge-device').first()).player_id).toBe('');
    expect((await findPlayer(env.DB, unstamped)).suspended_at).toBe(new Date(NOW).toISOString());
    expect((await findPlayer(env.DB, held)).suspended_at).toBe(new Date(NOW - 1000).toISOString());
    expect(await deleteAccount(env.DB, expired.id)).toBe(false);
    expect(await purgeSuspended(env.DB, NOW + 1, owner.id)).toBeNull();
    expect((await adminJson('/api/admin/overview', owner.id, 'GET', undefined, NOW + 2)).body.suspendedPurged).toBeUndefined();

    const cooldown = await env.DB.prepare("SELECT value FROM settings WHERE key = 'telemetry_suspended_purge'").first();
    expect(Number(cooldown.value)).toBe(NOW + PURGE_COOLDOWN_MS);
    expect(expiredHold({ state: 'active', suspended_at: NOW - SUSPENDED_TTL_MS }, NOW)).toBe(false);
    expect(expiredHold({ state: 'suspended', suspended_at: NOW - SUSPENDED_TTL_MS }, NOW)).toBe(true);
    expect(expiredHold({ state: 'suspended', suspended_at: null }, NOW)).toBe(false);
  });

  it('returns stable not-found and method errors from the admin handler', async () => {
    const owner = await claimOwnerAccount('errorowner');
    expect((await adminJson('/api/admin/missing', owner.id)).status).toBe(404);
    expect((await adminJson('/api/admin/overview', owner.id, 'POST', {})).status).toBe(404);
    expect((await adminJson('/api/admin/player', owner.id, 'DELETE')).status).toBe(405);
    const noSession = await adminJson('/api/admin/overview', owner.id, 'GET', undefined, NOW, {});
    expect(noSession.status).toBe(403);
    expect(noSession.body).toEqual({ error: 'admin_required' });
  });
});
