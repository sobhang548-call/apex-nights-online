// Recording and reading the numbers the owner looks at: who signed up, who opened
// the site, how often and when. Counters are maintained on the row itself
// (players / devices) with a compare-and-set predicate, so the admin lists are a
// plain ordered read instead of an aggregation over an ever-growing log.
import { AppError, exactCount, rows } from './http.mjs';

const PLAYER_COLUMNS = 'id,username,real_name,created_at,last_seen_at,visits,races,best_lap_ms,last_device,state,play_ms,play_from_at,suspended_at';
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
// play_ms is a bigint and counts milliseconds, so the int32 ceiling above would
// stop a busy driver after about 25 days. Rows predating the column hold NULL.
const BIG_MAX = 9007199254740991;
const toInt = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const addMs = (value, by) => Math.min(toInt(value) + by, BIG_MAX);

// The in-game clock lives on the row: play_from_at marks the instant the open slice
// started and play_ms is every slice already closed into it.
export const SLICE_CAP_MS = 90 * 1000;
const anchored = (row) => typeof row.play_from_at === 'string'
  && Number.isFinite(Date.parse(row.play_from_at));
const openSlice = (row, now) => {
  const gap = now - Date.parse(row.play_from_at);
  // A heartbeat only arrives while the tab is in the foreground, so a gap wider
  // than three of them is a driver who walked away: re-anchor and pay nothing.
  return gap > 0 && gap <= SLICE_CAP_MS ? gap : 0;
};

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
    // A visit is a driver getting into the game, so it is counted where the session
    // actually starts: a brand-new account has already passed the gate by then, and a
    // page open that never got signed in stays only in the arrival log.
    if (event === 'enter') patch.visits = bumped(row.visits, 1);
    if (event === 'race') patch.races = bumped(row.races, 1);
    if (deviceLabel) patch.last_device = deviceLabel;
    if (lapMs !== null && (row.best_lap_ms === 0 || lapMs < row.best_lap_ms)) {
      patch.best_lap_ms = lapMs;
    }

    // A finished run no longer pays for play time: the session clock already covers
    // the minutes it was driven in, and counting both would double-charge the driver.
    if (event === 'enter') {
      // A reconnect or a second tab leaves an open slice alone, so one stretch of
      // driving is never anchored twice and paid twice.
      if (!anchored(row)) patch.play_from_at = iso(now);
    } else if (event === 'tick' || event === 'leave') {
      if (anchored(row)) {
        patch.play_ms = addMs(row.play_ms, openSlice(row, now));
        patch.play_from_at = event === 'leave' ? null : iso(now);
      } else if (event === 'tick') {
        // Already driving when this clock went live: count from now on.
        patch.play_from_at = iso(now);
      }
    }

    // The values this patch was derived from are the write predicate, so a
    // concurrent event cannot silently overwrite play time. A row whose counters are
    // not numbers is older than the column, so it keeps the three-counter predicate.
    let write = db.from('players').update(patch)
      .eq('id', playerId)
      .eq('visits', row.visits)
      .eq('races', row.races)
      .eq('best_lap_ms', row.best_lap_ms);
    if (Number.isSafeInteger(row.play_ms)) write = write.eq('play_ms', row.play_ms);
    const written = rows(await write.select(PLAYER_COLUMNS));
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

export async function overview(db, now, ownerId = null) {
  const dayAgo = iso(now - DAY_MS);
  const weekAgo = iso(now - WEEK_MS);
  // These counts are independent, so they go out as one wave: this is the dashboard's
  // most frequent read, and every serial round trip here is paid on every poll.
  const [registered, last24h, last7d, visitors, ownerDevices, unlinked, unlinkedLast24h] = await Promise.all([
    countWhere(db, 'players', null, 'playersTotal'),
    countWhere(db, 'players', (q) => q.gte('last_seen_at', dayAgo), 'playersLast24h'),
    countWhere(db, 'players', (q) => q.gte('last_seen_at', weekAgo), 'playersLast7d'),
    countWhere(db, 'devices', null, 'visitorsTotal'),
    // The owner's own browsers are not visitors to their own site, and a device row
    // is only theirs when it carries their player id.
    ownerId ? countWhere(db, 'devices', (q) => q.eq('player_id', ownerId), 'visitorsOwner') : 0,
    countWhere(db, 'devices', (q) => q.eq('player_id', ''), 'visitorsUnlinked'),
    countWhere(db, 'devices', (q) => q.eq('player_id', '').gte('last_seen_at', dayAgo), 'visitorsUnlinkedLast24h'),
  ]);
  return {
    // The owner is held out of the roster, so the headline has to agree with the
    // "Showing n of N" line under it rather than sitting one above it. The activity
    // windows are left alone: the owner's row only belongs to them when they were
    // actually seen in the window, which a count cannot tell apart.
    playersTotal: Math.max(0, registered - (ownerId ? 1 : 0)),
    playersLast24h: last24h,
    playersLast7d: last7d,
    visitorsTotal: Math.max(0, visitors - ownerDevices),
    visitorsUnlinked: unlinked,
    visitorsUnlinkedLast24h: unlinkedLast24h,
  };
}

// The owner is not a player in their own roster, and a held driver belongs at the
// foot of the list whatever the sort says. Both are applied in JS because the query
// client has no inequality and no way to rank one state below another. The whole
// read is capped at PAGE_MAX like every other list in this module, so page slicing
// happens here rather than in the provider.
export async function listPlayers(db, sort, limit, offset, ownerId, now) {
  const column = sort === 'newest' ? 'created_at' : 'last_seen_at';
  const capped = Math.min(Math.max(limit, 1), PAGE_MAX);
  // The page and the count are independent reads, so they go out together: this is
  // the roster poll and a serial count costs a whole round trip every refresh.
  const [page, total] = await Promise.all([
    db.from('players').select(PLAYER_COLUMNS)
      .order(column, { ascending: false }).order('id').range(0, PAGE_MAX - 1),
    db.from('players').select('id', { count: 'exact' }).limit(1),
  ]);
  const found = rows(page).filter((row) => row.id !== ownerId);
  // A hold the 7-day rule has already retired is kept out of the list and out of the
  // headline, so the roster agrees with itself between sweeps.
  const retired = found.filter((row) => expiredHold(row, now)).length;
  const drivers = found.filter((row) => !expiredHold(row, now));
  // sort is stable, so active-before-held keeps the server's ordering inside each group.
  drivers.sort((a, b) => heldRank(a) - heldRank(b));
  return {
    items: drivers.slice(offset, offset + capped),
    total: Math.max(0, exactCount(total) - (ownerId ? 1 : 0) - retired),
    limit: capped,
    offset,
  };
}

const heldRank = (row) => (playerState(row) === 'suspended' ? 1 : 0);

// The owner's browsers are not visitors, so their rows leave the list and the headline
// together. The read is capped at PAGE_MAX and sliced here, the same way the roster is,
// so the two stay in step with each other.
export async function listVisitors(db, limit, offset, ownerId = null) {
  const capped = Math.min(Math.max(limit, 1), PAGE_MAX);
  const [page, total, mine] = await Promise.all([
    db.from('devices').select(DEVICE_COLUMNS)
      .order('last_seen_at', { ascending: false }).order('visitor_key').range(0, PAGE_MAX - 1),
    db.from('devices').select('visitor_key', { count: 'exact' }).limit(1),
    ownerId ? countWhere(db, 'devices', (q) => q.eq('player_id', ownerId), 'visitorsOwner') : 0,
  ]);
  const items = rows(page).filter((row) => row.player_id !== ownerId);
  return {
    items: items.slice(offset, offset + capped),
    total: Math.max(0, exactCount(total) - mine),
    limit: capped,
    offset,
  };
}

// A heartbeat arrives every 30 seconds while a tab is open and visible, so anything
// older than this window is a driver who has already closed the game.
export const ONLINE_WINDOW_MS = 150 * 1000;

export async function listOnline(db, now) {
  const since = iso(now - ONLINE_WINDOW_MS);
  return rows(await db.from('players').select(PLAYER_COLUMNS)
    .gte('last_seen_at', since).order('last_seen_at', { ascending: false }).range(0, PAGE_MAX - 1));
}

// The hold carries its own clock: suspending starts the 7-day window and
// reinstating clears it, so a driver who comes back is never retired by an old hold.
export async function setPlayerState(db, playerId, state, now) {
  const written = rows(await db.from('players')
    .update({ state, suspended_at: state === 'suspended' ? iso(now) : null })
    .eq('id', playerId).select(PLAYER_COLUMNS));
  return written.length === 1;
}

// One browser may hold one account. Its identity is the digest of the visitor
// cookie, so the linked device row plus the arrival log together give every
// account this browser has ever signed into. Ids whose rows are already gone are
// dropped, which is what makes a re-run of this read idempotent.
export async function browserAccounts(db, digest) {
  const [device, arrivals] = await Promise.all([
    db.from('devices').select('player_id').eq('visitor_key', digest).limit(1),
    db.from('hits').select('player_id').eq('visitor_key', digest)
      .order('recorded_at', { ascending: false }).range(0, PAGE_MAX - 1),
  ]);
  const ids = new Set();
  for (const row of [...rows(device), ...rows(arrivals)]) {
    if (typeof row.player_id === 'string' && row.player_id) ids.add(row.player_id);
  }
  const found = [];
  // One browser holding a handful of accounts is the whole realistic case, so the
  // resolve loop is capped rather than allowed to grow with the arrival log.
  for (const id of [...ids].slice(0, 8)) {
    const row = await findPlayer(db, id);
    if (row !== null) found.push(row);
  }
  // Newest first so the ask can name the account this browser last used.
  found.sort((a, b) => String(b.last_seen_at).localeCompare(String(a.last_seen_at)));
  return found;
}

// Binding the account to the browser that just created it, so a second account
// cannot be opened from the same browser without going through the same ask. Only
// the link is written: the visit counter stays owned by the arrival endpoint.
export async function linkBrowser(db, digest, playerId) {
  const found = rows(await db.from('devices').select(DEVICE_COLUMNS).eq('visitor_key', digest).limit(1));
  if (found.length !== 1) return false;
  const written = rows(await db.from('devices').update({ player_id: playerId })
    .eq('visitor_key', digest).eq('player_id', found[0].player_id).select(DEVICE_COLUMNS));
  return written.length === 1;
}

// Full removal of a driver from the site and from every dashboard list. Progress is
// removed before the player: its foreign key then prevents a concurrent save from
// recreating an orphan while the account is being closed.
export async function deleteAccount(db, playerId) {
  await db.from('player_saves').delete().eq('player_id', playerId).select('player_id');
  const gone = rows(await db.from('players').delete().eq('id', playerId).select('id'));
  if (gone.length !== 1) return false;
  try {
    await Promise.all([
      db.from('sessions').delete().eq('player_id', playerId),
      db.from('races').delete().eq('player_id', playerId),
      db.from('devices').update({ player_id: '' }).eq('player_id', playerId),
      db.from('hits').update({ player_id: '' }).eq('player_id', playerId),
    ]);
  } catch (error) {
    // The account is gone either way; a dangling child row reveals nothing usable.
    console.error(`[portal] account cleanup failed: ${providerDetail(error)}`);
  }
  return true;
}

// A hold that is not lifted within the window ends the account. Rows suspended
// before this rule existed have no stamp, so they are stamped rather than deleted:
// nobody loses an account on the day the rule ships, and they expire a week later.
export const SUSPENDED_TTL_MS = 7 * DAY_MS;
export const PURGE_COOLDOWN_MS = 15 * 60 * 1000;
let purgeNotBefore = 0;

export async function purgeSuspended(db, now, ownerId) {
  if (now < purgeNotBefore) return null;
  purgeNotBefore = now + PURGE_COOLDOWN_MS;
  const found = rows(await db.from('players').select('id,suspended_at')
    .eq('state', 'suspended').order('suspended_at').range(0, PAGE_MAX - 1));
  let deleted = 0;
  let stamped = 0;
  for (const row of found) {
    if (row.id === ownerId) continue;
    const since = Date.parse(row.suspended_at);
    if (!Number.isFinite(since)) {
      await db.from('players').update({ suspended_at: iso(now) }).eq('id', row.id);
      stamped += 1;
      continue;
    }
    if (now - since < SUSPENDED_TTL_MS) continue;
    if (await deleteAccount(db, row.id)) deleted += 1;
  }
  return { deleted, stamped };
}

// Expired holds are held out of the roster even between sweeps, so the list the
// owner reads never shows an account the rule has already retired.
export const expiredHold = (row, now) => {
  if (row.state !== 'suspended') return false;
  const since = Date.parse(row.suspended_at);
  return Number.isFinite(since) && now - since >= SUSPENDED_TTL_MS;
};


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
export async function activitySeries(db, now, since, ownerId = null) {
  // The visit log is far smaller than one page, so anonymous arrivals are dropped
  // here rather than by a server-side inequality the query client does not accept.
  // The owner is dropped the same way: their own site is not their traffic.
  const [drivers, players, arrivals] = await Promise.all([
    db.from('players').select('id,created_at').gte('created_at', since)
      .order('created_at', { ascending: false }).range(0, PAGE_MAX - 1),
    db.from('players').select('id,last_seen_at')
      .order('last_seen_at', { ascending: false }).range(0, PAGE_MAX - 1),
    db.from('hits').select('player_id,recorded_at')
      .gte('recorded_at', since).order('recorded_at', { ascending: false }).range(0, PAGE_MAX - 1),
  ].map(async (query) => rows(await query)));
  return {
    since,
    drivers: drivers.filter((row) => row.id !== ownerId).map((row) => row.created_at),
    lastSeen: players.filter((row) => row.id !== ownerId)
      .map((row) => ({ id: row.id, at: row.last_seen_at })),
    arrivals: arrivals.filter((row) => row.player_id && row.player_id !== ownerId)
      .map((row) => ({ id: row.player_id, at: row.recorded_at })),
  };
}
