-- 0063: Per-user Trust Score visibility/display controls.
-- Additive only, idempotent, safe defaults: existing users keep today's
-- behaviour (public, score + level shown) until they choose otherwise.
-- No data touched, nothing dropped.

ALTER TABLE users ADD COLUMN IF NOT EXISTS trust_score_visibility text NOT NULL DEFAULT 'public';
ALTER TABLE users ADD COLUMN IF NOT EXISTS trust_score_display text NOT NULL DEFAULT 'score_level';

-- Normalise any unexpected values (defensive; columns are new, so this is
-- a no-op on a clean database) before adding the check constraints.
UPDATE users SET trust_score_visibility = 'public'
  WHERE trust_score_visibility NOT IN ('public', 'followers', 'mutuals', 'private');
UPDATE users SET trust_score_display = 'score_level'
  WHERE trust_score_display NOT IN ('score_level', 'level_only', 'hidden');

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_trust_score_visibility_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_trust_score_visibility_check
      CHECK (trust_score_visibility IN ('public', 'followers', 'mutuals', 'private'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_trust_score_display_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_trust_score_display_check
      CHECK (trust_score_display IN ('score_level', 'level_only', 'hidden'));
  END IF;
END $$;
