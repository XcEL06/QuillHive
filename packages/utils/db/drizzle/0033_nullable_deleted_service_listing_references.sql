-- Fresh-DB guard: target is created by 0054 on a from-scratch database;
-- 0054 creates it with the final shape, so skipping here is correct.
DO $$
BEGIN
  IF to_regclass('public.creator_payment_transactions') IS NOT NULL THEN
    EXECUTE $q$
ALTER TABLE "creator_payment_transactions"
  ALTER COLUMN "service_listing_id" DROP NOT NULL;

ALTER TABLE "creator_payment_transactions"
  DROP CONSTRAINT IF EXISTS "creator_payment_transactions_service_listing_id_service_listings_id_fk";

ALTER TABLE "creator_payment_transactions"
  ADD CONSTRAINT "creator_payment_transactions_service_listing_id_service_listings_id_fk"
  FOREIGN KEY ("service_listing_id") REFERENCES "service_listings"("id") ON DELETE SET NULL;
$q$;
  END IF;
END $$;
