import { AppError } from '../functions/http.mjs';
import { DEFAULT_ACCESS, DEFAULT_TUNING, normalizeAccess, normalizeTuning } from '../functions/controls.mjs';
import { all, run } from './db.mjs';

export async function readSettings(db) {
  const rows = await all(db, "SELECT key, value FROM settings WHERE key IN ('access', 'tuning')");
  const parse = (key, fallback, normalize) => {
    const raw = rows.find((row) => row.key === key)?.value;
    try {
      return typeof raw === 'string' && new TextEncoder().encode(raw).length <= 4096
        ? normalize(JSON.parse(raw)) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    access: parse('access', DEFAULT_ACCESS, normalizeAccess),
    tuning: parse('tuning', DEFAULT_TUNING, normalizeTuning),
  };
}

export async function writeSettings(db, patch, now = Date.now()) {
  const entries = [];
  if (patch?.access !== undefined) entries.push(['access', JSON.stringify(normalizeAccess(patch.access))]);
  if (patch?.tuning !== undefined) entries.push(['tuning', JSON.stringify(normalizeTuning(patch.tuning))]);
  if (entries.length === 0) throw new AppError('invalid_input', 400);
  for (const [key, value] of entries) {
    await run(db, `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, key, value, now);
  }
  return readSettings(db);
}
