ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "min_join_reputation" real;
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "min_post_reputation" real;
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "min_review_bypass_reputation" real;

-- Fresh-DB guard: target is created by 0054 on a from-scratch database;
-- 0054 creates it with the final shape, so skipping here is correct.
DO $$ BEGIN IF to_regclass('public.group_join_requests') IS NOT NULL THEN ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "review_reason" text; END IF; END $$;
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "approval_reason" text;

ALTER TABLE "user_trust_scores"
  ADD COLUMN IF NOT EXISTS "is_disputed" boolean NOT NULL DEFAULT false;
