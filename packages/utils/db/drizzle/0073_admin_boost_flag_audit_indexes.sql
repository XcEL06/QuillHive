-- 0073: Admin batch. Additive + idempotent only; no data deleted.
-- NOTE for coordinator: 0072 is owned by a parallel batch. This file
-- is registered in the journal at the next free idx; re-sequence
-- idx/when after 0072 lands so the journal stays monotonic.

-- boost_enabled is new and Boost was already live, so seed it ON.
-- DO NOTHING on conflict: an admin's stored choice is never overridden.
-- Code default is also true, so this row is belt-and-braces for
-- databases seeded before the flag existed.
INSERT INTO system_settings (key, value, updated_at)
VALUES ('boost_enabled', 'true', now())
ON CONFLICT (key) DO NOTHING;

-- Audit-log filter/pagination (action / target type, newest first)
-- and sensitive-read lookups by target.
CREATE INDEX IF NOT EXISTS idx_admin_logs_action_created
  ON admin_logs (action, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_admin_logs_target_created
  ON admin_logs (target_type, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created
  ON admin_logs (created_at DESC, id DESC);
