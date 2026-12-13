import { AppError } from './http.mjs';

export const CLIENT_ERROR_LIMIT_BYTES = 4096;
const FIELDS = ['name', 'messageHash', 'stack', 'screen', 'version'];
const SCREENS = new Set(['gate', 'loading', 'game', 'menu', 'boot']);
const FRAME = /^(?:src|vendor)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.js:([1-9][0-9]{0,5}):([1-9][0-9]{0,4})$/;

export function validateClientError(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).length !== FIELDS.length
    || Object.keys(body).some((key) => !FIELDS.includes(key))) {
    throw new AppError('invalid_client_error', 400);
  }
  const { name, messageHash, stack, screen, version } = body;
  if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9 _-]{0,79}$/.test(name)
    || typeof messageHash !== 'string' || !/^[a-f0-9]{64}$/.test(messageHash)
    || !SCREENS.has(screen)
    || typeof version !== 'string' || version.length > 32
      || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]{1,20})?$/.test(version)
    || !Array.isArray(stack) || stack.length > 8) {
    throw new AppError('invalid_client_error', 400);
  }
  const frames = [];
  for (const frame of stack) {
    if (typeof frame !== 'string') throw new AppError('invalid_client_error', 400);
    const match = FRAME.exec(frame);
    if (!match || Number(match[1]) > 1000000 || Number(match[2]) > 65535) {
      throw new AppError('invalid_client_error', 400);
    }
    frames.push(frame);
  }
  return { name, messageHash, stack: frames, screen, version };
}
