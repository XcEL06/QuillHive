-- System-generated notifications (boost expiry, birthday, milestones,
-- support alerts, ...) have no human actor. The service stored actor_id = 0
-- for them, which violates the FK to users(id), so those notifications
-- silently failed to insert. Make actor_id nullable and store NULL instead.
ALTER TABLE "notifications" ALTER COLUMN "actor_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT IF EXISTS "notifications_actor_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_id_users_id_fk"
  FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_notifications_user_unread_created"
  ON "notifications" ("user_id", "is_read", "created_at");
