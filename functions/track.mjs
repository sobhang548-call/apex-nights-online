// Recording and reading the numbers the owner looks at: who signed up, who opened
// the site, how often and when. Counters are maintained on the row itself
// (players / devices) with a compare-and-set predicate, so the admin lists are a
// plain ordered read instead of an aggregation over an ever-growing log.
import { AppError, exactCount, rows } from './http.mjs';

const PLAYER_COLUMNS = 'id,username,real_name,created_at,last_seen_at,visits,races,best_lap_ms,last_device,state';
const DEVICE_COLUMNS = 'visitor_key,player_id,first_seen_at,last_seen_at,visits,last_device';
const RACE_COLUMNS = 'id,race_id,run_ms,finish_pos,recorded_at';

// An added column is nullable by migration rule, so a row written before the
// control existed simply has no state. Only an explicit suspension locks a driver.
export function playerState(row) {
  return row?.state === 'suspended' ? 'suspended' : 'active';
}

export const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_MS = 7 * DAY_MS;

const iso = (ms) => new Date(ms).toISOString();
const bumped = (value, by) => (Number.isSafeInteger(value) ? Math.min(value + by, 2147483647) : by);

export async function findPlayer(db, playerId) {
  const found = rows(await db.from('players').select(PLAYER_COLUMNS).eq('id', playerId).limit(1));
  return found.length === 1 ? found[0] : null;
}

export async function loadPlayer(db, playerId) {
  const row = await findPlayer(db, playerId);
  if (row === null) throw new AppError('login_required', 401);
  return row;
}

// One client event against the player row. Returns { counted } so the caller can
// tell a lost race apart from an applied event; nothing is replayed.
export async function applyPlayerEvent(db, playerId, event, lapMs, deviceLabel, now) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const found = rows(await db.from('players').select(PLAYER_COLUMNS).eq('id', playerId).limit(1));
    if (found.length !== 1) throw new AppError('login_required', 401);
    const row = found[0];

    const patch = { last_seen_at: iso(now) };
    if (event === 'open') patch.visits = bumped(row.visits, 1);    if (event === 'race') patch.races = bumped(row.races, 1);
    if (deviceLabel) patch.last_device = deviceLabel;
    if (lapMs !== null && (row.best_lap_ms === 0 || lapMs < row.best_lap_ms)) {
      patch.best_lap_ms = lapMs;
    }

    // The counters this patch was derived from are the write predicate, so a
    // concurrent event cannot be silently overwritten.
    const written = rows(await db.from('players').update(patch)
      .eq('id', playerId)
      .eq('visits', row.visits)
      .eq('races', row.races)
      .eq('best_lap_ms', row.best_lap_ms)
      .select(PLAYER_COLUMNS));
    if (written.length === 1) return { player: written[0], counted: true };
  }
  const current = await loadPlayer(db, playerId);
  return { player: current, counted: false };
}

// A browser that has never signed in still counts as a visitor. When it later
// signs in, the same device row is linked to the account.
export async function recordVisit(db, visitorKey, playerId, deviceLabel, now) {
  const found = rows(await db.from('devices').select(DEVICE_COLUMNS).eq('visitor_key', visitorKey).limit(1));

  if (found.length === 0) {
    const inserted = rows(await db.from('devices').insertIfAbsent({
      visitor_key: visitorKey,
      player_id: playerId ?? '',
      first_seen_at: iso(now),
      last_seen_at: iso(now),
      visits: 1,
      last_device: deviceLabel,
    }, { onConflict: 'visitor_key' }).select(DEVICE_COLUMNS));
    if (inserted.length === 1) return { device: inserted[0], counted: true };
    const raced = rows(await db.from('devices').select(DEVICE_COLUMNS).eq('visitor_key', visitorKey).limit(1));
    if (raced.length !== 1) throw new AppError('database_unavailable', 503);
    return recordExisting(db, raced[0], playerId, deviceLabel, now);
  }

  return recordExisting(db, found[0], playerId, deviceLabel, now);
}

async function recordExisting(db, row, playerId, deviceLabel, now) {
  const patch = { last_seen_at: iso(now), visits: bumped(row.visits, 1) };
  if (playerId && row.player_id !== playerId) patch.player_id = playerId;
  if (deviceLabel) patch.last_device = deviceLabel;
  const written = rows(await db.from('devices').update(patch)
    .eq('visitor_key', row.visitor_key)
    .eq('visits', row.visits)
    .select(DEVICE_COLUMNS));
  if (written.length !== 1) return { device: row, counted: false };
  return { device: written[0], counted: true };
}

export async function ownerPlayerId(db) {
  const found = rows(await db.from('claims').select('player_id').eq('key', 'owner').limit(1));
  if (found.length !== 1 || typeof found[0].player_id !== 'string') return null;
  return found[0].player_id;
}

// Atomic first-wins: the owner privilege can only ever be attached to the account
// id that landed this row. A loser keeps a normal player account and gains nothing.
export async function claimOwner(db, playerId, now) {
  const inserted = rows(await db.from('claims').insertIfAbsent({
    key: 'owner', player_id: playerId, created_at: iso(now),
  }, { onConflict: 'key' }).select('player_id'));
  if (inserted.length === 1) return true;
  const current = await ownerPlayerId(db);
  return current === playerId;
}

export const PAGE_MAX = 200;

// Counting needs a column that exists on the table: players are keyed by id,
// devices by their digest, so a shared 'id' would make the provider reject the read.
const COUNT_COLUMN = { players: 'id', devices: 'visitor_key' };

// A provider rejection stays server-side as a short, whitespace-flattened line.
// Clients only ever see database_unavailable.
function providerDetail(error) {
  const message = typeof error?.message === 'string' ? error.message : String(error ?? '');
  return message.replace(/\s+/g, ' ').slice(0, 240);
}

async function countWhere(db, table, filter, label) {
  const query = db.from(table).select(COUNT_COLUMN[table], { count: 'exact' });
  // Filters go on before limit: a filter chained after .limit() is rejected by
  // the provider, which surfaces here only as a failed count.
  const result = await (filter ? filter(query) : query).limit(1);
  if (result?.error) {
    console.error(`[portal] count ${label} failed: ${providerDetail(result.error)}`);
    throw new AppError('database_unavailable', 503);
  }
  return exactCount(result);
}

export async function overview(db, now) {
  const dayAgo = iso(now - DAY_MS);
  const weekAgo = iso(now - WEEK_MS);
  return {
    playersTotal: await countWhere(db, 'players', null, 'playersTotal'),
    playersLast24h: await countWhere(db, 'players', (q) => q.gte('last_seen_at', dayAgo), 'playersLast24h'),
    playersLast7d: await countWhere(db, 'players', (q) => q.gte('last_seen_at', weekAgo), 'playersLast7d'),
    visitorsTotal: await countWhere(db, 'devices', null, 'visitorsTotal'),
    visitorsUnlinked: await countWhere(db, 'devices', (q) => q.eq('player_id', ''), 'visitorsUnlinked'),
    visitorsUnlinkedLast24h: await countWhere(db, 'devices',
      (q) => q.eq('player_id', '').gte('last_seen_at', dayAgo), 'visitorsUnlinkedLast24h'),
  };
}

export async function listPlayers(db, sort, limit, offset) {
  const column = sort === 'newest' ? 'created_at' : 'last_seen_at';
  const capped = Math.min(Math.max(limit, 1), PAGE_MAX);
  const items = rows(await db.from('players').select(PLAYER_COLUMNS)
    .order(column, { ascending: false }).order('id').range(offset, offset + capped - 1));
  const total = await db.from('players').select('id', { count: 'exact' }).limit(1);
  return { items, total: exactCount(total), limit: capped, offset };
}

export async function listVisitors(db, limit, offset) {
  const capped = Math.min(Math.max(limit, 1), PAGE_MAX);
  const items = rows(await db.from('devices').select(DEVICE_COLUMNS)
    .order('last_seen_at', { ascending: false }).order('visitor_key')
    .range(offset, offset + capped - 1));
  const total = await db.from('devices').select('visitor_key', { count: 'exact' }).limit(1);
  return { items, total: exactCount(total), limit: capped, offset };
}

// A heartbeat arrives once a minute while a tab is open and visible, so anything
// older than this window is a driver who has already closed the game.
export const ONLINE_WINDOW_MS = 150 * 1000;

export async function listOnline(db, now) {
  const since = iso(now - ONLINE_WINDOW_MS);
  return rows(await db.from('players').select(PLAYER_COLUMNS)
    .gte('last_seen_at', since).order('last_seen_at', { ascending: false }).range(0, PAGE_MAX - 1));
}

export async function setPlayerState(db, playerId, state) {
  const written = rows(await db.from('players').update({ state }).eq('id', playerId).select(PLAYER_COLUMNS));
  return written.length === 1;
}

// The race log is append-only: the counters on the player row stay the fast path
// for the lists, and this is the history the per-driver page reads.
export async function recordRace(db, playerId, raceId, runMs, position, now) {
  const inserted = rows(await db.from('races').insertIfAbsent({
    id: crypto.randomUUID(),
    player_id: playerId,
    race_id: raceId,
    run_ms: runMs,
    finish_pos: position,
    recorded_at: iso(now),
  }, { onConflict: 'id' }).select('id'));
  return inserted.length === 1;
}

// The visit log is what makes "how many people came" answerable per night. The
// counter on a device row only says how many times that one browser has ever
// arrived, so it cannot be bucketed by day — this table can.
export async function recordHit(db, visitorKey, playerId, now) {
  const inserted = rows(await db.from('hits').insertIfAbsent({
    id: crypto.randomUUID(),
    visitor_key: visitorKey,
    player_id: playerId ?? '',
    recorded_at: iso(now),
  }, { onConflict: 'id' }).select('id'));
  return inserted.length === 1;
}

export async function listRaces(db, playerId, limit) {
  const capped = Math.min(Math.max(limit, 1), PAGE_MAX);
  return rows(await db.from('races').select(RACE_COLUMNS)
    .eq('player_id', playerId).order('recorded_at', { ascending: false }).range(0, capped - 1));
}

// Chart input stays as raw timestamps so the dashboard can bucket each day in the
// owner's timezone. Signed arrivals identify returning drivers; the player table
// supplies registrations and each account's latest day.
export async function activitySeries(db, now, since) {
  const [drivers, players, arrivals] = await Promise.all([
    rows(await db.from('players').select('created_at').gte('created_at', since)
      .order('created_at', { ascending: false }).range(0, PAGE_MAX - 1)),
    rows(await db.from('players').select('id,last_seen_at')
      .order('last_seen_at', { ascending: false }).range(0, PAGE_MAX - 1)),
    rows(await db.from('hits').select('player_id,recorded_at').neq('player_id', '')
      .gte('recorded_at', since).order('recorded_at', { ascending: false }).range(0, PAGE_MAX - 1)),
  ]);
  return {
    since,
    drivers: drivers.map((row) => row.created_at),
    lastSeen: players.map((row) => ({ id: row.id, at: row.last_seen_at })),
    arrivals: arrivals.map((row) => ({ id: row.player_id, at: row.recorded_at })),
  };
}
