-- 0072: Settings completion. Additive + idempotent only; no data is
-- deleted or rewritten. Existing rows keep working: has_password
-- defaults true (password accounts), quiet hours default off, and the
-- pending-email / recovery-code / deactivation columns start empty.

ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_email text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_email_token_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_email_expires_at timestamp;
ALTER TABLE users ADD COLUMN IF NOT EXISTS has_password boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS two_factor_recovery_code_hashes jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS quiet_hours_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS quiet_hours_start text NOT NULL DEFAULT '22:00';
ALTER TABLE users ADD COLUMN IF NOT EXISTS quiet_hours_end text NOT NULL DEFAULT '07:00';
ALTER TABLE users ADD COLUMN IF NOT EXISTS quiet_hours_timezone text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS deactivated_at timestamp;
ALTER TABLE users ADD COLUMN IF NOT EXISTS deletion_scheduled_at timestamp;

-- Grace-period purge scans only scheduled deletions.
CREATE INDEX IF NOT EXISTS idx_users_deletion_scheduled
  ON users (deletion_scheduled_at)
  WHERE deletion_scheduled_at IS NOT NULL;
