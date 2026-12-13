CREATE TABLE player_play_days (
  player_id TEXT NOT NULL REFERENCES players (id) ON DELETE CASCADE,
  day INTEGER NOT NULL CHECK (day >= 0),
  play_ms INTEGER NOT NULL CHECK (play_ms >= 0),
  PRIMARY KEY (player_id, day)
);

CREATE INDEX player_play_days_day_idx ON player_play_days (day, player_id);

CREATE TABLE leaderboard_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  published_at INTEGER NOT NULL,
  refresh_at INTEGER,
  publication_id TEXT NOT NULL
);

CREATE TABLE leaderboard_snapshot_entries (
  board TEXT NOT NULL CHECK (board IN ('play_time', 'race_average')),
  rank INTEGER NOT NULL CHECK (rank BETWEEN 1 AND 20),
  player_id TEXT NOT NULL REFERENCES players (id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  play_ms INTEGER NOT NULL DEFAULT 0 CHECK (play_ms >= 0),
  total_ms INTEGER NOT NULL DEFAULT 0 CHECK (total_ms >= 0),
  race_count INTEGER NOT NULL DEFAULT 0 CHECK (race_count >= 0),
  PRIMARY KEY (board, rank),
  UNIQUE (board, player_id)
);

CREATE INDEX leaderboard_snapshot_player_idx
  ON leaderboard_snapshot_entries (board, player_id);

CREATE TABLE leaderboard_snapshot_races (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players (id) ON DELETE CASCADE,
  race_id TEXT NOT NULL CHECK (race_id IN (
    'dockside', 'sunset', 'downtown', 'neon', 'harbor', 'industrial',
    'coast', 'zenith', 'midtown', 'ring', 'king', 'legend'
  )),
  run_ms INTEGER NOT NULL CHECK (run_ms BETWEEN 1000 AND 3600000),
  finish_pos INTEGER NOT NULL DEFAULT 0 CHECK (finish_pos BETWEEN 0 AND 64),
  recorded_at INTEGER NOT NULL
);

CREATE INDEX leaderboard_snapshot_races_player_idx
  ON leaderboard_snapshot_races (player_id, recorded_at DESC, id ASC);

CREATE TRIGGER players_play_day_accrual
AFTER UPDATE OF play_ms ON players
WHEN NEW.play_ms IS NOT NULL
  AND (OLD.play_ms IS NULL OR NEW.play_ms > OLD.play_ms)
  AND typeof(OLD.play_from_at) IN ('integer', 'real')
BEGIN
  INSERT INTO player_play_days (player_id, day, play_ms)
  VALUES (
    NEW.id,
    CAST(OLD.play_from_at / 86400000 AS INTEGER) * 86400000,
    MIN(
      NEW.play_ms - COALESCE(OLD.play_ms, 0),
      86400000 - (OLD.play_from_at % 86400000)
    )
  )
  ON CONFLICT (player_id, day) DO UPDATE SET
    play_ms = MIN(player_play_days.play_ms + excluded.play_ms, 9223372036854775807)
  WHERE excluded.play_ms > 0;

  INSERT INTO player_play_days (player_id, day, play_ms)
  SELECT
    NEW.id,
    (CAST(OLD.play_from_at / 86400000 AS INTEGER) + 1) * 86400000,
    NEW.play_ms - COALESCE(OLD.play_ms, 0)
      - (86400000 - (OLD.play_from_at % 86400000))
  WHERE NEW.play_ms - COALESCE(OLD.play_ms, 0)
    > 86400000 - (OLD.play_from_at % 86400000)
  ON CONFLICT (player_id, day) DO UPDATE SET
    play_ms = MIN(player_play_days.play_ms + excluded.play_ms, 9223372036854775807)
  WHERE excluded.play_ms > 0;
END;

INSERT INTO leaderboard_state (id, published_at, refresh_at, publication_id)
VALUES (1, CAST(strftime('%s', 'now') AS INTEGER) * 1000, NULL, 'migration-0003');

WITH ranked AS (
  SELECT
    p.id,
    p.username,
    COALESCE(p.play_ms, 0) AS play_ms,
    ROW_NUMBER() OVER (
      ORDER BY COALESCE(p.play_ms, 0) DESC, p.username COLLATE NOCASE ASC, p.id ASC
    ) AS rank
  FROM players p
  WHERE COALESCE(p.state, 'active') = 'active' AND COALESCE(p.play_ms, 0) > 0
)
INSERT INTO leaderboard_snapshot_entries
  (board, rank, player_id, username, play_ms, total_ms, race_count)
SELECT 'play_time', rank, id, username, play_ms, 0, 0
FROM ranked
WHERE rank <= 20;

WITH eligible AS (
  SELECT player_id, COUNT(*) AS race_count, SUM(run_ms) AS total_ms
  FROM races
  WHERE race_id IN (
    'dockside', 'sunset', 'downtown', 'neon', 'harbor', 'industrial',
    'coast', 'zenith', 'midtown', 'ring', 'king', 'legend'
  )
  GROUP BY player_id
  HAVING COUNT(*) >= 3
), ranked AS (
  SELECT
    p.id,
    p.username,
    e.total_ms,
    e.race_count,
    ROW_NUMBER() OVER (
      ORDER BY e.total_ms * 1.0 / e.race_count ASC,
        e.race_count DESC, p.username COLLATE NOCASE ASC, p.id ASC
    ) AS rank
  FROM eligible e
  JOIN players p ON p.id = e.player_id
  WHERE COALESCE(p.state, 'active') = 'active'
)
INSERT INTO leaderboard_snapshot_entries
  (board, rank, player_id, username, play_ms, total_ms, race_count)
SELECT 'race_average', rank, id, username, 0, total_ms, race_count
FROM ranked
WHERE rank <= 20;

INSERT INTO leaderboard_snapshot_races (id, player_id, race_id, run_ms, finish_pos, recorded_at)
SELECT r.id, r.player_id, r.race_id, r.run_ms, r.finish_pos, r.recorded_at
FROM races r
JOIN leaderboard_snapshot_entries e ON e.player_id = r.player_id AND e.board = 'race_average'
WHERE r.race_id IN (
  'dockside', 'sunset', 'downtown', 'neon', 'harbor', 'industrial',
  'coast', 'zenith', 'midtown', 'ring', 'king', 'legend'
);
