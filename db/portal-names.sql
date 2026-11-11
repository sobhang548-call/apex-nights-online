-- Portal schema, part 2: the name on the racing pass, and the visit log the
-- nightly visitor line is drawn from.
--
-- Applied through create_database_migration/apply_database_migration (restricted
-- DDL only: CREATE TABLE, ALTER TABLE ADD COLUMN, plain CREATE INDEX).
-- Added columns are nullable with no default, by provider rule, so every existing
-- account simply has no real name until it edits nothing — the gate never asks an
-- account that already joined for one.

ALTER TABLE app.players ADD COLUMN real_name text;

CREATE TABLE app.hits (
  id uuid PRIMARY KEY,
  visitor_key text NOT NULL,
  player_id text NOT NULL DEFAULT '',
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX hits_recorded_idx ON app.hits (recorded_at);
