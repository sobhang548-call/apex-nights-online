CREATE TABLE leaderboard_entries (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  race_id TEXT NOT NULL CHECK (race_id = 'dockside'),
  run_ms INTEGER NOT NULL CHECK (run_ms BETWEEN 24956 AND 3600000),
  finish_pos INTEGER NOT NULL CHECK (finish_pos >= 1),
  recorded_at INTEGER NOT NULL
);

CREATE INDEX leaderboard_rank_idx ON leaderboard_entries (race_id, run_ms, recorded_at, player_id);

CREATE TABLE leaderboard_attempts (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  race_id TEXT NOT NULL CHECK (race_id = 'dockside'),
  next_gate INTEGER NOT NULL DEFAULT 0 CHECK (next_gate BETWEEN 0 AND 6),
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (player_id, race_id)
);

CREATE INDEX leaderboard_attempt_player_idx ON leaderboard_attempts (player_id, race_id);
