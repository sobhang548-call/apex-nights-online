// HTTP plumbing for the APEX NIGHTS account portal: fixed trusted origin, bounded
// JSON reads, stable application errors and the two application cookies.
//
// Application identity comes only from this app's own session check against the
// database. No platform identity, Host header or browser-supplied player id is
// ever used to authorize anything.

// Fixed public HTTPS origin of the published site (a site constant, not a secret).
// The origin check never reads the request's Host or Forwarded headers.
export const PUBLIC_ORIGIN = 'https://apex-nights-racing.apex-nights.workers.dev';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function resolveOrigin(configured) {
  if (typeof configured !== 'string') return PUBLIC_ORIGIN;
  let url;
  try {
    url = new URL(configured);
  } catch {
    return PUBLIC_ORIGIN;
  }
  if (url.protocol === 'http:') {
    if (!LOOPBACK_HOSTS.has(url.hostname)) return PUBLIC_ORIGIN;
  } else if (url.protocol !== 'https:') {
    return PUBLIC_ORIGIN;
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return PUBLIC_ORIGIN;
  return url.origin;
}

export const BODY_LIMIT_BYTES = 8192;

export class AppError extends Error {
  constructor(code, status) {
    super(code);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
  }
}

const NO_STORE = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' };

export function json(value, status = 200, extra = {}) {
  return Response.json(value, { status, headers: { ...NO_STORE, ...extra } });
}

export function errorJson(code, status, extra = {}) {
  return json({ error: code }, status, extra);
}

// The gateway replaces the logical `app` segment with the deployment's physical
// function name, and the provider may already have stripped /functions/v1.
export function applicationPath(request) {
  const match = new URL(request.url).pathname
    .match(/^\/(?:functions\/v1\/)?(?:app|app-d[0-9a-f]{32})(\/.*)?$/);
  if (!match) throw new AppError('not_found', 404);
  return match[1] || '/';
}

// Unsafe methods must come from the fixed origin — the second line of defence
// behind SameSite=Lax cookies.
export function requireTrustedOrigin(request, origin) {
  const trusted = resolveOrigin(origin);
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
  if (request.headers.get('origin') !== trusted) throw new AppError('origin_forbidden', 403);
}

// Bound by the bytes actually streamed, never by Content-Length.
export async function readJson(request, maxBytes = BODY_LIMIT_BYTES) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    throw new AppError('invalid_input', 400);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new AppError('invalid_input', 400);
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw new AppError('payload_too_large', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new AppError('invalid_input', 400);
  }
}

export async function readEmpty(request) {
  if (request.headers.get('content-length')) return readJson(request);
  return {};
}

// Database results become application results: provider detail stays server-side.
export function rows(result) {
  if (result?.error || !Array.isArray(result?.data)) throw new AppError('database_unavailable', 503);
  return result.data;
}

export function exactCount(result) {
  if (result?.error || !Number.isSafeInteger(result?.count) || result.count < 0) {
    throw new AppError('database_unavailable', 503);
  }
  return result.count;
}

// Single cookie value from the Cookie header; duplicates or oversized headers are
// rejected rather than guessed at.
export function cookieValue(request, name, maxTotal = 8192) {
  const header = request.headers.get('cookie') ?? '';
  if (!header) return null;
  if (header.length > maxTotal) throw new AppError('invalid_cookie', 400);
  const values = [];
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const at = trimmed.indexOf('=');
    if (at < 1) continue;
    if (trimmed.slice(0, at).trim() === name) values.push(trimmed.slice(at + 1));
  }
  if (values.length === 0) return null;
  if (values.length > 1) throw new AppError('invalid_cookie', 400);
  return values[0];
}

export function setCookie(name, value, maxAgeSeconds) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function expireCookie(name) {
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
