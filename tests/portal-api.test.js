import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_ORIGIN, resolveOrigin } from '../functions/http.mjs';

const oldWindow = globalThis.window;
const oldFetch = globalThis.fetch;
globalThis.window = { location: { hostname: 'localhost', search: '' } };
const { request } = await import('../src/portal-api.js');

test.after(() => {
  globalThis.window = oldWindow;
  globalThis.fetch = oldFetch;
});

test('portal requests use the same-origin Worker API route', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  assert.deepEqual(await request('/api/status'), { ok: true, data: { ok: true } });
  assert.equal(calls[0].url, '/api/status');
  assert.equal(calls[0].init.credentials, 'same-origin');
});

test('trusted origin defaults to the Cloudflare deployment', () => {
  assert.equal(PUBLIC_ORIGIN, 'https://apex-nights-racing.apex-nights.workers.dev');
  assert.equal(resolveOrigin(undefined), PUBLIC_ORIGIN);
  assert.equal(resolveOrigin('https://apex-nights.test/'), 'https://apex-nights.test');
});

test('trusted origin permits HTTP only for exact loopback hosts', () => {
  assert.equal(resolveOrigin('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.equal(resolveOrigin('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(resolveOrigin('http://[::1]:8787'), 'http://[::1]:8787');
  assert.equal(resolveOrigin('http://192.168.1.20:8787'), PUBLIC_ORIGIN);
  assert.equal(resolveOrigin('http://127.0.0.1.example:8787'), PUBLIC_ORIGIN);
  assert.equal(resolveOrigin('https://user:pass@apex-nights.test'), PUBLIC_ORIGIN);
  assert.equal(resolveOrigin('https://apex-nights.test/path'), PUBLIC_ORIGIN);
});
