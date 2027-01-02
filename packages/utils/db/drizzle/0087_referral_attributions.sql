-- 0087: Referral attributions, one durable row per signup that presented
-- a referral code, including flagged self/same-network attempts that were
-- not attributed. Additive + idempotent. Backfills existing
-- users.referred_by links as 'attributed' (their historical reward state
-- is unknown, so they are not retro-credited).
CREATE TABLE IF NOT EXISTS "referral_attributions" (
	"id" serial PRIMARY KEY NOT NULL,
	"inviter_id" integer NOT NULL,
	"referred_user_id" integer NOT NULL,
	"invite_code_id" integer,
	"status" text NOT NULL,
	"reward_bonus" real DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "referral_attributions_referred_unique" ON "referral_attributions" ("referred_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referral_attributions_inviter_idx" ON "referral_attributions" ("inviter_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referral_attributions_status_idx" ON "referral_attributions" ("status", "created_at");
--> statement-breakpoint
INSERT INTO "referral_attributions" ("inviter_id", "referred_user_id", "status", "created_at")
SELECT "referred_by", "id", 'attributed', "created_at" FROM "users"
WHERE "referred_by" IS NOT NULL AND "referred_by" <> "id"
ON CONFLICT ("referred_user_id") DO NOTHING;
