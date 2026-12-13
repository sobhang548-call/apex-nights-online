import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { turnstileToken } from './turnstile-token.js';

const ORIGIN = 'https://apex-nights.test';
const PASSWORD = 'correct horse battery';
const HASH = 'a'.repeat(64);
const diagnostic = () => ({
  name: 'TypeError',
  messageHash: HASH,
  stack: ['src/main.js:93:18'],
  screen: 'boot',
  version: '2.3.0',
});

function requestFor(path, method = 'GET', body, cookie, headers = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const call = (path, method = 'GET', body, cookie, headers) =>
  exports.default.fetch(requestFor(path, method, body, cookie, headers));
const cookieFrom = (response, name = '__Host-apex.visit') => response.headers.get('set-cookie')?.split(';')[0];
const account = (username, action, extra = {}) => ({
  username,
  realName: 'Test Driver',
  password: PASSWORD,
  turnstileToken: turnstileToken(action),
  ...extra,
});

describe('account protection and private browser diagnostics', () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM player_saves'),
      env.DB.prepare('DELETE FROM sessions'),
      env.DB.prepare('DELETE FROM claims'),
      env.DB.prepare('DELETE FROM players'),
      env.DB.prepare('DELETE FROM auth_limiter'),
    ]);
  });

  it('requires Turnstile on registration, login, and owner claim before account work', async () => {
    for (const [path, body] of [
      ['/api/register', { username: 'driver', realName: 'Test Driver', password: PASSWORD }],
      ['/api/login', { username: 'driver', password: PASSWORD }],
      ['/api/claim-owner', { username: 'owner', realName: 'Site Owner', password: PASSWORD }],
    ]) {
      const response = await call(path, 'POST', body);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('turnstile_required');
    }
    expect((await env.DB.prepare('SELECT COUNT(*) AS count FROM players').first()).count).toBe(0);
  });

  it('rejects failed, duplicated, hostname-mismatched, and action-mismatched challenges', async () => {
    for (const token of ['invalid-token', 'hostname-mismatch-token', 'action-mismatch-token']) {
      const response = await call('/api/login', 'POST', { username: 'driver', password: PASSWORD, turnstileToken: token });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('turnstile_failed');
    }
    const first = await call('/api/register', 'POST', account('firstdriver', 'register', { turnstileToken: 'duplicate-token' }));
    expect(first.status).toBe(201);
    const second = await call('/api/register', 'POST', account('seconddriver', 'register', { turnstileToken: 'duplicate-token' }));
    expect(second.status).toBe(400);
    expect((await second.json()).error).toBe('turnstile_failed');
    expect((await env.DB.prepare('SELECT COUNT(*) AS count FROM players').first()).count).toBe(1);
  });

  it('creates, logs in, and claims the owner only with matching successful challenges', async () => {
    const registered = await call('/api/register', 'POST', account('driver', 'register'));
    expect(registered.status).toBe(201);
    const login = await call('/api/login', 'POST', { username: 'driver', password: PASSWORD, turnstileToken: turnstileToken('login') });
    expect(login.status).toBe(200);
    const claimed = await call('/api/claim-owner', 'POST', account('owner', 'claim'));
    expect(claimed.status).toBe(201);
    expect((await claimed.json()).admin).toBe(true);
  });

  it('accepts a hashed diagnostic and writes only structured allowlisted logs', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const response = await call('/api/client-error', 'POST', diagnostic());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(cookieFrom(response)).toMatch(/^__Host-apex\.visit=/);
    expect(log).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(log.mock.calls[0][0]);
    expect(entry).toMatchObject({ event: 'client_error', ...diagnostic() });
    expect(entry.receivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(entry).not.toHaveProperty('message');
    expect(entry).not.toHaveProperty('playerId');
  });

  it('rejects forbidden diagnostic fields and oversized payloads without logging them', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    for (const key of ['username', 'playerId', 'save', 'cookie', 'password', 'token', 'message', 'url']) {
      const response = await call('/api/client-error', 'POST', { ...diagnostic(), [key]: 'private' });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('invalid_client_error');
    }
    const oversized = await call('/api/client-error', 'POST', { ...diagnostic(), padding: 'x'.repeat(5000) });
    expect(oversized.status).toBe(413);
    expect(log).not.toHaveBeenCalled();
  });

  it('keeps error beacons same-origin and rejects non-POST requests', async () => {
    const crossOrigin = await call('/api/client-error', 'POST', diagnostic(), undefined, { origin: 'https://other.example' });
    expect(crossOrigin.status).toBe(403);
    expect((await crossOrigin.json()).error).toBe('origin_forbidden');
    const get = await call('/api/client-error');
    expect(get.status).toBe(405);
  });

  it('rate-limits error beacons by hashed visitor without storing an IP address', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const first = await call('/api/client-error', 'POST', diagnostic());
    expect(first.status).toBe(200);
    const cookie = cookieFrom(first);
    for (let attempt = 1; attempt < 10; attempt += 1) {
      expect((await call('/api/client-error', 'POST', diagnostic(), cookie)).status).toBe(200);
    }
    const limited = await call('/api/client-error', 'POST', diagnostic(), cookie);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    const rows = await env.DB.prepare('SELECT key FROM auth_limiter').all();
    expect(rows.results).toHaveLength(2);
    expect(rows.results.some((row) => /^client_error:[a-f0-9]{64}$/.test(row.key))).toBe(true);
    expect(rows.results.some((row) => row.key === 'client_error_global:global')).toBe(true);
  });
});
