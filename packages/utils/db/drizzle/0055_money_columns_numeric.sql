-- 0055: money columns float32 (real) -> numeric(14,2).
-- real cannot represent values like 19.99 exactly, which broke strict
-- payment-amount verification. numeric stores exact decimal cents.
-- Idempotent: each column is converted only while it is still real/double,
-- rounding the stored float to the nearest cent. No-op on fresh databases
-- (0054 already creates these columns as numeric) and on re-run.
-- Drizzle schema uses numeric(..., { mode: "number" }), so application code
-- keeps receiving JS numbers; only storage becomes exact.

--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'creator_subscription_plans'
      AND column_name = 'price_monthly' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "creator_subscription_plans" ALTER COLUMN "price_monthly" TYPE numeric(14,2)
      USING round("price_monthly"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'creator_subscription_plans'
      AND column_name = 'price_yearly' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "creator_subscription_plans" ALTER COLUMN "price_yearly" TYPE numeric(14,2)
      USING round("price_yearly"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'creator_tips'
      AND column_name = 'amount' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "creator_tips" ALTER COLUMN "amount" TYPE numeric(14,2)
      USING round("amount"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'service_listings'
      AND column_name = 'price_from' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "service_listings" ALTER COLUMN "price_from" TYPE numeric(14,2)
      USING round("price_from"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'service_listings'
      AND column_name = 'price_to' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "service_listings" ALTER COLUMN "price_to" TYPE numeric(14,2)
      USING round("price_to"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'commission_requests'
      AND column_name = 'budget' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "commission_requests" ALTER COLUMN "budget" TYPE numeric(14,2)
      USING round("budget"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'creator_earnings'
      AND column_name = 'gross_amount' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "creator_earnings" ALTER COLUMN "gross_amount" TYPE numeric(14,2)
      USING round("gross_amount"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'creator_earnings'
      AND column_name = 'platform_fee' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "creator_earnings" ALTER COLUMN "platform_fee" TYPE numeric(14,2)
      USING round("platform_fee"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'creator_earnings'
      AND column_name = 'net_amount' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "creator_earnings" ALTER COLUMN "net_amount" TYPE numeric(14,2)
      USING round("net_amount"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'creator_payment_transactions'
      AND column_name = 'amount' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "creator_payment_transactions" ALTER COLUMN "amount" TYPE numeric(14,2)
      USING round("amount"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'creator_availability'
      AND column_name = 'rate_per_hour' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "creator_availability" ALTER COLUMN "rate_per_hour" TYPE numeric(14,2)
      USING round("rate_per_hour"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'income_logs'
      AND column_name = 'amount' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "income_logs" ALTER COLUMN "amount" TYPE numeric(14,2)
      USING round("amount"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'jobs'
      AND column_name = 'budget' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "jobs" ALTER COLUMN "budget" TYPE numeric(14,2)
      USING round("budget"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'conversation_payment_proposals'
      AND column_name = 'amount' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "conversation_payment_proposals" ALTER COLUMN "amount" TYPE numeric(14,2)
      USING round("amount"::numeric, 2);
  END IF;
END
$money$;
--> statement-breakpoint
DO $money$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'opportunity_applications'
      AND column_name = 'proposed_budget' AND data_type IN ('real', 'double precision')
  ) THEN
    ALTER TABLE "opportunity_applications" ALTER COLUMN "proposed_budget" TYPE numeric(14,2)
      USING round("proposed_budget"::numeric, 2);
  END IF;
END
$money$;
