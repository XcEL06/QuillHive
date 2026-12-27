-- 0066: owner-only CV builder overrides (additive, idempotent, no data touched)
CREATE TABLE IF NOT EXISTS cv_profiles (
  id serial PRIMARY KEY,
  user_id integer NOT NULL UNIQUE REFERENCES users(id),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamp NOT NULL DEFAULT now()
);
