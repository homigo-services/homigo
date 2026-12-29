-- Restore the conversation activity columns used by the fenced WhatsApp
-- conversation update RPC. This is safe to run if migration 020 was applied.
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

UPDATE public.whatsapp_conversations
SET
  last_activity_at = COALESCE(last_activity_at, last_message_at, created_at, now()),
  expires_at = COALESCE(
    expires_at,
    COALESCE(last_activity_at, last_message_at, created_at, now()) + INTERVAL '24 hours'
  )
WHERE last_activity_at IS NULL OR expires_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_whatsapp_conversations_expires_at
  ON public.whatsapp_conversations (expires_at);
