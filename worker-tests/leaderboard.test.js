import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RACE_IDS } from '../functions/races.mjs';
import { sha256Hex } from '../functions/passwords.mjs';
import { SESSION_COOKIE, createSession } from '../worker/sessions.mjs';
import { applyPlayerEvent, deleteAccount } from '../worker/track.mjs';
import { LIMITS } from '../worker/limiter.mjs';
import { listLeaderboard, listLeaderboardRaces, publishLeaderboards } from '../worker/leaderboard.mjs';

const ORIGIN = 'https://apex-nights.test';
const NOW = Date.now();
const DAY_MS = 24 * 60 * 60 * 1000;
let clock = NOW;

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

async function player(username, { playMs = 0, state = 'active' } = {}) {
  const id = crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO players
    (id, username, password_salt, password_hash, password_iterations, created_at, last_seen_at,
      state, play_ms, suspended_at)
    VALUES (?, ?, 'unused', 'unused', 1, ?, ?, ?, ?, ?)`)
    .bind(id, username, clock, clock, state, playMs, state === 'suspended' ? clock : null).run();
  const session = await createSession(env.DB, id, clock);
  return { id, username, playMs, cookie: `${SESSION_COOKIE}=${session.token}` };
}

async function owner() {
  const account = await player('owner', { playMs: 1234 });
  await env.DB.prepare("INSERT INTO claims (key, player_id, created_at) VALUES ('owner', ?, ?)")
    .bind(account.id, clock).run();
  return account;
}

async function race(driver, raceId, runMs, recordedAt = clock) {
  await env.DB.prepare(`INSERT INTO races (id, player_id, race_id, run_ms, finish_pos, recorded_at)
    VALUES (?, ?, ?, ?, 1, ?)`)
    .bind(crypto.randomUUID(), driver.id, raceId, runMs, recordedAt).run();
}

async function schedule(refreshAt) {
  clock = refreshAt - 1000;
  const response = await call('/api/admin/leaderboard', 'POST', { refreshAt: new Date(refreshAt).toISOString() }, ownerCookie);
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
  clock = refreshAt;
}

function publishingReadDb(db, publish) {
  let publication = null;
  const publishOnce = () => {
    if (!publication) publication = Promise.resolve().then(publish);
    return publication;
  };
  return {
    prepare(sql) {
      const prepared = db.prepare(sql);
      let bound = prepared;
      const statement = {
        sql,
        get raw() { return bound; },
        bind(...values) { bound = prepared.bind(...values); return statement; },
        async first(...args) {
          if (sql.includes('leaderboard_snapshot_')) await publishOnce();
          return bound.first(...args);
        },
        async all(...args) {
          if (sql.includes('leaderboard_snapshot_')) await publishOnce();
          return bound.all(...args);
        },
        run(...args) { return bound.run(...args); },
      };
      return statement;
    },
    async batch(statements) {
      if (statements.some((statement) => statement.sql.includes('leaderboard_snapshot_'))) await publishOnce();
      return db.batch(statements.map((statement) => statement.raw));
    },
  };
}

async function board(name = 'play_time', limit = 20, headers) {
  const response = await call(`/api/leaderboard?board=${name}&limit=${limit}`, 'GET', undefined, undefined, headers);
  expect(response.status).toBe(200);
  return { response, body: await response.json() };
}

let ownerCookie;

beforeEach(async () => {
  clock = NOW;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM leaderboard_snapshot_races'),
    env.DB.prepare('DELETE FROM leaderboard_snapshot_entries'),
    env.DB.prepare('DELETE FROM player_play_days'),
    env.DB.prepare('DELETE FROM leaderboard_state'),
    env.DB.prepare("INSERT INTO leaderboard_state (id, published_at, refresh_at, publication_id) VALUES (1, ?, NULL, 'test')")
      .bind(NOW - DAY_MS),
    env.DB.prepare('DELETE FROM leaderboard_entries'),
    env.DB.prepare('DELETE FROM leaderboard_attempts'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM races'),
    env.DB.prepare('DELETE FROM hits'),
    env.DB.prepare('DELETE FROM devices'),
    env.DB.prepare('DELETE FROM claims'),
    env.DB.prepare('DELETE FROM players'),
    env.DB.prepare('DELETE FROM settings'),
    env.DB.prepare('DELETE FROM auth_limiter'),
  ]);
  ownerCookie = (await owner()).cookie;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('APEX NIGHTS frozen public leaderboards', () => {
  it('starts with an empty durable snapshot and validates board/page inputs', async () => {
    const { body } = await board();
    expect(body).toEqual({
      ok: true,
      board: 'play_time',
      publishedAt: new Date(NOW - DAY_MS).toISOString(),
      nextRefreshAt: null,
      entries: [],
    });
    expect((await call('/api/leaderboard?board=unknown')).status).toBe(400);
    expect((await call('/api/leaderboard?board=play_time&limit=21')).status).toBe(400);
    expect((await call('/api/leaderboard', 'POST', {})).status).toBe(405);
  });

  it('publishes Play Time and Race Average with the approved ordering rules', async () => {
    await player('playlow', { playMs: 1000 });
    await player('playhigh', { playMs: 9000 });
    await player('playheld', { playMs: 99999, state: 'suspended' });
    const first = await player('averagealpha');
    const second = await player('averagebeta');
    const third = await player('averagecharlie');
    const short = await player('shortcareer');
    const unknown = await player('unknowncourse');
    for (const [driver, times] of [
      [first, [30000, 40000, 50000]],
      [second, [35000, 40000, 45000]],
      [third, [40000, 40000, 40000, 40000]],
      [short, [10000, 10000]],
      [unknown, [1000, 1000, 1000]],
    ]) {
      for (const [index, runMs] of times.entries()) {
        await race(driver, driver === unknown ? 'not-official' : RACE_IDS[index % RACE_IDS.length], runMs);
      }
    }

    const refreshAt = NOW + 60_000;
    await schedule(refreshAt);
    const play = await board('play_time');
    expect(play.body.entries.map(({ rank, username, playMs }) => ({ rank, username, playMs }))).toEqual([
      { rank: 1, username: 'playhigh', playMs: 9000 },
      { rank: 2, username: 'owner', playMs: 1234 },
      { rank: 3, username: 'playlow', playMs: 1000 },
    ]);
    const average = await board('race_average');
    expect(average.body.entries.map(({ rank, username, averageMs, raceCount }) => ({ rank, username, averageMs, raceCount }))).toEqual([
      { rank: 1, username: 'averagecharlie', averageMs: 40000, raceCount: 4 },
      { rank: 2, username: 'averagealpha', averageMs: 40000, raceCount: 3 },
      { rank: 3, username: 'averagebeta', averageMs: 40000, raceCount: 3 },
    ]);
    expect(average.body.entries[0]).not.toHaveProperty('playerId');
    expect(average.body.entries[0]).not.toHaveProperty('real_name');
  });

  it('keeps standings and expanded race history frozen until the one-time refresh', async () => {
    const driver = await player('frozendriver', { playMs: 5000 });
    for (let index = 0; index < 3; index += 1) await race(driver, RACE_IDS[index], 60000);
    const firstRefresh = NOW + 60_000;
    await schedule(firstRefresh);
    const first = await board();
    const firstHistory = await call('/api/leaderboard/races?username=frozendriver&limit=20');
    expect((await firstHistory.json()).races).toHaveLength(3);

    clock = firstRefresh + 1000;
    await env.DB.prepare('UPDATE players SET play_ms = 999999 WHERE id = ?').bind(driver.id).run();
    await race(driver, RACE_IDS[3], 20000);
    const frozen = await board();
    expect(frozen.body.publishedAt).toBe(first.body.publishedAt);
    expect(frozen.body.entries.find((entry) => entry.username === driver.username).playMs).toBe(5000);
    const frozenHistory = await call('/api/leaderboard/races?username=frozendriver&limit=20');
    expect((await frozenHistory.json()).races).toHaveLength(3);

    const secondRefresh = clock + 60_000;
    await schedule(secondRefresh);
    const refreshed = await board();
    expect(refreshed.body.publishedAt).toBe(new Date(secondRefresh).toISOString());
    expect(refreshed.body.entries.find((entry) => entry.username === driver.username).playMs).toBe(999999);
    const refreshedHistory = await call('/api/leaderboard/races?username=frozendriver&limit=20');
    expect((await refreshedHistory.json()).races).toHaveLength(4);
  });

  it('returns standings and metadata from the same publication generation', async () => {
    const driver = await player('generationdriver', { playMs: 1000 });
    await publishLeaderboards(env.DB, NOW - DAY_MS);
    await env.DB.prepare('UPDATE players SET play_ms = 9000 WHERE id = ?').bind(driver.id).run();

    const readDb = publishingReadDb(env.DB, () => publishLeaderboards(env.DB, NOW));
    const result = await listLeaderboard(readDb, 'play_time', 20, NOW);

    expect(result.publishedAt).toBe(new Date(NOW).toISOString());
    expect(result.entries[0]).toEqual({ rank: 1, username: driver.username, playMs: 9000 });
  });

  it('returns race history, counts, and metadata from the same publication generation', async () => {
    const driver = await player('historygeneration');
    for (let index = 0; index < 3; index += 1) await race(driver, RACE_IDS[index], 60000);
    await publishLeaderboards(env.DB, NOW - DAY_MS);
    await race(driver, RACE_IDS[3], 30000);

    const readDb = publishingReadDb(env.DB, () => publishLeaderboards(env.DB, NOW));
    const result = await listLeaderboardRaces(readDb, driver.username, 0, 20, NOW);

    expect(result.publishedAt).toBe(new Date(NOW).toISOString());
    expect(result).toMatchObject({ username: driver.username, raceCount: 4, total: 4, offset: 0, limit: 20 });
    expect(result.races).toHaveLength(4);
  });

  it('publishes a due schedule only once under concurrent public reads', async () => {
    const refreshAt = NOW + 60_000;
    await schedule(refreshAt);
    const responses = await Promise.all(Array.from({ length: 6 }, () =>
      call('/api/leaderboard?board=play_time')));
    expect(responses.every((response) => response.status === 200)).toBe(true);
    const bodies = await Promise.all(responses.map((response) => response.json()));
    expect(new Set(bodies.map((body) => body.publishedAt)).size).toBe(1);
    expect(bodies[0].publishedAt).toBe(new Date(refreshAt).toISOString());
    expect(bodies.every((body) => body.nextRefreshAt === null)).toBe(true);
    const state = await env.DB.prepare('SELECT published_at, refresh_at FROM leaderboard_state WHERE id = 1').first();
    expect(state).toEqual({ published_at: refreshAt, refresh_at: null });
  });

  it('pages every official career race in bounded history and hides private fields', async () => {
    const driver = await player('historydriver');
    for (let index = 0; index < 25; index += 1) {
      await race(driver, RACE_IDS[index % RACE_IDS.length], 30000 + index, NOW - index * 1000);
    }
    await race(driver, 'unknown', 1000);
    await schedule(NOW + 60_000);
    const first = await call('/api/leaderboard/races?username=historydriver&offset=0&limit=20');
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody).toMatchObject({ username: 'historydriver', raceCount: 25, total: 25, offset: 0, limit: 20 });
    expect(firstBody.races).toHaveLength(20);
    expect(firstBody.races.every((entry) => RACE_IDS.includes(entry.raceId))).toBe(true);
    expect(firstBody.races[0]).not.toHaveProperty('playerId');
    const second = await call('/api/leaderboard/races?username=historydriver&offset=20&limit=20');
    const secondBody = await second.json();
    expect(secondBody.races).toHaveLength(5);
    expect(new Set([...firstBody.races, ...secondBody.races].map((entry) => entry.runMs)).size).toBe(25);
    expect((await call('/api/leaderboard/races?username=historydriver&limit=21')).status).toBe(400);
    expect((await call('/api/leaderboard/races?username=missingdriver')).status).toBe(404);
  });

  it('hides suspended accounts immediately and removes deleted accounts from snapshots', async () => {
    const driver = await player('moderateddriver', { playMs: 8000 });
    for (let index = 0; index < 3; index += 1) await race(driver, RACE_IDS[index], 40000);
    await schedule(NOW + 60_000);
    expect((await board()).body.entries.some((entry) => entry.username === driver.username)).toBe(true);

    await env.DB.prepare("UPDATE players SET state = 'suspended' WHERE id = ?").bind(driver.id).run();
    expect((await board()).body.entries.some((entry) => entry.username === driver.username)).toBe(false);
    expect((await call('/api/leaderboard/races?username=moderateddriver')).status).toBe(404);

    await env.DB.prepare("UPDATE players SET state = 'active' WHERE id = ?").bind(driver.id).run();
    expect((await board()).body.entries.some((entry) => entry.username === driver.username)).toBe(true);
    expect(await deleteAccount(env.DB, driver.id)).toBe(true);
    expect((await board()).body.entries.some((entry) => entry.username === driver.username)).toBe(false);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM leaderboard_snapshot_races WHERE player_id = ?')
      .bind(driver.id).first()).toEqual({ count: 0 });
  });

  it('keeps public responses uncached and throttles each source IP independently', async () => {
    const ip = '203.0.113.44';
    const { response } = await board('play_time', 20, { 'cf-connecting-ip': ip });
    expect(response.headers.get('cache-control')).toContain('no-store');
    const key = `leaderboard_read:ip:${await sha256Hex(ip)}`;
    await env.DB.prepare(`INSERT INTO auth_limiter (key, window_started_at, attempt_count) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET window_started_at = excluded.window_started_at,
        attempt_count = excluded.attempt_count`)
      .bind(key, clock, LIMITS.leaderboard_read.maxAttempts).run();
    const limited = await call('/api/leaderboard?board=play_time', 'GET', undefined, undefined, { 'cf-connecting-ip': ip });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toMatch(/^[1-9]\d*$/);
    expect((await call('/api/leaderboard?board=play_time', 'GET', undefined, undefined,
      { 'cf-connecting-ip': '203.0.113.45' })).status).toBe(200);
  });
});

describe('APEX NIGHTS leaderboard telemetry and owner controls', () => {
  it('splits an accepted play slice across UTC midnight without double counting', async () => {
    const dayStart = Math.floor(NOW / DAY_MS) * DAY_MS;
    const anchor = dayStart - 15_000;
    const driver = await player('midnightdriver', { playMs: 1000 });
    await env.DB.prepare('UPDATE players SET play_from_at = ? WHERE id = ?').bind(anchor, driver.id).run();
    clock = dayStart + 15_000;
    const result = await applyPlayerEvent(env.DB, driver.id, 'tick', null, null, clock);
    expect(result.player.play_ms).toBe(31_000);
    const rows = await env.DB.prepare('SELECT day, play_ms FROM player_play_days WHERE player_id = ? ORDER BY day')
      .bind(driver.id).all();
    expect(rows.results).toEqual([
      { day: dayStart - DAY_MS, play_ms: 15_000 },
      { day: dayStart, play_ms: 15_000 },
    ]);
  });

  it('requires the owner and validates one bounded future refresh schedule', async () => {
    expect((await call('/api/admin/leaderboard')).status).toBe(401);
    const driver = await player('notowner');
    expect((await call('/api/admin/leaderboard', 'GET', undefined, driver.cookie)).status).toBe(403);
    expect((await call('/api/admin/leaderboard', 'POST', { refreshAt: new Date(NOW - 1).toISOString() }, ownerCookie)).status).toBe(400);
    expect((await call('/api/admin/leaderboard', 'POST', { refreshAt: new Date(NOW + 60_000).toISOString(), extra: true }, ownerCookie)).status).toBe(400);
    expect((await call('/api/admin/leaderboard', 'POST', { refreshAt: new Date(NOW + 400 * DAY_MS).toISOString() }, ownerCookie)).status).toBe(400);

    const refreshAt = NOW + 60_000;
    clock = refreshAt - 1000;
    const saved = await call('/api/admin/leaderboard', 'POST', { refreshAt: new Date(refreshAt).toISOString() }, ownerCookie);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      ok: true,
      publishedAt: new Date(NOW - DAY_MS).toISOString(),
      nextRefreshAt: new Date(refreshAt).toISOString(),
    });
    const cancelled = await call('/api/admin/leaderboard', 'POST', { refreshAt: null }, ownerCookie);
    expect((await cancelled.json()).nextRefreshAt).toBeNull();
  });

  it('returns live top-three period comparisons for both boards using UTC day boundaries', async () => {
    const today = Math.floor(NOW / DAY_MS) * DAY_MS;
    const alpha = await player('periodalpha', { playMs: 500000 });
    const beta = await player('periodbeta', { playMs: 400000 });
    await env.DB.batch([
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)')
        .bind(alpha.id, today, 30_000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)')
        .bind(beta.id, today - 2 * DAY_MS, 90_000),
      env.DB.prepare('INSERT INTO player_play_days (player_id, day, play_ms) VALUES (?, ?, ?)')
        .bind(alpha.id, today - 20 * DAY_MS, 60_000),
    ]);
    for (let index = 0; index < 3; index += 1) await race(alpha, RACE_IDS[index], 30_000, today + 1000);
    for (let index = 0; index < 3; index += 1) await race(beta, RACE_IDS[index], 40_000, today - 2 * DAY_MS + 1000);

    const response = await call('/api/admin/leaderboard', 'GET', undefined, ownerCookie);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.periods.map((period) => period.key)).toEqual(['today', '7d', '30d', 'all']);
    expect(body.periods[0].playTime[0]).toMatchObject({ username: 'periodalpha', playMs: 30_000 });
    expect(body.periods[1].playTime[0]).toMatchObject({ username: 'periodbeta', playMs: 90_000 });
    expect(body.periods[2].playTime[0]).toMatchObject({ username: 'periodalpha', playMs: 90_000 });
    expect(body.periods[3].playTime[0]).toMatchObject({ username: 'periodalpha', playMs: 500000 });
    expect(body.periods[0].raceAverage[0]).toMatchObject({ username: 'periodalpha', averageMs: 30_000, raceCount: 3 });
    expect(body.periods[1].raceAverage[0]).toMatchObject({ username: 'periodalpha', averageMs: 30_000, raceCount: 3 });
    expect(body.periods[1].raceAverage[1]).toMatchObject({ username: 'periodbeta', averageMs: 40_000, raceCount: 3 });
    expect(body.periods[0].raceAverage.some((entry) => entry.username === 'periodbeta')).toBe(false);
  });
});
