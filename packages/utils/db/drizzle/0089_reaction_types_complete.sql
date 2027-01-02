-- 0089: Complete the reaction types.
-- The picker and API accept nine post reaction types (like, love,
-- celebrate, support, insightful, funny, wow, sad, angry) but the
-- 0052 check constraint only allowed the first six, so picking Wow,
-- Sad or Angry failed at insert/update and the UI rolled back.
-- Widen the constraint to the full set the app validates.
-- Comments gain the same typed reactions: comment_likes carries a
-- reaction_type with the same allowed set, plus the unique index the
-- toggle logic always assumed (one reaction per user per comment).
-- Existing duplicate comment likes are collapsed to the earliest row
-- before the unique index is added, and like_count is recounted from
-- the surviving rows so counts stay honest.
-- Idempotent: safe to re-run.

ALTER TABLE "likes" ADD COLUMN IF NOT EXISTS "reaction_type" text NOT NULL DEFAULT 'like';
ALTER TABLE "likes" DROP CONSTRAINT IF EXISTS "likes_reaction_type_check";
ALTER TABLE "likes" ADD CONSTRAINT "likes_reaction_type_check"
  CHECK ("reaction_type" IN ('like', 'love', 'celebrate', 'support', 'insightful', 'funny', 'wow', 'sad', 'angry'));

ALTER TABLE "comment_likes" ADD COLUMN IF NOT EXISTS "reaction_type" text NOT NULL DEFAULT 'like';
ALTER TABLE "comment_likes" DROP CONSTRAINT IF EXISTS "comment_likes_reaction_type_check";
ALTER TABLE "comment_likes" ADD CONSTRAINT "comment_likes_reaction_type_check"
  CHECK ("reaction_type" IN ('like', 'love', 'celebrate', 'support', 'insightful', 'funny', 'wow', 'sad', 'angry'));

DELETE FROM "comment_likes" a
USING "comment_likes" b
WHERE a."comment_id" = b."comment_id"
  AND a."user_id" = b."user_id"
  AND a."id" > b."id";

CREATE UNIQUE INDEX IF NOT EXISTS "comment_likes_comment_user_unique"
  ON "comment_likes" ("comment_id", "user_id");

UPDATE "comments" c
SET "like_count" = COALESCE((
  SELECT count(*)::int FROM "comment_likes" cl WHERE cl."comment_id" = c."id"
), 0);
