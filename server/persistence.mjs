// Module responsibility: SQLite schema, migrations, and durable game records.
import crypto from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const defaultPath = process.env.RAILWAY_VOLUME_MOUNT_PATH
  ? join(process.env.RAILWAY_VOLUME_MOUNT_PATH, "apex-nights.sqlite")
  : join(process.cwd(), "data", "apex-nights.sqlite");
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
    phone TEXT NOT NULL DEFAULT '',
    password TEXT NOT NULL,
    admin INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'active',
    suspended_browser_key TEXT NOT NULL DEFAULT '',
    browser_key TEXT NOT NULL DEFAULT ''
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
  CREATE TABLE IF NOT EXISTS metrics (
    id TEXT PRIMARY KEY,
    player_id TEXT,
    visitor_key TEXT,
    visits INTEGER NOT NULL DEFAULT 0,
    play_ms INTEGER NOT NULL DEFAULT 0,
    races INTEGER NOT NULL DEFAULT 0,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    last_device TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS activity_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    play_ms INTEGER NOT NULL DEFAULT 0,
    races INTEGER NOT NULL DEFAULT 0
  );
`);

// Older Railway volumes predate phone collection. Add the nullable-safe column
// in place so existing drivers can still sign in and new registrations can save
// their number without resetting account data.
const accountColumns = db
  .prepare("PRAGMA table_info(accounts)")
  .all()
  .map((row) => row.name);
if (!accountColumns.includes("phone"))
  db.exec("ALTER TABLE accounts ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
if (!accountColumns.includes("state"))
  db.exec("ALTER TABLE accounts ADD COLUMN state TEXT NOT NULL DEFAULT 'active'");
if (!accountColumns.includes("suspended_browser_key"))
  db.exec(
    "ALTER TABLE accounts ADD COLUMN suspended_browser_key TEXT NOT NULL DEFAULT ''",
  );
if (!accountColumns.includes("browser_key"))
  db.exec("ALTER TABLE accounts ADD COLUMN browser_key TEXT NOT NULL DEFAULT ''");

export const sessionKey = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");

export function loadAccounts() {
  const accounts = new Map();
  for (const row of db
    .prepare(
      "SELECT username_key, id, username, real_name, phone, password, admin, state, suspended_browser_key, browser_key FROM accounts",
    )
    .all()) {
    accounts.set(row.username_key, {
      id: row.id,
      username: row.username,
      realName: row.real_name,
      phone: row.phone || "",
      password: row.password,
      admin: row.admin === 1,
      state: row.state === "suspended" ? "suspended" : "active",
      suspendedBrowserKey: row.suspended_browser_key || "",
      browserKey: row.browser_key || "",
    });
  }
  return accounts;
}

export function loadSessions(accounts) {
  const sessions = new Map();
  const now = Date.now();
  for (const row of db
    .prepare(
      "SELECT token_hash, player_id, expires_at FROM sessions WHERE expires_at > ?",
    )
    .all(now)) {
    const user = [...accounts.values()].find(
      (account) => account.id === row.player_id,
    );
    if (user) sessions.set(row.token_hash, user);
  }
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  return sessions;
}

export function loadSaves() {
  const saves = new Map();
  for (const row of db
    .prepare("SELECT player_id, revision, updated_at, payload FROM saves")
    .all()) {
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
  for (const row of db.prepare("SELECT key, value FROM settings").all()) {
    try {
      values[row.key] = JSON.parse(row.value);
    } catch {
      /* keep defaults */
    }
  }
  return values;
}

export function loadMetrics() {
  const metrics = new Map();
  for (const row of db
    .prepare(
      "SELECT id, player_id, visitor_key, visits, play_ms, races, first_seen_at, last_seen_at, last_device FROM metrics",
    )
    .all()) {
    metrics.set(row.id, {
      id: row.id,
      playerId: row.player_id || null,
      visitorKey: row.visitor_key || null,
      visits: Number(row.visits) || 0,
      playMs: Number(row.play_ms) || 0,
      races: Number(row.races) || 0,
      firstSeenAt: Number(row.first_seen_at),
      lastSeenAt: Number(row.last_seen_at),
      lastDevice: row.last_device || "",
    });
  }
  return metrics;
}

export function saveAccount(key, user) {
  db.prepare(
    `INSERT INTO accounts (username_key, id, username, real_name, phone, password, admin, state, suspended_browser_key, browser_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(username_key) DO UPDATE SET
      id=excluded.id, username=excluded.username, real_name=excluded.real_name, phone=excluded.phone,
      password=excluded.password, admin=excluded.admin, state=excluded.state,
      suspended_browser_key=excluded.suspended_browser_key, browser_key=excluded.browser_key`,
  ).run(
    key,
    user.id,
    user.username,
    user.realName,
    user.phone || "",
    user.password,
    user.admin ? 1 : 0,
    user.state === "suspended" ? "suspended" : "active",
    user.suspendedBrowserKey || "",
    user.browserKey || "",
  );
}

export function deleteAccount(key) {
  db.prepare("DELETE FROM accounts WHERE username_key = ?").run(key);
}

export function saveSession(token, user) {
  db.prepare(
    `INSERT OR REPLACE INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)`,
  ).run(sessionKey(token), user.id, Date.now() + 2592000000);
}

export function deleteSession(token) {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(
    sessionKey(token),
  );
}

// Remove one session by its stored token hash. The in-memory sessions map is
// keyed by that hash, so admin revocation must delete by hash directly —
// deleteSession() would hash the hash again and leave the row alive, letting
// the old cookie come back after a server restart.
export function deleteSessionHash(hash) {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash);
}

export function saveCareer(playerId, save) {
  db.prepare(
    `INSERT INTO saves (player_id, revision, updated_at, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT(player_id) DO UPDATE SET
      revision=excluded.revision, updated_at=excluded.updated_at, payload=excluded.payload`,
  ).run(playerId, save.revision, save.updatedAt, JSON.stringify(save.payload));
}

export function saveSetting(key, value) {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
    key,
    JSON.stringify(value),
  );
}

export function saveMetric(metric) {
  db.prepare(
    `INSERT INTO metrics (id, player_id, visitor_key, visits, play_ms, races, first_seen_at, last_seen_at, last_device)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET player_id=excluded.player_id, visitor_key=excluded.visitor_key,
      visits=excluded.visits, play_ms=excluded.play_ms, races=excluded.races,
      first_seen_at=excluded.first_seen_at, last_seen_at=excluded.last_seen_at, last_device=excluded.last_device`,
  ).run(
    metric.id,
    metric.playerId || null,
    metric.visitorKey || null,
    metric.visits || 0,
    metric.playMs || 0,
    metric.races || 0,
    metric.firstSeenAt,
    metric.lastSeenAt,
    metric.lastDevice || "",
  );
}

export function saveActivityEvent(playerId, event) {
  if (!playerId || (!event.playMs && !event.races)) return;
  db.prepare(
    "INSERT INTO activity_events (player_id, at, play_ms, races) VALUES (?, ?, ?, ?)",
  ).run(
    playerId,
    Number(event.at) || Date.now(),
    Math.max(0, Math.round(Number(event.playMs) || 0)),
    Math.max(0, Math.round(Number(event.races) || 0)),
  );
}

export function loadActivityEvents() {
  return db
    .prepare(
      "SELECT player_id, at, play_ms, races FROM activity_events ORDER BY at ASC",
    )
    .all()
    .map((row) => ({
      playerId: row.player_id,
      at: Number(row.at),
      playMs: Number(row.play_ms) || 0,
      races: Number(row.races) || 0,
    }));
}

export { file as persistenceFile };
