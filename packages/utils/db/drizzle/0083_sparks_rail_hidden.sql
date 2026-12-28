-- 0083: Per-user display preference for the sticky Sparks rail on Home
-- (hide/unhide). Additive + idempotent; default false = rail shown, so
-- existing users see no change until they hide it themselves.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sparks_rail_hidden" boolean NOT NULL DEFAULT false;
