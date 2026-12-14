import crypto from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const defaultPath = process.env.RAILWAY_VOLUME_MOUNT_PATH
  ? join(process.env.RAILWAY_VOLUME_MOUNT_PATH, 'apex-nights.sqlite')
  : join(process.cwd(), 'data', 'apex-nights.sqlite');
const file = process.env.APEX_DATA_FILE || defaultPath;
mkdirSync(dirname(file), { recursive: true });

const db = new DatabaseSync(file);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS accounts (
    username_key TEXT PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL,
    real_name TEXT NOT NULL,
    password TEXT NOT NULL,
    admin INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    player_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS saves (
    player_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

export const sessionKey = (token) => crypto.createHash('sha256').update(token).digest('hex');

export function loadAccounts() {
  const accounts = new Map();
  for (const row of db.prepare('SELECT username_key, id, username, real_name, password, admin FROM accounts').all()) {
    accounts.set(row.username_key, {
      id: row.id,
      username: row.username,
      realName: row.real_name,
      password: row.password,
      admin: row.admin === 1,
    });
  }
  return accounts;
}

export function loadSessions(accounts) {
  const sessions = new Map();
  const now = Date.now();
  for (const row of db.prepare('SELECT token_hash, player_id, expires_at FROM sessions WHERE expires_at > ?').all(now)) {
    const user = [...accounts.values()].find((account) => account.id === row.player_id);
    if (user) sessions.set(row.token_hash, user);
  }
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  return sessions;
}

export function loadSaves() {
  const saves = new Map();
  for (const row of db.prepare('SELECT player_id, revision, updated_at, payload FROM saves').all()) {
    try {
      saves.set(row.player_id, {
        revision: row.revision,
        updatedAt: row.updated_at,
        payload: JSON.parse(row.payload),
      });
    } catch {
      // Ignore one corrupt row rather than preventing every player from signing in.
    }
  }
  return saves;
}

export function loadSettings() {
  const values = {};
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    try { values[row.key] = JSON.parse(row.value); } catch { /* keep defaults */ }
  }
  return values;
}

export function saveAccount(key, user) {
  db.prepare(`INSERT INTO accounts (username_key, id, username, real_name, password, admin)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(username_key) DO UPDATE SET
      id=excluded.id, username=excluded.username, real_name=excluded.real_name,
      password=excluded.password, admin=excluded.admin`)
    .run(key, user.id, user.username, user.realName, user.password, user.admin ? 1 : 0);
}

export function saveSession(token, user) {
  db.prepare(`INSERT OR REPLACE INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)`)
    .run(sessionKey(token), user.id, Date.now() + 2592000000);
}

export function deleteSession(token) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sessionKey(token));
}

export function saveCareer(playerId, save) {
  db.prepare(`INSERT INTO saves (player_id, revision, updated_at, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT(player_id) DO UPDATE SET
      revision=excluded.revision, updated_at=excluded.updated_at, payload=excluded.payload`)
    .run(playerId, save.revision, save.updatedAt, JSON.stringify(save.payload));
}

export function saveSetting(key, value) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}

export { file as persistenceFile };
