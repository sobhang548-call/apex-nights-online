-- Owner dashboard controls: one JSON value per settings key, a suspendable player
-- state, and an append-only race log so a driver's runs can be listed later.
-- Same rules as db/accounts-schema.sql: plain DDL only, no DML and no GRANT/RLS.
--
-- Two things the migration validator rejected, learned the hard way:
--   * an added column must be nullable with no default, so a NULL state means
--     'active' and the Function stays the only writer of it;
--   * `position` is not accepted as a column name, hence finish_pos.

CREATE TABLE app.settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.players ADD COLUMN state text;

CREATE TABLE app.races (
  id uuid PRIMARY KEY,
  player_id uuid NOT NULL,
  race_id text NOT NULL DEFAULT '',
  run_ms integer NOT NULL,
  finish_pos integer NOT NULL DEFAULT 0,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX races_player_idx ON app.races (player_id, recorded_at);
