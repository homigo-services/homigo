-- Sliding 24h inactivity window for WhatsApp customer conversations.
-- last_activity_at is updated only on genuine inbound customer messages.
-- Bot outbound messages must not change these columns.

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

COMMENT ON COLUMN public.whatsapp_conversations.last_activity_at IS
  'Last genuine inbound customer WhatsApp message. Bot outbound must not update this.';
COMMENT ON COLUMN public.whatsapp_conversations.expires_at IS
  'Sliding expiry = last_activity_at + 24 hours. Recalculated on each inbound customer message.';

CREATE INDEX IF NOT EXISTS idx_whatsapp_conversations_expires_at
  ON public.whatsapp_conversations (expires_at);
