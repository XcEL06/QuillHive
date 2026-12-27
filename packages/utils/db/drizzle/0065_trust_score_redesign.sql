-- 0065: Trust Score full redesign component storage.
-- Additive only, idempotent, no data touched. Legacy cvs/bcs/cts/avg_cis
-- columns stay for older clients; new columns hold the five redesign
-- components (points of 100) plus gate evidence counters.

ALTER TABLE user_trust_scores ADD COLUMN IF NOT EXISTS verified_outcomes real NOT NULL DEFAULT 0;
ALTER TABLE user_trust_scores ADD COLUMN IF NOT EXISTS consistency real NOT NULL DEFAULT 0;
ALTER TABLE user_trust_scores ADD COLUMN IF NOT EXISTS content_quality real NOT NULL DEFAULT 0;
ALTER TABLE user_trust_scores ADD COLUMN IF NOT EXISTS community_trust real NOT NULL DEFAULT 0;
ALTER TABLE user_trust_scores ADD COLUMN IF NOT EXISTS identity_score real NOT NULL DEFAULT 0;
ALTER TABLE user_trust_scores ADD COLUMN IF NOT EXISTS active_weeks integer NOT NULL DEFAULT 0;
ALTER TABLE user_trust_scores ADD COLUMN IF NOT EXISTS quality_interactions integer NOT NULL DEFAULT 0;
ALTER TABLE user_trust_scores ADD COLUMN IF NOT EXISTS verified_outcome_count integer NOT NULL DEFAULT 0;
ALTER TABLE user_trust_scores ADD COLUMN IF NOT EXISTS formula_version integer NOT NULL DEFAULT 1;
