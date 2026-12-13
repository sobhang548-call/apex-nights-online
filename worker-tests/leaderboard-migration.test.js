import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { RACE_IDS } from '../functions/races.mjs';

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

async function resetSchema() {
  const tables = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  const names = new Set(tables.results.map((row) => row.name));
  const order = [
    'leaderboard_snapshot_races', 'leaderboard_snapshot_entries', 'player_play_days',
    'leaderboard_state', 'leaderboard_attempts', 'leaderboard_entries', 'sessions',
    'devices', 'hits', 'player_saves', 'races', 'settings', 'claims', 'auth_limiter',
    'players', 'd1_migrations',
  ];
  await env.DB.batch(order.filter((name) => names.has(name))
    .map((name) => env.DB.prepare(`DROP TABLE "${name}"`)));
}

async function seedPlayer(id, username, playMs, state = 'active') {
  await env.DB.prepare(`INSERT INTO players
    (id, username, password_salt, password_hash, password_iterations, created_at, last_seen_at,
      state, play_ms, suspended_at)
    VALUES (?, ?, 'seed', 'seed', 1, ?, ?, ?, ?, ?)`)
    .bind(id, username, NOW, NOW, state, playMs, state === 'suspended' ? NOW : null).run();
}

it('seeds frozen standings and complete official history when upgrading a populated database', async () => {
  await resetSchema();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.slice(0, 2));

  const players = Array.from({ length: 22 }, (_, index) => ({
    id: `bulk-${String(index + 1).padStart(2, '0')}`,
    username: `bulk${String(index + 1).padStart(2, '0')}`,
    playMs: 22000 - index * 1000,
  }));
  await env.DB.batch(players.map((player) => env.DB.prepare(`INSERT INTO players
    (id, username, password_salt, password_hash, password_iterations, created_at, last_seen_at,
      state, play_ms)
    VALUES (?, ?, 'seed', 'seed', 1, ?, ?, 'active', ?)`)
    .bind(player.id, player.username, NOW, NOW, player.playMs)));
  await seedPlayer('suspended', 'suspended', 999999, 'suspended');
  await seedPlayer('racealpha', 'racealpha', 1000);
  await seedPlayer('racebeta', 'racebeta', 900);
  await seedPlayer('racegamma', 'racegamma', 800);
  await seedPlayer('shortcareer', 'shortcareer', 700);
  await seedPlayer('unknowncareer', 'unknowncareer', 600);

  const races = [];
  for (let index = 0; index < 25; index += 1) {
    races.push(env.DB.prepare(`INSERT INTO races
      (id, player_id, race_id, run_ms, finish_pos, recorded_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(`alpha-${index}`, 'racealpha', RACE_IDS[index % RACE_IDS.length],
        20000 + index * 1000, index % 4 + 1, NOW - index * 1000));
  }
  races.push(env.DB.prepare(`INSERT INTO races
    (id, player_id, race_id, run_ms, finish_pos, recorded_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind('alpha-unknown', 'racealpha', 'not-official', 1000, 1, NOW));
  for (const [prefix, playerId, runMs, count] of [
    ['beta', 'racebeta', 40000, 3],
    ['gamma', 'racegamma', 40000, 3],
    ['short', 'shortcareer', 10000, 2],
    ['unknown', 'unknowncareer', 10000, 3],
  ]) {
    for (let index = 0; index < count; index += 1) {
      const raceId = prefix === 'unknown' ? 'not-official' : RACE_IDS[index];
      races.push(env.DB.prepare(`INSERT INTO races
        (id, player_id, race_id, run_ms, finish_pos, recorded_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(`${prefix}-${index}`, playerId, raceId, runMs, 1, NOW - index * 1000));
    }
  }
  await env.DB.batch(races);

  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

  const state = await env.DB.prepare('SELECT published_at, refresh_at, publication_id FROM leaderboard_state WHERE id = 1').first();
  expect(Number.isSafeInteger(state.published_at)).toBe(true);
  expect(state.refresh_at).toBeNull();
  expect(state.publication_id).toBe('migration-0003');

  const play = await env.DB.prepare(`SELECT rank, username, play_ms
    FROM leaderboard_snapshot_entries WHERE board = 'play_time' ORDER BY rank`).all();
  expect(play.results).toHaveLength(20);
  expect(play.results[0]).toEqual({ rank: 1, username: 'bulk01', play_ms: 22000 });
  expect(play.results[19]).toEqual({ rank: 20, username: 'bulk20', play_ms: 3000 });
  expect(play.results.some((row) => row.username === 'suspended' || row.username === 'bulk21')).toBe(false);

  const average = await env.DB.prepare(`SELECT rank, username, total_ms, race_count
    FROM leaderboard_snapshot_entries WHERE board = 'race_average' ORDER BY rank`).all();
  expect(average.results).toEqual([
    { rank: 1, username: 'racealpha', total_ms: 800000, race_count: 25 },
    { rank: 2, username: 'racebeta', total_ms: 120000, race_count: 3 },
    { rank: 3, username: 'racegamma', total_ms: 120000, race_count: 3 },
  ]);

  const history = await env.DB.prepare(`SELECT player_id, COUNT(*) AS count
    FROM leaderboard_snapshot_races GROUP BY player_id ORDER BY player_id`).all();
  expect(history.results).toEqual([
    { player_id: 'racealpha', count: 25 },
    { player_id: 'racebeta', count: 3 },
    { player_id: 'racegamma', count: 3 },
  ]);
  expect((await env.DB.prepare('SELECT COUNT(*) AS count FROM player_play_days').first()).count).toBe(0);

  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  expect(await env.DB.prepare('SELECT published_at, refresh_at, publication_id FROM leaderboard_state WHERE id = 1').first())
    .toEqual(state);
  expect((await env.DB.prepare('SELECT COUNT(*) AS count FROM leaderboard_snapshot_entries').first()).count).toBe(23);
  expect((await env.DB.prepare('SELECT COUNT(*) AS count FROM leaderboard_snapshot_races').first()).count).toBe(31);
});
