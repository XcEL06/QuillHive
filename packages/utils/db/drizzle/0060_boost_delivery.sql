-- 0060: Boost delivery fixes.
-- Owner pause/resume, canonical payment reference for idempotent
-- duplicate-callback handling, ranking/expiry indexes, and an end date
-- for legacy approved boosts that had none (they boosted forever in
-- some surfaces and never in others).
-- Idempotent: safe on push-built production databases. No data deleted.

ALTER TABLE boost_requests ADD COLUMN IF NOT EXISTS paused_at timestamp;
ALTER TABLE boost_requests ADD COLUMN IF NOT EXISTS payment_reference text;

-- Legacy approved rows without an end get the window they were sold:
-- duration_hours from their start (or creation). Rows already past that
-- window then expire normally instead of boosting forever.
UPDATE boost_requests
SET boost_ends_at = COALESCE(boost_starts_at, created_at)
  + (duration_hours * INTERVAL '1 hour')
WHERE status = 'approved' AND boost_ends_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_boost_requests_post_status_ends
  ON boost_requests (post_id, status, boost_ends_at);
CREATE INDEX IF NOT EXISTS idx_boost_requests_status_ends
  ON boost_requests (status, boost_ends_at);
CREATE INDEX IF NOT EXISTS idx_boost_requests_stripe_session
  ON boost_requests (stripe_session_id) WHERE stripe_session_id IS NOT NULL;
