-- 0085: Signed direct Cloudinary uploads.
-- upload_intents reserves quota + the server-generated public_id at sign
-- time; uploaded_files gains the Cloudinary identity so ownership,
-- private (authenticated) delivery and orphan sweeps never depend on
-- parsing URLs. Additive + idempotent; legacy rows keep NULL public_id
-- and status 'ready'.
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "public_id" text;
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "resource_type" text;
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "delivery_type" text NOT NULL DEFAULT 'upload';
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "format" text;
ALTER TABLE "uploaded_files" ADD COLUMN IF NOT EXISTS "status" text NOT NULL DEFAULT 'ready';
CREATE UNIQUE INDEX IF NOT EXISTS "uploaded_files_public_id_unique" ON "uploaded_files" ("public_id");
CREATE INDEX IF NOT EXISTS "idx_uploaded_files_owner_created" ON "uploaded_files" ("owner_id", "created_at");

CREATE TABLE IF NOT EXISTS "upload_intents" (
  "id" serial PRIMARY KEY,
  "owner_id" integer NOT NULL REFERENCES "users"("id"),
  "public_id" text NOT NULL,
  "category" text NOT NULL DEFAULT 'general',
  "mime_type" text NOT NULL,
  "declared_size_bytes" integer NOT NULL,
  "original_name" text NOT NULL,
  "resource_type" text NOT NULL,
  "delivery_type" text NOT NULL DEFAULT 'upload',
  "allowed_formats" text NOT NULL,
  "status" text NOT NULL DEFAULT 'reserved',
  "uploaded_file_id" integer REFERENCES "uploaded_files"("id"),
  "expires_at" timestamp NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "finalised_at" timestamp
);
CREATE UNIQUE INDEX IF NOT EXISTS "upload_intents_public_id_unique" ON "upload_intents" ("public_id");
CREATE INDEX IF NOT EXISTS "idx_upload_intents_owner_status" ON "upload_intents" ("owner_id", "status");
CREATE INDEX IF NOT EXISTS "idx_upload_intents_status_expiry" ON "upload_intents" ("status", "expires_at");
