import { AppError, resolveOrigin } from '../functions/http.mjs';
import { newRoomCode, ROOM_CODE_PATTERN } from './room.mjs';

function identityHeaders(session, player, code) {
  const headers = new Headers({
    'x-apex-player-id': session.playerId,
    'x-apex-username': player.username,
    'x-apex-room-code': code,
  });
  return headers;
}

export async function createRoom(env, session, player) {
  const origin = resolveOrigin(env.PUBLIC_ORIGIN);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const code = newRoomCode();
    const response = await env.RACE_ROOM.getByName(code).fetch(new Request(`${origin}/create`, {
      method: 'POST',
      headers: identityHeaders(session, player, code),
    }));
    if (response.status === 201) return response;
    if (response.status !== 409) break;
  }
  throw new AppError('room_unavailable', 503);
}

export async function proxyRoom(env, request, session, player, code, action) {
  if (!ROOM_CODE_PATTERN.test(code)) throw new AppError('invalid_room', 400);
  const headers = identityHeaders(session, player, code);
  const upgrade = request.headers.get('upgrade');
  if (upgrade) {
    headers.set('upgrade', upgrade);
    headers.set('connection', 'Upgrade');
  }
  return env.RACE_ROOM.getByName(code).fetch(new Request(
    `${resolveOrigin(env.PUBLIC_ORIGIN)}/${action}`,
    { method: request.method, headers },
  ));
}
