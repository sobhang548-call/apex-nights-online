import { AppError } from '../functions/http.mjs';
import { RACE_IDS } from '../functions/races.mjs';
import {
  validateLeaderboardBoard, validateLeaderboardLimit, validateLeaderboardOffset,
  validateLeaderboardUsername,
} from '../functions/leaderboard.mjs';
import { all, first, iso } from './db.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SCHEDULE_MS = 366 * DAY_MS;
const RACE_PLACEHOLDERS = RACE_IDS.map(() => '?').join(', ');
const stateColumns = 'id, published_at, refresh_at, publication_id';

const publicState = (row) => ({
  publishedAt: iso(row.published_at),
  nextRefreshAt: row.refresh_at === null ? null : iso(row.refresh_at),
});

async function readState(db) {
  return first(db, `SELECT ${stateColumns} FROM leaderboard_state WHERE id = 1`);
}

function publicationStatements(db, publicationId, now, expectedRefreshAt) {
  const stateUpdate = expectedRefreshAt === undefined
    ? db.prepare(`INSERT INTO leaderboard_state (id, published_at, refresh_at, publication_id)
        VALUES (1, ?, NULL, ?)
        ON CONFLICT (id) DO UPDATE SET published_at = excluded.published_at,
          refresh_at = NULL, publication_id = excluded.publication_id`)
      .bind(now, publicationId)
    : db.prepare(`UPDATE leaderboard_state SET published_at = ?, refresh_at = NULL,
        publication_id = ? WHERE id = 1 AND refresh_at IS ?`)
      .bind(now, publicationId, expectedRefreshAt);
  const guard = (sql) => db.prepare(sql).bind(publicationId);
  return [
    stateUpdate,
    guard(`DELETE FROM leaderboard_snapshot_races
      WHERE EXISTS (SELECT 1 FROM leaderboard_state WHERE id = 1 AND publication_id = ?)`),
    guard(`DELETE FROM leaderboard_snapshot_entries
      WHERE EXISTS (SELECT 1 FROM leaderboard_state WHERE id = 1 AND publication_id = ?)`),
    guard(`WITH ranked AS (
        SELECT p.id, p.username, COALESCE(p.play_ms, 0) AS play_ms,
          ROW_NUMBER() OVER (
            ORDER BY COALESCE(p.play_ms, 0) DESC, p.username COLLATE NOCASE ASC, p.id ASC
          ) AS rank
        FROM players p
        WHERE COALESCE(p.state, 'active') = 'active' AND COALESCE(p.play_ms, 0) > 0
      ) INSERT INTO leaderboard_snapshot_entries
        (board, rank, player_id, username, play_ms, total_ms, race_count)
      SELECT 'play_time', ranked.rank, ranked.id, ranked.username, ranked.play_ms, 0, 0
      FROM ranked
      WHERE ranked.rank <= 20
        AND EXISTS (SELECT 1 FROM leaderboard_state WHERE id = 1 AND publication_id = ?)`),
    guard(`WITH eligible AS (
        SELECT player_id, COUNT(*) AS race_count, SUM(run_ms) AS total_ms
        FROM races WHERE race_id IN (${RACE_PLACEHOLDERS})
        GROUP BY player_id HAVING COUNT(*) >= 3
      ), ranked AS (
        SELECT p.id, p.username, e.total_ms, e.race_count,
          ROW_NUMBER() OVER (
            ORDER BY e.total_ms * 1.0 / e.race_count ASC,
              e.race_count DESC, p.username COLLATE NOCASE ASC, p.id ASC
          ) AS rank
        FROM eligible e JOIN players p ON p.id = e.player_id
        WHERE COALESCE(p.state, 'active') = 'active'
      ) INSERT INTO leaderboard_snapshot_entries
        (board, rank, player_id, username, play_ms, total_ms, race_count)
      SELECT 'race_average', ranked.rank, ranked.id, ranked.username, 0, ranked.total_ms, ranked.race_count
      FROM ranked
      WHERE ranked.rank <= 20
        AND EXISTS (SELECT 1 FROM leaderboard_state WHERE id = 1 AND publication_id = ?)`)
      .bind(...RACE_IDS, publicationId),
    guard(`INSERT INTO leaderboard_snapshot_races (id, player_id, race_id, run_ms, finish_pos, recorded_at)
      SELECT r.id, r.player_id, r.race_id, r.run_ms, r.finish_pos, r.recorded_at
      FROM races r
      JOIN leaderboard_snapshot_entries e
        ON e.player_id = r.player_id AND e.board = 'race_average'
      WHERE r.race_id IN (${RACE_PLACEHOLDERS})
        AND EXISTS (SELECT 1 FROM leaderboard_state WHERE id = 1 AND publication_id = ?)`)
      .bind(...RACE_IDS, publicationId),
  ];
}

export async function publishLeaderboards(db, now, expectedRefreshAt) {
  const publicationId = crypto.randomUUID();
  let results;
  try {
    results = await db.batch(publicationStatements(db, publicationId, now, expectedRefreshAt));
  } catch (error) {
    console.error(`[portal] leaderboard publication failed: ${String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 160)}`);
    throw new AppError('database_unavailable', 503);
  }
  if (results.length !== 6 || results.some((result) => !result.success)) {
    throw new AppError('database_unavailable', 503);
  }
  if (expectedRefreshAt !== undefined && results[0].meta.changes !== 1) return false;
  if (expectedRefreshAt === undefined && results[0].meta.changes !== 1) {
    throw new AppError('database_unavailable', 503);
  }
  return true;
}

export async function ensureLeaderboardsPublished(db, now) {
  let state = await readState(db);
  if (!state) {
    await publishLeaderboards(db, now);
    state = await readState(db);
  } else if (state.refresh_at !== null && state.refresh_at <= now) {
    await publishLeaderboards(db, now, state.refresh_at);
    state = await readState(db);
  }
  if (!state) throw new AppError('database_unavailable', 503);
  return state;
}

export async function leaderboardMetadata(db) {
  const state = await readState(db);
  if (!state) throw new AppError('database_unavailable', 503);
  return publicState(state);
}

export async function listLeaderboard(db, rawBoard, rawLimit, now) {
  const board = validateLeaderboardBoard(rawBoard);
  const limit = validateLeaderboardLimit(rawLimit);
  await ensureLeaderboardsPublished(db, now);
  if (board === 'best_times') {
    const rows = await all(db, `WITH ranked AS (
        SELECT r.race_id, r.run_ms, p.username,
          ROW_NUMBER() OVER (PARTITION BY r.race_id ORDER BY r.run_ms ASC,
            r.recorded_at ASC, p.username COLLATE NOCASE ASC, p.id ASC) AS race_rank
        FROM races r JOIN players p ON p.id = r.player_id
        WHERE r.race_id IN (${RACE_PLACEHOLDERS}) AND COALESCE(p.state, 'active') = 'active'
      ) SELECT race_id, run_ms, username FROM ranked
      WHERE race_rank = 1 ORDER BY race_id ASC LIMIT ?`, ...RACE_IDS, limit);
    const state = await readState(db);
    if (!state) throw new AppError('database_unavailable', 503);
    return { board, ...publicState(state), entries: rows.map((row, index) => ({
      rank: index + 1, raceId: row.race_id, username: row.username, bestMs: row.run_ms,
    })) };
  }
  if (board === 'parkour') {
    const rows = await all(db, `SELECT p.username,
        CAST(json_extract(s.payload, '$.parkourBest') AS INTEGER) AS stunt_ms,
        CAST(json_extract(s.payload, '$.jumpBest') AS INTEGER) AS jump_ms
      FROM player_saves s JOIN players p ON p.id = s.player_id
      WHERE COALESCE(p.state, 'active') = 'active'
        AND (CAST(json_extract(s.payload, '$.parkourBest') AS INTEGER) > 0
          OR CAST(json_extract(s.payload, '$.jumpBest') AS INTEGER) > 0)
      ORDER BY COALESCE(NULLIF(CAST(json_extract(s.payload, '$.parkourBest') AS INTEGER), 0), 2147483647),
        p.username COLLATE NOCASE ASC LIMIT ?`, limit);
    const state = await readState(db);
    if (!state) throw new AppError('database_unavailable', 503);
    const entries = [];
    for (const row of rows) {
      if (row.stunt_ms > 0) entries.push({ rank: entries.length + 1, course: 'stunt', username: row.username, bestMs: row.stunt_ms * 1000 });
      if (row.jump_ms > 0 && entries.length < limit) entries.push({ rank: entries.length + 1, course: 'jump', username: row.username, bestMs: row.jump_ms * 1000 });
      if (entries.length >= limit) break;
    }
    return { board, ...publicState(state), entries };
  }
  const [stateResult, entries] = await db.batch([
    db.prepare(`SELECT ${stateColumns} FROM leaderboard_state WHERE id = 1`),
    db.prepare(`WITH visible AS (
      SELECT e.username, e.play_ms, e.total_ms, e.race_count,
        ROW_NUMBER() OVER (ORDER BY e.rank ASC) AS rank
      FROM leaderboard_snapshot_entries e
      JOIN players p ON p.id = e.player_id
      WHERE e.board = ? AND COALESCE(p.state, 'active') = 'active'
    ) SELECT rank, username, play_ms, total_ms, race_count
    FROM visible ORDER BY rank ASC LIMIT ?`).bind(board, limit),
  ]);
  const state = stateResult.results?.[0];
  if (!state) throw new AppError('database_unavailable', 503);
  return {
    board,
    ...publicState(state),
    entries: entries.results.map((entry) => board === 'play_time'
      ? { rank: entry.rank, username: entry.username, playMs: entry.play_ms }
      : {
        rank: entry.rank,
        username: entry.username,
        averageMs: Math.round(entry.total_ms / entry.race_count),
        raceCount: entry.race_count,
      }),
  };
}

export async function listLeaderboardRaces(db, rawUsername, rawOffset, rawLimit, now) {
  const username = validateLeaderboardUsername(rawUsername);
  const offset = validateLeaderboardOffset(rawOffset);
  const limit = validateLeaderboardLimit(rawLimit);
  await ensureLeaderboardsPublished(db, now);
  const entrySql = `FROM leaderboard_snapshot_entries e
    JOIN players p ON p.id = e.player_id
    WHERE e.board = 'race_average' AND e.username = ?
      AND COALESCE(p.state, 'active') = 'active'`;
  const historySql = `FROM leaderboard_snapshot_races r
    JOIN leaderboard_snapshot_entries e ON e.player_id = r.player_id AND e.board = 'race_average'
    JOIN players p ON p.id = e.player_id
    WHERE e.username = ? AND COALESCE(p.state, 'active') = 'active'`;
  const [stateResult, entryResult, countResult, races] = await db.batch([
    db.prepare(`SELECT ${stateColumns} FROM leaderboard_state WHERE id = 1`),
    db.prepare(`SELECT e.player_id, e.total_ms, e.race_count ${entrySql}`).bind(username),
    db.prepare(`SELECT COUNT(*) AS count ${historySql}`).bind(username),
    db.prepare(`SELECT r.race_id, r.run_ms, r.finish_pos, r.recorded_at ${historySql}
      ORDER BY r.recorded_at DESC, r.id ASC LIMIT ? OFFSET ?`).bind(username, limit, offset),
  ]);
  const state = stateResult.results?.[0];
  const entry = entryResult.results?.[0];
  const count = countResult.results?.[0];
  if (!state) throw new AppError('database_unavailable', 503);
  if (!entry) throw new AppError('not_found', 404);
  if (!count || !Number.isSafeInteger(count.count) || count.count < 0) {
    throw new AppError('database_unavailable', 503);
  }
  return {
    username,
    averageMs: Math.round(entry.total_ms / entry.race_count),
    raceCount: entry.race_count,
    total: count.count,
    offset,
    limit,
    publishedAt: iso(state.published_at),
    races: races.results.map((race) => ({
      raceId: race.race_id,
      runMs: race.run_ms,
      finishPos: race.finish_pos,
      recordedAt: iso(race.recorded_at),
    })),
  };
}

export async function scheduleLeaderboards(db, body, now) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some((key) => key !== 'refreshAt')) {
    throw new AppError('invalid_input', 400);
  }
  let refreshAt = null;
  if (body.refreshAt !== null) {
    if (typeof body.refreshAt !== 'string') throw new AppError('invalid_input', 400);
    refreshAt = Date.parse(body.refreshAt);
    if (!Number.isFinite(refreshAt) || refreshAt <= now || refreshAt > now + MAX_SCHEDULE_MS) {
      throw new AppError('invalid_input', 400);
    }
  }
  const updated = await first(db, `UPDATE leaderboard_state SET refresh_at = ? WHERE id = 1
    RETURNING ${stateColumns}`, refreshAt);
  if (!updated) throw new AppError('database_unavailable', 503);
  return publicState(updated);
}

async function periodPlayTime(db, since, today) {
  if (since === null) {
    const rows = await all(db, `SELECT username, COALESCE(play_ms, 0) AS play_ms FROM players
      WHERE COALESCE(state, 'active') = 'active' AND COALESCE(play_ms, 0) > 0
      ORDER BY play_ms DESC, username COLLATE NOCASE ASC, id ASC LIMIT 3`);
    return rows.map((row, index) => ({ rank: index + 1, username: row.username, playMs: row.play_ms }));
  }
  const rows = await all(db, `SELECT p.username, SUM(d.play_ms) AS play_ms
    FROM player_play_days d JOIN players p ON p.id = d.player_id
    WHERE d.day >= ? AND d.day <= ? AND COALESCE(p.state, 'active') = 'active'
    GROUP BY p.id, p.username HAVING SUM(d.play_ms) > 0
    ORDER BY play_ms DESC, p.username COLLATE NOCASE ASC, p.id ASC LIMIT 3`, since, today);
  return rows.map((row, index) => ({ rank: index + 1, username: row.username, playMs: row.play_ms }));
}

async function periodRaceAverage(db, since, tomorrow) {
  const boundary = since === null ? '' : 'AND r.recorded_at >= ?';
  const upper = since === null ? '' : 'AND r.recorded_at < ?';
  const bindings = [...RACE_IDS];
  if (since !== null) bindings.push(since, tomorrow);
  const rows = await all(db, `WITH eligible AS (
      SELECT r.player_id, COUNT(*) AS race_count, SUM(r.run_ms) AS total_ms
      FROM races r WHERE r.race_id IN (${RACE_PLACEHOLDERS}) ${boundary} ${upper}
      GROUP BY r.player_id HAVING COUNT(*) >= 3
    ) SELECT p.username, e.total_ms, e.race_count
    FROM eligible e JOIN players p ON p.id = e.player_id
    WHERE COALESCE(p.state, 'active') = 'active'
    ORDER BY e.total_ms * 1.0 / e.race_count ASC,
      e.race_count DESC, p.username COLLATE NOCASE ASC, p.id ASC LIMIT 3`, ...bindings);
  return rows.map((row, index) => ({
    rank: index + 1,
    username: row.username,
    averageMs: Math.round(row.total_ms / row.race_count),
    raceCount: row.race_count,
  }));
}

export async function leaderboardPeriods(db, now) {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const tomorrow = today + DAY_MS;
  const periods = [
    { key: 'today', label: 'Today', since: today },
    { key: '7d', label: 'Last 7 days', since: today - 6 * DAY_MS },
    { key: '30d', label: 'Last 30 days', since: today - 29 * DAY_MS },
    { key: 'all', label: 'All-time', since: null },
  ];
  return Promise.all(periods.map(async (period) => ({
    key: period.key,
    label: period.label,
    playTime: await periodPlayTime(db, period.since, today),
    raceAverage: await periodRaceAverage(db, period.since, tomorrow),
  })));
}

export async function leaderboardDashboard(db, now) {
  const [metadata, periods] = await Promise.all([leaderboardMetadata(db), leaderboardPeriods(db, now)]);
  return { ...metadata, periods };
}
