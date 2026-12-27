-- Fresh-DB guard: target is created by 0054 on a from-scratch database;
-- 0054 creates it with the final shape, so skipping here is correct.
DO $$
BEGIN
  IF to_regclass('public.commission_requests') IS NOT NULL THEN
    EXECUTE $q$
ALTER TABLE "commission_requests"
  DROP CONSTRAINT IF EXISTS "commission_requests_service_listing_id_service_listings_id_fk";

ALTER TABLE "commission_requests"
  ADD CONSTRAINT "commission_requests_service_listing_id_service_listings_id_fk"
  FOREIGN KEY ("service_listing_id") REFERENCES "service_listings"("id") ON DELETE SET NULL;
$q$;
  END IF;
END $$;
