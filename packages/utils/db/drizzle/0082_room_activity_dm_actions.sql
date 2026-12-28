-- 0082: Collaboration-room activity (explicit members, messages, tasks)
-- and DM message actions (edit / soft-delete / reactions). Additive +
-- idempotent; no data deleted. Room access stays derived from the
-- accepted collaboration request / opportunity application pair; the
-- members table only ADDS people a room participant invited in.
-- DM delete is a soft delete (deleted_at): the row and its content stay
-- for reports/appeals evidence, the API stops returning the content.
CREATE TABLE IF NOT EXISTS "collaboration_room_members" (
  "id" serial PRIMARY KEY,
  "room_id" integer NOT NULL REFERENCES "collaboration_rooms"("id") ON DELETE CASCADE,
  "user_id" integer NOT NULL REFERENCES "users"("id"),
  "added_by_id" integer NOT NULL REFERENCES "users"("id"),
  "role" text NOT NULL DEFAULT 'member',
  "created_at" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "collaboration_room_members_room_user_unique"
  ON "collaboration_room_members" ("room_id", "user_id");
CREATE INDEX IF NOT EXISTS "collaboration_room_members_user_idx"
  ON "collaboration_room_members" ("user_id");

CREATE TABLE IF NOT EXISTS "collaboration_room_messages" (
  "id" serial PRIMARY KEY,
  "room_id" integer NOT NULL REFERENCES "collaboration_rooms"("id") ON DELETE CASCADE,
  "author_id" integer NOT NULL REFERENCES "users"("id"),
  "content" text NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "collaboration_room_messages_room_created_idx"
  ON "collaboration_room_messages" ("room_id", "created_at", "id");

CREATE TABLE IF NOT EXISTS "collaboration_room_tasks" (
  "id" serial PRIMARY KEY,
  "room_id" integer NOT NULL REFERENCES "collaboration_rooms"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "status" text NOT NULL DEFAULT 'open',
  "created_by_id" integer NOT NULL REFERENCES "users"("id"),
  "assignee_id" integer REFERENCES "users"("id"),
  "completed_at" timestamp,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "collaboration_room_tasks_room_created_idx"
  ON "collaboration_room_tasks" ("room_id", "created_at", "id");

ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "edited_at" timestamp;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp;

CREATE TABLE IF NOT EXISTS "message_reactions" (
  "id" serial PRIMARY KEY,
  "message_id" integer NOT NULL REFERENCES "messages"("id") ON DELETE CASCADE,
  "user_id" integer NOT NULL REFERENCES "users"("id"),
  "reaction" text NOT NULL DEFAULT 'heart',
  "created_at" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "message_reactions_message_user_reaction_unique"
  ON "message_reactions" ("message_id", "user_id", "reaction");
CREATE INDEX IF NOT EXISTS "message_reactions_message_idx"
  ON "message_reactions" ("message_id");

-- CHECK constraints have no IF NOT EXISTS; add them idempotently.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'collaboration_room_tasks_status_check') THEN
    ALTER TABLE "collaboration_room_tasks"
      ADD CONSTRAINT "collaboration_room_tasks_status_check" CHECK ("status" IN ('open', 'done'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_reactions_reaction_check') THEN
    ALTER TABLE "message_reactions"
      ADD CONSTRAINT "message_reactions_reaction_check"
      CHECK ("reaction" IN ('heart', 'like', 'laugh', 'wow', 'sad', 'thanks'));
  END IF;
END $$;
