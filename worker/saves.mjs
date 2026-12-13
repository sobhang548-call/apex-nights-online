import { AppError } from '../functions/http.mjs';
import { SAVE_LIMIT_BYTES, validateCareerSave } from '../functions/saves.mjs';
import { first, run } from './db.mjs';

export { SAVE_LIMIT_BYTES };

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const encoder = new TextEncoder();

function response(row) {
  if (!row) return null;
  try {
    return { payload: validateCareerSave(JSON.parse(row.payload)), revision: row.revision, updatedAt: row.updated_at };
  } catch {
    throw new AppError('database_unavailable', 503);
  }
}

export async function readCareerSave(db, playerId) {
  return response(await first(db, 'SELECT payload, revision, updated_at FROM player_saves WHERE player_id = ?', playerId));
}

export async function writeCareerSave(db, playerId, revision, save, now = Date.now()) {
  const current = await readCareerSave(db, playerId);
  if ((current?.revision ?? null) !== revision) return null;
  const validated = { ...validateCareerSave(save) };
  const ceiling = now + MAX_CLOCK_SKEW_MS;
  validated.createdAt = Math.min(validated.createdAt, ceiling);
  validated.updatedAt = Math.min(validated.updatedAt, ceiling);
  if (current && (validated.updatedAt < current.payload.updatedAt
    || (validated.updatedAt === current.payload.updatedAt && JSON.stringify(validated) !== JSON.stringify(current.payload)))) return null;
  const updatedAt = Math.max(validated.updatedAt, current ? current.payload.updatedAt + 1 : 0);
  if (!Number.isSafeInteger(updatedAt) || updatedAt > 253402300799999) return null;
  validated.updatedAt = updatedAt;
  const payload = JSON.stringify(validated);
  if (encoder.encode(payload).length > SAVE_LIMIT_BYTES) throw new AppError('invalid_save', 400);
  const row = current
    ? await first(db, `UPDATE player_saves SET payload = ?, revision = ?, updated_at = ?
      WHERE player_id = ? AND revision = ? RETURNING payload, revision, updated_at`,
    payload, revision + 1, updatedAt, playerId, revision)
    : await first(db, `INSERT INTO player_saves (player_id, payload, revision, updated_at)
      VALUES (?, ?, 1, ?) ON CONFLICT (player_id) DO NOTHING RETURNING payload, revision, updated_at`,
    playerId, payload, updatedAt);
  return response(row);
}
