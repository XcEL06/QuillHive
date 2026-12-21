-- 0056: explicit AI-account marker.
-- AI-network personas previously had no is_ai flag; they were identifiable
-- only by the reserved @ai-agents.invalid email domain. Add the column and
-- backfill from that domain (the AI network now also sets is_ai on insert).
-- Idempotent; safe to re-run.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_ai" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE "users" SET "is_ai" = true
WHERE "is_ai" = false AND lower("email") LIKE '%@ai-agents.invalid';
