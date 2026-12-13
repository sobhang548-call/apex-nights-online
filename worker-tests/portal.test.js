import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { turnstileToken } from './turnstile-token.js';

const ORIGIN = 'https://apex-nights.test';
const base = (path, method = 'GET', body, cookie) => ({
  method,
  headers: {
    origin: ORIGIN,
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(cookie ? { cookie } : {}),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const call = (path, method, body, cookie) => exports.default.fetch(`https://apex-nights.test${path}`, base(path, method, body, cookie));
const sessionCookie = (response) => response.headers.get('set-cookie').split(';')[0];
const career = (money = 8500, updatedAt = 1000) => ({
  v: 1,
  money,
  owned: {
    sp320: {
      upgrades: { engine: 1 },
      cosmetics: { paint: '#112233', finish: 'gloss', rimStyle: 'stock', rimColor: '#445566', spoiler: 'none', neon: 'none', rideHeight: 0 },
      invested: 1000,
      paints: ['#112233'],
      rims: ['stock'],
      spoilers: ['none'],
      neons: ['none'],
      fuel: 80,
      damage: 5,
    },
  },
  active: 'sp320',
  completed: [],
  best: {},
  wins: 0,
  races: 0,
  visitedGarage: false,
  timeOfDay: 22,
  position: { x: 0, z: 0, yaw: 0 },
  trapBest: {},
  driftBest: {},
  speedRecord: 0,
  parkourBest: 0,
  jumpBest: 0,
  createdAt: 500,
  updatedAt,
  nav: null,
});

async function register(name = 'driver') {
  const response = await call('/api/register', 'POST', {
    username: name, realName: 'Test Driver', password: 'correct horse battery', turnstileToken: turnstileToken('register'),
  });
  expect(response.status).toBe(201);
  return sessionCookie(response);
}

describe('APEX NIGHTS portal on D1', () => {
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM player_saves').run();
    await env.DB.prepare('DELETE FROM sessions').run();
    await env.DB.prepare('DELETE FROM claims').run();
    await env.DB.prepare('DELETE FROM players').run();
    await env.DB.prepare('DELETE FROM hits').run();
    await env.DB.prepare('DELETE FROM devices').run();
    await env.DB.prepare('DELETE FROM auth_limiter').run();
  });

  it('reports health from the actual Worker', async () => {
    const response = await call('/api/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('registers, authenticates, and protects reads with the session cookie', async () => {
    const cookie = await register();
    const anonymous = await call('/api/save');
    expect(anonymous.status).toBe(401);
    const signed = await call('/api/me', 'GET', undefined, cookie);
    expect(signed.status).toBe(200);
    expect((await signed.json()).user.username).toBe('driver');
    expect(cookie).toMatch(/^__Host-apex\.session=/);
  });

  it('creates, reads, updates, and rejects stale save revisions', async () => {
    const cookie = await register();
    const first = await call('/api/save', 'POST', { revision: null, save: career() }, cookie);
    expect(first.status).toBe(201);
    expect((await first.json()).save.revision).toBe(1);
    const read = await call('/api/save', 'GET', undefined, cookie);
    expect((await read.json()).save.payload.money).toBe(8500);
    const second = await call('/api/save', 'POST', { revision: 1, save: career(9000, 1100) }, cookie);
    expect(second.status).toBe(200);
    expect((await second.json()).save.revision).toBe(2);
    const stale = await call('/api/save', 'POST', { revision: 1, save: career(12000, 1200) }, cookie);
    expect(stale.status).toBe(409);
    expect((await stale.json()).save.payload.money).toBe(9000);
  });

  it('rejects saves that try to carry account settings or invented cars', async () => {
    const cookie = await register();
    const invalid = career();
    invalid.settings = { quality: 'low' };
    const response = await call('/api/save', 'POST', { revision: null, save: invalid }, cookie);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('invalid_save');
  });

  it('does not store an invalid screen height in the device label', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/register`, {
      ...base('/api/register', 'POST', {
        username: 'driver', realName: 'Test Driver', password: 'correct horse battery', turnstileToken: turnstileToken('register'),
        screenWidth: 1920, screenHeight: 100,
      }),
      headers: { ...base('/api/register', 'POST', {
        username: 'driver', realName: 'Test Driver', password: 'correct horse battery', turnstileToken: turnstileToken('register'),
      }).headers, 'user-agent': 'TestBrowser' },
    });
    expect(response.status).toBe(201);
    const row = await env.DB.prepare('SELECT last_device FROM players WHERE username = ?').bind('driver').first();
    expect(row.last_device).not.toContain('1920x100');
  });

  it('rejects unsafe cross-origin account writes', async () => {
    const request = new Request(`${ORIGIN}/api/login`, {
      method: 'POST',
      headers: { origin: 'https://other.example', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'driver', password: 'correct horse battery' }),
    });
    const response = await exports.default.fetch(request);
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe('origin_forbidden');
  });
});
