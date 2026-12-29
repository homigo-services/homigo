-- Fenced customer profile upsert, language save, session archive, and session rotation.
-- Apply after 027 and 028, and after 022 and 023 when those tables exist.
-- Does not update existing profile fields except the WhatsApp-verified flag
-- and a confirmed language choice. Does not delete rows.
-- Rollback: drop the functions in this file. The archive column can stay.

DO $$
BEGIN
  IF to_regclass('public.whatsapp_session_archives') IS NOT NULL THEN
    ALTER TABLE public.whatsapp_session_archives
      ADD COLUMN IF NOT EXISTS inbound_message_id TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_session_archives_inbound
      ON public.whatsapp_session_archives (inbound_message_id)
      WHERE inbound_message_id IS NOT NULL;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.upsert_customer_from_whatsapp_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_mobile TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_customer RECORD;
  v_id UUID;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;
  IF p_mobile IS NULL OR btrim(p_mobile) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mobile');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('customer:' || p_mobile));
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  SELECT id INTO v_id
  FROM public.customers
  WHERE mobile = p_mobile
    AND deleted_at IS NULL
  LIMIT 1;

  IF v_id IS NOT NULL THEN
    UPDATE public.customers
    SET is_whatsapp_verified = true, updated_at = clock_timestamp()
    WHERE id = v_id
    RETURNING * INTO v_customer;
    RETURN jsonb_build_object('ok', true, 'created', false, 'row', to_jsonb(v_customer));
  END IF;

  BEGIN
    INSERT INTO public.customers (
      id, name, mobile, area, pincode, address_line, preferred_language,
      is_whatsapp_verified, source, status, subscription_status, updated_at
    ) VALUES (
      gen_random_uuid(), p_mobile, p_mobile, 'pending', 'pending', 'pending', 'en',
      true, 'whatsapp', 'active', 'free', clock_timestamp()
    )
    RETURNING * INTO v_customer;
  EXCEPTION
    WHEN unique_violation THEN
      UPDATE public.customers
      SET is_whatsapp_verified = true, updated_at = clock_timestamp()
      WHERE mobile = p_mobile AND deleted_at IS NULL
      RETURNING * INTO v_customer;
      IF v_customer.id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'not_found');
      END IF;
      RETURN jsonb_build_object('ok', true, 'created', false, 'row', to_jsonb(v_customer));
  END;

  RETURN jsonb_build_object('ok', true, 'created', true, 'row', to_jsonb(v_customer));
END;
$$;

CREATE OR REPLACE FUNCTION public.update_customer_language_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_customer_id UUID,
  p_language TEXT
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
  IF p_language NOT IN ('en', 'mr', 'hi') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_language');
  END IF;

  UPDATE public.customers
  SET preferred_language = p_language, updated_at = clock_timestamp()
  WHERE id = p_customer_id
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.archive_whatsapp_session_as_owner(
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
    SELECT id INTO v_id
    FROM public.whatsapp_session_archives
    WHERE inbound_message_id = p_message_id
    LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'duplicate', true, 'id', v_id);
    END IF;

    INSERT INTO public.whatsapp_session_archives (
      customer_id,
      conversation_id,
      booking_id,
      service_request_id,
      state,
      context,
      archived_reason,
      inbound_message_id
    ) VALUES (
      NULLIF(p_row->>'customer_id', '')::uuid,
      NULLIF(p_row->>'conversation_id', '')::uuid,
      NULLIF(p_row->>'booking_id', '')::uuid,
      NULLIF(p_row->>'service_request_id', '')::uuid,
      COALESCE(p_row->>'state', ''),
      COALESCE(p_row->'context', '{}'::jsonb),
      COALESCE(NULLIF(p_row->>'archived_reason', ''), 'archive'),
      p_message_id
    )
    RETURNING id INTO v_id;
  EXCEPTION
    WHEN unique_violation THEN
      SELECT id INTO v_id
      FROM public.whatsapp_session_archives
      WHERE inbound_message_id = p_message_id
      LIMIT 1;
      RETURN jsonb_build_object('ok', true, 'duplicate', true, 'id', v_id);
    WHEN undefined_table OR undefined_column THEN
      RETURN jsonb_build_object('ok', false, 'error', 'unavailable');
  END;

  RETURN jsonb_build_object('ok', true, 'duplicate', false, 'id', v_id);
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
  v_customer_id UUID;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  v_customer_id := NULLIF(p_row->>'customer_id', '')::uuid;
  IF v_customer_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_customer');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('session:' || v_customer_id::text));
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  BEGIN
    SELECT id INTO v_id
    FROM public.whatsapp_sessions
    WHERE customer_id = v_customer_id
      AND status = 'active'
    LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'duplicate', true, 'id', v_id);
    END IF;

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
      v_customer_id,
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
    WHEN unique_violation THEN
      SELECT id INTO v_id
      FROM public.whatsapp_sessions
      WHERE customer_id = v_customer_id
        AND status = 'active'
      LIMIT 1;
      RETURN jsonb_build_object('ok', true, 'duplicate', true, 'id', v_id);
    WHEN undefined_table OR undefined_column THEN
      RETURN jsonb_build_object('ok', false, 'error', 'unavailable');
  END;

  RETURN jsonb_build_object('ok', true, 'duplicate', false, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.rotate_and_archive_whatsapp_session_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_customer_id UUID,
  p_conversation_id UUID,
  p_booking_id UUID,
  p_service_request_id UUID,
  p_previous_state TEXT,
  p_previous_context JSONB,
  p_snapshot JSONB,
  p_closed_status TEXT,
  p_new_state TEXT,
  p_new_context JSONB,
  p_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_archive UUID;
  v_active UUID;
  v_new UUID;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;
  IF p_closed_status NOT IN ('pending', 'completed', 'archived', 'cancelled') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_status');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('session:' || p_customer_id::text));
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  BEGIN
    SELECT id INTO v_archive
    FROM public.whatsapp_session_archives
    WHERE inbound_message_id = p_message_id
    LIMIT 1;
    IF v_archive IS NOT NULL THEN
      SELECT id INTO v_active
      FROM public.whatsapp_sessions
      WHERE customer_id = p_customer_id AND status = 'active'
      LIMIT 1;
      RETURN jsonb_build_object('ok', true, 'duplicate', true, 'id', v_active);
    END IF;

    INSERT INTO public.whatsapp_session_archives (
      customer_id, conversation_id, booking_id, service_request_id,
      state, context, archived_reason, inbound_message_id
    ) VALUES (
      p_customer_id, p_conversation_id, p_booking_id, p_service_request_id,
      COALESCE(p_previous_state, ''),
      COALESCE(p_previous_context, '{}'::jsonb),
      COALESCE(NULLIF(p_reason, ''), 'rotate'),
      p_message_id
    );

    UPDATE public.whatsapp_sessions
    SET
      status = p_closed_status,
      state = COALESCE(p_previous_state, state),
      booking_id = COALESCE(booking_id, p_booking_id),
      service_request_id = COALESCE(service_request_id, p_service_request_id),
      context = COALESCE(p_previous_context, context),
      booking_snapshot = COALESCE(p_snapshot, '{}'::jsonb),
      closed_at = clock_timestamp(),
      updated_at = clock_timestamp(),
      last_transition_at = clock_timestamp()
    WHERE customer_id = p_customer_id
      AND status = 'active';

    INSERT INTO public.whatsapp_sessions (
      customer_id, conversation_id, status, state, context, booking_snapshot,
      updated_at, last_transition_at
    ) VALUES (
      p_customer_id,
      p_conversation_id,
      'active',
      COALESCE(p_new_state, 'service_selection'),
      COALESCE(p_new_context, '{}'::jsonb),
      '{}'::jsonb,
      clock_timestamp(),
      clock_timestamp()
    )
    RETURNING id INTO v_new;

    INSERT INTO public.whatsapp_session_transitions (
      session_id, customer_id, conversation_id, from_state, to_state, provider_message_id
    ) VALUES (
      v_new, p_customer_id, p_conversation_id, p_previous_state,
      COALESCE(p_new_state, 'service_selection'), p_message_id
    );
  EXCEPTION
    WHEN unique_violation THEN
      SELECT id INTO v_active
      FROM public.whatsapp_sessions
      WHERE customer_id = p_customer_id AND status = 'active'
      LIMIT 1;
      RETURN jsonb_build_object('ok', true, 'duplicate', true, 'id', v_active);
    WHEN undefined_table OR undefined_column THEN
      RETURN jsonb_build_object('ok', false, 'error', 'unavailable');
  END;

  RETURN jsonb_build_object('ok', true, 'duplicate', false, 'id', v_new);
END;
$$;

DO $$
DECLARE
  fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.upsert_customer_from_whatsapp_as_owner(TEXT, TEXT, TEXT)',
    'public.update_customer_language_as_owner(TEXT, TEXT, UUID, TEXT)',
    'public.archive_whatsapp_session_as_owner(TEXT, TEXT, JSONB)',
    'public.insert_whatsapp_session_as_owner(TEXT, TEXT, JSONB)',
    'public.rotate_and_archive_whatsapp_session_as_owner(TEXT, TEXT, UUID, UUID, UUID, UUID, TEXT, JSONB, JSONB, TEXT, TEXT, JSONB, TEXT)'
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
