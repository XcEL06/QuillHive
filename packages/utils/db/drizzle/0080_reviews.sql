-- 0080: Workspace ratings & reviews. Additive + idempotent; no data
-- deleted. One review per completed transaction per party (unique
-- index); stars 1-5 and no-self-review are also DB checks so a buggy
-- or bypassed API path cannot store a fake-shaped row. Moderation is a
-- soft hide (status), never a delete. Reviews carry no money and are
-- independent of the creator-earnings toggle.
CREATE TABLE IF NOT EXISTS "workspace_reviews" (
  "id" serial PRIMARY KEY,
  "reviewer_id" integer NOT NULL REFERENCES "users"("id"),
  "reviewee_id" integer NOT NULL REFERENCES "users"("id"),
  "transaction_type" text NOT NULL,
  "transaction_id" integer NOT NULL,
  "stars" integer NOT NULL,
  "body" text NOT NULL DEFAULT '',
  "status" text NOT NULL DEFAULT 'visible',
  "hidden_by_id" integer REFERENCES "users"("id"),
  "hidden_at" timestamp,
  "hidden_reason" text,
  "edited_at" timestamp,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "workspace_reviews_one_per_party_unique"
  ON "workspace_reviews" ("reviewer_id", "transaction_type", "transaction_id");
CREATE INDEX IF NOT EXISTS "workspace_reviews_reviewee_status_created_idx"
  ON "workspace_reviews" ("reviewee_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "workspace_reviews_reviewer_created_idx"
  ON "workspace_reviews" ("reviewer_id", "created_at");

-- CHECK constraints have no IF NOT EXISTS; add them idempotently.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workspace_reviews_stars_check') THEN
    ALTER TABLE "workspace_reviews"
      ADD CONSTRAINT "workspace_reviews_stars_check" CHECK ("stars" >= 1 AND "stars" <= 5);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workspace_reviews_not_self_check') THEN
    ALTER TABLE "workspace_reviews"
      ADD CONSTRAINT "workspace_reviews_not_self_check" CHECK ("reviewer_id" <> "reviewee_id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workspace_reviews_type_check') THEN
    ALTER TABLE "workspace_reviews"
      ADD CONSTRAINT "workspace_reviews_type_check"
      CHECK ("transaction_type" IN ('application', 'commission', 'collaboration_room'));
  END IF;
END $$;
