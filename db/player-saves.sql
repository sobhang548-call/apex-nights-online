-- Account-owned career progress. Device settings never enter this payload.
-- Apply through the reviewed Qoder database migration tools; no DML or RLS.
CREATE TABLE app.player_saves (
  player_id uuid PRIMARY KEY REFERENCES app.players(id),
  payload text NOT NULL,
  revision integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
