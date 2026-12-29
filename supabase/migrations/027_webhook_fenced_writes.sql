-- Fenced webhook writes, service-request message identity, and outbox reconciliation.
-- Apply after 025. 026 may be applied before or after this file. If 026 fails on
-- existing duplicates, leave those rows in place and do not delete them.
-- This file does not update or delete existing service requests. New
-- inbound_message_id values stay null until a new request is created.
--
-- Read-only duplicate check for the new service-request key, after the column
-- exists and before relying on the unique index. A fresh column is all null,
-- so this returns zero rows until new writes land:
--
-- SELECT inbound_message_id, count(*)
-- FROM public."service-request"
-- WHERE inbound_message_id IS NOT NULL
-- GROUP BY 1
-- HAVING count(*) > 1;
--
-- Manual reconciliation, after a person has checked Meta's message logs:
--   SELECT public.reconcile_whatsapp_effect(key, 'sent', provider_message_id, note);
--   SELECT public.reconcile_whatsapp_effect(key, 'failed', NULL, note);
-- 'failed' makes that effect retryable. It does not send a message.
-- Do not call it for a message Meta may already have accepted.

ALTER TABLE public.whatsapp_effect_outbox
  ADD COLUMN IF NOT EXISTS provider_status TEXT,
  ADD COLUMN IF NOT EXISTS reconciliation_note TEXT,
  ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ;

DO $$
BEGIN
  IF to_regclass('public."service-request"') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public."service-request" ADD COLUMN IF NOT EXISTS inbound_message_id TEXT';
    EXECUTE 'COMMENT ON COLUMN public."service-request".inbound_message_id IS ''Inbound WhatsApp message id that created this request. Null on older rows. ''';
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = 'idx_service_request_inbound_message'
    ) THEN
      EXECUTE 'CREATE UNIQUE INDEX idx_service_request_inbound_message ON public."service-request" (inbound_message_id) WHERE inbound_message_id IS NOT NULL';
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.webhook_owner_ok(
  p_message_id TEXT,
  p_token TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_ok BOOLEAN;
BEGIN
  IF p_message_id IS NULL OR p_token IS NULL OR length(btrim(p_token)) = 0 THEN
    RETURN FALSE;
  END IF;
  SELECT TRUE INTO v_ok
  FROM public.whatsapp_processed_events
  WHERE message_id = p_message_id
    AND claim_token = p_token
    AND status = 'processing'
    AND lease_expires_at IS NOT NULL
    AND lease_expires_at > clock_timestamp()
  FOR UPDATE;
  RETURN COALESCE(v_ok, FALSE);
END;
$$;

CREATE OR REPLACE FUNCTION public.begin_whatsapp_effect(
  p_key TEXT,
  p_kind TEXT,
  p_inbound TEXT,
  p_token TEXT,
  p_record_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row public.whatsapp_effect_outbox%ROWTYPE;
BEGIN
  IF p_inbound IS NOT NULL AND p_token IS DISTINCT FROM 'notification' THEN
    IF NOT public.webhook_owner_ok(p_inbound, p_token) THEN
      RETURN jsonb_build_object('action', 'lost');
    END IF;
  END IF;

  INSERT INTO public.whatsapp_effect_outbox (
    idempotency_key, effect_kind, inbound_message_id, claim_token, record_id, status
  ) VALUES (
    p_key, p_kind, p_inbound, p_token, p_record_id, 'reserved'
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_row
  FROM public.whatsapp_effect_outbox
  WHERE idempotency_key = p_key
  FOR UPDATE;

  IF v_row.status IN ('sending', 'sent') THEN
    RETURN jsonb_build_object(
      'action', 'skip',
      'status', v_row.status,
      'record_id', v_row.record_id,
      'provider_message_id', v_row.provider_message_id
    );
  END IF;

  UPDATE public.whatsapp_effect_outbox
  SET status = 'sending',
      claim_token = p_token,
      record_id = COALESCE(record_id, p_record_id),
      updated_at = clock_timestamp()
  WHERE idempotency_key = p_key
    AND status IN ('reserved', 'failed');

  SELECT * INTO v_row FROM public.whatsapp_effect_outbox WHERE idempotency_key = p_key;
  RETURN jsonb_build_object('action', 'send', 'status', v_row.status, 'record_id', v_row.record_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.note_whatsapp_effect_accepted(
  p_key TEXT,
  p_token TEXT,
  p_provider_message_id TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_updated TEXT;
BEGIN
  IF p_provider_message_id IS NULL OR length(btrim(p_provider_message_id)) = 0 THEN
    RETURN FALSE;
  END IF;
  UPDATE public.whatsapp_effect_outbox
  SET provider_message_id = p_provider_message_id,
      provider_status = 'accepted',
      updated_at = clock_timestamp()
  WHERE idempotency_key = p_key
    AND claim_token = p_token
    AND status = 'sending'
  RETURNING idempotency_key INTO v_updated;
  RETURN v_updated IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_whatsapp_effect_delivery(
  p_provider_message_id TEXT,
  p_status TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_updated TEXT;
  v_status TEXT := lower(btrim(COALESCE(p_status, '')));
BEGIN
  IF p_provider_message_id IS NULL OR length(btrim(p_provider_message_id)) = 0 THEN
    RETURN FALSE;
  END IF;
  IF v_status IN ('sent', 'accepted', 'delivered', 'read') THEN
    UPDATE public.whatsapp_effect_outbox
    SET status = 'sent',
        provider_status = v_status,
        updated_at = clock_timestamp()
    WHERE provider_message_id = p_provider_message_id
      AND status = 'sending'
    RETURNING idempotency_key INTO v_updated;
    RETURN v_updated IS NOT NULL;
  END IF;
  IF v_status = 'failed' THEN
    UPDATE public.whatsapp_effect_outbox
    SET provider_status = 'failed',
        updated_at = clock_timestamp()
    WHERE provider_message_id = p_provider_message_id
      AND status = 'sending'
    RETURNING idempotency_key INTO v_updated;
    RETURN v_updated IS NOT NULL;
  END IF;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_whatsapp_effect(
  p_key TEXT,
  p_outcome TEXT,
  p_provider_message_id TEXT,
  p_note TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_updated TEXT;
  v_outcome TEXT := lower(btrim(COALESCE(p_outcome, '')));
BEGIN
  IF v_outcome NOT IN ('sent', 'failed') THEN
    RETURN FALSE;
  END IF;
  IF p_note IS NULL OR length(btrim(p_note)) = 0 THEN
    RETURN FALSE;
  END IF;
  IF v_outcome = 'sent' AND (p_provider_message_id IS NULL OR length(btrim(p_provider_message_id)) = 0) THEN
    RETURN FALSE;
  END IF;
  UPDATE public.whatsapp_effect_outbox
  SET status = v_outcome,
      provider_message_id = COALESCE(NULLIF(btrim(p_provider_message_id), ''), provider_message_id),
      provider_status = CASE WHEN v_outcome = 'sent' THEN 'reconciled_sent' ELSE 'reconciled_failed' END,
      reconciliation_note = left(btrim(p_note), 500),
      reconciled_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE idempotency_key = p_key
    AND status = 'sending'
  RETURNING idempotency_key INTO v_updated;
  RETURN v_updated IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_whatsapp_conversation_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_conversation_id UUID,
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

  UPDATE public.whatsapp_conversations c
  SET
    state = CASE WHEN p_patch ? 'state' THEN p_patch->>'state' ELSE c.state END,
    preferred_language = CASE WHEN p_patch ? 'preferred_language' THEN p_patch->>'preferred_language' ELSE c.preferred_language END,
    context = CASE WHEN p_patch ? 'context' THEN p_patch->'context' ELSE c.context END,
    last_message_id = CASE WHEN p_patch ? 'last_message_id' THEN p_patch->>'last_message_id' ELSE c.last_message_id END,
    last_message_at = CASE WHEN p_patch ? 'last_message_at' THEN NULLIF(p_patch->>'last_message_at', '')::timestamptz ELSE c.last_message_at END,
    last_activity_at = CASE WHEN p_patch ? 'last_activity_at' THEN NULLIF(p_patch->>'last_activity_at', '')::timestamptz ELSE c.last_activity_at END,
    expires_at = CASE WHEN p_patch ? 'expires_at' THEN NULLIF(p_patch->>'expires_at', '')::timestamptz ELSE c.expires_at END,
    customer_id = CASE WHEN p_patch ? 'customer_id' THEN NULLIF(p_patch->>'customer_id', '')::uuid ELSE c.customer_id END,
    service_request_id = CASE WHEN p_patch ? 'service_request_id' THEN NULLIF(p_patch->>'service_request_id', '')::uuid ELSE c.service_request_id END,
    booking_id = CASE WHEN p_patch ? 'booking_id' THEN NULLIF(p_patch->>'booking_id', '')::uuid ELSE c.booking_id END,
    updated_at = clock_timestamp()
  WHERE c.id = p_conversation_id
  RETURNING to_jsonb(c) INTO v_row;

  IF v_row IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true, 'row', v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.create_service_request_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_record_id UUID,
  p_payload JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_existing JSONB;
  v_created JSONB;
  v_sr RECORD;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  SELECT to_jsonb(sr) INTO v_existing
  FROM public."service-request" sr
  WHERE sr.inbound_message_id = p_message_id
  LIMIT 1;
  IF v_existing IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'created', false, 'row', v_existing);
  END IF;

  BEGIN
    INSERT INTO public."service-request" (
      id,
      inbound_message_id,
      original_message,
      service_type,
      issue_type,
      preferred_time_slot,
      area,
      pincode,
      address,
      service_date,
      customer_id,
      customer_mobile,
      service_frequency,
      service_duration,
      status,
      rate_card_sent,
      rate_card_accepted
    ) VALUES (
      COALESCE(p_record_id, gen_random_uuid()),
      p_message_id,
      btrim(p_payload->>'original_message'),
      btrim(p_payload->>'service_type'),
      NULLIF(btrim(p_payload->>'issue_type'), ''),
      btrim(p_payload->>'preferred_time_slot'),
      btrim(p_payload->>'area'),
      btrim(p_payload->>'pincode'),
      NULLIF(btrim(p_payload->>'address'), ''),
      (p_payload->>'service_date')::date,
      (p_payload->>'customer_id')::uuid,
      NULLIF(btrim(p_payload->>'customer_mobile'), ''),
      NULLIF(btrim(p_payload->>'service_frequency'), ''),
      NULLIF(btrim(p_payload->>'service_duration'), ''),
      COALESCE(NULLIF(btrim(p_payload->>'status'), ''), 'new'),
      COALESCE((p_payload->>'rate_card_sent')::boolean, false),
      COALESCE((p_payload->>'rate_card_accepted')::boolean, false)
    )
    RETURNING * INTO v_sr;
    v_created := to_jsonb(v_sr);
  EXCEPTION WHEN unique_violation THEN
    SELECT to_jsonb(sr) INTO v_existing
    FROM public."service-request" sr
    WHERE sr.inbound_message_id = p_message_id
    LIMIT 1;
    IF v_existing IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'created', false, 'row', v_existing);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'duplicate_service_request');
  END;

  RETURN jsonb_build_object('ok', true, 'created', true, 'row', v_created);
END;
$$;

CREATE OR REPLACE FUNCTION public.insert_worker_offer_as_owner(
  p_message_id TEXT,
  p_token TEXT,
  p_service_request_id UUID,
  p_worker_id UUID,
  p_batch_number INTEGER,
  p_expires_at TIMESTAMPTZ,
  p_accept_token_hash TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_existing JSONB;
  v_created JSONB;
  v_offer RECORD;
BEGIN
  IF NOT public.webhook_owner_ok(p_message_id, p_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_lost');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(
    p_service_request_id::text || ':' || p_worker_id::text || ':' || p_batch_number::text
  ));

  SELECT to_jsonb(o) INTO v_existing
  FROM public.worker_service_offers o
  WHERE o.service_request_id = p_service_request_id
    AND o.worker_id = p_worker_id
    AND o.batch_number = p_batch_number
    AND o.status IN ('pending', 'accepted')
  LIMIT 1;
  IF v_existing IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'created', false, 'row', v_existing);
  END IF;

  BEGIN
    INSERT INTO public.worker_service_offers (
      service_request_id,
      worker_id,
      batch_number,
      expires_at,
      status,
      accept_token_hash,
      updated_at
    ) VALUES (
      p_service_request_id,
      p_worker_id,
      p_batch_number,
      p_expires_at,
      'pending',
      p_accept_token_hash,
      clock_timestamp()
    )
    RETURNING * INTO v_offer;
    v_created := to_jsonb(v_offer);
  EXCEPTION WHEN unique_violation THEN
    SELECT to_jsonb(o) INTO v_existing
    FROM public.worker_service_offers o
    WHERE o.service_request_id = p_service_request_id
      AND o.worker_id = p_worker_id
      AND o.batch_number = p_batch_number
      AND o.status IN ('pending', 'accepted')
    LIMIT 1;
    IF v_existing IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'created', false, 'row', v_existing);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'duplicate_offer');
  END;

  RETURN jsonb_build_object('ok', true, 'created', true, 'row', v_created);
END;
$$;

DO $$
DECLARE
  fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.claim_whatsapp_webhook_event(TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT)',
    'public.renew_whatsapp_webhook_lease(TEXT, TEXT, TIMESTAMPTZ, INTEGER)',
    'public.finish_whatsapp_webhook_event(TEXT, TEXT, TEXT, TEXT)',
    'public.begin_whatsapp_effect(TEXT, TEXT, TEXT, TEXT, TEXT)',
    'public.finish_whatsapp_effect(TEXT, TEXT, TEXT, TEXT)',
    'public.webhook_owner_ok(TEXT, TEXT)',
    'public.note_whatsapp_effect_accepted(TEXT, TEXT, TEXT)',
    'public.apply_whatsapp_effect_delivery(TEXT, TEXT)',
    'public.reconcile_whatsapp_effect(TEXT, TEXT, TEXT, TEXT)',
    'public.update_whatsapp_conversation_as_owner(TEXT, TEXT, UUID, JSONB)',
    'public.create_service_request_as_owner(TEXT, TEXT, UUID, JSONB)',
    'public.insert_worker_offer_as_owner(TEXT, TEXT, UUID, UUID, INTEGER, TIMESTAMPTZ, TEXT)'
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
