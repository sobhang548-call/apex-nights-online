import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApplication } from '../functions/routes.mjs';
import { createSession, sessionCookie, SESSION_TTL_MS } from '../functions/sessions.mjs';
import { deleteAccount } from '../functions/track.mjs';
import * as workerSaves from '../worker/saves.mjs';

class MemoryDb {
  tables = { sessions: [], player_saves: [], players: [], races: [], devices: [], hits: [] };
  failTable = '';

  from(table) {
    const tables = this.tables;
    const owner = this;
    const state = { op: 'select', eqs: [], values: null };
    const query = {
      select() { return query; },
      insertIfAbsent(values, options) {
        state.op = 'insert'; state.values = values;
        state.eqs.push([options.onConflict, values[options.onConflict]]);
        return query;
      },
      update(values) { state.op = 'update'; state.values = values; return query; },
      delete() { state.op = 'delete'; return query; },
      eq(key, value) { state.eqs.push([key, value]); return query; },
      limit() { return query; },
      async then(resolve, reject) {
        try {
          const items = tables[table];
          if (owner.failTable === table) throw new Error('forced failure');
          const matches = () => items.filter((row) => state.eqs.every(([key, value]) => row[key] === value));
          if (state.op === 'select') return resolve({ data: matches() });
          if (state.op === 'insert') {
            const exists = items.some((row) => state.eqs.every(([key, value]) => row[key] === value));
            if (exists) return resolve({ data: [] });
            items.push({ ...state.values });
            return resolve({ data: [{ ...state.values }] });
          }
          if (state.op === 'update') {
            const found = matches();
            for (const row of found) Object.assign(row, state.values);
            return resolve({ data: found.map((row) => ({ ...row })) });
          }
          if (state.op === 'delete') {
            const found = matches();
            for (const row of found) items.splice(items.indexOf(row), 1);
            return resolve({ data: found });
          }
          throw new Error('unsupported operation');
        } catch (error) { reject(error); }
      },
    };
    return query;
  }
}

const career = (money, updatedAt) => ({
  v: 1, money, active: 'sp320', owned: { sp320: { upgrades: {}, cosmetics: {}, invested: 0, fuel: 100, damage: 0 } },
  completed: [], best: {}, wins: 0, races: 0, visitedGarage: false, timeOfDay: 18,
  position: { x: 0, z: 0, yaw: 0 }, trapBest: {}, driftBest: {}, speedRecord: 0,
  parkourBest: 0, jumpBest: 0, createdAt: 100, updatedAt,
});

async function fixture() {
  const db = new MemoryDb();
  const app = createApplication({ db, origin: 'https://game.test' });
  const { token } = await createSession(db, 'player-one');
  const headers = { cookie: sessionCookie(token, SESSION_TTL_MS / 1000), origin: 'https://game.test', 'content-type': 'application/json' };
  const call = async (path, body, overrides = {}) => {
    const response = await app({ request: new Request(`https://game.test/functions/v1/app${path}`, {
      method: body ? 'POST' : 'GET', headers: { ...headers, ...overrides }, body: body ? JSON.stringify(body) : undefined,
    }) });
    return { status: response.status, body: await response.json() };
  };
  return { db, call };
}

test('Worker save module exports the shared request-size limit', () => {
  assert.equal(workerSaves.SAVE_LIMIT_BYTES, 65536);
});

test('save API rejects unauthenticated reads and writes', async () => {
  const { call } = await fixture();
  assert.equal((await call('/api/save', null, { cookie: '' })).status, 401);
  assert.equal((await call('/api/save', { revision: null, save: career(1, 100) }, { cookie: '' })).status, 401);
});

test('save API creates, reads and revision-updates only the session account', async () => {
  const { db, call } = await fixture();
  assert.deepEqual(await call('/api/save'), { status: 200, body: { ok: true, save: null } });
  const created = await call('/api/save', { revision: null, save: career(8500, Date.now() + 1000) });
  assert.equal(created.status, 201);
  assert.equal(created.body.save.revision, 1);
  assert.equal(created.body.save.payload.money, 8500);
  assert.equal(db.tables.player_saves.length, 1);
  assert.equal(db.tables.player_saves[0].player_id, 'player-one');

  const read = await call('/api/save');
  assert.equal(read.body.save.revision, 1);
  const updated = await call('/api/save', { revision: 1, save: career(9000, Date.now() + 2000) });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.save.revision, 2);
  assert.equal(updated.body.save.payload.money, 9000);
});

test('stale revision returns a conflict instead of overwriting newer progress', async () => {
  const { call } = await fixture();
  await call('/api/save', { revision: null, save: career(8500, Date.now() + 1000) });
  await call('/api/save', { revision: 1, save: career(9000, Date.now() + 2000) });
  const conflict = await call('/api/save', { revision: 1, save: career(1000, Date.now() + 3000) });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, 'save_conflict');
  assert.equal(conflict.body.save.payload.money, 9000);
  assert.equal(conflict.body.save.revision, 2);
});

test('save API rejects client ownership, settings and untrusted origins', async () => {
  const { db, call } = await fixture();
  const spoofed = await call('/api/save', { revision: null, playerId: 'someone-else', save: career(1, 100) });
  assert.equal(spoofed.status, 400);
  const settings = await call('/api/save', { revision: null, save: { ...career(1, 100), settings: {} } });
  assert.equal(settings.status, 400);
  const origin = await call('/api/save', { revision: null, save: career(1, 100) }, { origin: 'https://evil.test' });
  assert.equal(origin.status, 403);
  assert.equal(db.tables.player_saves.length, 0);
});

test('server preserves bounded save time and rejects timestamp regressions', async () => {
  const { call } = await fixture();
  const created = await call('/api/save', { revision: null, save: career(8500, 1000) });
  assert.equal(created.status, 201);
  assert.equal(created.body.save.payload.updatedAt, 1000);
  const stale = await call('/api/save', { revision: 1, save: career(9000, 100) });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'save_conflict');
  assert.equal(stale.body.save.payload.money, 8500);
  const next = await call('/api/save', { revision: 1, save: career(9000, 2000) });
  assert.equal(next.status, 200);
  assert.equal(next.body.save.payload.updatedAt, 2000);
  assert.ok(next.body.save.payload.updatedAt > created.body.save.payload.updatedAt);
});

test('an older upload does not outrank newer progress made on another offline device', async () => {
  const { call } = await fixture();
  const created = await call('/api/save', { revision: null, save: career(1000, 1000) });
  assert.equal(created.status, 201);
  assert.equal(created.body.save.payload.updatedAt, 1000);
  const newer = await call('/api/save', { revision: 1, save: career(9000, 2000) });
  assert.equal(newer.status, 200);
  assert.equal(newer.body.save.payload.money, 9000);
  assert.equal(newer.body.save.payload.updatedAt, 2000);
  const stale = await call('/api/save', { revision: 2, save: career(2000, 1500) });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.save.payload.money, 9000);
});

test('equal-time divergent payloads conflict instead of overwriting', async () => {
  const { call } = await fixture();
  const stamp = Date.now() + 1000;
  await call('/api/save', { revision: null, save: career(8500, stamp) });
  const current = await call('/api/save');
  const conflict = await call('/api/save', { revision: 1, save: career(9000, current.body.save.payload.updatedAt) });
  assert.equal(conflict.status, 409);
  assert.equal((await call('/api/save')).body.save.payload.money, 8500);
});

test('server bounds future client clock skew before ordering saves', async () => {
  const { call } = await fixture();
  const future = Date.now() + 86400000;
  const created = await call('/api/save', {
    revision: null,
    save: { ...career(8500, future), createdAt: future },
  });
  assert.equal(created.status, 201);
  const after = Date.now();
  assert.ok(created.body.save.payload.createdAt <= after + 300000, JSON.stringify(created.body));
  assert.ok(created.body.save.payload.updatedAt <= after + 300000);
  assert.ok(created.body.save.payload.updatedAt >= created.body.save.payload.createdAt);
});

test('the save schema prevents progress from outliving its player', async () => {
  const sql = await readFile(new URL('../db/player-saves.sql', import.meta.url), 'utf8');
  assert.match(sql, /player_id\s+uuid\s+PRIMARY\s+KEY\s+REFERENCES\s+app\.players\s*\(\s*id\s*\)/i);
});

test('account deletion removes progress before the player and blocks on cleanup failure', async () => {
  const { db, call } = await fixture();
  await call('/api/save', { revision: null, save: career(8500, Date.now() + 1000) });
  db.tables.players.push({ id: 'player-one' });
  db.failTable = 'player_saves';
  await assert.rejects(() => deleteAccount(db, 'player-one'));
  assert.equal(db.tables.players.length, 1);
  assert.equal(db.tables.player_saves.length, 1);
  db.failTable = '';
  assert.equal(await deleteAccount(db, 'player-one'), true);
  assert.equal(db.tables.players.length, 0);
  assert.equal(db.tables.player_saves.length, 0);
});

test('a fresh career write resets progress with an expected revision', async () => {
  const { call } = await fixture();
  await call('/api/save', { revision: null, save: career(50000, 200) });
  const reset = await call('/api/save', { revision: 1, save: career(8500, Date.now() + 10000) });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.save.payload.money, 8500);
  assert.equal(reset.body.save.payload.wins, 0);
});
