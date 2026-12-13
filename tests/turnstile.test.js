import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyTurnstile } from '../worker/turnstile.mjs';

const HOSTNAME = 'apex-nights.test';
const SECRET = 'test-only-secret';
const success = (overrides = {}) => ({
  success: true,
  hostname: HOSTNAME,
  action: 'login',
  challenge_ts: '2026-11-26T00:00:00Z',
  ...overrides,
});
const verify = (token, options = {}) => verifyTurnstile({
  secret: SECRET,
  token,
  action: 'login',
  hostname: HOSTNAME,
  fetchImpl: async () => Response.json(success()),
  ...options,
});

test('Turnstile fails closed without a server secret and makes no provider request', async () => {
  let calls = 0;
  await assert.rejects(verify('token', {
    secret: '',
    fetchImpl: async () => { calls += 1; return Response.json(success()); },
  }), { code: 'turnstile_unavailable' });
  assert.equal(calls, 0);
});

test('Turnstile rejects missing, blank, oversized, and control-character tokens locally', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return Response.json(success()); };
  for (const token of [undefined, null, '', ' ', 'a'.repeat(2049), 'abc\nxyz']) {
    await assert.rejects(verify(token, { fetchImpl }), { code: 'turnstile_required' });
  }
  assert.equal(calls, 0);
});

test('Turnstile posts the secret and token to Siteverify and accepts exact hostname and action', async () => {
  let request;
  const fetchImpl = async (url, init) => {
    request = { url, init };
    return Response.json(success());
  };
  assert.equal(await verify('single-use-token', { fetchImpl }), true);
  assert.equal(request.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(request.init.method, 'POST');
  assert.match(request.init.headers['content-type'], /^application\/x-www-form-urlencoded/);
  assert.equal(request.init.body.get('secret'), SECRET);
  assert.equal(request.init.body.get('response'), 'single-use-token');
  assert.ok(request.init.signal instanceof AbortSignal);
});

test('Turnstile rejects provider failures, hostname mismatches, and action mismatches', async () => {
  for (const result of [
    { success: false, 'error-codes': ['invalid-input-response'] },
    success({ hostname: 'other.example' }),
    success({ action: 'register' }),
    { ...success(), success: 'true' },
  ]) {
    await assert.rejects(verify('token', {
      fetchImpl: async () => Response.json(result),
    }), { code: 'turnstile_failed' });
  }
});

test('Turnstile rejects unavailable, non-JSON, and oversized provider responses', async () => {
  for (const fetchImpl of [
    async () => { throw new Error('network unavailable'); },
    async () => new Response('no', { status: 502 }),
    async () => new Response('{not json', { status: 200 }),
    async () => Response.json({ ...success(), padding: 'x'.repeat(17000) }),
  ]) {
    await assert.rejects(verify('token', { fetchImpl }), { code: 'turnstile_unavailable' });
  }
});

test('Turnstile aborts a provider request that exceeds its deadline', async () => {
  const fetchImpl = async (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  });
  await assert.rejects(verify('token', { fetchImpl, timeoutMs: 10 }), { code: 'turnstile_unavailable' });
});
