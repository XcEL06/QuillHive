-- 0079: Group backend P0/P1. Additive + idempotent; no data deleted.
-- Per-group notification prefs (mute/announcements/digest), old-slug
-- history so renamed groups keep resolving, and member warnings for
-- the mute -> warn -> ban moderation ladder.
CREATE TABLE IF NOT EXISTS "group_notification_prefs" (
  "group_id" integer NOT NULL REFERENCES "groups"("id") ON DELETE CASCADE,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "muted" boolean NOT NULL DEFAULT false,
  "announcements" boolean NOT NULL DEFAULT true,
  "digest" boolean NOT NULL DEFAULT true,
  "updated_at" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "group_notification_prefs_group_user_unique"
  ON "group_notification_prefs" ("group_id", "user_id");
CREATE INDEX IF NOT EXISTS "group_notification_prefs_user_idx"
  ON "group_notification_prefs" ("user_id");

CREATE TABLE IF NOT EXISTS "group_slug_history" (
  "id" serial PRIMARY KEY,
  "slug" text NOT NULL,
  "group_id" integer NOT NULL REFERENCES "groups"("id") ON DELETE CASCADE,
  "created_at" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "group_slug_history_slug_unique"
  ON "group_slug_history" ("slug");
CREATE INDEX IF NOT EXISTS "group_slug_history_group_idx"
  ON "group_slug_history" ("group_id");

CREATE TABLE IF NOT EXISTS "group_member_warnings" (
  "id" serial PRIMARY KEY,
  "group_id" integer NOT NULL REFERENCES "groups"("id") ON DELETE CASCADE,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "warned_by" integer NOT NULL REFERENCES "users"("id"),
  "reason" text NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "group_member_warnings_group_user_created_idx"
  ON "group_member_warnings" ("group_id", "user_id", "created_at");

-- Browse/suggested + member-group feed lookups stay index scans.
CREATE INDEX IF NOT EXISTS "groups_discover_idx"
  ON "groups" ("privacy", "is_archived", "is_deleted", "created_at");
CREATE INDEX IF NOT EXISTS "group_members_user_status_idx"
  ON "group_members" ("user_id", "status", "group_id");

-- Chains moderation + private invitee ACL (expansion, same migration).
ALTER TABLE "chains" ADD COLUMN IF NOT EXISTS "is_hidden" boolean NOT NULL DEFAULT false;
ALTER TABLE "chain_entries" ADD COLUMN IF NOT EXISTS "is_hidden" boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS "chain_invites" (
  "id" serial PRIMARY KEY,
  "chain_id" integer NOT NULL REFERENCES "chains"("id") ON DELETE CASCADE,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "invited_by" integer NOT NULL REFERENCES "users"("id"),
  "status" text NOT NULL DEFAULT 'invited',
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "chain_invites_chain_user_unique"
  ON "chain_invites" ("chain_id", "user_id");
CREATE INDEX IF NOT EXISTS "chain_invites_user_status_idx"
  ON "chain_invites" ("user_id", "status");

-- Library pre-moderation: existing rows keep their approved state
-- (default 'approved' only backfills pre-existing rows; new submissions
-- are inserted as 'pending' by the API). is_approved stays the public
-- gate and is kept in sync with moderation_status.
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "moderation_status" text NOT NULL DEFAULT 'approved';
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "moderation_reason" text;
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "reviewed_by" integer REFERENCES "users"("id");
ALTER TABLE "library_entries" ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp;
UPDATE "library_entries" SET "moderation_status" = 'pending'
  WHERE "is_approved" = false AND "moderation_status" = 'approved';
CREATE INDEX IF NOT EXISTS "idx_library_moderation_status"
  ON "library_entries" ("moderation_status", "created_at");
