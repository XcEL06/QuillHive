ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "is_deleted" boolean DEFAULT false NOT NULL;
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "is_pinned" boolean DEFAULT false NOT NULL;
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "edited_at" timestamp;
ALTER TABLE "polls" ADD COLUMN IF NOT EXISTS "is_deleted" boolean DEFAULT false NOT NULL;
ALTER TABLE "portfolio_items" ADD COLUMN IF NOT EXISTS "is_deleted" boolean DEFAULT false NOT NULL;
