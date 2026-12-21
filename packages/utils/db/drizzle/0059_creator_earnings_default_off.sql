-- 0059: User earnings default OFF.
-- Emmanuel: users are not earning yet, so every user-earnings feature
-- (creator income, paid services/commissions, balances, withdrawals)
-- stays behind the creator_income_enabled admin toggle, off, until he
-- turns it on. This forces the stored setting off on existing production
-- databases too; it does not touch any earnings, income, commission, or
-- withdrawal data, which remains preserved and admin-readable.
-- Platform revenue (Boost and Create Ad payments) is unaffected.
-- Idempotent: safe to run more than once (it simply re-asserts "off";
-- after this migration has run, toggling the flag on in admin is the
-- supported way to enable earnings and is not reverted by deploys).
INSERT INTO system_settings (key, value, updated_at)
VALUES ('creator_income_enabled', 'false', now())
ON CONFLICT (key) DO UPDATE
  SET value = 'false', updated_at = now();
