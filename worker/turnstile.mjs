import { AppError } from '../functions/http.mjs';

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const ACTIONS = new Set(['login', 'register', 'claim']);
const RESPONSE_LIMIT_BYTES = 16384;

async function readResult(response) {
  if (!response.ok || !response.body) throw new Error('Siteverify unavailable');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > RESPONSE_LIMIT_BYTES) {
        await reader.cancel();
        throw new Error('Siteverify response too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

export async function verifyTurnstile({
  secret, token, action, hostname, fetchImpl = fetch, timeoutMs = 5000,
}) {
  if (typeof secret !== 'string' || !secret || secret.length > 4096 || /[\u0000-\u0020\u007f]/.test(secret)) {
    throw new AppError('turnstile_unavailable', 503);
  }
  if (typeof token !== 'string' || !token || token.length > 2048 || /[\u0000-\u0020\u007f]/.test(token)) {
    throw new AppError('turnstile_required', 400);
  }
  if (!ACTIONS.has(action) || typeof hostname !== 'string' || !hostname || hostname.length > 253) {
    throw new AppError('turnstile_unavailable', 503);
  }
  const body = new URLSearchParams({ secret, response: token });
  let result;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: controller.signal,
    });
    result = await readResult(response);
  } catch {
    throw new AppError('turnstile_unavailable', 503);
  } finally {
    clearTimeout(timer);
  }
  if (!result || result.success !== true
    || typeof result.hostname !== 'string' || result.hostname.toLowerCase() !== hostname.toLowerCase()
    || result.action !== action) {
    throw new AppError('turnstile_failed', 400);
  }
  return true;
}
