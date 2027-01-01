-- 0086: Per-user display preference for Settings text size
-- (small | default | large | extra-large). Additive + idempotent;
-- default 'default' = current sizing, so existing users see no
-- change until they pick another size themselves.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "text_size" text NOT NULL DEFAULT 'default';
