-- 0064: Trust Score anti-farm gain caps need UTI history.
-- Additive only, idempotent, no data touched. Rows are written when a
-- stored score changes; upward movement is capped at +2/day, +5/week.

CREATE TABLE IF NOT EXISTS trust_score_history (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  uti real NOT NULL,
  recorded_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trust_score_history_user_time
  ON trust_score_history (user_id, recorded_at DESC);
