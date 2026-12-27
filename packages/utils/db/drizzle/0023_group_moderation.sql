ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "require_approval_first_three" boolean NOT NULL DEFAULT false;
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "require_approval_all" boolean NOT NULL DEFAULT false;
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "announcement_policy" text NOT NULL DEFAULT 'admins';
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "is_archived" boolean NOT NULL DEFAULT false;
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "is_deleted" boolean NOT NULL DEFAULT false;
-- Fresh-DB guard: target is created by 0054 on a from-scratch database;
-- 0054 creates it with the final shape, so skipping here is correct.
DO $$ BEGIN IF to_regclass('public.group_join_requests') IS NOT NULL THEN ALTER TABLE "group_join_requests" ADD COLUMN IF NOT EXISTS "screening_answers" jsonb NOT NULL DEFAULT '{}'::jsonb; END IF; END $$;
ALTER TABLE "group_post_details" ADD COLUMN IF NOT EXISTS "approval_status" text NOT NULL DEFAULT 'approved';

CREATE TABLE IF NOT EXISTS "group_activity_logs" (
  "id" serial PRIMARY KEY NOT NULL,
  "group_id" integer NOT NULL REFERENCES "groups" ("id") ON DELETE CASCADE,
  "actor_id" integer REFERENCES "users" ("id") ON DELETE SET NULL,
  "action" text NOT NULL,
  "details" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "group_activity_logs_group_created_idx"
  ON "group_activity_logs" ("group_id", "created_at");