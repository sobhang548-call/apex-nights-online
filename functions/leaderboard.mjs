import { AppError } from './http.mjs';

export const LEADERBOARD_BOARDS = Object.freeze(['play_time', 'best_times', 'parkour', 'race_average']);

export function validateLeaderboardBoard(raw) {
  if (raw === undefined || raw === null || raw === '') return 'play_time';
  if (!LEADERBOARD_BOARDS.includes(raw)) throw new AppError('invalid_input', 400);
  return raw;
}

export function validateLeaderboardLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return 20;
  if (!/^[0-9]{1,2}$/.test(raw)) throw new AppError('invalid_input', 400);
  const limit = Number(raw);
  if (limit < 1 || limit > 20) throw new AppError('invalid_input', 400);
  return limit;
}

export function validateLeaderboardOffset(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  if (!/^[0-9]{1,7}$/.test(raw)) throw new AppError('invalid_input', 400);
  const offset = Number(raw);
  if (offset > 1000000) throw new AppError('invalid_input', 400);
  return offset;
}

export function validateLeaderboardUsername(raw) {
  if (typeof raw !== 'string' || !/^[a-z0-9][a-z0-9_-]{2,23}$/.test(raw)) {
    throw new AppError('invalid_input', 400);
  }
  return raw;
}
