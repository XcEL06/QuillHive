-- 0061: Create Ad suspension + delivery ordering.
-- ads_enabled OFF suspends paid campaigns (status 'suspended',
-- suspended_at set) instead of letting their paid window burn while no
-- ads are delivered; turning it back ON shifts ends_at by the suspended
-- duration. Campaigns paid for while ads are off start suspended with a
-- null window and begin their full duration when ads return.
-- Idempotent: safe on push-built production databases.

ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS suspended_at timestamp;

CREATE INDEX IF NOT EXISTS idx_ad_campaigns_delivery_order
  ON ad_campaigns (status, impressions, created_at);
