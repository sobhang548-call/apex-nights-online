// Sessions: a 32-byte opaque token lives in the browser cookie; the database only
// ever holds its SHA-256 digest, the player id and the timestamps. The clear-text
// token is never stored and never logged.
//
// Visitors: the same shape for people who open the site without signing in, so the
// owner can count them without keeping a raw device identifier.
import { AppError, cookieValue, expireCookie, rows, setCookie } from './http.mjs';
import { TOKEN_PATTERN, newToken, sha256Hex } from './passwords.mjs';

export const SESSION_COOKIE = '__Host-apex.session';
export const VISITOR_COOKIE = '__Host-apex.visit';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const VISITOR_TTL_SECONDS = 365 * 24 * 60 * 60;

export function sessionCookie(token, maxAgeSeconds) {
  return setCookie(SESSION_COOKIE, token, maxAgeSeconds);
}

export function clearSessionCookie() {
  return expireCookie(SESSION_COOKIE);
}

function tokenFrom(request, name) {
  const value = cookieValue(request, name);
  if (value === null) return null;
  if (!TOKEN_PATTERN.test(value)) throw new AppError('invalid_credentials', 400);
  return value;
}

export async function createSession(db, playerId, now = Date.now()) {
  const token = newToken();
  const digest = await sha256Hex(token);
  const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
  const created = rows(await db.from('sessions').insertIfAbsent({
    token_digest: digest, player_id: playerId,
    created_at: new Date(now).toISOString(), expires_at: expiresAt,
  }, { onConflict: 'token_digest' }).select('token_digest'));
  // A 32-byte random collision is not a realistic path; if it ever happens the
  // existing session is left untouched rather than overwritten.
  if (created.length !== 1) throw new AppError('session_unavailable', 503);
  return { token, digest, expiresAt };
}

// Re-checked on every request: cookie present -> digest lookup -> not revoked and
// not expired. States: missing | invalid | valid.
export async function validateSession(db, request, now = Date.now()) {
  let token = null;
  try {
    token = tokenFrom(request, SESSION_COOKIE);
  } catch {
    return { state: 'invalid', session: null };
  }
  if (token === null) return { state: 'missing', session: null };
  const digest = await sha256Hex(token);
  const found = rows(await db.from('sessions')
    .select('token_digest,player_id,expires_at,revoked_at').eq('token_digest', digest).limit(1));
  if (found.length !== 1) return { state: 'invalid', session: null };
  const row = found[0];
  if (row.token_digest !== digest || typeof row.player_id !== 'string') return { state: 'invalid', session: null };
  if (row.revoked_at != null) return { state: 'invalid', session: null };
  const expiresAt = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return { state: 'invalid', session: null };
  return { state: 'valid', session: { digest, playerId: row.player_id, expiresAt } };
}

export async function revokeSession(db, digest, now = Date.now()) {
  const revoked = rows(await db.from('sessions')
    .update({ revoked_at: new Date(now).toISOString() }).eq('token_digest', digest).select('token_digest'));
  return revoked.length === 1;
}

const REVOKE_MAX = 50;
const SESSION_DETAIL_MAX = 20;

// Force-sign-out. The digests are read by player id and each one revoked on its own
// primary key, because this client cannot express "where revoked_at is null" — an
// already-dead row simply reports no write and is skipped.
export async function revokeAllSessions(db, playerId, now = Date.now()) {
  const found = rows(await db.from('sessions')
    .select('token_digest,revoked_at').eq('player_id', playerId).limit(REVOKE_MAX));
  let revoked = 0;
  for (const row of found) {
    if (row.revoked_at !== null || typeof row.token_digest !== 'string') continue;
    if (await revokeSession(db, row.token_digest, now)) revoked += 1;
  }
  // A full read means there may be older rows left; `checked` tells the caller
  // whether the sweep covered everything that was found.
  return { revoked, checked: found.length, capped: found.length === REVOKE_MAX };
}

// Nothing secret: the clear-text token is not stored, so a digest is never returned.
export async function listSessions(db, playerId) {
  return rows(await db.from('sessions')
    .select('created_at,expires_at,revoked_at').eq('player_id', playerId)
    .order('created_at', { ascending: false }).range(0, SESSION_DETAIL_MAX - 1));
}

// Returns { key, issued } where `issued` is a fresh visitor cookie the caller must
// send back, or null when the browser already carries a usable one.
export async function visitorKey(request, now = Date.now()) {
  let token = null;
  try {
    token = tokenFrom(request, VISITOR_COOKIE);
  } catch {
    token = null;
  }
  if (token !== null) return { key: await sha256Hex(token), issued: null };
  const fresh = newToken();
  return { key: await sha256Hex(fresh), issued: setCookie(VISITOR_COOKIE, fresh, VISITOR_TTL_SECONDS) };
}
