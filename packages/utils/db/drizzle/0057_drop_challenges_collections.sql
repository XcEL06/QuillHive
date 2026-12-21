-- 0057: Challenges and Collections removed entirely (Emmanuel, 2026-12-21).
-- Drops their tables. DEPLOY ORDER: ship code with the challenges/collections
-- routes and schema removed first (or in the same release, since migrations
-- run before the new API starts); old code querying these tables will error
-- after this runs. Collection posts only linked existing posts, and
-- challenge submissions only linked posts/users, so no user content is lost.
-- Idempotent.
DROP TABLE IF EXISTS "challenge_submissions" CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS "challenges" CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS "collection_posts" CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS "collections" CASCADE;
