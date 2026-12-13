// Per-username fixed-window limiter for the credential routes. The counter lives in
// the database, so it holds across instances and restarts, and every mutation is a
// compare-and-set against the row that was just read: a predicate miss means this
// write did not land and only then is a bounded retry allowed. On an unknown write
// result the request fails closed instead of being replayed.
import { AppError, rows } from './http.mjs';

export const LIMITS = {
  login: { maxAttempts: 10, windowMs: 15 * 60 * 1000 },
  register: { maxAttempts: 5, windowMs: 60 * 60 * 1000 },
  claim: { maxAttempts: 5, windowMs: 60 * 60 * 1000 },
  // The helper is the one route that costs money per message, so its budget is
  // counted by browser rather than by name and is deliberately small.
  helper: { maxAttempts: 12, windowMs: 10 * 60 * 1000 },
  helperSite: { maxAttempts: 100, windowMs: 24 * 60 * 60 * 1000 },
};

const MAX_CAS_ATTEMPTS = 24;

const bucketKey = (scope, username) => `${scope}:${username}`;
const iso = (ms) => new Date(ms).toISOString();

async function readBucket(db, key) {
  return rows(await db.from('auth_limiter')
    .select('key,window_started_at,attempt_count').eq('key', key).limit(1));
}

export async function consume(db, scope, username, now = Date.now()) {
  const limit = LIMITS[scope];
  if (!limit) throw new AppError('limiter_unavailable', 503);
  const key = bucketKey(scope, username);

  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    const found = await readBucket(db, key);

    if (found.length === 0) {
      const inserted = rows(await db.from('auth_limiter').insertIfAbsent({
        key, window_started_at: iso(now), attempt_count: 1,
      }, { onConflict: 'key' }).select('key'));
      if (inserted.length === 1) return { allowed: true };
      continue;
    }

    const row = found[0];
    const startedAt = Date.parse(row.window_started_at);
    const count = row.attempt_count;
    if (typeof row.window_started_at !== 'string' || !Number.isSafeInteger(count) || count < 0) {
      throw new AppError('limiter_unavailable', 503);
    }

    if (!Number.isFinite(startedAt) || now - startedAt >= limit.windowMs) {
      const reset = rows(await db.from('auth_limiter')
        .update({ window_started_at: iso(now), attempt_count: 1 })
        .eq('key', key).eq('window_started_at', row.window_started_at).select('key'));
      if (reset.length === 1) return { allowed: true };
      continue;
    }

    if (count >= limit.maxAttempts) {
      return { allowed: false, retryAfterMs: Math.max(0, startedAt + limit.windowMs - now) };
    }

    const incremented = rows(await db.from('auth_limiter')
      .update({ attempt_count: count + 1 })
      .eq('key', key).eq('window_started_at', row.window_started_at).eq('attempt_count', count)
      .select('key'));
    if (incremented.length === 1) return { allowed: true };
  }

  throw new AppError('limiter_busy', 503);
}

// Deliberately no "reset on successful login": that would let a successful login
// buy unlimited further attempts inside the same window and would overwrite quota
// another concurrent request had just consumed.
