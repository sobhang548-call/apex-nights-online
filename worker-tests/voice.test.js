import { env, exports } from 'cloudflare:workers';
import { abortAllDurableObjects, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, sessionCookie } from '../worker/sessions.mjs';

const ORIGIN = 'https://apex-nights.test';
const APP_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const sockets = new Set();
let apiCalls = [];
let apiMode = 'ok';
let apiHook = null;
let participantNumber = 0;

function configure(overrides = {}) {
  const values = {
    REALTIMEKIT_ACCOUNT_ID: ACCOUNT_ID,
    REALTIMEKIT_APP_ID: APP_ID,
    REALTIMEKIT_PRESET_NAME: 'apex-audio-only',
    REALTIMEKIT_APP_SECRET: 'test-only-realtimekit-secret',
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(env, key, { value, writable: true, configurable: true });
  }
}

async function player(username) {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO players
    (id, username, password_salt, password_hash, password_iterations, created_at, last_seen_at)
    VALUES (?, ?, 'unused', 'unused', 1, ?, ?)`).bind(id, username, now, now).run();
  const session = await createSession(env.DB, id, now);
  return { id, username, cookie: sessionCookie(session.token) };
}

async function createRoom(cookie) {
  const response = await exports.default.fetch(new Request(`${ORIGIN}/api/rooms`, {
    method: 'POST', headers: { origin: ORIGIN, cookie },
  }));
  expect(response.status).toBe(201);
  return (await response.json()).code;
}

async function voice(cookie, code, origin = ORIGIN) {
  const response = await exports.default.fetch(new Request(`${ORIGIN}/api/rooms/${code}/voice`, {
    method: 'POST', headers: { origin, ...(cookie ? { cookie } : {}) },
  }));
  return { response, body: await response.json() };
}

async function connect(cookie, code) {
  const response = await exports.default.fetch(new Request(`${ORIGIN}/api/rooms/${code}/live`, {
    headers: { origin: ORIGIN, upgrade: 'websocket', connection: 'Upgrade', cookie },
  }));
  expect(response.status).toBe(101);
  const ws = response.webSocket;
  ws.accept();
  sockets.add(ws);
  const messages = [];
  ws.addEventListener('message', (event) => { messages.push(JSON.parse(event.data)); });
  await vi.waitFor(() => expect(messages.some((message) => message.type === 'welcome')).toBe(true));
  return {
    ws,
    messages,
    send(body) { ws.send(JSON.stringify(body)); },
    async waitClose() {
      await vi.waitFor(() => expect(ws.readyState).toBe(3));
    },
  };
}

async function persistedRoom(code) {
  return runInDurableObject(env.RACE_ROOM.getByName(code), (_instance, state) => {
    const row = state.storage.sql.exec('SELECT payload FROM room_state WHERE id = 1').toArray()[0];
    return row ? JSON.parse(row.payload) : null;
  });
}

function delayApi(suffix, ms = 100) {
  apiHook = async ({ url }) => {
    if (url.endsWith(suffix)) await new Promise((resolve) => setTimeout(resolve, ms));
  };
}

function installApi() {
  vi.stubGlobal('fetch', async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : null;
    apiCalls.push({ url, method, body, authorization: init.headers?.authorization });
    if (!url.includes('/realtime/kit/')) throw new Error(`Unexpected fetch: ${url}`);
    if (apiHook) await apiHook({ url, method, body });
    if (apiMode === 'cleanup-error' && (method === 'DELETE' || method === 'PATCH')) {
      return Response.json({ success: false, error: { message: 'private cleanup detail' } }, { status: 502 });
    }
    if (apiMode === 'upstream-error') return Response.json({ success: false, error: { message: 'private detail' } }, { status: 502 });
    if (url.endsWith('/meetings')) {
      if (apiMode === 'bad-meeting') return Response.json({ success: true, data: {} });
      return Response.json({ success: true, data: { id: `meeting-${apiCalls.filter((call) => call.url.endsWith('/meetings')).length}` } });
    }
    if (method === 'DELETE' && /\/participants\/[^/]+$/.test(url)) {
      return Response.json({ success: true, data: {
        custom_participant_id: 'removed-participant',
        preset_id: '182bd5e5-6e1a-4fe4-a799-aa6d9a6ab26e',
      } });
    }
    if (method === 'PATCH' && /\/meetings\/[^/]+$/.test(url)) {
      return Response.json({ success: true, data: { id: url.split('/').at(-1), status: body.status } });
    }
    if (url.endsWith('/participants')) {
      if (apiMode === 'bad-token') return Response.json({ success: true, data: { id: 'participant-without-token' } });
      participantNumber += 1;
      return Response.json({ success: true, data: {
        id: `participant-${participantNumber}`,
        token: `header.${participantNumber}.signature`,
        custom_participant_id: body.custom_participant_id,
        preset_name: body.preset_name,
      } });
    }
    if (url.endsWith('/token')) {
      if (apiMode === 'bad-token') return Response.json({ success: true, data: { authToken: 'obsolete-field' } });
      return Response.json({ success: true, data: { token: 'header.refreshed.signature' } });
    }
    throw new Error(`Unexpected RealtimeKit URL: ${url}`);
  });
}

describe('room-scoped RealtimeKit voice tokens', () => {
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM player_saves').run();
    await env.DB.prepare('DELETE FROM sessions').run();
    await env.DB.prepare('DELETE FROM players').run();
    apiCalls = [];
    apiMode = 'ok';
    apiHook = null;
    participantNumber = 0;
    configure();
    installApi();
  });

  afterEach(async () => {
    apiHook = null;
    const openSockets = [...sockets];
    sockets.clear();
    for (const ws of openSockets) {
      try { ws.close(); } catch { /* The DO may already have closed this peer. */ }
    }
    await abortAllDurableObjects();
  });

  it('requires a signed-in session and trusted origin', async () => {
    const host = await player('voicehost');
    const code = await createRoom(host.cookie);
    expect((await voice(null, code)).response.status).toBe(401);
    const foreign = await voice(host.cookie, code, 'https://other.example');
    expect(foreign.response.status).toBe(403);
    expect(foreign.body).toEqual({ error: 'origin_forbidden' });
    expect(apiCalls).toEqual([]);
  });

  it('fails closed when server-only RealtimeKit configuration is missing or invalid', async () => {
    const host = await player('voicehost');
    const code = await createRoom(host.cookie);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    for (const override of [
      { REALTIMEKIT_APP_SECRET: undefined },
      { REALTIMEKIT_APP_ID: 'not-an-app' },
      { REALTIMEKIT_ACCOUNT_ID: 'not-an-account' },
      { REALTIMEKIT_PRESET_NAME: 'bad preset' },
      { REALTIMEKIT_APP_SECRET: 'contains\nnewline' },
    ]) {
      now += 3000;
      configure(override);
      const result = await voice(host.cookie, code);
      expect(result.response.status).toBe(503);
      expect(result.body).toEqual({ error: 'voice_unavailable' });
    }
    expect(apiCalls).toEqual([]);
  });

  it('denies a signed-in player who is not a current room member', async () => {
    const host = await player('voicehost');
    const outsider = await player('outsider');
    const code = await createRoom(host.cookie);
    const result = await voice(outsider.cookie, code);
    expect(result.response.status).toBe(403);
    expect(result.body).toEqual({ error: 'voice_forbidden' });
    expect(apiCalls).toEqual([]);
  });

  it('denies a player after they explicitly leave the room', async () => {
    const host = await player('voicehost');
    const guest = await player('guest');
    const code = await createRoom(host.cookie);
    const connection = await connect(guest.cookie, code);
    connection.send({ type: 'leave' });
    await connection.waitClose();
    const result = await voice(guest.cookie, code);
    expect(result.response.status).toBe(403);
    expect(result.body).toEqual({ error: 'voice_forbidden' });
    expect(apiCalls).toEqual([]);
  });

  it('denies voice after the room is closed', async () => {
    const host = await player('voicehost');
    const code = await createRoom(host.cookie);
    const connection = await connect(host.cookie, code);
    connection.send({ type: 'leave' });
    await connection.waitClose();
    const result = await voice(host.cookie, code);
    expect(result.response.status).toBe(409);
    expect(result.body).toEqual({ error: 'room_closed' });
    expect(apiCalls).toEqual([]);
  });

  it('mints a short-lived audio-only token without exposing the app secret', async () => {
    const host = await player('voicehost');
    const code = await createRoom(host.cookie);
    const result = await voice(host.cookie, code);
    expect(result.response.status).toBe(200);
    expect(result.response.headers.get('cache-control')).toBe('private, no-store');
    expect(Object.keys(result.body).sort()).toEqual(['authToken', 'expiresAt']);
    expect(result.body.authToken).toBe('header.1.signature');
    expect(JSON.stringify(result.body)).not.toContain('test-only-realtimekit-secret');

    const meeting = apiCalls.find((call) => call.url.endsWith('/meetings'));
    expect(meeting.authorization).toBe('Bearer test-only-realtimekit-secret');
    expect(meeting.body).toMatchObject({
      title: `APEX NIGHTS room ${code}`,
      record_on_start: false,
      live_stream_on_start: false,
      persist_chat: false,
      transcribe_on_end: false,
      summarize_on_end: false,
      enable_sip: false,
      session_keep_alive_time_in_secs: 60,
    });
    const participant = apiCalls.find((call) => call.url.endsWith('/participants'));
    expect(participant.body).toMatchObject({
      name: host.username,
      custom_participant_id: host.id,
      preset_name: 'apex-audio-only',
    });
    const notBefore = Date.parse(participant.body.token.not_before);
    const expires = Date.parse(participant.body.token.expires_on);
    expect(expires).toBeGreaterThan(notBefore);
    expect(expires - notBefore).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(expires - notBefore).toBeGreaterThanOrEqual(14 * 60 * 1000);
    expect(result.body.expiresAt).toBe(participant.body.token.expires_on);

    const snapshot = await exports.default.fetch(new Request(`${ORIGIN}/api/rooms/${code}`, {
      headers: { origin: ORIGIN, cookie: host.cookie },
    }));
    const room = (await snapshot.json()).room;
    expect(room).not.toHaveProperty('voiceMeetingId');
    expect(room).not.toHaveProperty('voiceParticipants');
  });

  it('keeps one meeting per room and refreshes the existing participant on rejoin', async () => {
    const host = await player('voicehost');
    const guest = await player('guest');
    const code = await createRoom(host.cookie);
    expect((await voice(host.cookie, code)).response.status).toBe(200);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    now += 3000;
    expect((await voice(host.cookie, code)).body.authToken).toBe('header.refreshed.signature');
    await connect(guest.cookie, code);
    expect((await voice(guest.cookie, code)).response.status).toBe(200);
    expect(apiCalls.filter((call) => call.url.endsWith('/meetings'))).toHaveLength(1);
    expect(apiCalls.filter((call) => call.url.endsWith('/participants'))).toHaveLength(2);
    expect(apiCalls.filter((call) => call.url.endsWith('/token'))).toHaveLength(1);
    const stored = await persistedRoom(code);
    expect(stored.voiceParticipants[host.id]).toBe('participant-1');
    expect(stored.voiceParticipants[guest.id]).toBe('participant-2');
  });

  it('throttles repeated voice token requests per player and recovers after the cooldown', async () => {
    const host = await player('voicehost');
    const guest = await player('guest');
    const code = await createRoom(host.cookie);
    await connect(guest.cookie, code);

    expect((await voice(host.cookie, code)).response.status).toBe(200);
    const throttled = await voice(host.cookie, code);
    expect(throttled.response.status).toBe(429);
    expect(throttled.body).toEqual({ error: 'voice_rate_limited' });
    expect((await voice(guest.cookie, code)).response.status).toBe(200);
    const callsBeforeRejectedRepeat = apiCalls.length;
    expect((await voice(host.cookie, code)).response.status).toBe(429);
    expect(apiCalls).toHaveLength(callsBeforeRejectedRepeat);

    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    now += 3000;
    const recovered = await voice(host.cookie, code);
    expect(recovered.response.status).toBe(200);
    expect(recovered.body.authToken).toBe('header.refreshed.signature');
    expect(apiCalls.filter((call) => call.url.endsWith('/meetings'))).toHaveLength(1);
  });

  it('serializes simultaneous first mints so a room creates only one meeting', async () => {
    const host = await player('voicehost');
    const guest = await player('guest');
    const code = await createRoom(host.cookie);
    await connect(guest.cookie, code);
    delayApi('/meetings', 25);

    const [hostResult, guestResult] = await Promise.all([voice(host.cookie, code), voice(guest.cookie, code)]);

    expect(hostResult.response.status).toBe(200);
    expect(guestResult.response.status).toBe(200);
    expect(apiCalls.filter((call) => call.url.endsWith('/meetings'))).toHaveLength(1);
    expect(apiCalls.filter((call) => call.url.endsWith('/participants'))).toHaveLength(2);
    const stored = await persistedRoom(code);
    expect(stored.voiceParticipants).toEqual({
      [host.id]: 'participant-1',
      [guest.id]: 'participant-2',
    });
  });

  it('preserves a concurrent ready update while meeting creation is in flight', async () => {
    const host = await player('voicehost');
    const code = await createRoom(host.cookie);
    const connection = await connect(host.cookie, code);
    delayApi('/meetings', 300);

    const pending = voice(host.cookie, code);
    let readyMessage;
    let result;
    try {
      await vi.waitFor(() => expect(apiCalls.some((call) => call.url.endsWith('/meetings'))).toBe(true));
      connection.send({ type: 'ready', ready: true });
      await vi.waitFor(() => {
        readyMessage = connection.messages.find((message) => message.type === 'room'
          && message.room.players.find((player) => player.id === host.id)?.ready === true);
        expect(readyMessage).toBeDefined();
      });
    } finally {
      result = await pending;
    }

    expect(result.response.status).toBe(200);
    const stored = await persistedRoom(code);
    expect(stored.players.find((player) => player.id === host.id).ready).toBe(true);
    expect(stored.sequence).toBeGreaterThanOrEqual(readyMessage.seq);
    expect(stored.voiceMeetingId).toBe('meeting-1');
  });

  it('does not restore a guest who leaves while their participant is being added', async () => {
    const host = await player('voicehost');
    const guest = await player('guest');
    const code = await createRoom(host.cookie);
    await connect(host.cookie, code);
    const guestConnection = await connect(guest.cookie, code);
    expect((await voice(host.cookie, code)).response.status).toBe(200);
    apiCalls = [];
    delayApi('/participants', 300);

    const pending = voice(guest.cookie, code);
    let result;
    try {
      await vi.waitFor(() => expect(apiCalls.some((call) => call.url.endsWith('/participants'))).toBe(true));
      guestConnection.send({ type: 'leave' });
      await guestConnection.waitClose();
    } finally {
      result = await pending;
    }

    expect(result.response.status).toBe(403);
    expect(result.body).toEqual({ error: 'voice_forbidden' });
    expect(apiCalls.some((call) => call.method === 'DELETE'
      && call.url.endsWith('/participants/participant-2'))).toBe(true);
    const stored = await persistedRoom(code);
    expect(stored.players.map((player) => player.id)).toEqual([host.id]);
    expect(stored.voiceParticipants).toEqual({ [host.id]: 'participant-1' });
  });

  it('does not mint a participant or reopen a room closed during meeting creation', async () => {
    const host = await player('voicehost');
    const code = await createRoom(host.cookie);
    const connection = await connect(host.cookie, code);
    delayApi('/meetings', 1000);

    const pending = voice(host.cookie, code);
    let result;
    try {
      await vi.waitFor(() => expect(apiCalls.some((call) => call.url.endsWith('/meetings'))).toBe(true));
      connection.send({ type: 'leave' });
      await connection.waitClose();
    } finally {
      result = await pending;
    }

    expect(result.response.status).toBe(409);
    expect(result.body).toEqual({ error: 'room_closed' });
    expect(apiCalls.filter((call) => call.url.endsWith('/participants'))).toHaveLength(0);
    expect(apiCalls.some((call) => call.method === 'PATCH'
      && call.url.endsWith('/meetings/meeting-1')
      && call.body.status === 'INACTIVE')).toBe(true);
    const stored = await persistedRoom(code);
    expect(stored.status).toBe('closed');
    expect(stored.players).toEqual([]);
    expect(stored.voiceParticipants).toEqual({});
  });

  it('revokes the upstream participant when a guest explicitly leaves', async () => {
    const host = await player('voicehost');
    const guest = await player('guest');
    const code = await createRoom(host.cookie);
    await connect(host.cookie, code);
    const guestConnection = await connect(guest.cookie, code);
    await voice(host.cookie, code);
    await voice(guest.cookie, code);
    apiCalls = [];

    guestConnection.send({ type: 'leave' });
    await guestConnection.waitClose();
    await vi.waitFor(() => expect(apiCalls.some((call) => call.method === 'DELETE'
      && call.url.endsWith('/participants/participant-2'))).toBe(true));

    expect(apiCalls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
    const stored = await persistedRoom(code);
    expect(stored.players.map((player) => player.id)).toEqual([host.id]);
    expect(stored.voiceParticipants).toEqual({ [host.id]: 'participant-1' });
  });

  it('deactivates the upstream meeting when the host closes the room', async () => {
    const host = await player('voicehost');
    const code = await createRoom(host.cookie);
    const connection = await connect(host.cookie, code);
    await voice(host.cookie, code);
    apiCalls = [];

    connection.send({ type: 'leave' });
    await connection.waitClose();
    await vi.waitFor(() => expect(apiCalls.some((call) => call.method === 'PATCH'
      && call.url.endsWith('/meetings/meeting-1')
      && call.body.status === 'INACTIVE')).toBe(true));

    const stored = await persistedRoom(code);
    expect(stored.status).toBe('closed');
    expect(stored.players).toEqual([]);
    expect(stored.voiceParticipants).toEqual({});
  });

  it('deactivates the upstream meeting before expiring an empty room', async () => {
    const host = await player('voicehost');
    const code = await createRoom(host.cookie);
    await voice(host.cookie, code);
    apiCalls = [];
    const before = await persistedRoom(code);
    vi.spyOn(Date, 'now').mockReturnValue(before.expiresAt + 1);

    expect(await runDurableObjectAlarm(env.RACE_ROOM.getByName(code))).toBe(true);

    expect(await persistedRoom(code)).toBeNull();
    expect(apiCalls.some((call) => call.method === 'PATCH'
      && call.url.endsWith('/meetings/meeting-1')
      && call.body.status === 'INACTIVE')).toBe(true);
  });

  it('isolates participant revocation failures from explicit leave', async () => {
    const host = await player('voicehost');
    const guest = await player('guest');
    const code = await createRoom(host.cookie);
    await connect(host.cookie, code);
    const guestConnection = await connect(guest.cookie, code);
    await voice(host.cookie, code);
    await voice(guest.cookie, code);
    apiCalls = [];
    apiMode = 'cleanup-error';

    guestConnection.send({ type: 'leave' });
    await guestConnection.waitClose();
    await vi.waitFor(() => expect(apiCalls.some((call) => call.method === 'DELETE')).toBe(true));

    const stored = await persistedRoom(code);
    expect(stored.players.map((player) => player.id)).toEqual([host.id]);
    expect(stored.voiceParticipants).toEqual({ [host.id]: 'participant-1' });
  });

  it('isolates meeting deactivation failures from close and expiry', async () => {
    const host = await player('voicehost');
    const code = await createRoom(host.cookie);
    const connection = await connect(host.cookie, code);
    await voice(host.cookie, code);
    apiCalls = [];
    apiMode = 'cleanup-error';

    connection.send({ type: 'leave' });
    await connection.waitClose();
    await vi.waitFor(() => expect(apiCalls.some((call) => call.method === 'PATCH')).toBe(true));
    expect((await persistedRoom(code)).status).toBe('closed');

    const expiryHost = await player('expiryHost');
    const expiryCode = await createRoom(expiryHost.cookie);
    await voice(expiryHost.cookie, expiryCode);
    apiCalls = [];
    const before = await persistedRoom(expiryCode);
    vi.spyOn(Date, 'now').mockReturnValue(before.expiresAt + 1);
    expect(await runDurableObjectAlarm(env.RACE_ROOM.getByName(expiryCode))).toBe(true);
    expect(await persistedRoom(expiryCode)).toBeNull();
    expect(apiCalls.some((call) => call.method === 'PATCH')).toBe(true);
  });

  it('returns safe errors for upstream failures and malformed token responses', async () => {
    const host = await player('voicehost');
    const code = await createRoom(host.cookie);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    for (const mode of ['upstream-error', 'bad-meeting', 'bad-token']) {
      now += 3000;
      apiMode = mode;
      apiCalls = [];
      const result = await voice(host.cookie, code);
      expect(result.response.status).toBe(503);
      expect(result.body).toEqual({ error: 'voice_unavailable' });
      expect(JSON.stringify(result.body)).not.toContain('private detail');
    }
  });
});
