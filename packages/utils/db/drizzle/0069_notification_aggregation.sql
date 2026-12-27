-- 0069: notification aggregation + dedupe/cursor indexes (additive,
-- idempotent, no data deleted).
-- group_actor_ids records the distinct actors folded into an aggregated
-- notification (likes) so group_count counts people, not events
-- (A -> B -> A was counted as 3). Backfilled from the surviving actor_id
-- for existing rows; group_count itself is left as stored for legacy rows.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS group_actor_ids jsonb;

UPDATE notifications
SET group_actor_ids = jsonb_build_array(actor_id)
WHERE group_actor_ids IS NULL AND actor_id IS NOT NULL;

-- Composite cursor pagination (created_at, id): aggregated rows bump
-- created_at while keeping their original id, so an id-only cursor
-- skipped/duplicated rows.
CREATE INDEX IF NOT EXISTS idx_notifications_user_created_id
  ON notifications (user_id, created_at, id);

-- Dedupe lookups by (user, digest_group) for bulk/official/topic sends.
CREATE INDEX IF NOT EXISTS idx_notifications_user_digest_group
  ON notifications (user_id, digest_group)
  WHERE digest_group IS NOT NULL;

-- Dedupe/aggregation lookups by (user, type, post).
CREATE INDEX IF NOT EXISTS idx_notifications_user_type_post
  ON notifications (user_id, type, post_id);
