import { AppError } from '../functions/http.mjs';
import { first, run } from './db.mjs';

export const LIMITS = {
  login: { maxAttempts: 10, windowMs: 15 * 60 * 1000 },
  register: { maxAttempts: 5, windowMs: 60 * 60 * 1000 },
  claim: { maxAttempts: 5, windowMs: 60 * 60 * 1000 },
  client_error: { maxAttempts: 10, windowMs: 60 * 60 * 1000 },
  client_error_global: { maxAttempts: 300, windowMs: 5 * 60 * 1000 },
  leaderboard_read: { maxAttempts: 120, windowMs: 60 * 1000 },
};

export async function consume(db, scope, identity, now = Date.now()) {
  const limit = LIMITS[scope];
  if (!limit) throw new AppError('limiter_unavailable', 503);
  const key = `${scope}:${identity}`;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const row = await first(db, 'SELECT window_started_at, attempt_count FROM auth_limiter WHERE key = ?', key);
    if (!row) {
      const inserted = await run(db, 'INSERT INTO auth_limiter (key, window_started_at, attempt_count) VALUES (?, ?, 1) ON CONFLICT (key) DO NOTHING', key, now);
      if (inserted.meta.changes === 1) return { allowed: true };
      continue;
    }
    if (!Number.isSafeInteger(row.window_started_at) || !Number.isSafeInteger(row.attempt_count) || row.attempt_count < 0) {
      throw new AppError('limiter_unavailable', 503);
    }
    if (now - row.window_started_at >= limit.windowMs) {
      const reset = await run(db, 'UPDATE auth_limiter SET window_started_at = ?, attempt_count = 1 WHERE key = ? AND window_started_at = ?',
        now, key, row.window_started_at);
      if (reset.meta.changes === 1) return { allowed: true };
      continue;
    }
    if (row.attempt_count >= limit.maxAttempts) {
      return { allowed: false, retryAfterMs: row.window_started_at + limit.windowMs - now };
    }
    const incremented = await run(db, `UPDATE auth_limiter SET attempt_count = attempt_count + 1
      WHERE key = ? AND window_started_at = ? AND attempt_count = ?`, key, row.window_started_at, row.attempt_count);
    if (incremented.meta.changes === 1) return { allowed: true };
  }
  throw new AppError('limiter_busy', 503);
}
