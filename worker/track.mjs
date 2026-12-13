// D1 telemetry and dashboard reads. Timestamps are stored as INTEGER milliseconds
// and converted to the ISO strings used by the existing application at this boundary.
import { AppError } from '../functions/http.mjs';
import { all, first, iso, playerState, run } from './db.mjs';

export { playerState } from './db.mjs';

const PLAYER_COLUMNS = 'id,username,real_name,created_at,last_seen_at,visits,races,best_lap_ms,last_device,state,play_ms,play_from_at,suspended_at';
const DEVICE_COLUMNS = 'visitor_key,player_id,first_seen_at,last_seen_at,visits,last_device';
const RACE_COLUMNS = 'id,race_id,run_ms,finish_pos,recorded_at';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_MS = 7 * DAY_MS;
export const SLICE_CAP_MS = 90 * 1000;
export const PAGE_MAX = 200;
export const ONLINE_WINDOW_MS = 150 * 1000;
export const SUSPENDED_TTL_MS = 7 * DAY_MS;
export const PURGE_COOLDOWN_MS = 15 * 60 * 1000;
export const PURGE_SETTINGS_KEY = 'telemetry_suspended_purge';

const COUNTER_MAX = 2147483647;
const BIG_MAX = Number.MAX_SAFE_INTEGER;
const nullableIso = (value) => value === null || value === undefined ? null : iso(value);
const playerRow = (row) => row && ({
  ...row,
  created_at: iso(row.created_at),
  last_seen_at: iso(row.last_seen_at),
  play_from_at: nullableIso(row.play_from_at),
  suspended_at: nullableIso(row.suspended_at),
});
const deviceRow = (row) => row && ({
  ...row,
  first_seen_at: iso(row.first_seen_at),
  last_seen_at: iso(row.last_seen_at),
});
const raceRow = (row) => row && ({ ...row, recorded_at: iso(row.recorded_at) });
const timestampMs = (value) => typeof value === 'number' ? value : Date.parse(value);

async function countRow(db, sql, ...bindings) {
  const row = await first(db, sql, ...bindings);
  if (!row || !Number.isSafeInteger(row.count) || row.count < 0) {
    throw new AppError('database_unavailable', 503);
  }
  return row.count;
}

export async function findPlayer(db, playerId) {
  return playerRow(await first(db, `SELECT ${PLAYER_COLUMNS} FROM players WHERE id = ?`, playerId));
}

export async function loadPlayer(db, playerId) {
  const row = await findPlayer(db, playerId);
  if (row === null) throw new AppError('login_required', 401);
  return row;
}

// One atomic UPDATE avoids the lost updates of a read/modify/write loop. SQLite
// evaluates every counter and play-time expression against the same row version.
export async function applyPlayerEvent(db, playerId, event, lapMs, deviceLabel, now) {
  const assignments = ['last_seen_at = ?'];
  const bindings = [now];

  if (event === 'enter') {
    assignments.push("visits = CASE WHEN typeof(visits) = 'integer' THEN MIN(visits + 1, ?) ELSE 1 END");
    bindings.push(COUNTER_MAX);
    // A reconnect or second tab must not re-anchor an already open slice.
    assignments.push("play_from_at = CASE WHEN typeof(play_from_at) IN ('integer', 'real') THEN play_from_at ELSE ? END");
    bindings.push(now);
  }
  if (event === 'race') {
    assignments.push("races = CASE WHEN typeof(races) = 'integer' THEN MIN(races + 1, ?) ELSE 1 END");
    bindings.push(COUNTER_MAX);
  }
  if (deviceLabel) {
    assignments.push('last_device = ?');
    bindings.push(deviceLabel);
  }
  if (lapMs !== null) {
    assignments.push('best_lap_ms = CASE WHEN best_lap_ms = 0 OR ? < best_lap_ms THEN ? ELSE best_lap_ms END');
    bindings.push(lapMs, lapMs);
  }

  if (event === 'tick' || event === 'leave') {
    const anchored = "typeof(play_from_at) IN ('integer', 'real')";
    const elapsed = `CASE WHEN ${anchored} AND ? - play_from_at > 0 AND ? - play_from_at <= ?
      THEN ? - play_from_at ELSE 0 END`;
    assignments.push(`play_ms = CASE WHEN ${anchored}
      THEN CASE WHEN typeof(play_ms) = 'integer' THEN MIN(play_ms + ${elapsed}, ?) ELSE ${elapsed} END
      ELSE play_ms END`);
    bindings.push(now, now, SLICE_CAP_MS, now, BIG_MAX, now, now, SLICE_CAP_MS, now);
    assignments.push('play_from_at = ?');
    bindings.push(event === 'leave' ? null : now);
  }

  const row = await first(db, `UPDATE players SET ${assignments.join(', ')} WHERE id = ? RETURNING ${PLAYER_COLUMNS}`,
    ...bindings, playerId);
  if (!row) throw new AppError('login_required', 401);
  return { player: playerRow(row), counted: true };
}

// Anonymous and signed arrivals share one device row. The upsert increments the
// counter atomically while preserving an existing identity for an anonymous hit.
export async function recordVisit(db, visitorKey, playerId, deviceLabel, now) {
  const row = await first(db, `INSERT INTO devices
    (visitor_key, player_id, first_seen_at, last_seen_at, visits, last_device)
    VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT (visitor_key) DO UPDATE SET
      player_id = CASE WHEN excluded.player_id <> '' THEN excluded.player_id ELSE devices.player_id END,
      last_seen_at = excluded.last_seen_at,
      visits = CASE WHEN typeof(devices.visits) = 'integer' THEN MIN(devices.visits + 1, ?) ELSE 1 END,
      last_device = CASE WHEN excluded.last_device <> '' THEN excluded.last_device ELSE devices.last_device END
    RETURNING ${DEVICE_COLUMNS}`,
  visitorKey, playerId ?? '', now, now, deviceLabel ?? '', COUNTER_MAX);
  if (!row) throw new AppError('database_unavailable', 503);
  return { device: deviceRow(row), counted: true };
}

export async function ownerPlayerId(db) {
  const row = await first(db, "SELECT player_id FROM claims WHERE key = 'owner'");
  return typeof row?.player_id === 'string' ? row.player_id : null;
}

export async function claimOwner(db, playerId, now) {
  const inserted = await first(db,
    "INSERT INTO claims (key, player_id, created_at) VALUES ('owner', ?, ?) ON CONFLICT (key) DO NOTHING RETURNING player_id",
    playerId, now);
  if (inserted) return true;
  return await ownerPlayerId(db) === playerId;
}

export async function overview(db, now, ownerId = null) {
  const dayAgo = now - DAY_MS;
  const weekAgo = now - WEEK_MS;
  const [registered, last24h, last7d, visitors, ownerDevices, unlinked, unlinkedLast24h] = await Promise.all([
    countRow(db, 'SELECT COUNT(*) AS count FROM players'),
    countRow(db, 'SELECT COUNT(*) AS count FROM players WHERE last_seen_at >= ?', dayAgo),
    countRow(db, 'SELECT COUNT(*) AS count FROM players WHERE last_seen_at >= ?', weekAgo),
    countRow(db, 'SELECT COUNT(*) AS count FROM devices'),
    ownerId ? countRow(db, 'SELECT COUNT(*) AS count FROM devices WHERE player_id = ?', ownerId) : 0,
    countRow(db, "SELECT COUNT(*) AS count FROM devices WHERE player_id = ''"),
    countRow(db, "SELECT COUNT(*) AS count FROM devices WHERE player_id = '' AND last_seen_at >= ?", dayAgo),
  ]);
  return {
    playersTotal: Math.max(0, registered - (ownerId ? 1 : 0)),
    playersLast24h: last24h,
    playersLast7d: last7d,
    visitorsTotal: Math.max(0, visitors - ownerDevices),
    visitorsUnlinked: unlinked,
    visitorsUnlinkedLast24h: unlinkedLast24h,
  };
}

// Keep the original bounded-read semantics: read at most PAGE_MAX rows, filter the
// owner/expired holds, rank active drivers first, then slice the requested page.
export async function listPlayers(db, sort, limit, offset, ownerId, now) {
  const column = sort === 'newest' ? 'created_at' : 'last_seen_at';
  const capped = Math.min(Math.max(limit, 1), PAGE_MAX);
  const [page, total] = await Promise.all([
    all(db, `SELECT ${PLAYER_COLUMNS} FROM players ORDER BY ${column} DESC, id ASC LIMIT ?`, PAGE_MAX),
    countRow(db, 'SELECT COUNT(*) AS count FROM players'),
  ]);
  const found = page.filter((row) => row.id !== ownerId);
  const retired = found.filter((row) => expiredHold(row, now)).length;
  const drivers = found.filter((row) => !expiredHold(row, now));
  drivers.sort((a, b) => Number(playerState(a) === 'suspended') - Number(playerState(b) === 'suspended'));
  return {
    items: drivers.slice(offset, offset + capped).map(playerRow),
    total: Math.max(0, total - (ownerId ? 1 : 0) - retired),
    limit: capped,
    offset,
  };
}

export async function listVisitors(db, limit, offset, ownerId = null) {
  const capped = Math.min(Math.max(limit, 1), PAGE_MAX);
  const [page, total, mine] = await Promise.all([
    all(db, `SELECT ${DEVICE_COLUMNS} FROM devices ORDER BY last_seen_at DESC, visitor_key ASC LIMIT ?`, PAGE_MAX),
    countRow(db, 'SELECT COUNT(*) AS count FROM devices'),
    ownerId ? countRow(db, 'SELECT COUNT(*) AS count FROM devices WHERE player_id = ?', ownerId) : 0,
  ]);
  const items = page.filter((row) => row.player_id !== ownerId);
  return {
    items: items.slice(offset, offset + capped).map(deviceRow),
    total: Math.max(0, total - mine),
    limit: capped,
    offset,
  };
}

export async function listOnline(db, now) {
  const rows = await all(db, `SELECT ${PLAYER_COLUMNS} FROM players
    WHERE last_seen_at >= ? ORDER BY last_seen_at DESC, id ASC LIMIT ?`, now - ONLINE_WINDOW_MS, PAGE_MAX);
  return rows.map(playerRow);
}

export async function setPlayerState(db, playerId, state, now) {
  const result = await run(db,
    'UPDATE players SET state = ?, suspended_at = ? WHERE id = ?',
    state, state === 'suspended' ? now : null, playerId);
  return result.meta.changes === 1;
}

export async function browserAccounts(db, digest) {
  const [device, arrivals] = await Promise.all([
    first(db, 'SELECT player_id FROM devices WHERE visitor_key = ?', digest),
    all(db, 'SELECT player_id FROM hits WHERE visitor_key = ? ORDER BY recorded_at DESC LIMIT ?', digest, PAGE_MAX),
  ]);
  const ids = new Set();
  for (const row of [device, ...arrivals]) {
    if (typeof row?.player_id === 'string' && row.player_id) ids.add(row.player_id);
  }
  const found = [];
  for (const id of [...ids].slice(0, 8)) {
    const row = await findPlayer(db, id);
    if (row !== null) found.push(row);
  }
  found.sort((a, b) => Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at));
  return found;
}

export async function linkBrowser(db, digest, playerId) {
  const found = await first(db, 'SELECT player_id FROM devices WHERE visitor_key = ?', digest);
  if (!found) return false;
  const result = await run(db,
    'UPDATE devices SET player_id = ? WHERE visitor_key = ? AND player_id = ?',
    playerId, digest, found.player_id);
  return result.meta.changes === 1;
}

// D1 batch is transactional: either the account and every related row are removed,
// or the operation fails without leaving a partially cleaned account behind.
export async function deleteAccount(db, playerId) {
  let results;
  try {
    results = await db.batch([
      db.prepare('DELETE FROM player_saves WHERE player_id = ?').bind(playerId),
      db.prepare('DELETE FROM sessions WHERE player_id = ?').bind(playerId),
      db.prepare('DELETE FROM races WHERE player_id = ?').bind(playerId),
      db.prepare('DELETE FROM leaderboard_entries WHERE player_id = ?').bind(playerId),
      db.prepare('DELETE FROM leaderboard_attempts WHERE player_id = ?').bind(playerId),
      db.prepare('DELETE FROM player_play_days WHERE player_id = ?').bind(playerId),
      db.prepare('DELETE FROM leaderboard_snapshot_races WHERE player_id = ?').bind(playerId),
      db.prepare('DELETE FROM leaderboard_snapshot_entries WHERE player_id = ?').bind(playerId),
      db.prepare('DELETE FROM players WHERE id = ?').bind(playerId),
      db.prepare("UPDATE devices SET player_id = '' WHERE player_id = ?").bind(playerId),
      db.prepare("UPDATE hits SET player_id = '' WHERE player_id = ?").bind(playerId),
    ]);
  } catch (error) {
    console.error(`[portal] account cleanup failed: ${String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 160)}`);
    throw new AppError('database_unavailable', 503);
  }
  if (results.length !== 11 || results.some((result) => !result.success)) {
    throw new AppError('database_unavailable', 503);
  }
  return results[8].meta.changes === 1;
}

export const expiredHold = (row, now) => {
  if (row?.state !== 'suspended') return false;
  const since = timestampMs(row.suspended_at);
  return Number.isFinite(since) && now - since >= SUSPENDED_TTL_MS;
};

// The cooldown is claimed in D1, not module memory, so separate isolates and
// concurrent dashboard polls cannot all start a sweep at once.
export async function purgeSuspended(db, now, ownerId) {
  const claimed = await run(db, `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    WHERE CAST(settings.value AS INTEGER) <= ?`,
  PURGE_SETTINGS_KEY, String(now + PURGE_COOLDOWN_MS), now, now);
  if (claimed.meta.changes !== 1) return null;

  const found = await all(db, `SELECT id, suspended_at FROM players
    WHERE state = 'suspended' ORDER BY suspended_at ASC, id ASC LIMIT ?`, PAGE_MAX);
  let deleted = 0;
  let stamped = 0;
  for (const row of found) {
    if (row.id === ownerId) continue;
    const since = timestampMs(row.suspended_at);
    if (!Number.isFinite(since)) {
      const result = await run(db,
        "UPDATE players SET suspended_at = ? WHERE id = ? AND state = 'suspended' AND suspended_at IS ?",
        now, row.id, row.suspended_at ?? null);
      if (result.meta.changes === 1) stamped += 1;
      continue;
    }
    if (now - since < SUSPENDED_TTL_MS) continue;
    if (await deleteAccount(db, row.id)) deleted += 1;
  }
  return { deleted, stamped };
}

export async function recordRace(db, playerId, raceId, runMs, position, now) {
  const result = await run(db, `INSERT INTO races (id, player_id, race_id, run_ms, finish_pos, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
  crypto.randomUUID(), playerId, raceId ?? '', runMs, position ?? 0, now);
  return result.meta.changes === 1;
}

export async function recordHit(db, visitorKey, playerId, now) {
  const result = await run(db, `INSERT INTO hits (id, visitor_key, player_id, recorded_at)
    VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
  crypto.randomUUID(), visitorKey, playerId ?? '', now);
  return result.meta.changes === 1;
}

export async function listRaces(db, playerId, limit) {
  const capped = Math.min(Math.max(limit, 1), PAGE_MAX);
  const rows = await all(db, `SELECT ${RACE_COLUMNS} FROM races
    WHERE player_id = ? ORDER BY recorded_at DESC, id ASC LIMIT ?`, playerId, capped);
  return rows.map(raceRow);
}

export async function activitySeries(db, now, since, ownerId = null) {
  const sinceMs = timestampMs(since);
  if (!Number.isFinite(sinceMs)) throw new AppError('invalid_input', 400);
  const [drivers, players, arrivals] = await Promise.all([
    all(db, 'SELECT id, created_at FROM players WHERE created_at >= ? ORDER BY created_at DESC, id ASC LIMIT ?',
      sinceMs, PAGE_MAX),
    all(db, 'SELECT id, last_seen_at FROM players ORDER BY last_seen_at DESC, id ASC LIMIT ?', PAGE_MAX),
    all(db, 'SELECT player_id, recorded_at FROM hits WHERE recorded_at >= ? ORDER BY recorded_at DESC, id ASC LIMIT ?',
      sinceMs, PAGE_MAX),
  ]);
  return {
    since: iso(sinceMs),
    drivers: drivers.filter((row) => row.id !== ownerId).map((row) => iso(row.created_at)),
    lastSeen: players.filter((row) => row.id !== ownerId)
      .map((row) => ({ id: row.id, at: iso(row.last_seen_at) })),
    arrivals: arrivals.filter((row) => row.player_id && row.player_id !== ownerId)
      .map((row) => ({ id: row.player_id, at: iso(row.recorded_at) })),
  };
}
