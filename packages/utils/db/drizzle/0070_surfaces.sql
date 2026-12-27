-- 0070: surfaces pack (additive, idempotent, no data deleted).
--
-- 1. Standalone polls may hide results until the viewer votes. The
--    flag was accepted by the API and dropped; persist it. Existing
--    polls keep the historical show-results behaviour (default true).
ALTER TABLE polls
  ADD COLUMN IF NOT EXISTS show_results_before_voting boolean NOT NULL DEFAULT true;

-- 2. Saved posts: the (user, post) unique index backs conflict-safe,
--    idempotent saves. It already exists on repaired deployments;
--    create it where missing, but only when no duplicates would make
--    creation fail (duplicates are never silently deleted here).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'saved_posts_user_post_unique'
  ) AND NOT EXISTS (
    SELECT 1 FROM saved_posts
    GROUP BY user_id, post_id
    HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS saved_posts_user_post_unique
      ON saved_posts (user_id, post_id);
  END IF;
END $$;

-- 3. Surface read indexes: saved list ordering, poll vote replacement,
--    follower/following edge lists, and people discovery.
CREATE INDEX IF NOT EXISTS idx_saved_posts_user_created
  ON saved_posts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_poll_votes_poll_user
  ON poll_votes (poll_id, user_id);
CREATE INDEX IF NOT EXISTS idx_follows_following_created
  ON follows (following_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_follows_follower_created
  ON follows (follower_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_discovery
  ON users (show_in_search, profile_visibility)
  WHERE is_deleted = false AND is_banned = false;
