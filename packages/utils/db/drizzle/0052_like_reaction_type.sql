-- Reaction picker on the post Like button: a like now carries a type
-- (like | love | celebrate | support | insightful | funny). Existing rows
-- are plain likes. Idempotent so it is safe where the column already landed.
ALTER TABLE "likes" ADD COLUMN IF NOT EXISTS "reaction_type" text NOT NULL DEFAULT 'like';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'likes_reaction_type_check'
  ) THEN
    ALTER TABLE "likes" ADD CONSTRAINT "likes_reaction_type_check"
      CHECK ("reaction_type" IN ('like', 'love', 'celebrate', 'support', 'insightful', 'funny'));
  END IF;
END $$;
