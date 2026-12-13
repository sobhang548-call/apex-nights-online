import { DurableObject } from 'cloudflare:workers';
import { AppError, errorJson, json } from '../functions/http.mjs';
import { getRace } from '../functions/races.mjs';
import { CAREER_CAR_IDS } from '../functions/saves.mjs';
import { isUuid } from '../functions/validate.mjs';
import {
  createParkourEvent, finishParkourAttempt, getParkourCourse, parkourActiveAttempt,
  rankParkourAttempts, recordParkourCheckpoint, tickParkour,
} from '../src/game/parkour.js';
import { readCareerSave } from './saves.mjs';
import { deactivateMeeting, mintRoomVoice, revokeParticipant } from './voice.mjs';

export const ROOM_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/;
export const ROOM_CAPACITY = 4;
export const ROOM_IDLE_MS = 30 * 60 * 1000;
const MESSAGE_MAX_BYTES = 512;
const RACING_STATE_INTERVAL_MS = 50;
const ROAM_STATE_INTERVAL_MS = 100;
const RACE_COUNTDOWN_MS = 3000;
const RACE_TIMEOUT_MS = 10 * 60 * 1000;
const VOICE_COOLDOWN_MS = 2000;
const PARKOUR_STATE_STALE_MS = 2000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CAR_IDS = new Set(CAREER_CAR_IDS);
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every((key) => hasOwn(value, key));
const finite = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const rounded = (value) => Math.round(value * 100) / 100;
const encoder = new TextEncoder();

export function newRoomCode() {
  let code = '';
  const bytes = new Uint8Array(6);
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let offset = 0;
  while (offset < bytes.length) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < limit) {
        code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
        offset += 1;
        if (offset === bytes.length) break;
      }
    }
  }
  return code;
}

function identity(request) {
  const playerId = request.headers.get('x-apex-player-id');
  const username = request.headers.get('x-apex-username');
  if (!isUuid(playerId) || typeof username !== 'string' || !username || username.length > 32) return null;
  return { playerId, username };
}

function attachment(ws) {
  const value = ws.deserializeAttachment();
  return value && isUuid(value.playerId) ? value : null;
}

function emptyRoom(code, now) {
  return {
    code,
    hostId: null,
    status: 'lobby',
    raceId: null,
    laps: null,
    parkourEvent: null,
    players: [],
    voiceMeetingId: null,
    voiceParticipants: {},
    voiceCreatedAt: null,
    nextNumber: 1,
    sequence: 0,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    startAt: null,
    seed: null,
    expiresAt: now + ROOM_IDLE_MS,
  };
}

function parkourPayload(event) {
  return event?.phase === 'results'
    ? { event, ranking: rankParkourAttempts(event).map((attempt) => attempt.playerId) }
    : { event };
}

function newPlayer(who, number, slot) {
  return {
    id: who.playerId,
    username: who.username,
    number,
    slot,
    carId: 'sp320',
    ready: false,
    result: null,
    lastState: null,
    roamPose: null,
  };
}

function normalizeLegacyRoom(room) {
  if (!room || !Array.isArray(room.players)) return room;
  if (typeof room.voiceMeetingId !== 'string' || !room.voiceMeetingId) room.voiceMeetingId = null;
  if (!record(room.voiceParticipants)) room.voiceParticipants = {};
  if (room.status === 'lobby' && room.players.length === 0) return null;
  const currentHost = room.status === 'closed' ? null : room.players.find((player) => player.id === room.hostId);
  const legacy = room.status === 'finished' || !Number.isSafeInteger(room.nextNumber)
    || (room.status !== 'closed' && room.players.length > 0 && !currentHost)
    || room.players.some((player) => !hasOwn(player, 'number') || !hasOwn(player, 'roamPose'));
  if (!legacy) return room;

  if (room.status === 'finished') room.status = 'results';
  if (room.status === 'lobby' && room.raceId === 'dockside' && room.laps === 1) {
    room.raceId = null;
    room.laps = null;
  }
  for (const [index, player] of room.players.entries()) {
    if (!Number.isSafeInteger(player.number) || player.number < 1 || player.number > ROOM_CAPACITY) {
      player.number = Number.isSafeInteger(player.slot) && player.slot >= 0 && player.slot < ROOM_CAPACITY
        ? player.slot + 1 : index + 1;
    }
    if (!hasOwn(player, 'roamPose')) player.roamPose = null;
  }

  const ordered = room.players.map((player, index) => ({ player, index })).sort((a, b) => {
    const aSlot = Number.isSafeInteger(a.player.slot) ? a.player.slot : a.index;
    const bSlot = Number.isSafeInteger(b.player.slot) ? b.player.slot : b.index;
    return a.player.number - b.player.number || aSlot - bSlot || a.index - b.index;
  });
  const host = currentHost || (room.status === 'closed' ? null : ordered[0]?.player);
  if (host) room.hostId = host.id;
  const usedNumbers = new Set();
  if (host && host.number !== 1) {
    const first = room.players.find((player) => player !== host && player.number === 1);
    if (first) {
      const number = host.number;
      host.number = first.number;
      first.number = number;
    } else {
      host.number = 1;
    }
  }
  if (host) usedNumbers.add(1);
  for (const { player } of ordered) {
    if (player === host) continue;
    if (!Number.isSafeInteger(player.number) || player.number < 1 || player.number > ROOM_CAPACITY
      || usedNumbers.has(player.number)) {
      let number = 1;
      while (usedNumbers.has(number)) number += 1;
      player.number = number;
    }
    usedNumbers.add(player.number);
  }
  if (!Number.isSafeInteger(room.nextNumber) || room.nextNumber < 1) {
    room.nextNumber = room.players.reduce((highest, player) => Math.max(highest, player.number), 0) + 1;
  }
  return room;
}

function nextSlot(players) {
  for (let slot = 0; slot < ROOM_CAPACITY; slot += 1) {
    if (!players.some((player) => player.slot === slot)) return slot;
  }
  return -1;
}

function clearRaceState(room) {
  room.raceId = null;
  room.laps = null;
  room.parkourEvent = null;
  room.startedAt = null;
  room.startAt = null;
  room.seed = null;
  for (const player of room.players) {
    player.result = null;
    player.lastState = null;
  }
}

function acknowledgeClose(ws, code, reason) {
  try {
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
    else ws.close();
  } catch {
    // The peer may already have closed its outgoing side.
  }
}

export class RaceRoom extends DurableObject {
  raceStartInFlight = false;
  voiceTail = Promise.resolve();
  voiceRequests = new Map();

  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS room_state (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
    });
  }

  readRoom() {
    const row = this.ctx.storage.sql.exec('SELECT payload FROM room_state WHERE id = 1').toArray()[0];
    return row ? normalizeLegacyRoom(JSON.parse(row.payload)) : null;
  }

  writeRoom(room) {
    this.ctx.storage.sql.exec(`INSERT INTO room_state (id, payload) VALUES (1, ?)
      ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`, JSON.stringify(room));
  }

  async scheduleAlarm(room) {
    const deadlines = [room.expiresAt];
    if (room.status === 'racing' && finite(room.startAt, 0, Number.MAX_SAFE_INTEGER - RACE_TIMEOUT_MS)) {
      deadlines.push(room.startAt + RACE_TIMEOUT_MS);
    }
    const event = room.parkourEvent;
    if (event?.phase === 'countdown') deadlines.push(event.countdownEndsAt);
    else if (event?.phase === 'running') deadlines.push(event.deadlineAt);
    else if (event?.phase === 'intermission') deadlines.push(event.nextTurnAt);
    await this.ctx.storage.setAlarm(Math.max(0, Math.min(...deadlines)));
  }

  async finalizeExpiredRace(room, now) {
    const elapsed = Math.max(0, now - room.startAt);
    const finished = room.players.filter((player) => player.result)
      .sort((a, b) => a.result.position - b.result.position || a.result.timeMs - b.result.timeMs);
    let position = finished.length;
    for (const player of [...room.players].sort((a, b) => a.number - b.number)) {
      if (player.result) continue;
      position += 1;
      player.result = { timeMs: elapsed, position, bestLapMs: 0 };
    }
    room.status = 'results';
    const rows = [...room.players].sort((a, b) => a.result.position - b.result.position
      || a.result.timeMs - b.result.timeMs);
    this.commit(room, 'results', { rows, room: this.snapshot(room) }, now);
    await this.scheduleAlarm(room);
  }

  hasOpenPlayer(playerId) {
    return this.ctx.getWebSockets().some((ws) => ws.readyState === WebSocket.OPEN
      && attachment(ws)?.playerId === playerId);
  }

  dnfParkourParticipant(room, playerId, reason, now, includeWaiting = false) {
    const event = room.parkourEvent;
    const index = event?.attempts.findIndex((attempt) => attempt.playerId === playerId) ?? -1;
    if (index < 0) return false;
    const attempt = event.attempts[index];
    if (index === event.activeIndex && ['countdown', 'running'].includes(event.phase)) {
      return finishParkourAttempt(event, playerId, reason, now);
    }
    if (includeWaiting && index > event.activeIndex && attempt.status === 'pending') {
      attempt.status = 'dnf';
      attempt.reason = reason;
      return true;
    }
    return false;
  }

  snapshot(room) {
    const connected = new Set(this.ctx.getWebSockets()
      .filter((ws) => ws.readyState === WebSocket.OPEN)
      .map((ws) => attachment(ws)?.playerId));
    const { nextNumber: _nextNumber, voiceMeetingId: _voiceMeetingId, voiceParticipants: _voiceParticipants,
      voiceCreatedAt: _voiceCreatedAt, parkourEvent: _parkourEvent, ...publicRoom } = room;
    return {
      ...publicRoom,
      players: room.players.map((player) => ({ ...player, connected: connected.has(player.id) })),
    };
  }

  send(ws, packet) {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(packet));
    } catch {
      // A close event owns connection cleanup.
    }
  }

  emit(room, type, extra = {}) {
    if (Object.prototype.hasOwnProperty.call(extra, 'room')) extra.room = this.snapshot(room);
    const packet = { type, seq: room.sequence, ...extra };
    for (const ws of this.ctx.getWebSockets()) this.send(ws, packet);
  }

  commit(room, type, extra, now) {
    room.updatedAt = now;
    room.sequence += 1;
    this.writeRoom(room);
    this.emit(room, type, extra);
  }

  error(ws, code) {
    this.send(ws, { type: 'error', error: code });
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    const who = identity(request);
    if (!who) return json({ error: 'login_required' }, 401);
    const code = request.headers.get('x-apex-room-code');
    if (!ROOM_CODE_PATTERN.test(code)) return json({ error: 'invalid_room' }, 400);

    if (pathname === '/create' && request.method === 'POST') {
      if (this.readRoom()) return json({ error: 'room_exists' }, 409);
      this.voiceRequests.clear();
      const now = Date.now();
      const room = emptyRoom(code, now);
      room.hostId = who.playerId;
      room.players.push(newPlayer(who, 1, 0));
      room.nextNumber = 2;
      this.writeRoom(room);
      await this.ctx.storage.setAlarm(room.expiresAt);
      return json({ code }, 201);
    }

    if (pathname === '/snapshot' && request.method === 'GET') {
      const room = this.readRoom();
      if (!room) return json({ error: 'room_not_found' }, 404);
      return json({ room: this.snapshot(room) });
    }

    if (pathname === '/voice' && request.method === 'POST') {
      return this.voice(who);
    }

    if (pathname !== '/live' || request.method !== 'GET') return json({ error: 'not_found' }, 404);
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return json({ error: 'upgrade_required' }, 426);
    }
    return this.join(who, code);
  }

  voice(who) {
    const room = this.readRoom();
    if (!room) return json({ error: 'room_not_found' }, 404);
    if (room.status === 'closed') return json({ error: 'room_closed' }, 409);
    if (!room.players.some((item) => item.id === who.playerId)) {
      return json({ error: 'voice_forbidden' }, 403);
    }

    const now = Date.now();
    const members = new Set(room.players.map((item) => item.id));
    for (const [playerId, requestedAt] of this.voiceRequests) {
      if (!members.has(playerId) || now - requestedAt >= VOICE_COOLDOWN_MS) this.voiceRequests.delete(playerId);
    }
    const previous = this.voiceRequests.get(who.playerId);
    if (previous !== undefined) {
      const retryAfter = Math.max(1, Math.ceil((VOICE_COOLDOWN_MS - (now - previous)) / 1000));
      return json({ error: 'voice_rate_limited' }, 429, { 'retry-after': String(retryAfter) });
    }
    this.voiceRequests.set(who.playerId, now);

    const roomIdentity = { code: room.code, createdAt: room.createdAt };
    const operation = this.voiceTail.then(() => this.mintVoice(who, roomIdentity));
    this.voiceTail = operation.catch(() => {});
    return operation;
  }

  async mintVoice(who, roomIdentity) {
    try {
      const token = await mintRoomVoice(this.env, who.playerId, () => this.readRoom(), (room) => this.writeRoom(room), roomIdentity);
      return json(token);
    } catch (error) {
      if (error instanceof AppError) return errorJson(error.code, error.status);
      return json({ error: 'voice_unavailable' }, 503);
    }
  }

  async join(who, code) {
    const now = Date.now();
    let room = this.readRoom();
    const created = !room;
    if (!room) room = emptyRoom(code, now);
    if (room.status === 'closed') return json({ error: 'room_closed' }, 409);
    let player = room.players.find((item) => item.id === who.playerId);
    if (!player) {
      if (room.status !== 'lobby') return json({ error: 'race_started' }, 409);
      if (room.players.length >= ROOM_CAPACITY) return json({ error: 'room_full' }, 409);
      const slot = nextSlot(room.players);
      if (slot < 0) return json({ error: 'room_full' }, 409);
      const usedNumbers = new Set(room.players.map((item) => item.number));
      let number = 1;
      while (usedNumbers.has(number)) number += 1;
      player = newPlayer(who, number, slot);
      room.players.push(player);
      room.nextNumber = Math.max(room.nextNumber, number + 1);
    } else {
      player.username = who.username;
    }

    if (!room.hostId) room.hostId = player.id;
    for (const ws of this.ctx.getWebSockets()) {
      if (attachment(ws)?.playerId === who.playerId) {
        try { ws.close(4001, 'reconnected'); } catch { /* Already closing. */ }
      }
    }

    const [client, server] = Object.values(new WebSocketPair());
    server.serializeAttachment({ playerId: who.playerId, joinedAt: now, lastStateAt: player.lastState?.at ?? 0, parkourCapable: false });
    this.ctx.acceptWebSocket(server);
    room.updatedAt = now;
    room.sequence += 1;
    this.writeRoom(room);
    this.emit(room, 'room', { room: this.snapshot(room) });
    this.send(server, { type: 'welcome', playerId: who.playerId, seq: room.sequence, serverNow: now, room: this.snapshot(room) });
    if (room.parkourEvent) {
      room.sequence += 1;
      this.writeRoom(room);
      this.send(server, { type: 'parkour', seq: room.sequence, ...parkourPayload(room.parkourEvent) });
    }
    if (created) await this.ctx.storage.setAlarm(room.expiresAt);
    return new Response(null, { status: 101, headers: { 'cache-control': 'no-store' }, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const who = attachment(ws);
    let room = who && this.readRoom();
    if (!who || !room || typeof message !== 'string' || encoder.encode(message).length > MESSAGE_MAX_BYTES) {
      acknowledgeClose(ws, 1008, 'invalid_message');
      return;
    }

    let body;
    try {
      body = JSON.parse(message);
    } catch {
      acknowledgeClose(ws, 1008, 'invalid_message');
      return;
    }
    let player = room.players.find((item) => item.id === who.playerId);
    if (!player) {
      acknowledgeClose(ws, 1008, 'invalid_player');
      return;
    }
    const now = Date.now();

    if (body?.type === 'capabilities' && exactKeys(body, ['type', 'features'])) {
      if (!Array.isArray(body.features) || body.features.length !== 1 || body.features[0] !== 'parkour') {
        return acknowledgeClose(ws, 1008, 'invalid_message');
      }
      who.parkourCapable = true;
      ws.serializeAttachment(who);
      return;
    }

    if (body?.type === 'parkour' && exactKeys(body, ['type', 'courseId'])) {
      const course = getParkourCourse(body.courseId);
      if (!course) return acknowledgeClose(ws, 1008, 'invalid_course');
      if (room.status !== 'roam') return this.error(ws, 'not_roaming');
      if (room.parkourEvent) return this.error(ws, 'parkour_active');
      const capable = new Set(this.ctx.getWebSockets()
        .filter((socket) => socket.readyState === WebSocket.OPEN && attachment(socket)?.parkourCapable === true)
        .map((socket) => attachment(socket)?.playerId));
      if (!room.players.every((item) => capable.has(item.id))) return this.error(ws, 'parkour_unsupported');
      room.parkourEvent = createParkourEvent(course.id, room.players, now);
      for (const item of room.players) item.lastState = null;
      this.commit(room, 'parkour', parkourPayload(room.parkourEvent), now);
      await this.scheduleAlarm(room);
      return;
    }

    if (body?.type === 'parkourCheckpoint' && exactKeys(body, ['type', 'index'])) {
      if (!Number.isInteger(body.index) || body.index < 0 || body.index > 31) {
        return acknowledgeClose(ws, 1008, 'invalid_checkpoint');
      }
      const event = room.parkourEvent;
      const course = event && getParkourCourse(event.courseId);
      const active = event && parkourActiveAttempt(event);
      if (!event || event.phase !== 'running' || !active || active.playerId !== who.playerId) {
        return this.error(ws, 'parkour_not_active');
      }
      if (body.index !== active.checkpoint || body.index >= course.gates.length) {
        return this.error(ws, 'invalid_checkpoint');
      }
      if (now >= event.deadlineAt) {
        tickParkour(event, now);
        this.commit(room, 'parkour', parkourPayload(event), now);
        await this.scheduleAlarm(room);
        return this.error(ws, 'invalid_checkpoint');
      }
      const lastState = player.lastState;
      const gate = course.gates[body.index];
      const distanceSquared = lastState
        ? (lastState.x - gate.x) ** 2 + (lastState.y - gate.y) ** 2 + (lastState.z - gate.z) ** 2
        : Infinity;
      if (!lastState || lastState.at < event.turnStartedAt || now < lastState.at
        || now - lastState.at > PARKOUR_STATE_STALE_MS || distanceSquared > course.gateRadius ** 2) {
        return this.error(ws, 'invalid_checkpoint');
      }
      if (!recordParkourCheckpoint(event, who.playerId, body.index, now)) {
        return this.error(ws, 'invalid_checkpoint');
      }
      this.commit(room, 'parkour', parkourPayload(event), now);
      await this.scheduleAlarm(room);
      return;
    }

    if (body?.type === 'parkourForfeit' && exactKeys(body, ['type'])) {
      const event = room.parkourEvent;
      const active = event && parkourActiveAttempt(event);
      if (!event || !['countdown', 'running'].includes(event.phase) || active?.playerId !== who.playerId) {
        return this.error(ws, 'parkour_not_active');
      }
      this.dnfParkourParticipant(room, who.playerId, 'forfeit', now);
      this.commit(room, 'parkour', parkourPayload(event), now);
      await this.scheduleAlarm(room);
      return;
    }

    if (body?.type === 'parkourReturn' && exactKeys(body, ['type'])) {
      if (room.hostId !== who.playerId) return this.error(ws, 'not_host');
      if (!room.parkourEvent || room.parkourEvent.phase !== 'results') return this.error(ws, 'not_parkour_results');
      room.parkourEvent = null;
      this.commit(room, 'parkour', { event: null }, now);
      await this.scheduleAlarm(room);
      return;
    }

    if (body?.type === 'ready' && exactKeys(body, ['type', 'ready'])) {
      if (typeof body.ready !== 'boolean') return acknowledgeClose(ws, 1008, 'invalid_message');
      if (room.status !== 'lobby') return this.error(ws, 'race_started');
      player.ready = body.ready;
      this.commit(room, 'room', { room: this.snapshot(room) }, now);
      return;
    }

    if (body?.type === 'car' && exactKeys(body, ['type', 'carId'])) {
      if (!CAR_IDS.has(body.carId)) return acknowledgeClose(ws, 1008, 'invalid_car');
      if (room.status !== 'lobby') return this.error(ws, 'race_started');
      player.carId = body.carId;
      this.commit(room, 'room', { room: this.snapshot(room) }, now);
      return;
    }

    if ((body?.type === 'begin' || body?.type === 'rematch') && exactKeys(body, ['type'])) {
      if (room.hostId !== who.playerId) return this.error(ws, 'not_host');
      if (room.status !== 'lobby') return this.error(ws, 'race_started');
      const connected = new Set(this.ctx.getWebSockets()
        .filter((socket) => socket.readyState === WebSocket.OPEN)
        .map((socket) => attachment(socket)?.playerId));
      if (!room.players.every((item) => !connected.has(item.id) || item.ready)) return this.error(ws, 'room_not_ready');
      clearRaceState(room);
      room.status = 'roam';
      this.commit(room, 'room', { room: this.snapshot(room) }, now);
      return;
    }

    if (body?.type === 'race' && exactKeys(body, ['type', 'raceId'])) {
      const race = getRace(body.raceId);
      if (!race) return acknowledgeClose(ws, 1008, 'invalid_race');
      if (room.hostId !== who.playerId) return this.error(ws, 'not_host');
      if (room.status !== 'roam') return this.error(ws, 'not_roaming');
      if (room.parkourEvent) return this.error(ws, 'parkour_active');
      if (this.raceStartInFlight) return this.error(ws, 'race_in_progress');
      this.raceStartInFlight = true;
      let save;
      try {
        save = await readCareerSave(this.env.DB, room.hostId);
      } catch {
        this.error(ws, 'save_unavailable');
        return;
      } finally {
        this.raceStartInFlight = false;
      }
      if (!save || !Array.isArray(save.payload?.completed)) {
        this.error(ws, 'save_unavailable');
        return;
      }
      if (race.requires && !save.payload.completed.includes(race.requires)) {
        this.error(ws, 'race_locked');
        return;
      }
      // D1 I/O can interleave with another room event. Authorize and mutate only
      // the latest durable state, never the pre-await snapshot.
      room = this.readRoom();
      player = room?.players.find((item) => item.id === who.playerId);
      if (!room || !player || room.status === 'closed') return this.error(ws, 'room_closed');
      if (room.hostId !== who.playerId) return this.error(ws, 'not_host');
      if (room.status !== 'roam') return this.error(ws, 'not_roaming');
      if (room.parkourEvent) return this.error(ws, 'parkour_active');
      const raceNow = Date.now();
      clearRaceState(room);
      room.status = 'racing';
      room.raceId = race.id;
      room.laps = race.laps;
      room.startedAt = raceNow;
      room.startAt = raceNow + RACE_COUNTDOWN_MS;
      room.seed = crypto.getRandomValues(new Uint32Array(1))[0];
      this.commit(room, 'start', { room: this.snapshot(room), startAt: room.startAt, serverNow: raceNow }, raceNow);
      await this.scheduleAlarm(room);
      return;
    }

    if (body?.type === 'state') {
      const stateKeys = ['type', 'x', 'y', 'z', 'yaw', 'speed'];
      const hasProgress = hasOwn(body, 'lap') || hasOwn(body, 'gateIdx');
      const gateCount = room.status === 'racing' ? getRace(room.raceId)?.gateCount : 0;
      const validShape = hasProgress
        ? room.status === 'racing' && exactKeys(body, [...stateKeys, 'lap', 'gateIdx'])
          && Number.isInteger(body.lap) && body.lap >= 1 && body.lap <= room.laps
          && Number.isInteger(body.gateIdx) && body.gateIdx >= 0 && body.gateIdx < gateCount
        : exactKeys(body, stateKeys);
      if (!validShape) return acknowledgeClose(ws, 1008, 'invalid_state');
      if (!finite(body.x, -2000, 2000) || !finite(body.y, -100, 500)
        || !finite(body.z, -2000, 2000) || !finite(body.yaw, -1e6, 1e6) || !finite(body.speed, 0, 200)) {
        return acknowledgeClose(ws, 1008, 'invalid_state');
      }
      if (hasProgress) {
        if (!finite(room.startAt, 0, Number.MAX_SAFE_INTEGER) || now < room.startAt) {
          return this.error(ws, 'race_not_started');
        }
        const progress = (body.lap - 1) * gateCount + body.gateIdx;
        const previous = player.lastState;
        const previousProgress = previous && Number.isInteger(previous.lap) && Number.isInteger(previous.gateIdx)
          && previous.lap >= 1 && previous.lap <= room.laps && previous.gateIdx >= 0 && previous.gateIdx < gateCount
          ? (previous.lap - 1) * gateCount + previous.gateIdx : 0;
        if (progress < previousProgress || progress > previousProgress + 1) {
          return acknowledgeClose(ws, 1008, 'invalid_state');
        }
      }
      const interval = room.status === 'racing' ? RACING_STATE_INTERVAL_MS : ROAM_STATE_INTERVAL_MS;
      if (now - who.lastStateAt < interval) return;
      who.lastStateAt = now;
      ws.serializeAttachment(who);
      const state = {
        at: now, x: rounded(body.x), y: rounded(body.y), z: rounded(body.z), yaw: rounded(body.yaw), speed: rounded(body.speed),
        ...(hasProgress ? { lap: body.lap, gateIdx: body.gateIdx } : {}),
      };
      player.lastState = state;
      if (room.status === 'roam' && !room.parkourEvent) player.roamPose = { ...state };
      this.commit(room, 'state', { playerId: player.id, ...state }, now);
      return;
    }

    if (body?.type === 'finish' && exactKeys(body, ['type', 'timeMs', 'position', 'bestLapMs'])) {
      if (room.status !== 'racing' || !finite(room.startAt, 0, Number.MAX_SAFE_INTEGER) || now < room.startAt) {
        return this.error(ws, 'race_not_started');
      }
      if (!finite(body.timeMs, 0, 86400000) || !Number.isInteger(body.position)
        || body.position < 1 || body.position > ROOM_CAPACITY || !finite(body.bestLapMs, 0, 86400000)) {
        return acknowledgeClose(ws, 1008, 'invalid_result');
      }
      if (player.result) return this.error(ws, 'already_finished');
      const gateCount = getRace(room.raceId)?.gateCount;
      const lastState = player.lastState;
      if (!gateCount || !lastState || !Number.isInteger(lastState.lap) || !Number.isInteger(lastState.gateIdx)
        || lastState.lap !== room.laps || lastState.gateIdx !== gateCount - 1 || lastState.at < room.startAt) {
        return this.error(ws, 'race_not_finished');
      }
      const officialTimeMs = now - room.startAt;
      if (!finite(officialTimeMs, 0, 86400000)) return acknowledgeClose(ws, 1008, 'invalid_result');
      const position = room.players.filter((item) => item.result).length + 1;
      player.result = {
        timeMs: officialTimeMs,
        position,
        bestLapMs: Math.min(Math.round(body.bestLapMs), officialTimeMs),
      };
      this.commit(room, 'finish', { playerId: player.id, result: player.result }, now);
      if (room.players.every((item) => item.result)) {
        room.status = 'results';
        const rows = [...room.players].sort((a, b) => a.result.position - b.result.position || a.result.timeMs - b.result.timeMs);
        this.commit(room, 'results', { rows, room: this.snapshot(room) }, now);
      }
      return;
    }

    if (body?.type === 'return' && exactKeys(body, ['type'])) {
      if (room.hostId !== who.playerId) return this.error(ws, 'not_host');
      if (room.status !== 'results') return this.error(ws, 'not_results');
      clearRaceState(room);
      room.status = 'roam';
      this.commit(room, 'room', { room: this.snapshot(room) }, now);
      return;
    }

    if (body?.type === 'leave' && exactKeys(body, ['type'])) {
      await this.explicitLeave(ws);
      return;
    }

    acknowledgeClose(ws, 1008, 'invalid_message');
  }

  async explicitLeave(ws) {
    const who = attachment(ws);
    const room = who && this.readRoom();
    if (!who || !room || !room.players.some((player) => player.id === who.playerId)) {
      acknowledgeClose(ws, 1000, 'left_room');
      return;
    }
    acknowledgeClose(ws, 1000, 'left_room');
    const wasHost = room.hostId === who.playerId;
    const meetingId = room.voiceMeetingId;
    const participantId = room.voiceParticipants?.[who.playerId];
    const parkourChanged = !wasHost && room.parkourEvent
      ? this.dnfParkourParticipant(room, who.playerId, 'disconnect', Date.now(), true)
      : false;
    room.players = room.players.filter((player) => player.id !== who.playerId);
    this.voiceRequests.delete(who.playerId);
    if (wasHost) {
      room.hostId = null;
      room.status = 'closed';
      room.voiceParticipants = {};
      this.voiceRequests.clear();
      clearRaceState(room);
    } else {
      delete room.voiceParticipants?.[who.playerId];
      if (room.status === 'racing' || room.status === 'results') {
        clearRaceState(room);
        room.status = 'roam';
      }
    }
    const now = Date.now();
    room.expiresAt = now + ROOM_IDLE_MS;
    this.commit(room, 'playerLeft', {
      playerId: who.playerId,
      hostId: room.hostId,
      room: this.snapshot(room),
    }, now);
    if (parkourChanged) this.commit(room, 'parkour', parkourPayload(room.parkourEvent), now);
    if (wasHost) {
      for (const socket of this.ctx.getWebSockets()) {
        if (socket !== ws) acknowledgeClose(socket, 1000, 'room_closed');
      }
    } else {
      for (const socket of this.ctx.getWebSockets()) {
        if (socket !== ws && attachment(socket)?.playerId === who.playerId) {
          acknowledgeClose(socket, 1000, 'left_room');
        }
      }
    }
    await this.scheduleAlarm(room);
    if (wasHost) await deactivateMeeting(this.env, meetingId);
    else if (participantId) await revokeParticipant(this.env, meetingId, participantId);
  }

  async preserveDisconnect(ws) {
    const who = attachment(ws);
    const room = who && this.readRoom();
    if (!who || !room || !room.players.some((player) => player.id === who.playerId)) return;
    if (this.ctx.getWebSockets().some((other) => other !== ws && attachment(other)?.playerId === who.playerId)) return;
    const now = Date.now();
    const parkourChanged = room.parkourEvent
      ? this.dnfParkourParticipant(room, who.playerId, 'disconnect', now)
      : false;
    const noSockets = this.ctx.getWebSockets().length === 0;
    if (noSockets) room.expiresAt = now + ROOM_IDLE_MS;
    if (parkourChanged) this.commit(room, 'parkour', parkourPayload(room.parkourEvent), now);
    else if (noSockets) this.writeRoom(room);
    if (parkourChanged || noSockets) await this.scheduleAlarm(room);
  }

  async webSocketClose(ws, code, reason) {
    await this.preserveDisconnect(ws);
    acknowledgeClose(ws, code, reason);
  }

  async webSocketError(ws) {
    await this.preserveDisconnect(ws);
  }

  async alarm() {
    const now = Date.now();
    const room = this.readRoom();
    if (!room) {
      this.ctx.storage.sql.exec('DELETE FROM room_state WHERE id = 1');
      this.voiceRequests.clear();
      return;
    }
    const event = room.parkourEvent;
    if (event) {
      let changed = tickParkour(event, now);
      if (['countdown', 'running'].includes(event.phase)) {
        const active = parkourActiveAttempt(event);
        if (active && !this.hasOpenPlayer(active.playerId)) {
          changed = this.dnfParkourParticipant(room, active.playerId, 'disconnect', now) || changed;
        }
      }
      if (changed) {
        this.commit(room, 'parkour', parkourPayload(event), now);
        await this.scheduleAlarm(room);
        return;
      }
    }
    if (room.status === 'racing' && finite(room.startAt, 0, Number.MAX_SAFE_INTEGER)
      && now >= room.startAt + RACE_TIMEOUT_MS) {
      await this.finalizeExpiredRace(room, now);
      return;
    }
    if (this.ctx.getWebSockets().length > 0) {
      room.expiresAt = now + ROOM_IDLE_MS;
      this.writeRoom(room);
      await this.scheduleAlarm(room);
      return;
    }
    if (now >= room.expiresAt) {
      room.status = 'closed';
      room.hostId = null;
      room.players = [];
      room.voiceParticipants = {};
      clearRaceState(room);
      this.writeRoom(room);
      this.voiceRequests.clear();
      await deactivateMeeting(this.env, room.voiceMeetingId);
      this.ctx.storage.sql.exec('DELETE FROM room_state WHERE id = 1');
      return;
    }
    await this.scheduleAlarm(room);
  }
}
