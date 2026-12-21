-- 0057: Challenges and Collections surfaces removed (Emmanuel, 2026-12-21).
--
-- NON-DESTRUCTIVE BY DECISION: this migration deliberately does NOT drop
-- the challenges / challenge_submissions / collections / collection_posts
-- tables. Removing the feature means code, routes, nav, and links only;
-- existing data stays in the database untouched. The tables are simply
-- no longer read or written by the application. If Emmanuel later decides
-- the data itself should go, that will be a separate, explicit migration.
SELECT 1;
