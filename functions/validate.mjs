// Input normalisation and bounded checks. Pure functions, no database access.
import { AppError } from './http.mjs';

export const USERNAME_MIN_CHARS = 3;
export const USERNAME_MAX_CHARS = 24;
export const REALNAME_MIN_CHARS = 2;
export const REALNAME_MAX_CHARS = 60;
export const PASSWORD_MIN_CHARS = 8;
export const PASSWORD_MAX_BYTES = 256;
export const DEVICE_MAX_CHARS = 80;

// Canonical username: trimmed, lower-cased and restricted to a safe character set.
// The UNIQUE constraint on players.username is what actually decides uniqueness.
export function canonicalUsername(raw) {
  if (typeof raw !== 'string') throw new AppError('invalid_username', 400);
  const canonical = raw.trim().toLowerCase();
  if (canonical.length < USERNAME_MIN_CHARS || canonical.length > USERNAME_MAX_CHARS) {
    throw new AppError('invalid_username', 400);
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(canonical)) throw new AppError('invalid_username', 400);
  return canonical;
}

// A name picked today is letters and digits only, so the roster has no look-alike
// spellings. Sign-in keeps the wider form above: an account created before this rule
// still gets in with the name it was given.
export function validateNewUsername(canonical) {
  if (!/^[a-z0-9]{3,24}$/.test(canonical)) throw new AppError('invalid_username', 400);
  return canonical;
}

// The name on the racing pass, and every new account gets one: it is what the owner's
// roster is really listing. Control characters and runs of spaces are folded away and
// the value is capped so nothing unbounded reaches the dashboard.
export function validateRealName(raw) {
  if (typeof raw !== 'string') throw new AppError('invalid_realname', 400);
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if ([...clean].length < REALNAME_MIN_CHARS || [...clean].length > REALNAME_MAX_CHARS) {
    throw new AppError('invalid_realname', 400);
  }
  return clean;
}

export function validatePassword(raw) {
  if (typeof raw !== 'string') throw new AppError('invalid_password', 400);
  if ([...raw].length < PASSWORD_MIN_CHARS) throw new AppError('invalid_password', 400);
  if (new TextEncoder().encode(raw).length > PASSWORD_MAX_BYTES) throw new AppError('invalid_password', 400);
  return raw;
}

// A short, non-identifying browser label for the admin list. Escaped again on
// render; capped here so nothing unbounded reaches the database.
export function describeDevice(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return 'unknown';
  return raw.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, DEVICE_MAX_CHARS);
}

export function validateEvent(raw) {
  // enter and leave are the ends of one in-game session; tick proves it is open.
  if (raw === 'open' || raw === 'tick' || raw === 'race' || raw === 'enter' || raw === 'leave') return raw;
  throw new AppError('invalid_event', 400);
}

// Lap times are milliseconds reported by the client; they are display data in the
// admin list, not a leaderboard, so the accepted range is generous but bounded.
export function validateLapMs(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Number.isSafeInteger(raw) || raw < 1000 || raw > 3600000) throw new AppError('invalid_lap', 400);
  return raw;
}

// A race identifier comes from the game's own event list, so anything that is not a
// short slug is stored as blank rather than trusted or rejected outright.
export function validateRaceId(raw) {
  if (typeof raw !== 'string') return '';
  return /^[A-Za-z0-9_-]{1,40}$/.test(raw) ? raw : '';
}

// Finishing place, 1-based, against the largest grid the game builds.
export function validateFinishPos(raw) {
  if (raw === undefined || raw === null) return 0;
  if (!Number.isSafeInteger(raw) || raw < 0 || raw > 64) throw new AppError('invalid_input', 400);
  return raw;
}

export const PLAYER_ACTIONS = ['suspend', 'reinstate', 'signout'];

export function validatePlayerAction(raw) {
  if (PLAYER_ACTIONS.includes(raw)) return raw;
  throw new AppError('invalid_input', 400);
}

export function isUuid(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

export function boundedInt(value, fallback, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) throw new AppError('invalid_input', 400);
  return parsed;
}
