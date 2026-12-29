-- First conversation insert, worker-offer notification idempotency, and
-- session-function permissions. Apply after 023, 027, and 029.
-- Does not edit 023 or 026. Does not delete rows.
-- Rollback: drop the three new functions. The replaced session functions
-- can be restored from 023. Their search_path and grants can stay.

CREATE OR REPLACE FUNCTION public.ensure_whatsapp_conversation_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_mobile TEXT,
  p_customer_id UUID,
  p_language TEXT,
  p_context JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row JSONB;
  v_id UUID;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;
  IF p_mobile IS NULL OR btrim(p_mobile) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mobile');
  END IF;
  IF p_language NOT IN ('en', 'mr', 'hi') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_language');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('conversation:' || p_mobile));
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  SELECT to_jsonb(c) INTO v_row
  FROM public.whatsapp_conversations c
  WHERE c.whatsapp_mobile = p_mobile
  ORDER BY c.updated_at DESC
  LIMIT 1;
  IF v_row IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'created', false, 'row', v_row);
  END IF;

  BEGIN
    INSERT INTO public.whatsapp_conversations (
      id,
      whatsapp_mobile,
      customer_id,
      preferred_language,
      state,
      context,
      updated_at
    ) VALUES (
      gen_random_uuid(),
      p_mobile,
      p_customer_id,
      p_language,
      'language_selection',
      COALESCE(p_context, '{}'::jsonb),
      clock_timestamp()
    )
    RETURNING id INTO v_id;
  EXCEPTION
    WHEN unique_violation THEN
      SELECT to_jsonb(c) INTO v_row
      FROM public.whatsapp_conversations c
      WHERE c.whatsapp_mobile = p_mobile
      ORDER BY c.updated_at DESC
      LIMIT 1;
      IF v_row IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'not_found');
      END IF;
      RETURN jsonb_build_object('ok', true, 'created', false, 'row', v_row);
  END;

  SELECT to_jsonb(c) INTO v_row
  FROM public.whatsapp_conversations c
  WHERE c.id = v_id;
  RETURN jsonb_build_object('ok', true, 'created', true, 'row', v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_worker_notification_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_offer_id UUID,
  p_worker_id UUID,
  p_channel TEXT,
  p_idempotency_key TEXT,
  p_status TEXT,
  p_provider_message_id TEXT,
  p_error_message TEXT,
  p_mocked BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_existing RECORD;
  v_id UUID;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_sent_at TIMESTAMPTZ;
  v_failed_at TIMESTAMPTZ;
BEGIN
  IF p_message_id IS NOT NULL AND p_token IS DISTINCT FROM 'notification' THEN
    IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
    END IF;
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_key');
  END IF;
  IF p_channel NOT IN ('app', 'whatsapp', 'sms') OR p_status NOT IN ('pending', 'sent', 'failed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_notification');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('notification:' || p_idempotency_key));
  IF p_message_id IS NOT NULL AND p_token IS DISTINCT FROM 'notification' THEN
    IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
    END IF;
  END IF;

  SELECT * INTO v_existing
  FROM public.notification_records
  WHERE idempotency_key = p_idempotency_key
  LIMIT 1;

  IF FOUND THEN
    IF v_existing.status = 'sent'
       AND COALESCE(v_existing.error_message, '') <> 'mocked'
       AND COALESCE(v_existing.provider_message_id, '') NOT IN ('mock_whatsapp', 'mock_sms') THEN
      RETURN jsonb_build_object('ok', true, 'created', false, 'preserved', true, 'id', v_existing.id);
    END IF;
    IF COALESCE(p_mocked, false)
       AND (
         v_existing.error_message = 'mocked'
         OR COALESCE(v_existing.provider_message_id, '') IN ('mock_whatsapp', 'mock_sms')
       ) THEN
      RETURN jsonb_build_object('ok', true, 'created', false, 'preserved', true, 'id', v_existing.id);
    END IF;

    v_sent_at := CASE WHEN p_status = 'sent' AND NOT COALESCE(p_mocked, false) THEN v_now ELSE NULL END;
    v_failed_at := CASE WHEN p_status = 'failed' THEN v_now ELSE NULL END;
    UPDATE public.notification_records
    SET
      status = p_status,
      provider_message_id = NULLIF(p_provider_message_id, ''),
      sent_at = v_sent_at,
      failed_at = v_failed_at,
      error_message = NULLIF(p_error_message, ''),
      updated_at = v_now
    WHERE id = v_existing.id;
    RETURN jsonb_build_object('ok', true, 'created', false, 'preserved', false, 'id', v_existing.id);
  END IF;

  v_sent_at := CASE WHEN p_status = 'sent' AND NOT COALESCE(p_mocked, false) THEN v_now ELSE NULL END;
  v_failed_at := CASE WHEN p_status = 'failed' THEN v_now ELSE NULL END;
  BEGIN
    INSERT INTO public.notification_records (
      offer_id,
      worker_id,
      channel,
      notification_type,
      status,
      idempotency_key,
      provider_message_id,
      sent_at,
      failed_at,
      error_message,
      updated_at
    ) VALUES (
      p_offer_id,
      p_worker_id,
      p_channel,
      'worker_offer',
      p_status,
      p_idempotency_key,
      NULLIF(p_provider_message_id, ''),
      v_sent_at,
      v_failed_at,
      NULLIF(p_error_message, ''),
      v_now
    )
    RETURNING id INTO v_id;
  EXCEPTION
    WHEN unique_violation THEN
      SELECT id INTO v_id
      FROM public.notification_records
      WHERE idempotency_key = p_idempotency_key
      LIMIT 1;
      RETURN jsonb_build_object('ok', true, 'created', false, 'preserved', true, 'id', v_id);
  END;

  RETURN jsonb_build_object('ok', true, 'created', true, 'preserved', false, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_customer_notification_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_booking_id UUID,
  p_customer_id UUID,
  p_worker_id UUID,
  p_channel TEXT,
  p_notification_type TEXT,
  p_idempotency_key TEXT,
  p_status TEXT,
  p_provider_message_id TEXT,
  p_error_message TEXT,
  p_mocked BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_existing RECORD;
  v_id UUID;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_sent_at TIMESTAMPTZ;
  v_failed_at TIMESTAMPTZ;
BEGIN
  IF p_message_id IS NOT NULL AND p_token IS DISTINCT FROM 'notification' THEN
    IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
    END IF;
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_key');
  END IF;
  IF p_channel NOT IN ('app', 'whatsapp', 'sms')
     OR p_status NOT IN ('pending', 'sent', 'failed')
     OR p_notification_type NOT IN (
       'customer_booking_confirmed',
       'customer_payment_pending',
       'customer_payment_success',
       'customer_payment_failed',
       'customer_payment_cancelled',
       'customer_payment_expired',
       'customer_booking_cancelled'
     ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_notification');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('notification:' || p_idempotency_key));
  IF p_message_id IS NOT NULL AND p_token IS DISTINCT FROM 'notification' THEN
    IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
    END IF;
  END IF;

  SELECT * INTO v_existing
  FROM public.notification_records
  WHERE idempotency_key = p_idempotency_key
  LIMIT 1;

  IF FOUND THEN
    IF v_existing.status = 'sent'
       AND COALESCE(v_existing.error_message, '') <> 'mocked'
       AND COALESCE(v_existing.provider_message_id, '') NOT IN ('mock_whatsapp', 'mock_sms') THEN
      RETURN jsonb_build_object('ok', true, 'created', false, 'preserved', true, 'id', v_existing.id);
    END IF;
    IF COALESCE(p_mocked, false)
       AND (
         v_existing.error_message = 'mocked'
         OR COALESCE(v_existing.provider_message_id, '') IN ('mock_whatsapp', 'mock_sms')
       ) THEN
      RETURN jsonb_build_object('ok', true, 'created', false, 'preserved', true, 'id', v_existing.id);
    END IF;

    v_sent_at := CASE WHEN p_status = 'sent' AND NOT COALESCE(p_mocked, false) THEN v_now ELSE NULL END;
    v_failed_at := CASE WHEN p_status = 'failed' THEN v_now ELSE NULL END;
    UPDATE public.notification_records
    SET
      status = p_status,
      provider_message_id = NULLIF(p_provider_message_id, ''),
      sent_at = v_sent_at,
      failed_at = v_failed_at,
      error_message = NULLIF(p_error_message, ''),
      updated_at = v_now
    WHERE id = v_existing.id;
    RETURN jsonb_build_object('ok', true, 'created', false, 'preserved', false, 'id', v_existing.id);
  END IF;

  v_sent_at := CASE WHEN p_status = 'sent' AND NOT COALESCE(p_mocked, false) THEN v_now ELSE NULL END;
  v_failed_at := CASE WHEN p_status = 'failed' THEN v_now ELSE NULL END;
  BEGIN
    INSERT INTO public.notification_records (
      offer_id,
      worker_id,
      customer_id,
      booking_id,
      channel,
      notification_type,
      status,
      idempotency_key,
      provider_message_id,
      sent_at,
      failed_at,
      error_message,
      updated_at
    ) VALUES (
      NULL,
      p_worker_id,
      p_customer_id,
      p_booking_id,
      p_channel,
      p_notification_type,
      p_status,
      p_idempotency_key,
      NULLIF(p_provider_message_id, ''),
      v_sent_at,
      v_failed_at,
      NULLIF(p_error_message, ''),
      v_now
    )
    RETURNING id INTO v_id;
  EXCEPTION
    WHEN unique_violation THEN
      SELECT id INTO v_id
      FROM public.notification_records
      WHERE idempotency_key = p_idempotency_key
      LIMIT 1;
      RETURN jsonb_build_object('ok', true, 'created', false, 'preserved', true, 'id', v_id);
  END;

  RETURN jsonb_build_object('ok', true, 'created', true, 'preserved', false, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_whatsapp_conversation_lock(
  p_conversation_id UUID,
  p_lock_id TEXT,
  p_now TIMESTAMPTZ,
  p_ttl_seconds INTEGER
) RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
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
SET search_path = public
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
DECLARE
  fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.ensure_whatsapp_conversation_as_owner(TEXT, TEXT, TEXT, UUID, TEXT, JSONB)',
    'public.upsert_worker_notification_as_owner(TEXT, TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN)',
    'public.upsert_customer_notification_as_owner(TEXT, TEXT, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN)',
    'public.claim_whatsapp_conversation_lock(UUID, TEXT, TIMESTAMPTZ, INTEGER)',
    'public.rotate_whatsapp_session(UUID, UUID, UUID, UUID, TEXT, JSONB, JSONB, TEXT, TEXT, JSONB)'
  ]
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', fn);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', fn);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
    END IF;
  END LOOP;
END $$;
