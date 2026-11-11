// The owner's live game control, stored as one JSON document per settings key.
//
// Reads never fail: a missing, oversized or unparsable row falls back to the
// shipped defaults, so a corrupt setting can take away a control but never the
// site. Writes are bounded here before anything reaches the database, and the
// ranges are the same ones the dashboard offers.
import { AppError, rows } from './http.mjs';

export const ACCESS_KEY = 'access';
export const TUNING_KEY = 'tuning';

export const DEFAULT_ACCESS = { maintenance: false, signupsOpen: true };

// trafficScale multiplies whatever count the player's own quality preset chose (so
// an integrated-GPU driver keeps their lean preset), and rewardMultiplier scales the
// race payout.
export const DEFAULT_TUNING = { rewardMultiplier: 1, trafficScale: 1, weather: 'clear' };

export const WEATHERS = ['clear', 'rain', 'snow'];

const VALUE_MAX_BYTES = 4096;
const encoder = new TextEncoder();

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

function numberOr(raw, min, max, fallback) {
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

export function normalizeAccess(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    maintenance: source.maintenance === true,
    signupsOpen: source.signupsOpen !== false,
  };
}

export function normalizeTuning(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const weather = WEATHERS.includes(source.weather) ? source.weather : DEFAULT_TUNING.weather;
  return {
    rewardMultiplier: numberOr(source.rewardMultiplier, 0, 5, DEFAULT_TUNING.rewardMultiplier),
    trafficScale: numberOr(source.trafficScale, 0, 2, DEFAULT_TUNING.trafficScale),
    weather,
  };
}

function parse(raw, fallback, normalize) {
  if (typeof raw !== 'string' || raw.length === 0 || encoder.encode(raw).length > VALUE_MAX_BYTES) {
    return fallback;
  }
  try {
    return normalize(JSON.parse(raw));
  } catch {
    return fallback;
  }
}

async function readRow(db, key) {
  const found = rows(await db.from('settings').select('value').eq('key', key).limit(1));
  return found.length === 1 && typeof found[0].value === 'string' ? found[0].value : null;
}

export async function readSettings(db) {
  let access;
  let tuning;
  try {
    access = parse(await readRow(db, ACCESS_KEY), DEFAULT_ACCESS, normalizeAccess);
  } catch {
    access = DEFAULT_ACCESS;
  }
  try {
    tuning = parse(await readRow(db, TUNING_KEY), DEFAULT_TUNING, normalizeTuning);
  } catch {
    tuning = DEFAULT_TUNING;
  }
  return { access, tuning };
}

// Update first, insert only when the key is genuinely absent: two owners saving at
// the same moment is last-write-wins on purpose, and neither can fail the request.
async function put(db, key, value, now) {
  const written = rows(await db.from('settings')
    .update({ value, updated_at: new Date(now).toISOString() }).eq('key', key).select('key'));
  if (written.length === 1) return;
  const inserted = rows(await db.from('settings').insertIfAbsent({
    key, value, updated_at: new Date(now).toISOString(),
  }, { onConflict: 'key' }).select('key'));
  if (inserted.length !== 1) throw new AppError('database_unavailable', 503);
}

export async function writeSettings(db, patch, now = Date.now()) {
  const keys = [];
  if (patch?.access !== undefined) {
    await put(db, ACCESS_KEY, JSON.stringify(normalizeAccess(patch.access)), now);
    keys.push(ACCESS_KEY);
  }
  if (patch?.tuning !== undefined) {
    await put(db, TUNING_KEY, JSON.stringify(normalizeTuning(patch.tuning)), now);
    keys.push(TUNING_KEY);
  }
  if (keys.length === 0) throw new AppError('invalid_input', 400);
  return readSettings(db);
}
