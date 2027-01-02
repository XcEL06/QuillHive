-- 0088: QuillHive does not hold Workspace earnings yet.
-- Emmanuel decision 2027-01-02: paid Workspace service checkout and
-- creator earnings stay off until he enables them in Admin. This forces
-- the stored flag off on deploy even if it was switched on earlier.
-- Existing pending earnings, balances, withdrawal requests and refund
-- records are preserved and remain admin visible/processable. Platform
-- revenue (Boost and Create Ad) is unaffected.
-- Idempotent: re-running simply re-asserts "off". After this migration
-- has run once, enabling the flag in Admin is the supported way to turn
-- earnings on and is not reverted by later deploys.
INSERT INTO system_settings (key, value, updated_at)
VALUES ('creator_income_enabled', 'false', now())
ON CONFLICT (key) DO UPDATE
  SET value = 'false', updated_at = now();
