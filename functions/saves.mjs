import { AppError, rows } from './http.mjs';
import { RACE_IDS } from './races.mjs';

export const SAVE_LIMIT_BYTES = 65536;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const CAREER_CAR_IDS = [
  'sp320', 's13', 'sp340', 'a45', 'sp440', 'nightfall', 's43', 'sakura', 'venom', 'rs3', 'gtm', 'gt63',
  'modele', 'voltx', 'roma', 'rosso', 'aero', 'apexr', 'velocita', 'eclipsegt', 'nightdrive', 'royalawd', 'monarchx',
];
const CAR_IDS = new Set(CAREER_CAR_IDS);
const UPGRADE_LIMITS = { engine: 5, turbo: 4, gearbox: 4, tires: 5, suspension: 4, brakes: 4, weight: 4, nitro: 3 };
const COSMETIC_KEYS = new Set(['paint', 'finish', 'rimStyle', 'rimColor', 'spoiler', 'neon', 'rideHeight']);
const STATE_KEYS = new Set(['upgrades', 'cosmetics', 'invested', 'fuel', 'damage', 'paints', 'rims', 'spoilers', 'neons']);
const SAVE_KEYS = new Set([
  'v', 'money', 'owned', 'active', 'completed', 'best', 'wins', 'races', 'visitedGarage', 'timeOfDay',
  'position', 'trapBest', 'driftBest', 'speedRecord', 'parkourBest', 'jumpBest', 'createdAt', 'updatedAt', 'nav',
]);

const fail = () => { throw new AppError('invalid_save', 400); };
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const boundedKeys = (value, max) => object(value) && Object.keys(value).length <= max
  && Object.keys(value).every((key) => key.length <= 64);
const number = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const text = (value, max = 80) => typeof value === 'string' && value.length <= max;
const strings = (value, max, itemMax = 80) => Array.isArray(value) && value.length <= max
  && value.every((item) => text(item, itemMax));
const scores = (value) => boundedKeys(value, 64) && Object.values(value).every((score) => number(score, 0, 1e9));

function validateCar(state) {
  if (!object(state)) fail();
  if (Object.keys(state).some((key) => !STATE_KEYS.has(key))) fail();
  if (state.upgrades !== undefined) {
    if (!object(state.upgrades) || Object.keys(state.upgrades).some((key) => !Object.prototype.hasOwnProperty.call(UPGRADE_LIMITS, key))) fail();
    for (const [key, level] of Object.entries(state.upgrades)) {
      if (!Number.isInteger(level) || level < 0 || level > UPGRADE_LIMITS[key]) fail();
    }
  }
  if (state.cosmetics !== undefined) {
    if (!object(state.cosmetics) || Object.keys(state.cosmetics).some((key) => !COSMETIC_KEYS.has(key))) fail();
    for (const key of ['paint', 'rimColor']) {
      if (state.cosmetics[key] !== undefined && !/^#[0-9a-f]{6}$/i.test(state.cosmetics[key])) fail();
    }
    for (const key of ['finish', 'rimStyle', 'spoiler', 'neon']) {
      if (state.cosmetics[key] !== undefined && !text(state.cosmetics[key], 40)) fail();
    }
    if (state.cosmetics.rideHeight !== undefined && !number(state.cosmetics.rideHeight, -100, 100)) fail();
  }
  if (state.invested !== undefined && !number(state.invested, 0, 1e9)) fail();
  if (state.fuel !== undefined && !number(state.fuel, 0, 100)) fail();
  if (state.damage !== undefined && !number(state.damage, 0, 100)) fail();
  for (const key of ['paints', 'rims', 'spoilers', 'neons']) {
    if (state[key] !== undefined && !strings(state[key], 50, 40)) fail();
  }
}

export function validateCareerSave(save) {
  if (!object(save) || Object.keys(save).some((key) => !SAVE_KEYS.has(key))) fail();
  if (save.v !== 1 || !number(save.money, 0, 1e9) || !CAR_IDS.has(save.active)) fail();
  if (!object(save.owned) || Object.keys(save.owned).length === 0 || Object.keys(save.owned).length > CAR_IDS.size) fail();
  for (const [id, state] of Object.entries(save.owned)) {
    if (!CAR_IDS.has(id)) fail();
    validateCar(state);
  }
  if (!save.owned[save.active]) fail();
  if (!strings(save.completed, 80, 64) || !save.completed.every((id) => RACE_IDS.includes(id))
    || !scores(save.best) || !scores(save.trapBest) || !scores(save.driftBest)) fail();
  for (const key of ['wins', 'races']) if (!Number.isInteger(save[key]) || save[key] < 0 || save[key] > 1e7) fail();
  if (typeof save.visitedGarage !== 'boolean' || !number(save.timeOfDay, 0, 24)) fail();
  if (!object(save.position) || Object.keys(save.position).some((key) => !['x', 'z', 'yaw'].includes(key))
    || !number(save.position.x, -10000, 10000)
    || !number(save.position.z, -10000, 10000) || !number(save.position.yaw, -1e6, 1e6)) fail();
  for (const key of ['speedRecord', 'parkourBest', 'jumpBest']) if (!number(save[key], 0, 1e9)) fail();
  for (const key of ['createdAt', 'updatedAt']) if (!Number.isSafeInteger(save[key]) || save[key] < 0 || save[key] > 253402300799999) fail();
  if (save.updatedAt < save.createdAt) fail();
  if (save.nav !== undefined && save.nav !== null) {
    if (!object(save.nav) || Object.keys(save.nav).some((key) => !['x', 'z', 'label'].includes(key))
      || !number(save.nav.x, -10000, 10000) || !number(save.nav.z, -10000, 10000)
      || (save.nav.label !== undefined && save.nav.label !== null && !text(save.nav.label, 80))) fail();
  }
  return save;
}

function saveResponse(row) {
  if (!row) return null;
  try {
    return { payload: validateCareerSave(JSON.parse(row.payload)), revision: row.revision, updatedAt: Date.parse(row.updated_at) };
  } catch {
    throw new AppError('database_unavailable', 503);
  }
}

export async function readCareerSave(db, playerId) {
  const found = rows(await db.from('player_saves').select('payload,revision,updated_at').eq('player_id', playerId).limit(1));
  return found.length ? saveResponse(found[0]) : null;
}

export async function writeCareerSave(db, playerId, revision, save) {
  const current = await readCareerSave(db, playerId);
  if ((current?.revision ?? null) !== revision) return null;
  const validated = { ...validateCareerSave(save) };
  const now = Date.now();
  const clockCeiling = now + MAX_CLOCK_SKEW_MS;
  validated.createdAt = Math.min(validated.createdAt, clockCeiling);
  validated.updatedAt = Math.min(validated.updatedAt, clockCeiling);
  const incoming = JSON.stringify(validated);
  if (current && (validated.updatedAt < current.payload.updatedAt
    || (validated.updatedAt === current.payload.updatedAt && incoming !== JSON.stringify(current.payload)))) return null;
  const updatedAt = Math.max(validated.updatedAt, current ? current.payload.updatedAt + 1 : 0);
  if (!Number.isSafeInteger(updatedAt) || updatedAt > 253402300799999) return null;
  validated.updatedAt = updatedAt;
  const payload = JSON.stringify(validated);
  if (new TextEncoder().encode(payload).length > SAVE_LIMIT_BYTES) fail();
  const updatedAtIso = new Date(updatedAt).toISOString();
  let written;
  if (current) {
    written = rows(await db.from('player_saves').update({ payload, updated_at: updatedAtIso, revision: revision + 1 })
      .eq('player_id', playerId).eq('revision', revision).select('payload,revision,updated_at'));
  } else {
    written = rows(await db.from('player_saves').insertIfAbsent({
      player_id: playerId, payload, updated_at: updatedAtIso, revision: 1,
    }, { onConflict: 'player_id' }).select('payload,revision,updated_at'));
  }
  return written.length === 1 ? saveResponse(written[0]) : null;
}
