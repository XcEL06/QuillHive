-- Paid "Create Ad" campaigns (sponsored posts), separate from boost_requests.
CREATE TABLE IF NOT EXISTS "ad_campaigns" (
  "id" serial PRIMARY KEY,
  "advertiser_id" integer NOT NULL REFERENCES "users"("id"),
  "headline" text NOT NULL,
  "body" text NOT NULL,
  "media_url" text,
  "destination_url" text NOT NULL,
  "call_to_action" text NOT NULL DEFAULT 'Learn more',
  "targeting" jsonb NOT NULL,
  "budget_cents" integer NOT NULL,
  "currency" text NOT NULL DEFAULT 'USD',
  "duration_days" integer NOT NULL,
  "impression_cap" integer NOT NULL,
  "impressions" integer NOT NULL DEFAULT 0,
  "clicks" integer NOT NULL DEFAULT 0,
  "status" text NOT NULL DEFAULT 'pending_payment',
  "payment_gateway" text,
  "stripe_session_id" text,
  "flw_tx_ref" text,
  "flw_transaction_id" text,
  "paid_amount_cents" integer,
  "starts_at" timestamp,
  "ends_at" timestamp,
  "reviewed_by" integer REFERENCES "users"("id"),
  "reviewed_at" timestamp,
  "admin_note" text,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "idx_ad_campaigns_advertiser" ON "ad_campaigns" ("advertiser_id");
CREATE INDEX IF NOT EXISTS "idx_ad_campaigns_delivery" ON "ad_campaigns" ("status", "ends_at");
CREATE UNIQUE INDEX IF NOT EXISTS "ad_campaigns_flw_tx_ref_unique" ON "ad_campaigns" ("flw_tx_ref");
CREATE UNIQUE INDEX IF NOT EXISTS "ad_campaigns_stripe_session_unique" ON "ad_campaigns" ("stripe_session_id");

CREATE TABLE IF NOT EXISTS "ad_events" (
  "id" serial PRIMARY KEY,
  "campaign_id" integer NOT NULL REFERENCES "ad_campaigns"("id") ON DELETE CASCADE,
  "viewer_id" integer NOT NULL REFERENCES "users"("id"),
  "type" text NOT NULL,
  "dedupe_key" text NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "ad_events_dedupe_unique"
  ON "ad_events" ("campaign_id", "viewer_id", "type", "dedupe_key");
CREATE INDEX IF NOT EXISTS "idx_ad_events_campaign" ON "ad_events" ("campaign_id");
