-- 0068: messaging/DM hardening (additive, idempotent, no data deleted).
-- client_message_id: duplicate-send idempotency.
-- direct_pair_key: one 1:1 conversation per user pair (dedupe lookups).
-- Indexes: conversation list ordering, cursor pagination, report dedupe,
-- private message-attachment access checks.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_message_id text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS direct_pair_key text;

-- Backfill pair keys for existing 1:1 conversations (exactly two
-- participants, not a group). Duplicate historical threads keep the same
-- key; the app reuses the most recently updated one, nothing is deleted.
UPDATE conversations c
SET direct_pair_key = pair.key
FROM (
  SELECT conversation_id,
         MIN(user_id)::text || ':' || MAX(user_id)::text AS key
  FROM conversation_participants
  GROUP BY conversation_id
  HAVING COUNT(*) = 2
) pair
WHERE c.id = pair.conversation_id
  AND c.is_group = false
  AND c.direct_pair_key IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_idempotency
  ON messages (conversation_id, sender_id, client_message_id)
  WHERE client_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conversation_id_desc
  ON messages (conversation_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_direct_pair
  ON conversations (direct_pair_key, updated_at DESC)
  WHERE direct_pair_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_conversations_updated
  ON conversations (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_participants_user
  ON conversation_participants (user_id, conversation_id);
CREATE INDEX IF NOT EXISTS idx_participants_conversation
  ON conversation_participants (conversation_id, user_id);
CREATE INDEX IF NOT EXISTS idx_reports_dedupe
  ON reports (reporter_id, target_type, target_id, status);
CREATE INDEX IF NOT EXISTS idx_uploaded_files_category_owner
  ON uploaded_files (category, owner_id);
