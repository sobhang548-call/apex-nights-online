import { env, exports } from 'cloudflare:workers';
import { abortAllDurableObjects, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeServerMessage } from '../src/online-protocol.js';
import { createSession, sessionCookie } from '../worker/sessions.mjs';

const ORIGIN = 'https://apex-nights.test';
const sockets = new Set();

async function player(username) {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO players
    (id, username, password_salt, password_hash, password_iterations, created_at, last_seen_at)
    VALUES (?, ?, 'unused', 'unused', 1, ?, ?)`).bind(id, username, now, now).run();
  const session = await createSession(env.DB, id, now);
  return { id, username, cookie: sessionCookie(session.token) };
}

async function career(playerId, completed = []) {
  const now = Date.now();
  const payload = {
    v: 1, money: 8500, active: 'sp320',
    owned: { sp320: { upgrades: { engine: 1 }, cosmetics: { paint: '#2f6fa8' }, invested: 0, fuel: 100, damage: 0 } },
    completed, best: {}, wins: 0, races: 0, visitedGarage: false,
    timeOfDay: 18.35, position: { x: -640, z: 402, yaw: 0 },
    trapBest: {}, driftBest: {}, speedRecord: 0, parkourBest: 0, jumpBest: 0,
    createdAt: 100, updatedAt: now,
  };
  await env.DB.prepare('INSERT INTO player_saves (player_id, payload, revision, updated_at) VALUES (?, ?, 1, ?)')
    .bind(playerId, JSON.stringify(payload), now).run();
}

async function connect(cookie, code, origin = ORIGIN) {
  const response = await exports.default.fetch(new Request(`${ORIGIN}/api/rooms/${code}/live`, {
    headers: {
      origin,
      upgrade: 'websocket',
      connection: 'Upgrade',
      ...(cookie ? { cookie } : {}),
    },
  }));
  if (response.status !== 101) throw new Error(`Room upgrade failed (${response.status}): ${await response.text()}`);
  const ws = response.webSocket;
  ws.accept();
  sockets.add(ws);
  const messages = [];
  ws.addEventListener('message', (event) => { messages.push(JSON.parse(event.data)); });
  return {
    ws,
    messages,
    send(body) { ws.send(JSON.stringify(body)); },
    async wait(type, predicate = () => true, timeout = 1000) {
      await vi.waitFor(() => expect(messages.some((message) => message.type === type && predicate(message)), JSON.stringify(messages)).toBe(true), { timeout });
      return messages.find((message) => message.type === type && predicate(message));
    },
    async waitNew(type, predicate = () => true, start = messages.length) {
      await vi.waitFor(() => expect(messages.slice(start).some((message) => message.type === type && predicate(message)), JSON.stringify(messages)).toBe(true));
      return messages.slice(start).find((message) => message.type === type && predicate(message));
    },
  };
}

async function createRoom(cookie) {
  const response = await exports.default.fetch(new Request(`${ORIGIN}/api/rooms`, {
    method: 'POST',
    headers: { origin: ORIGIN, cookie },
  }));
  expect(response.status).toBe(201);
  return (await response.json()).code;
}

async function snapshot(cookie, code) {
  const response = await exports.default.fetch(new Request(`${ORIGIN}/api/rooms/${code}`, {
    headers: { origin: ORIGIN, cookie },
  }));
  return { response, body: await response.json() };
}

async function upgrade(cookie, code) {
  return exports.default.fetch(new Request(`${ORIGIN}/api/rooms/${code}/live`, {
    headers: { origin: ORIGIN, upgrade: 'websocket', connection: 'Upgrade', ...(cookie ? { cookie } : {}) },
  }));
}

async function seedPersistedRoom(code, room) {
  const stub = env.RACE_ROOM.getByName(code);
  await runInDurableObject(stub, async (_instance, state) => {
    state.storage.sql.exec('INSERT INTO room_state (id, payload) VALUES (1, ?)', JSON.stringify({ ...room, code }));
  });
}

async function persistedRoom(code) {
  const stub = env.RACE_ROOM.getByName(code);
  return runInDurableObject(stub, async (_instance, state) => {
    const row = state.storage.sql.exec('SELECT payload FROM room_state WHERE id = 1').one();
    return row ? JSON.parse(row.payload) : null;
  });
}

function state(x) {
  return { type: 'state', x, y: 0, z: 12, yaw: 0.5, speed: 42 };
}

function finish(timeMs, position) {
  return { type: 'finish', timeMs, position, bestLapMs: timeMs - 1000 };
}

async function readyAndBegin(...drivers) {
  for (const driver of drivers) {
    const sequence = driver.messages.filter((message) => message.type === 'room').at(-1)?.seq ?? -1;
    driver.send({ type: 'ready', ready: true });
    await driver.wait('room', (message) => message.seq > sequence);
  }
  drivers[0].send({ type: 'begin' });
  await Promise.all(drivers.map((driver) => driver.wait('room', (message) => message.room.status === 'roam')));
}

async function startRace(drivers, raceId = 'downtown') {
  drivers[0].send({ type: 'race', raceId });
  return Promise.all(drivers.map((driver) => driver.wait('start')));
}

async function sendRacingState(socket, code, lap, gateIdx, x) {
  const stub = env.RACE_ROOM.getByName(code);
  await runInDurableObject(stub, async (_instance, state) => {
    for (const ws of state.getWebSockets()) {
      const attached = ws.deserializeAttachment();
      ws.serializeAttachment({ ...attached, lastStateAt: 0 });
    }
  });
  const start = socket.messages.length;
  socket.send({ ...state(x), lap, gateIdx });
  return socket.waitNew('state', (message) => message.lap === lap && message.gateIdx === gateIdx, start);
}

async function reachFinalGate(socket, code, laps = 2, gateCount = 4) {
  let lap = 1;
  let gateIdx = 0;
  let x = 50;
  while (lap < laps || gateIdx < gateCount - 1) {
    gateIdx += 1;
    if (gateIdx === gateCount) {
      lap += 1;
      gateIdx = 0;
    }
    x += 10;
    await sendRacingState(socket, code, lap, gateIdx, x);
  }
}

async function waitClose(ws) {
  let closed;
  ws.addEventListener('close', (event) => { closed = event; }, { once: true });
  await vi.waitFor(() => expect(ws.readyState).toBe(3));
  return closed;
}

describe('APEX NIGHTS tower online race rooms', () => {
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM player_saves').run();
    await env.DB.prepare('DELETE FROM sessions').run();
    await env.DB.prepare('DELETE FROM players').run();
  });

  afterEach(async () => {
    for (const ws of sockets) ws.close();
    sockets.clear();
    await abortAllDurableObjects();
  });

  it('rejects anonymous and foreign-origin WebSocket upgrades', async () => {
    const anonymous = await upgrade(null, 'ABC234');
    expect(anonymous.status).toBe(401);
    const guest = await player('origincheck');
    const foreign = await exports.default.fetch(new Request(`${ORIGIN}/api/rooms/ABC234/live`, {
      headers: { origin: 'https://other.example', upgrade: 'websocket', connection: 'Upgrade', cookie: guest.cookie },
    }));
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual({ error: 'origin_forbidden' });
  });

  it('reserves the authenticated creator as disconnected Player 1 before WebSocket join', async () => {
    const host = await player('roomhost');
    const guest = await player('roomguest');
    const code = await createRoom(host.cookie);
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);

    const before = await snapshot(host.cookie, code);
    expect(before.response.status).toBe(200);
    expect(before.body.room).toMatchObject({
      code, hostId: host.id, status: 'lobby', raceId: null, laps: null,
      players: [{ id: host.id, number: 1, slot: 0, connected: false, ready: false }],
    });
    expect(before.body.room).not.toHaveProperty('nextNumber');

    const socket = await connect(host.cookie, code);
    const welcome = await socket.wait('welcome');
    expect(decodeServerMessage(JSON.stringify(welcome))).toEqual(welcome);
    expect(welcome.room.players[0]).toMatchObject({ id: host.id, number: 1, slot: 0, connected: true });

    const guestSocket = await connect(guest.cookie, code);
    const guestWelcome = await guestSocket.wait('welcome');
    expect(guestWelcome.room.players.map((item) => item.number)).toEqual([1, 2]);
  });

  it('treats an empty persisted legacy lobby as absent for snapshots and reconnects', async () => {
    const code = 'EMPTY2';
    const guest = await player('emptyLegacyGuest');
    const now = Date.now();
    await seedPersistedRoom(code, {
      hostId: null,
      status: 'lobby',
      raceId: null,
      laps: null,
      players: [],
      sequence: 0,
      createdAt: now - 1000,
      updatedAt: now - 500,
      startedAt: null,
      startAt: null,
      seed: null,
      expiresAt: now + 600000,
    });

    const before = await snapshot(guest.cookie, code);
    expect(before.response.status).toBe(404);
    expect(before.body).toEqual({ error: 'room_not_found' });

    const socket = await connect(guest.cookie, code);
    const welcome = await socket.wait('welcome');
    expect(decodeServerMessage(JSON.stringify(welcome))).toEqual(welcome);
    expect(welcome.room).toMatchObject({
      hostId: guest.id,
      status: 'lobby',
      players: [{ id: guest.id, number: 1, slot: 0, connected: true }],
    });
  });

  it.each([
    ['racing', 'racing'],
    ['finished', 'results'],
  ])('recovers a hostless legacy %s room on reconnect', async (status, expectedStatus) => {
    const code = status === 'racing' ? 'LGHST2' : 'LGHST3';
    const host = await player('recoveredHost');
    const duplicate = await player('recoveredDuplicate');
    const third = await player('recoveredThird');
    const fifth = await player('recoveredFifth');
    const now = Date.now();
    const legacyPlayer = (driver, number, slot) => ({
      id: driver.id,
      username: driver.username,
      number,
      slot,
      carId: 'sp320',
      ready: true,
      result: status === 'finished'
        ? { timeMs: 62000 + slot * 1000, position: slot + 1, bestLapMs: 60000 + slot * 1000 }
        : null,
      lastState: null,
      roamPose: null,
    });
    await seedPersistedRoom(code, {
      hostId: null,
      status,
      raceId: 'downtown',
      laps: 2,
      players: [
        legacyPlayer(third, 3, 0),
        legacyPlayer(host, 2, 1),
        legacyPlayer(duplicate, 2, 2),
        legacyPlayer(fifth, 5, 3),
      ],
      nextNumber: 6,
      sequence: 8,
      createdAt: now - 2000,
      updatedAt: now - 1000,
      startedAt: now - 10000,
      startAt: now - 7000,
      seed: 42,
      expiresAt: now + 600000,
    });

    const before = await snapshot(host.cookie, code);
    expect(before.response.status).toBe(200);
    expect(before.body.room).toMatchObject({
      hostId: host.id, status: expectedStatus, raceId: 'downtown', laps: 2,
    });
    const expectedNumbers = [[third.id, 3], [host.id, 1], [duplicate.id, 2], [fifth.id, 4]];
    expect(before.body.room.players.map((item) => [item.id, item.number])).toEqual(expectedNumbers);
    expect(decodeServerMessage(JSON.stringify({
      type: 'room', seq: before.body.room.sequence, room: before.body.room,
    }))).toEqual({ type: 'room', seq: before.body.room.sequence, room: before.body.room });

    const observer = await connect(third.cookie, code);
    const observerWelcome = await observer.wait('welcome');
    expect(decodeServerMessage(JSON.stringify(observerWelcome))).toEqual(observerWelcome);
    expect(observerWelcome.room).toMatchObject({ hostId: host.id, status: expectedStatus });
    expect(observerWelcome.room.players.map((item) => [item.id, item.number])).toEqual(expectedNumbers);

    const socket = await connect(host.cookie, code);
    const welcome = await socket.wait('welcome');
    expect(decodeServerMessage(JSON.stringify(welcome))).toEqual(welcome);
    expect(welcome.room).toMatchObject({ hostId: host.id, status: expectedStatus });
    expect(welcome.room.players.map((item) => [item.id, item.number])).toEqual(expectedNumbers);
    expect(await persistedRoom(code)).toMatchObject({ hostId: host.id, nextNumber: 6 });

    if (expectedStatus === 'racing') {
      socket.send(state(73));
      expect(await socket.wait('state', (message) => message.playerId === host.id)).toMatchObject({ x: 73 });
      const current = await snapshot(host.cookie, code);
      expect(current.body.room.status).toBe('racing');
      expect(current.body.room.players.find((item) => item.id === host.id).lastState).toMatchObject({ x: 73 });
      expect(decodeServerMessage(JSON.stringify({
        type: 'room', seq: current.body.room.sequence, room: current.body.room,
      }))).toEqual({ type: 'room', seq: current.body.room.sequence, room: current.body.room });
    } else {
      socket.send({ type: 'return' });
      const roaming = await socket.wait('room', (message) => message.room.status === 'roam');
      expect(decodeServerMessage(JSON.stringify(roaming))).toEqual(roaming);
      expect(roaming.room).toMatchObject({
        hostId: host.id, status: 'roam', raceId: null, laps: null, startedAt: null, startAt: null, seed: null,
      });
      expect(roaming.room.players.every((item) => item.result === null && item.lastState === null)).toBe(true);
    }
  });

  it('normalizes a legacy lobby on read and reconnect before assigning the next player number', async () => {
    const code = 'LEGACY';
    const host = await player('legacyHost');
    const guest = await player('legacyGuest');
    const now = Date.now();
    await seedPersistedRoom(code, {
      hostId: host.id,
      status: 'lobby',
      raceId: 'dockside',
      laps: 1,
      players: [
        { id: guest.id, username: guest.username, slot: 0, carId: 'sp320', ready: false, result: null, lastState: null },
        { id: host.id, username: host.username, slot: 1, carId: 's13', ready: true, result: null, lastState: null },
      ],
      sequence: 4,
      createdAt: now - 1000,
      updatedAt: now - 500,
      startedAt: null,
      startAt: null,
      seed: null,
      expiresAt: now + 600000,
    });

    const before = await snapshot(host.cookie, code);
    expect(before.response.status).toBe(200);
    expect(before.body.room).toMatchObject({
      hostId: host.id, status: 'lobby', raceId: null, laps: null,
      players: [
        { id: guest.id, number: 2, slot: 0, roamPose: null },
        { id: host.id, number: 1, slot: 1, roamPose: null },
      ],
    });
    expect(before.body.room).not.toHaveProperty('nextNumber');
    expect(decodeServerMessage(JSON.stringify({
      type: 'room', seq: before.body.room.sequence, room: before.body.room,
    }))).toEqual({ type: 'room', seq: before.body.room.sequence, room: before.body.room });

    const hostSocket = await connect(host.cookie, code);
    const welcome = await hostSocket.wait('welcome');
    expect(decodeServerMessage(JSON.stringify(welcome))).toEqual(welcome);
    expect(welcome.room.players.map((item) => [item.id, item.number, item.slot])).toEqual([
      [guest.id, 2, 0], [host.id, 1, 1],
    ]);
    const normalized = await persistedRoom(code);
    expect(normalized.nextNumber).toBe(3);
    const normalizedPayload = JSON.stringify(normalized);
    await snapshot(guest.cookie, code);
    expect(JSON.stringify(await persistedRoom(code))).toBe(normalizedPayload);

    const newcomer = await player('legacyNew');
    const newcomerSocket = await connect(newcomer.cookie, code);
    const newcomerWelcome = await newcomerSocket.wait('welcome');
    expect(newcomerWelcome.room.players.find((item) => item.id === newcomer.id)).toMatchObject({
      number: 3, slot: 2, roamPose: null,
    });
    expect((await persistedRoom(code)).nextNumber).toBe(4);
  });

  it('maps a legacy finished room to current results on snapshot and reconnect', async () => {
    const code = 'LGFN22';
    const host = await player('legacyFinishHost');
    const now = Date.now();
    const result = { timeMs: 65000, position: 1, bestLapMs: 62000 };
    const lastState = { at: now - 1000, x: 12, y: 3, z: 14, yaw: 0.5, speed: 42 };
    await seedPersistedRoom(code, {
      hostId: host.id,
      status: 'finished',
      raceId: 'dockside',
      laps: 1,
      players: [{
        id: host.id, username: host.username, slot: 0, carId: 'sp320', ready: true, result, lastState,
      }],
      sequence: 6,
      createdAt: now - 2000,
      updatedAt: now - 1000,
      startedAt: now - 10000,
      startAt: now - 7000,
      seed: 42,
      expiresAt: now + 600000,
    });

    const before = await snapshot(host.cookie, code);
    expect(before.body.room).toMatchObject({
      status: 'results', raceId: 'dockside', laps: 1,
      players: [{ id: host.id, number: 1, slot: 0, result, roamPose: null }],
    });
    expect(decodeServerMessage(JSON.stringify({
      type: 'room', seq: before.body.room.sequence, room: before.body.room,
    }))).toEqual({ type: 'room', seq: before.body.room.sequence, room: before.body.room });

    const socket = await connect(host.cookie, code);
    const welcome = await socket.wait('welcome');
    expect(welcome.room.status).toBe('results');
    expect(decodeServerMessage(JSON.stringify(welcome))).toEqual(welcome);
    expect((await persistedRoom(code)).nextNumber).toBe(2);
  });

  it('reuses the lowest vacant player number for a lobby replacement and keeps snapshots valid', async () => {
    const code = 'LVE222';
    const host = await player('numberHost');
    const second = await player('numberTwo');
    const third = await player('numberThree');
    const fourth = await player('numberFour');
    const fifth = await player('numberFive');
    const sixth = await player('numberSix');
    const firstSocket = await connect(host.cookie, code);
    const secondSocket = await connect(second.cookie, code);
    const thirdSocket = await connect(third.cookie, code);
    const fourthSocket = await connect(fourth.cookie, code);
    await Promise.all([
      firstSocket.wait('welcome'), secondSocket.wait('welcome'),
      thirdSocket.wait('welcome'), fourthSocket.wait('welcome'),
    ]);
    expect((await firstSocket.wait('welcome')).room).toMatchObject({ hostId: host.id, status: 'lobby' });
    expect((await secondSocket.wait('welcome')).room.players.map((item) => item.number)).toEqual([1, 2]);
    expect((await thirdSocket.wait('welcome')).room.players.map((item) => item.number)).toEqual([1, 2, 3]);
    expect((await fourthSocket.wait('welcome')).room.players.map((item) => item.number)).toEqual([1, 2, 3, 4]);

    const closing = waitClose(secondSocket.ws);
    secondSocket.send({ type: 'leave' });
    await closing;
    const left = await firstSocket.wait('playerLeft');
    expect(decodeServerMessage(JSON.stringify(left))).toEqual(left);
    expect(left.room.players.map((item) => [item.id, item.number, item.slot])).toEqual([
      [host.id, 1, 0], [third.id, 3, 2], [fourth.id, 4, 3],
    ]);

    const fifthSocket = await connect(fifth.cookie, code);
    const fifthWelcome = await fifthSocket.wait('welcome');
    expect(fifthWelcome.room.players.find((item) => item.id === fifth.id)).toMatchObject({ number: 2, slot: 1 });
    expect(decodeServerMessage(JSON.stringify(fifthWelcome))).toEqual(fifthWelcome);
    const full = await upgrade(sixth.cookie, code);
    expect(full.status).toBe(409);
    expect(await full.json()).toEqual({ error: 'room_full' });
  });

  it('allows a solo host to begin free roam, freezes joins and treats rematch as begin', async () => {
    const code = 'SNGLE2';
    const host = await player('soloHost');
    const guest = await player('soloGuest');
    const socket = await connect(host.cookie, code);
    await socket.wait('welcome');
    socket.send({ type: 'ready', ready: true });
    await socket.wait('room', (message) => message.room.players[0].ready);
    socket.send({ type: 'begin' });
    const room = await socket.wait('room', (message) => message.room.status === 'roam');
    expect(room.room).toMatchObject({ hostId: host.id, status: 'roam', raceId: null, laps: null, startedAt: null, startAt: null });
    expect(room.room.players[0]).toMatchObject({ number: 1, ready: true });
    expect(socket.messages.some((message) => message.type === 'start')).toBe(false);
    const rejected = await upgrade(guest.cookie, code);
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({ error: 'race_started' });
    socket.send({ type: 'begin' });
    expect((await socket.wait('error')).error).toBe('race_started');

    const aliasCode = 'REMTCH';
    const alias = await connect(host.cookie, aliasCode);
    await alias.wait('welcome');
    alias.send({ type: 'ready', ready: true });
    await alias.wait('room', (message) => message.room.players[0].ready);
    alias.send({ type: 'rematch' });
    expect((await alias.wait('room', (message) => message.room.status === 'roam')).room.status).toBe('roam');
  });

  it('sends an exact server clock sample in every welcome', async () => {
  const code = 'CLKCK3';
  const host = await player('clockWelcomeHost');
  const before = Date.now();
  const socket = await connect(host.cookie, code);
  const welcome = await socket.wait('welcome');
  expect(welcome.serverNow).toBeGreaterThanOrEqual(before);
  expect(welcome.serverNow).toBeLessThanOrEqual(Date.now());
});

it('requires the host, lobby state and connected ready drivers before begin', async () => {
    const code = 'READY2';
    const host = await player('readyHost');
    const guest = await player('readyGuest');
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);

    second.send({ type: 'begin' });
    expect((await second.wait('error')).error).toBe('not_host');
    first.send({ type: 'begin' });
    expect((await first.wait('error')).error).toBe('room_not_ready');
    first.send({ type: 'ready', ready: true });
    await first.wait('room', (message) => message.room.players.find((item) => item.id === host.id)?.ready);

    const guestClosed = waitClose(second.ws);
    second.ws.close();
    await guestClosed;
    await vi.waitFor(async () => {
      const current = await snapshot(host.cookie, code);
      expect(current.body.room.players.find((item) => item.id === guest.id).connected).toBe(false);
    });
    first.send({ type: 'begin' });
    const roaming = await first.wait('room', (message) => message.room.status === 'roam');
    expect(roaming.room.players.find((item) => item.id === guest.id)).toMatchObject({ number: 2, connected: false, ready: false });

    const reconnected = await connect(guest.cookie, code);
    const welcome = await reconnected.wait('welcome');
    expect(welcome.room.status).toBe('roam');
    expect(welcome.room.players.find((item) => item.id === guest.id)).toMatchObject({ number: 2, slot: 1, connected: true });
  });

  it('authorizes a roam race from the host D1 save and emits one synchronized start', async () => {
    const code = 'RACE22';
    const host = await player('raceHost');
    const guest = await player('raceGuest');
    await career(host.id, ['downtown']);
    await career(guest.id, []);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);

    second.send({ type: 'race', raceId: 'downtown' });
    expect((await second.wait('error')).error).toBe('not_host');
    first.send({ type: 'race', raceId: 'neon' });
    expect((await first.wait('error')).error).toBe('race_locked');
    const [hostStart, guestStart] = await startRace([first, second]);
    expect(hostStart).toEqual(guestStart);
    expect(decodeServerMessage(JSON.stringify(hostStart))).toEqual(hostStart);
    expect(hostStart.room).toMatchObject({ status: 'racing', raceId: 'downtown', laps: 2 });
    expect(hostStart.startAt).toBe(hostStart.room.startAt);
    expect(hostStart.startAt - hostStart.serverNow).toBe(3000);
    expect(hostStart.seq).toBe(hostStart.room.sequence);
    const raceErrorAt = first.messages.length;
    first.send({ type: 'race', raceId: 'coast' });
    expect((await first.waitNew('error', (message) => message.error === 'not_roaming', raceErrorAt)).error).toBe('not_roaming');
    const unchanged = await snapshot(host.cookie, code);
    expect(unchanged.body.room).toMatchObject({ status: 'racing', raceId: 'downtown', laps: 2 });
  });

  it('recomputes race clock data after a delayed D1 authorization and concurrent room update', async () => {
    const code = 'CLK222';
    const host = await player('clockHost');
    const guest = await player('clockGuest');
    await career(host.id, ['downtown']);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    const before = await snapshot(host.cookie, code);

    let releaseAuthorization;
    const authorizationGate = new Promise((resolve) => { releaseAuthorization = resolve; });
    let authorizationEntered = false;
    let authorizedAt = 0;
    const stub = env.RACE_ROOM.getByName(code);
    await runInDurableObject(stub, async (instance) => {
      const db = instance.env.DB;
      const delayedDb = {
        prepare(sql) {
          const statement = db.prepare(sql);
          if (!sql.includes('FROM player_saves')) return statement;
          return {
            bind(...values) {
              const bound = statement.bind(...values);
              return {
                async first() {
                  authorizationEntered = true;
                  await authorizationGate;
                  const row = await bound.first();
                  authorizedAt = Date.now();
                  return row;
                },
              };
            },
          };
        },
      };
      instance.env = { ...instance.env, DB: delayedDb };
    });

    first.send({ type: 'race', raceId: 'downtown' });
    await vi.waitFor(() => expect(authorizationEntered).toBe(true));
    second.send(state(70));
    await first.wait('state', (message) => message.playerId === guest.id);
    const interleaved = await snapshot(host.cookie, code);
    await new Promise((resolve) => setTimeout(resolve, 50));
    releaseAuthorization();

    const [hostStart, guestStart] = await Promise.all([first.wait('start'), second.wait('start')]);
    expect(hostStart).toEqual(guestStart);
    expect(hostStart.serverNow).toBeGreaterThanOrEqual(authorizedAt);
    expect(hostStart.room.startedAt).toBe(hostStart.serverNow);
    expect(hostStart.room.startAt).toBe(hostStart.serverNow + 3000);
    expect(hostStart.room.updatedAt).toBe(hostStart.serverNow);
    expect(hostStart.room.updatedAt).toBeGreaterThan(before.body.room.updatedAt);
    expect(hostStart.room.updatedAt).toBeGreaterThanOrEqual(interleaved.body.room.updatedAt);
    expect(hostStart.room.players.find((item) => item.id === guest.id).roamPose).toMatchObject({ x: 70 });
    expect(decodeServerMessage(JSON.stringify(hostStart))).toEqual(hostStart);
  });

  it('fails closed when the host career save is missing or invalid', async () => {
    for (const [index, corrupt] of [false, true].entries()) {
      const code = `NSAV${index + 2}${index + 2}`;
      const host = await player(`noSaveHost${index}`);
      if (corrupt) {
        await env.DB.prepare('INSERT INTO player_saves (player_id, payload, revision, updated_at) VALUES (?, ?, 1, ?)')
          .bind(host.id, '{}', Date.now()).run();
      }
      const socket = await connect(host.cookie, code);
      await socket.wait('welcome');
      await readyAndBegin(socket);
      socket.send({ type: 'race', raceId: 'dockside' });
      expect((await socket.wait('error')).error).toBe('save_unavailable');
      const current = await snapshot(host.cookie, code);
      expect(current.body.room).toMatchObject({ status: 'roam', raceId: null, laps: null });
    }
  });

  it('accepts roam and racing state, persists both poses and enforces their rate limits', async () => {
    const code = 'STATE2';
    const host = await player('stateHost');
    await career(host.id, ['downtown']);
    const socket = await connect(host.cookie, code);
    await socket.wait('welcome');
    await readyAndBegin(socket);

    socket.send(state(10));
    const roamState = await socket.wait('state');
    expect(roamState).toMatchObject({ playerId: host.id, x: 10 });
    let current = await snapshot(host.cookie, code);
    expect(current.body.room.players[0]).toMatchObject({ lastState: { x: 10 }, roamPose: { x: 10 } });

    const stub = env.RACE_ROOM.getByName(code);
    await runInDurableObject(stub, async (_instance, state) => {
      const ws = state.getWebSockets()[0];
      const attached = ws.deserializeAttachment();
      ws.serializeAttachment({ ...attached, lastStateAt: Date.now() + 10000 });
    });
    socket.send(state(20));
    socket.send({ type: 'ready', ready: true });
    expect((await socket.wait('error')).error).toBe('race_started');
    current = await snapshot(host.cookie, code);
    expect(current.body.room.players[0]).toMatchObject({ lastState: { x: 10 }, roamPose: { x: 10 } });

    await runInDurableObject(stub, async (_instance, state) => {
      const ws = state.getWebSockets()[0];
      const attached = ws.deserializeAttachment();
      ws.serializeAttachment({ ...attached, lastStateAt: 0 });
    });
    socket.send(state(21));
    await socket.wait('state', (message) => message.x === 21);
    const [start] = await startRace([socket]);

    await runInDurableObject(stub, async (_instance, state) => {
      const ws = state.getWebSockets()[0];
      const attached = ws.deserializeAttachment();
      ws.serializeAttachment({ ...attached, lastStateAt: Date.now() + 10000 });
    });
    const racingErrorAt = socket.messages.length;
    socket.send(state(30));
    socket.send({ type: 'ready', ready: true });
    await socket.waitNew('error', (message) => message.error === 'race_started', racingErrorAt);
    current = await snapshot(host.cookie, code);
    expect(current.body.room.players[0].lastState).toBeNull();

    await runInDurableObject(stub, async (_instance, state) => {
      const ws = state.getWebSockets()[0];
      const attached = ws.deserializeAttachment();
      ws.serializeAttachment({ ...attached, lastStateAt: 0 });
    });
    vi.spyOn(Date, 'now').mockReturnValue(start.startAt + 1000);
    await reachFinalGate(socket, code);
    current = await snapshot(host.cookie, code);
    expect(current.body.room.players[0]).toMatchObject({
      lastState: { x: 120, lap: 2, gateIdx: 3 }, roamPose: { x: 21 },
    });
  });

  it('rejects a racing checkpoint beyond the selected course gate count', async () => {
    const code = 'GATE22';
    const host = await player('gateHost');
    await career(host.id, ['downtown']);
    const socket = await connect(host.cookie, code);
    await socket.wait('welcome');
    await readyAndBegin(socket);
    await startRace([socket]);
    const stub = env.RACE_ROOM.getByName(code);
    await runInDurableObject(stub, async (_instance, state) => {
      const ws = state.getWebSockets()[0];
      const attached = ws.deserializeAttachment();
      ws.serializeAttachment({ ...attached, lastStateAt: 0 });
    });
    const closed = waitClose(socket.ws);
    socket.send({ ...state(32), lap: 1, gateIdx: 4 });
    expect((await closed).code).toBe(1008);
  });

  it('rejects racing checkpoint progress before the server countdown finishes', async () => {
    const code = 'CNTDN2';
    const host = await player('countdownProgressHost');
    await career(host.id, ['downtown']);
    const socket = await connect(host.cookie, code);
    await socket.wait('welcome');
    await readyAndBegin(socket);
    const [start] = await startRace([socket]);
    vi.spyOn(Date, 'now').mockReturnValue(start.startAt - 100);

    const errorAt = socket.messages.length;
    socket.send({ ...state(33), lap: 1, gateIdx: 1 });
    expect(await socket.waitNew('error', (message) => message.error === 'race_not_started', errorAt)).toMatchObject({
      error: 'race_not_started',
    });
    expect((await snapshot(host.cookie, code)).body.room.players[0].lastState).toBeNull();
  });

  it('rejects skipped racing checkpoint progress instead of allowing a forged final gate', async () => {
    const code = 'SKP222';
    const host = await player('skipProgressHost');
    await career(host.id, ['downtown']);
    const socket = await connect(host.cookie, code);
    await socket.wait('welcome');
    await readyAndBegin(socket);
    const [start] = await startRace([socket]);
    vi.spyOn(Date, 'now').mockReturnValue(start.startAt + 1000);
    await sendRacingState(socket, code, 1, 1, 40);

    const closed = waitClose(socket.ws);
    socket.send({ ...state(50), lap: 2, gateIdx: 3 });
    expect((await closed).code).toBe(1008);
  });

  it('rejects a finish until server-held checkpoint progress reaches the final gate', async () => {
    const code = 'FPRG22';
    const host = await player('finishProgressHost');
    await career(host.id, ['downtown']);
    const socket = await connect(host.cookie, code);
    await socket.wait('welcome');
    await readyAndBegin(socket);
    const [start] = await startRace([socket]);
    vi.spyOn(Date, 'now').mockReturnValue(start.startAt + 10000);

    const errorAt = socket.messages.length;
    socket.send(finish(10000, 1));
    expect(await socket.waitNew('error', (message) => message.error === 'race_not_finished', errorAt)).toMatchObject({
      error: 'race_not_finished',
    });
    expect((await snapshot(host.cookie, code)).body.room).toMatchObject({ status: 'racing' });
    expect((await snapshot(host.cookie, code)).body.room.players[0].result).toBeNull();
  });

  it('derives official finish time and placing from server state instead of client claims', async () => {
    const code = 'FCL222';
    const host = await player('officialHost');
    const guest = await player('officialGuest');
    await career(host.id, ['downtown']);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    const [start] = await startRace([first, second]);
    vi.spyOn(Date, 'now').mockReturnValue(start.startAt + 10000);
    await reachFinalGate(first, code);
    await reachFinalGate(second, code);

    second.send({ type: 'finish', timeMs: 1, position: 1, bestLapMs: 1 });
    const guestFinish = await second.wait('finish', () => true, 5000);
    expect(guestFinish.result.position).toBe(1);
    expect(guestFinish.result.timeMs).toBeGreaterThanOrEqual(10000);
    expect(guestFinish.result.timeMs).toBeLessThan(20000);
    expect(guestFinish.result.bestLapMs).toBe(1);

    const hostFinishAt = first.messages.length;
    first.send(finish(999999, 1));
    const hostFinish = await first.waitNew('finish', () => true, hostFinishAt);
    expect(hostFinish.result.position).toBe(2);
    expect(hostFinish.result.timeMs).toBeGreaterThanOrEqual(guestFinish.result.timeMs);
    expect(hostFinish.result.timeMs).toBeLessThan(20000);
    expect(hostFinish.result.bestLapMs).toBe(hostFinish.result.timeMs);

    const results = await Promise.all([first.wait('results'), second.wait('results')]);
    expect(results[0]).toEqual(results[1]);
    expect(results[0].rows.map((row) => [row.id, row.result.position])).toEqual([
      [guest.id, 1], [host.id, 2],
    ]);
  });

  it('waits for every current racer, emits results and returns to roam without stale race state', async () => {
    const code = 'RESULT';
    const host = await player('resultHost');
    const guest = await player('resultGuest');
    await career(host.id, ['downtown']);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    first.send(state(44));
    await second.wait('state');
    const [start] = await startRace([first, second]);

    second.send(finish(65000, 2));
    expect((await second.wait('error')).error).toBe('race_not_started');
    vi.spyOn(Date, 'now').mockReturnValue(start.startAt + 65000);
    await reachFinalGate(first, code);
    await reachFinalGate(second, code);
    second.send(finish(65000, 2));
    expect((await second.wait('finish')).result).toMatchObject({ timeMs: 65000, position: 1 });
    expect((await snapshot(host.cookie, code)).body.room.status).toBe('racing');
    const duplicateFinishAt = second.messages.length;
    second.send(finish(64000, 1));
    expect((await second.waitNew('error', (message) => message.error === 'already_finished', duplicateFinishAt)).error).toBe('already_finished');
    vi.spyOn(Date, 'now').mockReturnValue(start.startAt + 70000);
    first.send(finish(62000, 1));
    const [hostResults, guestResults] = await Promise.all([first.wait('results'), second.wait('results')]);
    expect(hostResults).toEqual(guestResults);
    expect(decodeServerMessage(JSON.stringify(hostResults))).toEqual(hostResults);
    expect(hostResults.room).toMatchObject({ status: 'results', raceId: 'downtown', laps: 2 });
    expect(hostResults.rows.map((row) => row.result.position)).toEqual([1, 2]);
    expect(hostResults.rows.every((row) => !Object.hasOwn(row, 'connected'))).toBe(true);

    const returnErrorAt = second.messages.length;
    second.send({ type: 'return' });
    expect((await second.waitNew('error', (message) => message.error === 'not_host', returnErrorAt)).error).toBe('not_host');
    const guestClosed = waitClose(second.ws);
    second.ws.close();
    await guestClosed;
    const reconnected = await connect(guest.cookie, code);
    const welcome = await reconnected.wait('welcome');
    expect(welcome.room.status).toBe('results');
    expect(welcome.room.players.find((item) => item.id === guest.id).result).toMatchObject({ position: 1 });

    const hostReturnAt = first.messages.length;
    const guestReturnAt = reconnected.messages.length;
    first.send({ type: 'return' });
    const roaming = await Promise.all([
      first.waitNew('room', (message) => message.room.status === 'roam', hostReturnAt),
      reconnected.waitNew('room', (message) => message.room.status === 'roam', guestReturnAt),
    ]);
    expect(roaming[0]).toEqual(roaming[1]);
    expect(roaming[0].room).toMatchObject({ raceId: null, laps: null, startedAt: null, startAt: null, seed: null });
    expect(roaming[0].room.players.every((item) => item.result === null && item.lastState === null)).toBe(true);
    expect(roaming[0].room.players.find((item) => item.id === host.id).roamPose).toMatchObject({ x: 44 });
  });

  it('closes and notifies all sockets when the host explicitly leaves', async () => {
    const code = 'HST222';
    const host = await player('leaveHost');
    const guest = await player('leaveGuest');
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    const guestClosing = waitClose(second.ws);
    first.send({ type: 'leave' });
    const notification = await second.wait('playerLeft');
    expect(notification).toMatchObject({ type: 'playerLeft', playerId: host.id, hostId: null, room: { status: 'closed' } });
    expect(decodeServerMessage(JSON.stringify(notification))).toEqual(notification);
    expect((await guestClosing).code).toBe(1000);
    await waitClose(first.ws);
    const closed = await snapshot(guest.cookie, code);
    expect(closed.response.status).toBe(200);
    expect(closed.body.room.status).toBe('closed');
    const reconnect = await upgrade(guest.cookie, code);
    expect(reconnect.status).toBe(409);
    expect(await reconnect.json()).toEqual({ error: 'room_closed' });
  });

  it('returns racers to roam when a non-host explicitly leaves without renumbering survivors', async () => {
    const code = 'LEAVE2';
    const host = await player('midHost');
    const guest = await player('midGuest');
    const third = await player('midThird');
    await career(host.id, ['downtown']);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    const thirdSocket = await connect(third.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome'), thirdSocket.wait('welcome')]);
    await readyAndBegin(first, second, thirdSocket);
    await startRace([first, second, thirdSocket]);
    const closing = waitClose(second.ws);
    second.send({ type: 'leave' });
    await closing;
    const [hostLeft, thirdLeft] = await Promise.all([
      first.wait('playerLeft'), thirdSocket.wait('playerLeft'),
    ]);
    expect(hostLeft).toEqual(thirdLeft);
    expect(hostLeft.room).toMatchObject({ status: 'roam', raceId: null, laps: null, hostId: host.id });
    expect(hostLeft.room.players.map((item) => [item.id, item.number, item.slot])).toEqual([
      [host.id, 1, 0], [third.id, 3, 2],
    ]);
    const removedReconnect = await upgrade(guest.cookie, code);
    expect(removedReconnect.status).toBe(409);
    expect(await removedReconnect.json()).toEqual({ error: 'race_started' });
    const newcomer = await player('midNew');
    expect((await upgrade(newcomer.cookie, code)).status).toBe(409);
  });

  it('also returns results to roam when a non-host explicitly leaves', async () => {
    const code = 'RLEFT2';
    const host = await player('resLeaveHost');
    const guest = await player('resLeaveGuest');
    await career(host.id, ['downtown']);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    const [start] = await startRace([first, second]);
    vi.spyOn(Date, 'now').mockReturnValue(start.startAt + 70000);
    await reachFinalGate(first, code);
    await reachFinalGate(second, code);
    first.send(finish(62000, 1));
    second.send(finish(65000, 2));
    await Promise.all([first.wait('results'), second.wait('results')]);
    const closing = waitClose(second.ws);
    second.send({ type: 'leave' });
    await closing;
    const left = await first.wait('playerLeft');
    expect(left.room).toMatchObject({ status: 'roam', raceId: null, laps: null });
    expect(left.room.players).toHaveLength(1);
    expect(left.room.players[0].result).toBeNull();
  });

  it('preserves racing state and connections through Durable Object eviction', async () => {
    const code = 'HBRN22';
    const host = await player('hibernateHost');
    const guest = await player('hibernateGuest');
    await career(host.id, ['downtown']);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    await startRace([first, second]);
    first.send(state(25));
    const before = await second.wait('state');

    const stub = env.RACE_ROOM.getByName(code);
    await evictDurableObject(stub, { webSockets: 'hibernate' });
    await runInDurableObject(stub, async (_instance, state) => {
      const ws = state.getWebSockets().find((socket) => socket.deserializeAttachment()?.playerId === host.id);
      const attached = ws.deserializeAttachment();
      ws.serializeAttachment({ ...attached, lastStateAt: 0 });
    });
    first.send(state(30));
    await vi.waitFor(() => expect(second.messages.some((message) =>
      message.type === 'state' && message.seq > before.seq)).toBe(true));
    const after = second.messages.find((message) => message.type === 'state' && message.seq > before.seq);
    expect(after.x).toBe(30);

    const closing = waitClose(first.ws);
    first.ws.close();
    await closing;
    const reconnected = await connect(host.cookie, code);
    const welcome = await reconnected.wait('welcome');
    expect(welcome.room).toMatchObject({ status: 'racing', hostId: host.id, raceId: 'downtown', laps: 2 });
    expect(welcome.room.players.find((driver) => driver.id === host.id)).toMatchObject({ number: 1, slot: 0, lastState: { x: 30 } });
  });

  it('rejects lifecycle commands outside their required room states', async () => {
    const code = 'STATES';
    const host = await player('statesHost');
    const socket = await connect(host.cookie, code);
    await socket.wait('welcome');
    const expectError = async (body, error) => {
      const start = socket.messages.length;
      socket.send(body);
      expect((await socket.waitNew('error', (message) => message.error === error, start)).error).toBe(error);
    };
    await expectError(finish(62000, 1), 'race_not_started');
    const lobbyStateAt = socket.messages.length;
    socket.send(state(10));
    await socket.waitNew('state', (message) => message.x === 10, lobbyStateAt);
    await expectError({ type: 'return' }, 'not_results');
    await expectError({ type: 'race', raceId: 'dockside' }, 'not_roaming');
    await readyAndBegin(socket);
    await expectError({ type: 'car', carId: 's13' }, 'race_started');
    await expectError({ type: 'ready', ready: false }, 'race_started');
    await expectError(finish(62000, 1), 'race_not_started');
    await expectError({ type: 'return' }, 'not_results');
  });

  it('closes malformed and non-exact protocol messages instead of trusting them', async () => {
    const host = await player('badHost');
    const first = await connect(host.cookie, 'BAD222');
    await first.wait('welcome');
    const oversized = waitClose(first.ws);
    first.ws.send('x'.repeat(2048));
    expect((await oversized).code).toBe(1008);

    const second = await connect(host.cookie, 'EXACT2');
    await second.wait('welcome');
    const extraField = waitClose(second.ws);
    second.send({ type: 'leave', admin: true });
    expect((await extraField).code).toBe(1008);
    const reconnected = await connect(host.cookie, 'EXACT2');
    expect((await reconnected.wait('welcome')).room.players).toHaveLength(1);

    const third = await connect(host.cookie, 'RCBAD2');
    await third.wait('welcome');
    await readyAndBegin(third);
    const invalidRace = waitClose(third.ws);
    third.send({ type: 'race', raceId: 'not-a-race' });
    expect((await invalidRace).code).toBe(1008);
  });

  it('finalizes an unfinished race at the server deadline so disconnected racers cannot hold results', async () => {
    const code = 'DLE222';
    const host = await player('deadlineHost');
    await career(host.id, ['downtown']);
    const socket = await connect(host.cookie, code);
    await socket.wait('welcome');
    await readyAndBegin(socket);
    const [start] = await startRace([socket]);
    const stub = env.RACE_ROOM.getByName(code);
    vi.spyOn(Date, 'now').mockReturnValue(start.startAt + 10 * 60 * 1000 + 1);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const results = await socket.wait('results');
    expect(results.room.status).toBe('results');
    expect(results.rows).toHaveLength(1);
    expect(results.rows[0]).toMatchObject({ id: host.id, result: { position: 1, bestLapMs: 0 } });
    expect(results.rows[0].result.timeMs).toBeGreaterThanOrEqual(10 * 60 * 1000);
  });

  it('deletes an abandoned room when its idle alarm matures', async () => {
    const code = 'DL2222';
    const host = await player('idleHost');
    const socket = await connect(host.cookie, code);
    await socket.wait('welcome');
    const closing = waitClose(socket.ws);
    socket.ws.close();
    await closing;
    const stub = env.RACE_ROOM.getByName(code);
    await runInDurableObject(stub, async (_instance, state) => {
      const row = state.storage.sql.exec('SELECT payload FROM room_state WHERE id = 1').one();
      const room = JSON.parse(row.payload);
      room.expiresAt = Date.now() - 1;
      state.storage.sql.exec('UPDATE room_state SET payload = ? WHERE id = 1', JSON.stringify(room));
      await state.storage.setAlarm(Date.now() + 60000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await snapshot(host.cookie, code)).response.status).toBe(404);
  });
});
