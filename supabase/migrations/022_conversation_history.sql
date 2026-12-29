-- Additive history for lifetime chat. Does not change the one-active-session row.
-- MANUAL: not applied by application code. Safe to run once. No deletes.
-- One row per Meta message id. Later delivered/read/failed events update that row.

CREATE TABLE IF NOT EXISTS public.whatsapp_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID REFERENCES public.customers (id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.whatsapp_conversations (id) ON DELETE SET NULL,
  booking_id UUID REFERENCES public.booking (id) ON DELETE SET NULL,
  direction TEXT NOT NULL,
  provider_message_id TEXT,
  body TEXT NOT NULL,
  processing_status TEXT NOT NULL,
  provider_timestamp TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_messages_direction_valid
    CHECK (direction IN ('inbound', 'outbound')),
  CONSTRAINT whatsapp_messages_status_valid
    CHECK (processing_status IN (
      'received',
      'processed',
      'accepted',
      'rejected',
      'delivered',
      'read',
      'failed',
      'duplicate'
    ))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_messages_provider_id
  ON public.whatsapp_messages (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_customer_created
  ON public.whatsapp_messages (customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_conversation_created
  ON public.whatsapp_messages (conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_booking_created
  ON public.whatsapp_messages (booking_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_customer_booking_created
  ON public.whatsapp_messages (customer_id, booking_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.whatsapp_session_archives (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID REFERENCES public.customers (id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.whatsapp_conversations (id) ON DELETE SET NULL,
  booking_id UUID REFERENCES public.booking (id) ON DELETE SET NULL,
  service_request_id UUID REFERENCES public."service-request" (id) ON DELETE SET NULL,
  state TEXT NOT NULL,
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  archived_reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_session_archives_customer_created
  ON public.whatsapp_session_archives (customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_whatsapp_session_archives_booking
  ON public.whatsapp_session_archives (booking_id, created_at DESC);

ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_session_archives ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.whatsapp_messages IS
  'Append-only WhatsApp history. Page by customer_id and created_at. Do not load the full table. A missing table is not a successful write.';
COMMENT ON TABLE public.whatsapp_session_archives IS
  'Snapshot taken before the active session is cleared. Old snapshots are not updated.';
