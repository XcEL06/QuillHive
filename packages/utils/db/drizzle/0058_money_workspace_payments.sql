-- 0058: Money / Workspace / Payments audit fixes.
-- Commission lifecycle columns, earnings release/idempotent fulfilment,
-- private availability, structured job budget, ad pause + refund credits,
-- withdrawal requests, project drafts, indexed payment lookups.
-- Money numeric(14,2) conversion itself is migration 0055.
-- Idempotent: safe on push-built production databases.

-- Commission lifecycle
ALTER TABLE commission_requests ADD COLUMN IF NOT EXISTS counter_budget numeric(14,2);
ALTER TABLE commission_requests ADD COLUMN IF NOT EXISTS counter_currency text;
ALTER TABLE commission_requests ADD COLUMN IF NOT EXISTS delivered_at timestamp;
ALTER TABLE commission_requests ADD COLUMN IF NOT EXISTS completed_at timestamp;
ALTER TABLE commission_requests ADD COLUMN IF NOT EXISTS cancelled_at timestamp;

-- Earnings release / idempotent fulfilment
ALTER TABLE creator_earnings ADD COLUMN IF NOT EXISTS payment_transaction_id integer;
ALTER TABLE creator_earnings ADD COLUMN IF NOT EXISTS commission_request_id integer;
ALTER TABLE creator_earnings ADD COLUMN IF NOT EXISTS released_at timestamp;
CREATE UNIQUE INDEX IF NOT EXISTS creator_earnings_payment_tx_unique
  ON creator_earnings (payment_transaction_id) WHERE payment_transaction_id IS NOT NULL;

-- Private availability opt-out (existing rows were public, keep them public)
ALTER TABLE creator_availability ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT true;

-- Structured job budget
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS budget_min numeric(14,2);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS budget_max numeric(14,2);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS budget_currency text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS budget_period text;
-- Backfill from the legacy single budget where present (compensation text is
-- display-only and intentionally not parsed).
UPDATE jobs SET budget_min = budget WHERE budget_min IS NULL AND budget IS NOT NULL;

-- Ad pause compensation + refund credits
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS paused_at timestamp;
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS refund_credit_cents integer NOT NULL DEFAULT 0;
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS refund_status text;
ALTER TABLE boost_requests ADD COLUMN IF NOT EXISTS refund_credit_cents integer NOT NULL DEFAULT 0;
ALTER TABLE boost_requests ADD COLUMN IF NOT EXISTS refund_status text;

-- Withdrawal requests (admin-processed; no payout provider yet)
CREATE TABLE IF NOT EXISTS creator_withdraw_requests (
  id serial PRIMARY KEY,
  creator_id integer NOT NULL REFERENCES users(id),
  amount numeric(14,2) NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  method text NOT NULL,
  payout_details text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  admin_note text,
  reviewed_by integer REFERENCES users(id),
  reviewed_at timestamp,
  paid_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_withdraw_requests_creator ON creator_withdraw_requests (creator_id);
CREATE INDEX IF NOT EXISTS idx_withdraw_requests_status ON creator_withdraw_requests (status);

-- Saved Smart Project drafts (planning only; no escrow is held)
CREATE TABLE IF NOT EXISTS project_drafts (
  id serial PRIMARY KEY,
  owner_id integer NOT NULL REFERENCES users(id),
  title text NOT NULL DEFAULT '',
  currency text NOT NULL DEFAULT 'USD',
  total_budget numeric(14,2),
  milestones jsonb NOT NULL DEFAULT '[]'::jsonb,
  collaborators jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_drafts_owner ON project_drafts (owner_id);

-- Indexed payment lookups (boost/ad activation must never scan)
CREATE INDEX IF NOT EXISTS idx_boost_requests_flw_tx_ref ON boost_requests (flw_tx_ref);
CREATE INDEX IF NOT EXISTS idx_ad_campaigns_flw_tx_ref ON ad_campaigns (flw_tx_ref);
CREATE INDEX IF NOT EXISTS idx_creator_payment_tx_ref ON creator_payment_transactions (tx_ref);
