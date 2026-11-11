-- Account portal schema for APEX NIGHTS: site-owned players, their sessions,
-- the credential rate limiter, anonymous visitor devices and the owner claim.
-- Submitted through the reviewed migration flow; never from the Function.
-- Plain column types and defaults only, no DML and no raw GRANT/RLS statements
-- (AppHub generates fixed private policies for a function_backend site).

CREATE TABLE app.players (
  id uuid PRIMARY KEY,
  username text NOT NULL UNIQUE,
  password_salt text NOT NULL,
  password_hash text NOT NULL,
  password_iterations integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  visits integer NOT NULL DEFAULT 0,
  races integer NOT NULL DEFAULT 0,
  best_lap_ms integer NOT NULL DEFAULT 0,
  last_device text NOT NULL DEFAULT ''
);
CREATE INDEX players_last_seen_idx ON app.players (last_seen_at);
CREATE INDEX players_created_idx ON app.players (created_at);

CREATE TABLE app.sessions (
  token_digest text PRIMARY KEY,
  player_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_player_idx ON app.sessions (player_id);

CREATE TABLE app.auth_limiter (
  key text PRIMARY KEY,
  window_started_at timestamptz NOT NULL,
  attempt_count integer NOT NULL
);

CREATE TABLE app.devices (
  visitor_key text PRIMARY KEY,
  player_id text NOT NULL DEFAULT '',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  visits integer NOT NULL DEFAULT 0,
  last_device text NOT NULL DEFAULT ''
);
CREATE INDEX devices_last_seen_idx ON app.devices (last_seen_at);

CREATE TABLE app.claims (
  key text PRIMARY KEY,
  player_id uuid NOT NULL,
  created_at timestamptz NOT NULL
);
