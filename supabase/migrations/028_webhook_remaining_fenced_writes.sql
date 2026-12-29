-- Fenced session history, service-request updates, and customer location writes.
-- Apply after 027. Does not update or delete existing business rows.
-- Rollback: drop the functions in this file. Do not drop the tables they write.
--
-- Provider callbacks can mark an outbox row sent only when that row already
-- stores the provider message id (note_whatsapp_effect_accepted or finish).
-- Customer replies, worker offers, booking confirmations, cash receipts,
-- worker login OTP, completion OTP, and worker offer acknowledgements use
-- that path when the id was saved.
-- A send that died before the provider id was stored cannot be matched to a
-- callback. Reconcile it manually with reconcile_whatsapp_effect after
-- checking Meta's message logs. That function does not send a message.
-- anon and authenticated cannot execute it. service_role can.

CREATE OR REPLACE FUNCTION public.append_whatsapp_message_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_row JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  BEGIN
    INSERT INTO public.whatsapp_messages (
      customer_id,
      conversation_id,
      booking_id,
      session_id,
      direction,
      provider_message_id,
      body,
      processing_status,
      provider_timestamp,
      created_at
    ) VALUES (
      NULLIF(p_row->>'customer_id', '')::uuid,
      NULLIF(p_row->>'conversation_id', '')::uuid,
      NULLIF(p_row->>'booking_id', '')::uuid,
      NULLIF(p_row->>'session_id', '')::uuid,
      p_row->>'direction',
      NULLIF(p_row->>'provider_message_id', ''),
      p_row->>'body',
      p_row->>'processing_status',
      NULLIF(p_row->>'provider_timestamp', '')::timestamptz,
      COALESCE(NULLIF(p_row->>'created_at', '')::timestamptz, clock_timestamp())
    )
    RETURNING id INTO v_id;
  EXCEPTION
    WHEN unique_violation THEN
      RETURN jsonb_build_object('ok', true, 'duplicate', true);
    WHEN undefined_table OR undefined_column THEN
      RETURN jsonb_build_object('ok', false, 'error', 'unavailable');
  END;

  RETURN jsonb_build_object('ok', true, 'duplicate', false, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.insert_session_transition_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_customer_id UUID,
  p_conversation_id UUID,
  p_from_state TEXT,
  p_to_state TEXT,
  p_provider_message_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;
  IF p_from_state IS NOT DISTINCT FROM p_to_state THEN
    RETURN jsonb_build_object('ok', true, 'unchanged', true);
  END IF;

  BEGIN
    INSERT INTO public.whatsapp_session_transitions (
      customer_id,
      conversation_id,
      from_state,
      to_state,
      provider_message_id
    ) VALUES (
      p_customer_id,
      p_conversation_id,
      p_from_state,
      p_to_state,
      NULLIF(p_provider_message_id, '')
    );
  EXCEPTION
    WHEN undefined_table OR undefined_column THEN
      RETURN jsonb_build_object('ok', false, 'error', 'unavailable');
  END;

  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_service_request_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_service_request_id UUID,
  p_patch JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row JSONB;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  UPDATE public."service-request" sr
  SET
    status = CASE WHEN p_patch ? 'status' THEN p_patch->>'status' ELSE sr.status END,
    rate_card_sent = CASE WHEN p_patch ? 'rate_card_sent' THEN (p_patch->>'rate_card_sent')::boolean ELSE sr.rate_card_sent END,
    rate_card_accepted = CASE WHEN p_patch ? 'rate_card_accepted' THEN (p_patch->>'rate_card_accepted')::boolean ELSE sr.rate_card_accepted END,
    area = CASE WHEN p_patch ? 'area' THEN p_patch->>'area' ELSE sr.area END,
    pincode = CASE WHEN p_patch ? 'pincode' THEN p_patch->>'pincode' ELSE sr.pincode END,
    address = CASE WHEN p_patch ? 'address' THEN NULLIF(p_patch->>'address', '') ELSE sr.address END,
    service_date = CASE WHEN p_patch ? 'service_date' THEN (p_patch->>'service_date')::date ELSE sr.service_date END,
    preferred_time_slot = CASE WHEN p_patch ? 'preferred_time_slot' THEN p_patch->>'preferred_time_slot' ELSE sr.preferred_time_slot END
  WHERE sr.id = p_service_request_id
  RETURNING to_jsonb(sr) INTO v_row;

  IF v_row IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true, 'row', v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_customer_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_customer_id UUID,
  p_patch JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  UPDATE public.customers c
  SET
    area = CASE WHEN p_patch ? 'area' THEN p_patch->>'area' ELSE c.area END,
    pincode = CASE WHEN p_patch ? 'pincode' THEN p_patch->>'pincode' ELSE c.pincode END,
    address_line = CASE WHEN p_patch ? 'address_line' THEN p_patch->>'address_line' ELSE c.address_line END,
    landmark = CASE WHEN p_patch ? 'landmark' THEN p_patch->>'landmark' ELSE c.landmark END,
    flat_number = CASE WHEN p_patch ? 'flat_number' THEN p_patch->>'flat_number' ELSE c.flat_number END,
    building_name = CASE WHEN p_patch ? 'building_name' THEN p_patch->>'building_name' ELSE c.building_name END,
    city = CASE WHEN p_patch ? 'city' THEN p_patch->>'city' ELSE c.city END,
    state = CASE WHEN p_patch ? 'state' THEN p_patch->>'state' ELSE c.state END,
    updated_at = clock_timestamp()
  WHERE c.id = p_customer_id
  RETURNING c.id INTO v_id;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.insert_whatsapp_session_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_row JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  BEGIN
    INSERT INTO public.whatsapp_sessions (
      customer_id,
      conversation_id,
      booking_id,
      service_request_id,
      status,
      state,
      context,
      booking_snapshot
    ) VALUES (
      (p_row->>'customer_id')::uuid,
      NULLIF(p_row->>'conversation_id', '')::uuid,
      NULLIF(p_row->>'booking_id', '')::uuid,
      NULLIF(p_row->>'service_request_id', '')::uuid,
      COALESCE(NULLIF(p_row->>'status', ''), 'active'),
      COALESCE(NULLIF(p_row->>'state', ''), 'language_selection'),
      COALESCE(p_row->'context', '{}'::jsonb),
      COALESCE(p_row->'booking_snapshot', '{}'::jsonb)
    )
    RETURNING id INTO v_id;
  EXCEPTION
    WHEN undefined_table OR undefined_column THEN
      RETURN jsonb_build_object('ok', false, 'error', 'unavailable');
  END;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_booking_status_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_booking_id UUID,
  p_status TEXT,
  p_cancel_reason TEXT,
  p_customer_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row JSONB;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  UPDATE public.booking b
  SET
    booking_status = p_status,
    cancel_reason = CASE WHEN p_cancel_reason IS NULL THEN b.cancel_reason ELSE NULLIF(p_cancel_reason, '') END,
    updated_at = clock_timestamp()
  WHERE b.id = p_booking_id
    AND (p_customer_id IS NULL OR b.customer_id = p_customer_id)
  RETURNING to_jsonb(b) INTO v_row;

  IF v_row IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true, 'row', v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_pending_offers_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_service_request_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  UPDATE public.worker_service_offers
  SET status = 'cancelled', updated_at = clock_timestamp()
  WHERE service_request_id = p_service_request_id
    AND status = 'pending';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'cancelled', v_count);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_worker_availability_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_worker_id UUID,
  p_available BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  UPDATE public.workers
  SET is_available = p_available, updated_at = clock_timestamp()
  WHERE id = p_worker_id
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

DO $$
DECLARE
  fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.append_whatsapp_message_as_owner(TEXT, TEXT, JSONB)',
    'public.insert_session_transition_as_owner(TEXT, TEXT, UUID, UUID, TEXT, TEXT, TEXT)',
    'public.update_service_request_as_owner(TEXT, TEXT, UUID, JSONB)',
    'public.update_customer_as_owner(TEXT, TEXT, UUID, JSONB)',
    'public.insert_whatsapp_session_as_owner(TEXT, TEXT, JSONB)',
    'public.update_booking_status_as_owner(TEXT, TEXT, UUID, TEXT, TEXT, UUID)',
    'public.cancel_pending_offers_as_owner(TEXT, TEXT, UUID)',
    'public.update_worker_availability_as_owner(TEXT, TEXT, UUID, BOOLEAN)',
    'public.reconcile_whatsapp_effect(TEXT, TEXT, TEXT, TEXT)'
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
