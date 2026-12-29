-- Multiple sessions per customer, transition history, and an atomic chat lock.
-- MANUAL: not applied by application code. No deletes. Requires migration 022.
-- The live whatsapp_conversations row stays the active pointer so existing reads keep working.

ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS session_id UUID,
  ADD COLUMN IF NOT EXISTS provider_timestamp TIMESTAMPTZ;

ALTER TABLE public.whatsapp_messages
  DROP CONSTRAINT IF EXISTS whatsapp_messages_status_valid;

ALTER TABLE public.whatsapp_messages
  ADD CONSTRAINT whatsapp_messages_status_valid
  CHECK (processing_status IN (
    'received',
    'processed',
    'accepted',
    'rejected',
    'delivered',
    'read',
    'failed',
    'duplicate'
  ));

CREATE TABLE IF NOT EXISTS public.whatsapp_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES public.customers (id),
  conversation_id UUID REFERENCES public.whatsapp_conversations (id) ON DELETE SET NULL,
  booking_id UUID REFERENCES public.booking (id) ON DELETE SET NULL,
  service_request_id UUID REFERENCES public."service-request" (id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  state TEXT NOT NULL,
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  booking_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_transition_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_sessions_status_valid
    CHECK (status IN ('active', 'pending', 'completed', 'archived', 'cancelled'))
);

ALTER TABLE public.whatsapp_messages
  DROP CONSTRAINT IF EXISTS whatsapp_messages_session_id_fkey;

ALTER TABLE public.whatsapp_messages
  ADD CONSTRAINT whatsapp_messages_session_id_fkey
  FOREIGN KEY (session_id) REFERENCES public.whatsapp_sessions (id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_sessions_one_active
  ON public.whatsapp_sessions (customer_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_whatsapp_sessions_customer_updated
  ON public.whatsapp_sessions (customer_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_whatsapp_sessions_customer_status
  ON public.whatsapp_sessions (customer_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_whatsapp_sessions_booking
  ON public.whatsapp_sessions (booking_id)
  WHERE booking_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.whatsapp_session_transitions (
  id BIGSERIAL PRIMARY KEY,
  session_id UUID REFERENCES public.whatsapp_sessions (id) ON DELETE SET NULL,
  customer_id UUID NOT NULL REFERENCES public.customers (id),
  conversation_id UUID,
  from_state TEXT,
  to_state TEXT NOT NULL,
  provider_message_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_session_transitions_customer
  ON public.whatsapp_session_transitions (customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_whatsapp_session_transitions_session
  ON public.whatsapp_session_transitions (session_id, created_at DESC);

ALTER TABLE public.whatsapp_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_session_transitions ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.claim_whatsapp_conversation_lock(
  p_conversation_id UUID,
  p_lock_id TEXT,
  p_now TIMESTAMPTZ,
  p_ttl_seconds INTEGER
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
  claimed_count INTEGER;
BEGIN
  UPDATE public.whatsapp_conversations
  SET
    context = jsonb_set(
      jsonb_set(COALESCE(context, '{}'::jsonb), '{processing_lock}', to_jsonb(p_lock_id), true),
      '{processing_lock_at}', to_jsonb(p_now),
      true
    ),
    updated_at = p_now
  WHERE id = p_conversation_id
    AND (
      COALESCE(context->>'processing_lock', '') = ''
      OR context->>'processing_lock' = p_lock_id
      OR COALESCE((context->>'processing_lock_at')::timestamptz, '-infinity'::timestamptz)
         < p_now - make_interval(secs => GREATEST(p_ttl_seconds, 1))
    );

  GET DIAGNOSTICS claimed_count = ROW_COUNT;
  RETURN claimed_count > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.rotate_whatsapp_session(
  p_customer_id UUID,
  p_conversation_id UUID,
  p_booking_id UUID,
  p_service_request_id UUID,
  p_previous_state TEXT,
  p_previous_context JSONB,
  p_snapshot JSONB,
  p_closed_status TEXT,
  p_new_state TEXT,
  p_new_context JSONB
) RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
  updated_count INTEGER;
  closed_id UUID;
  new_id UUID;
BEGIN
  IF p_closed_status NOT IN ('pending', 'completed', 'archived', 'cancelled') THEN
    RAISE EXCEPTION 'invalid closed session status';
  END IF;

  UPDATE public.whatsapp_sessions
  SET
    status = p_closed_status,
    state = COALESCE(p_previous_state, state),
    booking_id = COALESCE(booking_id, p_booking_id),
    service_request_id = COALESCE(service_request_id, p_service_request_id),
    context = COALESCE(p_previous_context, context),
    booking_snapshot = COALESCE(p_snapshot, '{}'::jsonb),
    closed_at = now(),
    updated_at = now(),
    last_transition_at = now()
  WHERE customer_id = p_customer_id
    AND status = 'active';

  GET DIAGNOSTICS updated_count = ROW_COUNT;

  IF updated_count = 0 THEN
    INSERT INTO public.whatsapp_sessions (
      customer_id,
      conversation_id,
      booking_id,
      service_request_id,
      status,
      state,
      context,
      booking_snapshot,
      closed_at,
      updated_at,
      last_transition_at
    ) VALUES (
      p_customer_id,
      p_conversation_id,
      p_booking_id,
      p_service_request_id,
      p_closed_status,
      COALESCE(p_previous_state, 'service_selection'),
      COALESCE(p_previous_context, '{}'::jsonb),
      COALESCE(p_snapshot, '{}'::jsonb),
      now(),
      now(),
      now()
    )
    RETURNING id INTO closed_id;
  END IF;

  INSERT INTO public.whatsapp_sessions (
    customer_id,
    conversation_id,
    status,
    state,
    context,
    booking_snapshot,
    updated_at,
    last_transition_at
  ) VALUES (
    p_customer_id,
    p_conversation_id,
    'active',
    COALESCE(p_new_state, 'service_selection'),
    COALESCE(p_new_context, '{}'::jsonb),
    '{}'::jsonb,
    now(),
    now()
  )
  RETURNING id INTO new_id;

  INSERT INTO public.whatsapp_session_transitions (
    session_id,
    customer_id,
    conversation_id,
    from_state,
    to_state
  ) VALUES (
    new_id,
    p_customer_id,
    p_conversation_id,
    p_previous_state,
    COALESCE(p_new_state, 'service_selection')
  );

  RETURN new_id;
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.claim_whatsapp_conversation_lock(UUID, TEXT, TIMESTAMPTZ, INTEGER) FROM PUBLIC';
    EXECUTE 'REVOKE ALL ON FUNCTION public.rotate_whatsapp_session(UUID, UUID, UUID, UUID, TEXT, JSONB, JSONB, TEXT, TEXT, JSONB) FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.claim_whatsapp_conversation_lock(UUID, TEXT, TIMESTAMPTZ, INTEGER) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.rotate_whatsapp_session(UUID, UUID, UUID, UUID, TEXT, JSONB, JSONB, TEXT, TEXT, JSONB) TO service_role';
  END IF;
END $$;

COMMENT ON TABLE public.whatsapp_sessions IS
  'One active session per customer. Older bookings stay pending, completed, cancelled, or archived.';
COMMENT ON FUNCTION public.claim_whatsapp_conversation_lock IS
  'Atomic per-conversation lock. Different conversation ids do not block each other.';
