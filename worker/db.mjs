import { AppError } from '../functions/http.mjs';

export async function first(db, sql, ...bindings) {
  try {
    return await db.prepare(sql).bind(...bindings).first();
  } catch (error) {
    console.error(`[portal] database read failed: ${String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 160)}`);
    throw new AppError('database_unavailable', 503);
  }
}

export async function all(db, sql, ...bindings) {
  try {
    return (await db.prepare(sql).bind(...bindings).all()).results;
  } catch (error) {
    console.error(`[portal] database read failed: ${String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 160)}`);
    throw new AppError('database_unavailable', 503);
  }
}

export async function run(db, sql, ...bindings) {
  try {
    const result = await db.prepare(sql).bind(...bindings).run();
    if (!result.success) throw new Error('D1 write was not confirmed');
    return result;
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error(`[portal] database write failed: ${String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 160)}`);
    throw new AppError('database_unavailable', 503);
  }
}

export const iso = (ms) => new Date(ms).toISOString();
export const playerState = (row) => row?.state === 'suspended' ? 'suspended' : 'active';
