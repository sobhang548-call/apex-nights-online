import { AppError } from '../functions/http.mjs';

const API_ORIGIN = 'https://api.cloudflare.com';
const MAX_RESPONSE_BYTES = 64 * 1024;
const CLOCK_SKEW_MS = 5 * 1000;
const TOKEN_LIFE_MS = 15 * 60 * 1000 - CLOCK_SKEW_MS;
const MAX_TOKEN_BYTES = 16 * 1024;
const encoder = new TextEncoder();
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = (value, max = 128) => typeof value === 'string' && value.length > 0 && value.length <= max;

function voiceUnavailable() {
  return new AppError('voice_unavailable', 503);
}

export function readVoiceConfig(env) {
  const accountId = env.REALTIMEKIT_ACCOUNT_ID;
  const appId = env.REALTIMEKIT_APP_ID;
  const presetName = env.REALTIMEKIT_PRESET_NAME;
  const secret = env.REALTIMEKIT_APP_SECRET;
  if (typeof accountId !== 'string' || !/^[a-f0-9]{32}$/i.test(accountId)
    || typeof appId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(appId)
    || typeof presetName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(presetName)
    || typeof secret !== 'string' || secret.length < 16 || secret.length > 4096 || /[\x00-\x1f\x7f]/.test(secret)) {
    throw voiceUnavailable();
  }
  return { accountId, appId, presetName, secret };
}

async function readApiJson(response, requireData = true) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw voiceUnavailable();
  const text = await response.text();
  if (encoder.encode(text).byteLength > MAX_RESPONSE_BYTES) throw voiceUnavailable();
  let body;
  try { body = JSON.parse(text); } catch { throw voiceUnavailable(); }
  if (!response.ok || body?.success !== true || (requireData && !record(body.data))) throw voiceUnavailable();
  return body.data;
}

async function apiRequest(config, path, method, body, requireData = true) {
  let response;
  const init = {
    method,
    headers: {
      authorization: `Bearer ${config.secret}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(8000),
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  try {
    response = await fetch(`${API_ORIGIN}/client/v4/accounts/${config.accountId}/realtime/kit/${config.appId}${path}`, init);
  } catch {
    throw voiceUnavailable();
  }
  return readApiJson(response, requireData);
}

async function createMeeting(config, code) {
  const data = await apiRequest(config, '/meetings', 'POST', {
    title: `APEX NIGHTS room ${code}`,
    record_on_start: false,
    live_stream_on_start: false,
    persist_chat: false,
    transcribe_on_end: false,
    summarize_on_end: false,
    enable_sip: false,
    session_keep_alive_time_in_secs: 60,
  });
  if (!identifier(data.id)) throw voiceUnavailable();
  return data.id;
}

function tokenWindow(now) {
  return {
    not_before: new Date(now - CLOCK_SKEW_MS).toISOString(),
    expires_on: new Date(now + TOKEN_LIFE_MS).toISOString(),
  };
}

function authToken(data) {
  if (typeof data.token !== 'string' || data.token.length > MAX_TOKEN_BYTES
    || encoder.encode(data.token).byteLength > MAX_TOKEN_BYTES
    || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(data.token)) {
    throw voiceUnavailable();
  }
  return data.token;
}

async function addParticipant(config, meetingId, player, window) {
  const data = await apiRequest(config, `/meetings/${encodeURIComponent(meetingId)}/participants`, 'POST', {
    name: player.username,
    custom_participant_id: player.id,
    preset_name: config.presetName,
    token: window,
  });
  if (!identifier(data.id)) throw voiceUnavailable();
  return { participantId: data.id, token: authToken(data) };
}

async function refreshParticipant(config, meetingId, participantId, window) {
  const data = await apiRequest(config, `/meetings/${encodeURIComponent(meetingId)}/participants/${encodeURIComponent(participantId)}/token`, 'POST', {
    token: window,
  });
  return authToken(data);
}

export async function revokeParticipant(env, meetingId, participantId) {
  if (!identifier(meetingId) || !identifier(participantId)) return;
  try {
    const config = readVoiceConfig(env);
    await apiRequest(config,
      `/meetings/${encodeURIComponent(meetingId)}/participants/${encodeURIComponent(participantId)}`,
      'DELETE', undefined, false);
  } catch {
    // Upstream cleanup is best effort and must never block local room state.
  }
}

export async function deactivateMeeting(env, meetingId) {
  if (!identifier(meetingId)) return;
  try {
    const config = readVoiceConfig(env);
    await apiRequest(config, `/meetings/${encodeURIComponent(meetingId)}`, 'PATCH', { status: 'INACTIVE' }, false);
  } catch {
    // Upstream cleanup is best effort and must never block local room state.
  }
}

function requireVoiceRoom(loadRoom, playerId, identity = null) {
  const room = loadRoom();
  if (!room || (identity && (room.code !== identity.code || room.createdAt !== identity.createdAt))) {
    throw new AppError('room_not_found', 404);
  }
  if (room.status === 'closed') throw new AppError('room_closed', 409);
  const player = room.players.find((item) => item.id === playerId);
  if (!player) throw new AppError('voice_forbidden', 403);
  return { room, player };
}

// RaceRoom serializes these calls locally. Every external await is followed by a
// fresh authoritative read so leave, close, expiry, and unrelated room updates
// cannot be overwritten by the voice request that was in flight.
export async function mintRoomVoice(env, playerId, loadRoom, persistRoom, expectedIdentity = null) {
  let { room, player } = requireVoiceRoom(loadRoom, playerId, expectedIdentity);
  const roomIdentity = expectedIdentity ?? { code: room.code, createdAt: room.createdAt };
  const config = readVoiceConfig(env);
  const now = Date.now();
  const window = tokenWindow(now);
  let meetingId = identifier(room.voiceMeetingId) ? room.voiceMeetingId : null;

  if (!meetingId) {
    const createdMeetingId = await createMeeting(config, room.code);
    let current;
    try {
      current = requireVoiceRoom(loadRoom, playerId, roomIdentity);
    } catch (error) {
      await deactivateMeeting(env, createdMeetingId);
      throw error;
    }
    const currentMeetingId = identifier(current.room.voiceMeetingId) ? current.room.voiceMeetingId : null;
    room = current.room;
    player = current.player;
    if (currentMeetingId && currentMeetingId !== createdMeetingId) {
      await deactivateMeeting(env, createdMeetingId);
      meetingId = currentMeetingId;
    } else if (!currentMeetingId) {
      meetingId = createdMeetingId;
      room.voiceMeetingId = meetingId;
      room.voiceCreatedAt = now;
      if (!record(room.voiceParticipants)) room.voiceParticipants = {};
      try {
        persistRoom(room);
      } catch (error) {
        await deactivateMeeting(env, meetingId);
        throw error;
      }
    } else {
      meetingId = currentMeetingId;
    }
  }

  ({ room, player } = requireVoiceRoom(loadRoom, playerId, roomIdentity));
  if (room.voiceMeetingId !== meetingId) throw voiceUnavailable();
  if (!record(room.voiceParticipants)) room.voiceParticipants = {};
  const existing = Object.prototype.hasOwnProperty.call(room.voiceParticipants, player.id)
    ? room.voiceParticipants[player.id] : null;
  if (identifier(existing)) {
    const token = await refreshParticipant(config, meetingId, existing, window);
    let current;
    try {
      current = requireVoiceRoom(loadRoom, playerId, roomIdentity);
    } catch (error) {
      await revokeParticipant(env, meetingId, existing);
      throw error;
    }
    if (current.room.voiceMeetingId !== meetingId
      || current.room.voiceParticipants?.[playerId] !== existing) {
      await revokeParticipant(env, meetingId, existing);
      throw voiceUnavailable();
    }
    return { authToken: token, expiresAt: window.expires_on };
  }

  const added = await addParticipant(config, meetingId, player, window);
  let current;
  try {
    current = requireVoiceRoom(loadRoom, playerId, roomIdentity);
  } catch (error) {
    await revokeParticipant(env, meetingId, added.participantId);
    throw error;
  }
  if (current.room.voiceMeetingId !== meetingId) {
    await revokeParticipant(env, meetingId, added.participantId);
    throw voiceUnavailable();
  }
  if (!record(current.room.voiceParticipants)) current.room.voiceParticipants = {};
  const concurrent = current.room.voiceParticipants[player.id];
  if (identifier(concurrent) && concurrent !== added.participantId) {
    await revokeParticipant(env, meetingId, added.participantId);
    throw voiceUnavailable();
  }
  current.room.voiceParticipants = {
    ...current.room.voiceParticipants,
    [player.id]: added.participantId,
  };
  try {
    persistRoom(current.room);
  } catch (error) {
    await revokeParticipant(env, meetingId, added.participantId);
    throw error;
  }
  return { authToken: added.token, expiresAt: window.expires_on };
}
