import { env, exports } from 'cloudflare:workers';
import { abortAllDurableObjects, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PARKOUR_BY_ID, PARKOUR_COUNTDOWN_MS, PARKOUR_INTERMISSION_MS } from '../src/game/parkour.js';
import { decodeServerMessage } from '../src/online-protocol.js';
import { createSession, sessionCookie } from '../worker/sessions.mjs';

const ORIGIN = 'https://apex-nights.test';
const sockets = new Set();
let clock;

async function player(username) {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO players
    (id, username, password_salt, password_hash, password_iterations, created_at, last_seen_at)
    VALUES (?, ?, 'unused', 'unused', 1, ?, ?)`).bind(id, username, now, now).run();
  const session = await createSession(env.DB, id, now);
  return { id, username, cookie: sessionCookie(session.token) };
}

async function connect(cookie, code) {
  const response = await exports.default.fetch(new Request(`${ORIGIN}/api/rooms/${code}/live`, {
    headers: { origin: ORIGIN, upgrade: 'websocket', connection: 'Upgrade', cookie },
  }));
  if (response.status !== 101) throw new Error(`Room upgrade failed (${response.status})`);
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
    method: 'POST', headers: { origin: ORIGIN, cookie },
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

async function persistedRoom(code) {
  return runInDurableObject(env.RACE_ROOM.getByName(code), async (_instance, state) => {
    const row = state.storage.sql.exec('SELECT payload FROM room_state WHERE id = 1').one();
    return row ? JSON.parse(row.payload) : null;
  });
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

function capable(driver) {
  driver.send({ type: 'capabilities', features: ['parkour'] });
}

async function startParkour(drivers, starter = drivers[0], courseId = 'jump') {
  const starts = drivers.map((driver) => driver.messages.length);
  starter.send({ type: 'parkour', courseId });
  return Promise.all(drivers.map((driver, index) => driver.waitNew('parkour', (message) => message.event !== null, starts[index])));
}

async function alarm(code, at) {
  clock = at;
  expect(await runDurableObjectAlarm(env.RACE_ROOM.getByName(code))).toBe(true);
}

async function sendState(driver, code, pose) {
  clock += 1;
  await runInDurableObject(env.RACE_ROOM.getByName(code), async (_instance, state) => {
    for (const ws of state.getWebSockets()) {
      const attached = ws.deserializeAttachment();
      if (attached.playerId === driver.id) ws.serializeAttachment({ ...attached, lastStateAt: 0 });
    }
  });
  const start = driver.messages.length;
  driver.send({ type: 'state', x: pose.x, y: pose.y, z: pose.z, yaw: 0, speed: 20 });
  return driver.waitNew('state', () => true, start);
}

async function setHeldState(code, playerId, value) {
  await runInDurableObject(env.RACE_ROOM.getByName(code), async (_instance, state) => {
    const row = state.storage.sql.exec('SELECT payload FROM room_state WHERE id = 1').one();
    const room = JSON.parse(row.payload);
    room.players.find((player) => player.id === playerId).lastState = value;
    state.storage.sql.exec('UPDATE room_state SET payload = ? WHERE id = 1', JSON.stringify(room));
  });
}

function latestParkour(driver) {
  return driver.messages.filter((message) => message.type === 'parkour').at(-1);
}

async function waitClose(ws) {
  let closed;
  ws.addEventListener('close', (event) => { closed = event; }, { once: true });
  await vi.waitFor(() => expect(ws.readyState).toBe(3));
  return closed;
}

describe('APEX NIGHTS authoritative multiplayer parkour', () => {
  beforeEach(async () => {
    clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    await env.DB.prepare('DELETE FROM player_saves').run();
    await env.DB.prepare('DELETE FROM sessions').run();
    await env.DB.prepare('DELETE FROM players').run();
  });

  afterEach(async () => {
    for (const ws of sockets) ws.close();
    sockets.clear();
    await abortAllDurableObjects();
    vi.restoreAllMocks();
  });

  it('lets any capable player start a snapshotted event without exposing it in room packets', async () => {
    const host = await player('parkourHost');
    const guest = await player('parkourGuest');
    const code = await createRoom(host.cookie);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);

    const unsupportedAt = second.messages.length;
    second.send({ type: 'parkour', courseId: 'jump' });
    expect((await second.waitNew('error', (message) => message.error === 'parkour_unsupported', unsupportedAt)).error).toBe('parkour_unsupported');
    capable(first);
    const guestUnsupportedAt = first.messages.length;
    first.send({ type: 'parkour', courseId: 'jump' });
    expect((await first.waitNew('error', (message) => message.error === 'parkour_unsupported', guestUnsupportedAt)).error).toBe('parkour_unsupported');
    capable(second);
    const packets = await startParkour([first, second], second);
    expect(packets[0]).toEqual(packets[1]);
    expect(packets[0].event).toMatchObject({ courseId: 'jump', phase: 'countdown', activeIndex: 0 });
    expect(packets[0].event.attempts.map((attempt) => [attempt.playerId, attempt.number])).toEqual([
      [host.id, 1], [guest.id, 2],
    ]);

    const current = await snapshot(host.cookie, code);
    expect(current.body.room.status).toBe('roam');
    expect(current.body.room).not.toHaveProperty('parkourEvent');
    for (const message of [...first.messages, ...second.messages]) {
      if (message.room) expect(decodeServerMessage(JSON.stringify(message))).toEqual(message);
    }
    expect((await persistedRoom(code)).parkourEvent).toEqual(packets[0].event);

    const raceAt = first.messages.length;
    first.send({ type: 'race', raceId: 'downtown' });
    expect((await first.waitNew('error', (message) => message.error === 'parkour_active', raceAt)).error).toBe('parkour_active');
  });

  it('accepts only the active driver at the next gate with fresh nearby server-held motion', async () => {
    const host = await player('gateHost');
    const guest = await player('gateGuest');
    const code = await createRoom(host.cookie);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    first.id = host.id;
    second.id = guest.id;
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    capable(first);
    capable(second);
    const [start] = await startParkour([first, second]);
    await alarm(code, start.event.countdownEndsAt);
    expect(latestParkour(first).event.phase).toBe('running');
    const course = PARKOUR_BY_ID.jump;

    let errorAt = second.messages.length;
    second.send({ type: 'parkourCheckpoint', index: 0 });
    expect((await second.waitNew('error', (message) => message.error === 'parkour_not_active', errorAt)).error).toBe('parkour_not_active');

    await sendState(first, code, course.gates[0]);
    errorAt = first.messages.length;
    first.send({ type: 'parkourCheckpoint', index: 1 });
    expect((await first.waitNew('error', (message) => message.error === 'invalid_checkpoint', errorAt)).error).toBe('invalid_checkpoint');

    await sendState(first, code, { ...course.gates[0], x: course.gates[0].x + course.gateRadius + 1 });
    errorAt = first.messages.length;
    first.send({ type: 'parkourCheckpoint', index: 0 });
    expect((await first.waitNew('error', (message) => message.error === 'invalid_checkpoint', errorAt)).error).toBe('invalid_checkpoint');

    await sendState(first, code, course.gates[0]);
    const firstCheckpointAt = first.messages.length;
    first.send({ type: 'parkourCheckpoint', index: 0 });
    const firstCheckpoint = await first.waitNew('parkour', (message) => message.event.attempts[0].checkpoint === 1, firstCheckpointAt);
    expect(firstCheckpoint.event.attempts[0].checkpoint).toBe(1);
    errorAt = first.messages.length;
    first.send({ type: 'parkourCheckpoint', index: 0 });
    expect((await first.waitNew('error', (message) => message.error === 'invalid_checkpoint', errorAt)).error).toBe('invalid_checkpoint');
    expect(latestParkour(first)).toEqual(firstCheckpoint);

    for (let index = 1; index < course.gates.length; index++) {
      await sendState(first, code, course.gates[index]);
      const checkpointAt = first.messages.length;
      first.send({ type: 'parkourCheckpoint', index });
      const packet = await first.waitNew('parkour', (message) => message.event.attempts[0].checkpoint === index + 1, checkpointAt);
      expect(packet.event.attempts[0].checkpoint).toBe(index + 1);
    }
    const finished = latestParkour(first).event;
    expect(finished.phase).toBe('intermission');
    expect(finished.attempts[0]).toMatchObject({
      status: 'finished', checkpoint: course.gates.length, reason: 'finished',
      timeMs: clock - finished.turnStartedAt,
    });
    errorAt = first.messages.length;
    first.send({ type: 'parkourCheckpoint', index: course.gates.length - 1 });
    expect((await first.waitNew('error', (message) => message.error === 'parkour_not_active', errorAt)).error).toBe('parkour_not_active');
    expect(latestParkour(first).event).toEqual(finished);
    expect(Number(await env.DB.prepare('SELECT COUNT(*) AS count FROM player_saves').first('count'))).toBe(0);
  });

  it('rejects missing, pre-turn, future, and stale server-held motion', async () => {
    const host = await player('motionHost');
    const guest = await player('motionGuest');
    const code = await createRoom(host.cookie);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    first.id = host.id;
    second.id = guest.id;
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    capable(first);
    capable(second);
    const [start] = await startParkour([first, second]);
    await alarm(code, start.event.countdownEndsAt);
    const running = latestParkour(first).event;
    const gate = PARKOUR_BY_ID.jump.gates[0];
    clock = running.turnStartedAt + 10000;

    for (const lastState of [
      null,
      { at: running.turnStartedAt - 1, x: gate.x, y: gate.y, z: gate.z, yaw: 0, speed: 20 },
      { at: clock + 1, x: gate.x, y: gate.y, z: gate.z, yaw: 0, speed: 20 },
      { at: clock - 2001, x: gate.x, y: gate.y, z: gate.z, yaw: 0, speed: 20 },
    ]) {
      await setHeldState(code, host.id, lastState);
      const errorAt = first.messages.length;
      first.send({ type: 'parkourCheckpoint', index: 0 });
      expect((await first.waitNew('error', (message) => message.error === 'invalid_checkpoint', errorAt)).error).toBe('invalid_checkpoint');
      expect(latestParkour(first).event.attempts[0].checkpoint).toBe(0);
    }
  });

  it('rejects a checkpoint at the exact deadline and emits the timeout state', async () => {
    const host = await player('deadlineHost');
    const guest = await player('deadlineGuest');
    const code = await createRoom(host.cookie);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    first.id = host.id;
    second.id = guest.id;
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    capable(first);
    capable(second);
    const [start] = await startParkour([first, second]);
    await alarm(code, start.event.countdownEndsAt);
    const running = latestParkour(first).event;

    clock = running.deadlineAt - 1;
    await sendState(first, code, PARKOUR_BY_ID.jump.gates[0]);
    const checkpointAt = first.messages.length;
    const errorAt = first.messages.length;
    first.send({ type: 'parkourCheckpoint', index: 0 });
    const timedOut = await first.waitNew('parkour', (message) => message.event.attempts[0].status === 'dnf', checkpointAt);
    expect(timedOut.event.attempts[0].reason).toBe('timeout');
    expect(decodeServerMessage(JSON.stringify(timedOut))).toEqual(timedOut);
    expect((await first.waitNew('error', (message) => message.error === 'invalid_checkpoint', errorAt)).error).toBe('invalid_checkpoint');
  });

  it('times out at the deadline, forfeits during countdown, reaches results, and lets only the host return', async () => {
    const host = await player('resultHost');
    const guest = await player('resultGuest');
    const code = await createRoom(host.cookie);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    capable(first);
    capable(second);
    const [start] = await startParkour([first, second], first, 'stunt');
    const course = PARKOUR_BY_ID.stunt;

    await alarm(code, start.event.countdownEndsAt);
    const running = latestParkour(first).event;
    await alarm(code, running.deadlineAt);
    const timedOut = latestParkour(first).event;
    expect(timedOut.attempts[0]).toMatchObject({ status: 'dnf', reason: 'timeout', timeMs: null });
    expect(timedOut.nextTurnAt).toBe(running.deadlineAt + PARKOUR_INTERMISSION_MS);

    await alarm(code, timedOut.nextTurnAt);
    const secondCountdown = latestParkour(first).event;
    expect(secondCountdown).toMatchObject({ phase: 'countdown', activeIndex: 1 });
    expect(secondCountdown.countdownEndsAt).toBe(clock + PARKOUR_COUNTDOWN_MS);
    const returnAt = second.messages.length;
    second.send({ type: 'parkourReturn' });
    expect((await second.waitNew('error', (message) => message.error === 'not_host', returnAt)).error).toBe('not_host');
    const forfeitAt = second.messages.length;
    second.send({ type: 'parkourForfeit' });
    const forfeited = await second.waitNew('parkour', (message) => message.event.attempts[1].status === 'dnf', forfeitAt);
    expect(forfeited.event.attempts[1].reason).toBe('forfeit');
    await alarm(code, forfeited.event.nextTurnAt);
    const results = latestParkour(first).event;
    expect(results.phase).toBe('results');
    expect(results.activeIndex).toBe(2);
    expect(results.attempts.every((attempt) => attempt.status === 'dnf')).toBe(true);

    first.send({ type: 'parkourReturn' });
    const cleared = await first.waitNew('parkour', (message) => message.event === null);
    expect(cleared.event).toBeNull();
    expect((await persistedRoom(code)).parkourEvent).toBeNull();
    expect((await snapshot(host.cookie, code)).body.room.status).toBe('roam');
    expect(course.gates).toHaveLength(17);
  });

  it('issues the official finish-first ranking and restores it on reconnect', async () => {
    const host = await player('rankHost');
    const guest = await player('rankGuest');
    const code = await createRoom(host.cookie);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    first.id = host.id;
    second.id = guest.id;
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    capable(first);
    capable(second);
    const [start] = await startParkour([first, second]);
    await alarm(code, start.event.countdownEndsAt);

    const forfeitAt = first.messages.length;
    first.send({ type: 'parkourForfeit' });
    const forfeited = await first.waitNew('parkour', (message) => message.event.attempts[0].status === 'dnf', forfeitAt);
    await alarm(code, forfeited.event.nextTurnAt);
    const secondCountdown = latestParkour(first).event;
    await alarm(code, secondCountdown.countdownEndsAt);
    const course = PARKOUR_BY_ID.jump;
    for (let index = 0; index < course.gates.length; index++) {
      await sendState(second, code, course.gates[index]);
      const checkpointAt = second.messages.length;
      second.send({ type: 'parkourCheckpoint', index });
      await second.waitNew('parkour', (message) => message.event.attempts[1].checkpoint === index + 1, checkpointAt);
    }
    const finished = latestParkour(second).event;
    await alarm(code, finished.nextTurnAt);
    const results = latestParkour(first);
    expect(results.event.phase).toBe('results');
    expect(results.ranking).toEqual([guest.id, host.id]);
    expect(decodeServerMessage(JSON.stringify(results))).toEqual(results);

    const reconnected = await connect(guest.cookie, code);
    const restored = await reconnected.wait('parkour', (message) => message.event?.phase === 'results');
    expect(restored.ranking).toEqual([guest.id, host.id]);
    expect(decodeServerMessage(JSON.stringify(restored))).toEqual(restored);
  });

  it('records an active disconnect as DNF and resyncs the event after the reconnect handshake', async () => {
    const host = await player('dropHost');
    const guest = await player('dropGuest');
    const code = await createRoom(host.cookie);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    capable(first);
    capable(second);
    const [start] = await startParkour([first, second]);
    await alarm(code, start.event.countdownEndsAt);
    const droppedAt = second.messages.length;
    const closing = waitClose(first.ws);
    first.ws.close();
    await closing;
    const dropped = await second.waitNew('parkour', (message) => message.event.attempts[0].status === 'dnf', droppedAt);
    expect(dropped.event.attempts[0].reason).toBe('disconnect');
    expect(dropped.event.attempts[1].status).toBe('pending');

    const reconnected = await connect(host.cookie, code);
    await reconnected.wait('parkour', (message) => message.event !== null);
    const welcomeIndex = reconnected.messages.findIndex((message) => message.type === 'welcome');
    const eventIndex = reconnected.messages.findIndex((message, index) => index > welcomeIndex && message.type === 'parkour');
    expect(welcomeIndex).toBeGreaterThanOrEqual(0);
    expect(eventIndex).toBeGreaterThan(welcomeIndex);
    expect(reconnected.messages[eventIndex].seq).toBeGreaterThan(reconnected.messages[welcomeIndex].seq);
    expect(reconnected.messages[eventIndex].event).toEqual(dropped.event);
  });

  it('preserves a waiting player turn after an unexpected disconnect', async () => {
    const host = await player('waitingDropHost');
    const guest = await player('waitingDropGuest');
    const code = await createRoom(host.cookie);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    capable(first);
    capable(second);
    await startParkour([first, second]);

    const closing = waitClose(second.ws);
    second.ws.close();
    await closing;
    await vi.waitFor(async () => {
      const connected = await runInDurableObject(env.RACE_ROOM.getByName(code), (_instance, state) => (
        state.getWebSockets().some((ws) => ws.deserializeAttachment()?.playerId === guest.id)
      ));
      expect(connected).toBe(false);
    });

    const preserved = await persistedRoom(code);
    expect(preserved.parkourEvent.attempts[1]).toMatchObject({ playerId: guest.id, status: 'pending' });
    for (const message of first.messages.filter((entry) => entry.type === 'parkour')) {
      expect(decodeServerMessage(JSON.stringify(message))).toEqual(message);
    }
  });

  it('marks an explicit waiting-player leave as DNF and skips that snapshotted turn', async () => {
    const host = await player('leaveHost');
    const guest = await player('leaveGuest');
    const code = await createRoom(host.cookie);
    const first = await connect(host.cookie, code);
    const second = await connect(guest.cookie, code);
    await Promise.all([first.wait('welcome'), second.wait('welcome')]);
    await readyAndBegin(first, second);
    capable(first);
    capable(second);
    const [start] = await startParkour([first, second]);
    const leftAt = first.messages.length;
    const leaving = waitClose(second.ws);
    second.send({ type: 'leave' });
    await leaving;
    const left = await first.waitNew('parkour', (message) => message.event.attempts[1].status === 'dnf', leftAt);
    expect(left.event.attempts[1].reason).toBe('disconnect');
    expect(decodeServerMessage(JSON.stringify(left))).toEqual(left);
    expect((await snapshot(host.cookie, code)).body.room.players).toHaveLength(1);

    const forfeitAt = first.messages.length;
    first.send({ type: 'parkourForfeit' });
    const forfeited = await first.waitNew('parkour', (message) => message.event.attempts[0].status === 'dnf', forfeitAt);
    await alarm(code, forfeited.event.nextTurnAt);
    expect(latestParkour(first).event.phase).toBe('results');
    expect(latestParkour(first).event.attempts.map((attempt) => attempt.status)).toEqual(['dnf', 'dnf']);
    expect(start.event.attempts).toHaveLength(2);
  });
});
