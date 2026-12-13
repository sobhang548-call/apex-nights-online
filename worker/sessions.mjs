import { AppError, cookieValue, expireCookie, setCookie } from '../functions/http.mjs';
import { TOKEN_PATTERN, newToken, sha256Hex } from '../functions/passwords.mjs';
import { all, first, run } from './db.mjs';

export const SESSION_COOKIE = '__Host-apex.session';
export const VISITOR_COOKIE = '__Host-apex.visit';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const VISITOR_TTL_SECONDS = 365 * 24 * 60 * 60;

export const sessionCookie = (token) => setCookie(SESSION_COOKIE, token, Math.floor(SESSION_TTL_MS / 1000));
export const clearSessionCookie = () => expireCookie(SESSION_COOKIE);

function tokenFrom(request, name) {
  const value = cookieValue(request, name);
  if (value === null) return null;
  if (!TOKEN_PATTERN.test(value)) throw new AppError('invalid_credentials', 400);
  return value;
}

export async function createSession(db, playerId, now) {
  const token = newToken();
  const digest = await sha256Hex(token);
  const result = await run(db, 'INSERT INTO sessions (token_digest, player_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    digest, playerId, now, now + SESSION_TTL_MS);
  if (result.meta.changes !== 1) throw new AppError('session_unavailable', 503);
  return { token, digest };
}

export async function validateSession(db, request, now = Date.now()) {
  let token;
  try {
    token = tokenFrom(request, SESSION_COOKIE);
  } catch {
    return { state: 'invalid', session: null };
  }
  if (token === null) return { state: 'missing', session: null };
  const digest = await sha256Hex(token);
  const row = await first(db, `SELECT s.token_digest, s.player_id, s.expires_at, s.revoked_at, p.state
    FROM sessions s JOIN players p ON p.id = s.player_id WHERE s.token_digest = ?`, digest);
  if (!row || row.token_digest !== digest || row.revoked_at !== null || row.expires_at <= now) {
    return { state: 'invalid', session: null };
  }
  return { state: 'valid', session: { digest, playerId: row.player_id, expiresAt: row.expires_at, state: row.state } };
}

export async function revokeSession(db, digest, now) {
  const result = await run(db, 'UPDATE sessions SET revoked_at = ? WHERE token_digest = ? AND revoked_at IS NULL', now, digest);
  return result.meta.changes === 1;
}

export async function revokeAllSessions(db, playerId, now) {
  const result = await run(db, 'UPDATE sessions SET revoked_at = ? WHERE player_id = ? AND revoked_at IS NULL', now, playerId);
  return { revoked: result.meta.changes, checked: result.meta.changes, capped: false };
}

export async function listSessions(db, playerId) {
  const rows = await all(db,
    'SELECT created_at, expires_at, revoked_at FROM sessions WHERE player_id = ? ORDER BY created_at DESC LIMIT 20', playerId);
  return rows.map((row) => ({
    created_at: new Date(row.created_at).toISOString(),
    expires_at: new Date(row.expires_at).toISOString(),
    revoked_at: row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
  }));
}

export async function visitorKey(request) {
  let token;
  try {
    token = tokenFrom(request, VISITOR_COOKIE);
  } catch {
    token = null;
  }
  if (token !== null) return { key: await sha256Hex(token), issued: null };
  const fresh = newToken();
  return { key: await sha256Hex(fresh), issued: setCookie(VISITOR_COOKIE, fresh, VISITOR_TTL_SECONDS) };
}
