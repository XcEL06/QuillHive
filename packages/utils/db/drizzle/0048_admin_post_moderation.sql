ALTER TABLE "posts"
  ADD COLUMN IF NOT EXISTS "moderation_hidden_at" timestamp,
  ADD COLUMN IF NOT EXISTS "moderation_previous_is_published" boolean,
  ADD COLUMN IF NOT EXISTS "distribution_limited" boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "idx_posts_distribution_limited"
  ON "posts" ("distribution_limited");
