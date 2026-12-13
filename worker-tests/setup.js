import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeEach, vi } from 'vitest';
import { resetTurnstileTokens } from './turnstile-token.js';

const nativeFetch = globalThis.fetch;
const consumed = new Set();

const turnstileFetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  if (url !== 'https://challenges.cloudflare.com/turnstile/v0/siteverify') return nativeFetch(input, init);
  const body = init.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init.body || ''));
  const token = body.get('response');
  if (token === 'provider-error-token') throw new Error('provider unavailable');
  if (!token || token === 'invalid-token' || consumed.has(token)) {
    return Response.json({ success: false, 'error-codes': ['invalid-input-response'] });
  }
  consumed.add(token);
  if (token === 'hostname-mismatch-token') {
    return Response.json({ success: true, hostname: 'other.example', action: 'login' });
  }
  if (token === 'action-mismatch-token') {
    return Response.json({ success: true, hostname: 'apex-nights.test', action: 'claim' });
  }
  const match = /^test-\d+-(login|register|claim)$/.exec(token || '');
  if (token === 'duplicate-token' || match) {
    return Response.json({
      success: true,
      hostname: 'apex-nights.test',
      action: token === 'duplicate-token' ? 'register' : match[1],
    });
  }
  return Response.json({ success: false, 'error-codes': ['invalid-input-response'] });
};

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  consumed.clear();
  resetTurnstileTokens();
  vi.stubGlobal('fetch', turnstileFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
