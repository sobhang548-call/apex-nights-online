CREATE TABLE players (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_iterations INTEGER NOT NULL,
  real_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  visits INTEGER NOT NULL DEFAULT 0,
  races INTEGER NOT NULL DEFAULT 0,
  best_lap_ms INTEGER NOT NULL DEFAULT 0,
  last_device TEXT NOT NULL DEFAULT '',
  state TEXT,
  play_ms INTEGER,
  play_from_at INTEGER,
  suspended_at INTEGER
);
CREATE INDEX players_last_seen_idx ON players (last_seen_at);
CREATE INDEX players_created_idx ON players (created_at);

CREATE TABLE sessions (
  token_digest TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX sessions_player_idx ON sessions (player_id);

CREATE TABLE auth_limiter (
  key TEXT PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL
);

CREATE TABLE devices (
  visitor_key TEXT PRIMARY KEY,
  player_id TEXT NOT NULL DEFAULT '',
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  visits INTEGER NOT NULL DEFAULT 0,
  last_device TEXT NOT NULL DEFAULT ''
);
CREATE INDEX devices_last_seen_idx ON devices (last_seen_at);

CREATE TABLE claims (
  key TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE hits (
  id TEXT PRIMARY KEY,
  visitor_key TEXT NOT NULL,
  player_id TEXT NOT NULL DEFAULT '',
  recorded_at INTEGER NOT NULL
);
CREATE INDEX hits_recorded_idx ON hits (recorded_at);
CREATE INDEX hits_visitor_idx ON hits (visitor_key, recorded_at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE races (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  race_id TEXT NOT NULL DEFAULT '',
  run_ms INTEGER NOT NULL,
  finish_pos INTEGER NOT NULL DEFAULT 0,
  recorded_at INTEGER NOT NULL
);
CREATE INDEX races_player_idx ON races (player_id, recorded_at);

CREATE TABLE player_saves (
  player_id TEXT PRIMARY KEY REFERENCES players (id) ON DELETE CASCADE,
  payload TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
