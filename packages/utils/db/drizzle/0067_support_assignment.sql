-- 0067: support ticket assignment (additive, idempotent, no data touched).
-- assigned_to is the staff member (admin/super_admin with manage_support)
-- who owns the ticket; NULL means unassigned. SET NULL on user deletion so
-- a ticket is never lost with a staff account.
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS assigned_to integer;
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS assigned_at timestamp;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_tickets_assigned_to_users_id_fk') THEN
    ALTER TABLE support_tickets ADD CONSTRAINT support_tickets_assigned_to_users_id_fk
      FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_support_tickets_status_updated
  ON support_tickets (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_support_tickets_assigned
  ON support_tickets (assigned_to, status);
