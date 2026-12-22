-- 0062: Indexes for hot paths that were sequential-scanning growing
-- tables (resource-burn audit 2026-12-23). Additive only, idempotent:
-- safe on push-built production databases. No data touched.
-- Note: translation_cache unique index is intentionally NOT unique here:
-- duplicate (original_hash, target_lang) rows may already exist from the
-- pre-index race, and a unique index would fail the deploy. Dedupe first
-- (needs owner approval), then promote to unique in a later migration.

CREATE INDEX IF NOT EXISTS idx_post_views_post_viewer ON post_views (post_id, viewer_id);
CREATE INDEX IF NOT EXISTS idx_post_views_post_created ON post_views (post_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_conversation_participants_user ON conversation_participants (user_id);
CREATE INDEX IF NOT EXISTS idx_conversation_participants_conversation ON conversation_participants (conversation_id);
CREATE INDEX IF NOT EXISTS idx_translation_cache_hash_lang ON translation_cache (original_hash, target_lang);
CREATE INDEX IF NOT EXISTS idx_uploaded_files_owner_created ON uploaded_files (owner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_uploaded_files_storage_path ON uploaded_files (storage_path);
CREATE INDEX IF NOT EXISTS idx_profile_views_profile_viewed ON profile_views (profile_user_id, viewed_at);
CREATE INDEX IF NOT EXISTS idx_polls_post ON polls (post_id);
CREATE INDEX IF NOT EXISTS idx_notifications_post ON notifications (post_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
