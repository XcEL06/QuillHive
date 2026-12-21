-- Settings > Notifications toggles did not persist in environments where
-- the notification_prefs column never landed (schema drift): reads fell
-- back to defaults and writes failed. Guarantee the column exists.
-- Idempotent: a no-op where 0015 already applied.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "notification_prefs" jsonb;
