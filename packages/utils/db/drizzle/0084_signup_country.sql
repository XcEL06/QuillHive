-- 0084: Country at signup (ISO alpha-2, from edge geo header) for
-- aggregate admin signup analytics. Additive + idempotent; existing
-- rows stay NULL and the dashboard falls back to last_known_country /
-- profile country, labelled as such. Aggregate use only.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "signup_country" text;
CREATE INDEX IF NOT EXISTS "idx_users_signup_country" ON "users" ("signup_country");
CREATE INDEX IF NOT EXISTS "idx_users_created_at" ON "users" ("created_at");
