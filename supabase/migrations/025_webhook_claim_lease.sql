-- Webhook ownership lease and outbound effect outbox.
-- Apply after 013 and 024. Does not update or delete existing rows.
-- Rollback: drop the functions, the outbox table, and the two new columns.
-- Do not drop whatsapp_processed_events. Drop 026's indexes only with 026.
-- Offer and booking uniqueness is in 026. It is separate so a duplicate
-- historical row cannot roll this lease migration back.

ALTER TABLE public.whatsapp_processed_events
  ADD COLUMN IF NOT EXISTS claim_token TEXT,
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;

ALTER TABLE public.whatsapp_processed_events
  DROP CONSTRAINT IF EXISTS whatsapp_processed_events_status_valid;

ALTER TABLE public.whatsapp_processed_events
  ADD CONSTRAINT whatsapp_processed_events_status_valid
  CHECK (status IN ('processing', 'processed', 'failed'));

CREATE INDEX IF NOT EXISTS idx_whatsapp_processed_events_lease
  ON public.whatsapp_processed_events (lease_expires_at)
  WHERE status = 'processing';

CREATE TABLE IF NOT EXISTS public.whatsapp_effect_outbox (
  idempotency_key TEXT PRIMARY KEY,
  effect_kind TEXT NOT NULL,
  inbound_message_id TEXT,
  claim_token TEXT,
  record_id TEXT,
  status TEXT NOT NULL,
  provider_message_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_effect_outbox_status_valid
    CHECK (status IN ('reserved', 'sending', 'sent', 'failed'))
);

ALTER TABLE public.whatsapp_effect_outbox ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.claim_whatsapp_webhook_event(
  p_message_id TEXT,
  p_token TEXT,
  p_now TIMESTAMPTZ,
  p_lease_seconds INTEGER,
  p_event_type TEXT,
  p_mobile TEXT,
  p_payload_hash TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row public.whatsapp_processed_events%ROWTYPE;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_lease TIMESTAMPTZ := v_now + make_interval(secs => GREATEST(p_lease_seconds, 1));
BEGIN
  -- p_now is accepted so existing callers keep the same signature. Expiry uses
  -- the database clock, not the application clock.
  INSERT INTO public.whatsapp_processed_events (
    message_id, event_type, whatsapp_mobile, processed_at, status,
    payload_hash, claim_token, lease_expires_at, error_message
  ) VALUES (
    p_message_id, p_event_type, p_mobile, v_now, 'processing',
    p_payload_hash, p_token, v_lease, NULL
  )
  ON CONFLICT (message_id) DO NOTHING;

  SELECT * INTO v_row
  FROM public.whatsapp_processed_events
  WHERE message_id = p_message_id
  FOR UPDATE;

  IF v_row.claim_token = p_token AND v_row.status = 'processing' THEN
    RETURN jsonb_build_object('result', 'claimed', 'token', p_token);
  END IF;

  IF v_row.status = 'processed' THEN
    RETURN jsonb_build_object('result', 'duplicate');
  END IF;

  IF v_row.status = 'failed'
     OR (
       v_row.status = 'processing'
       AND (
         (v_row.lease_expires_at IS NOT NULL AND v_row.lease_expires_at <= clock_timestamp())
         OR (
           v_row.lease_expires_at IS NULL
           AND v_row.processed_at <= clock_timestamp() - make_interval(secs => GREATEST(p_lease_seconds, 1))
         )
       )
     ) THEN
    UPDATE public.whatsapp_processed_events
    SET claim_token = p_token,
        lease_expires_at = v_lease,
        status = 'processing',
        error_message = NULL,
        processed_at = clock_timestamp()
    WHERE message_id = p_message_id
      AND claim_token IS DISTINCT FROM p_token
      AND (
        status = 'failed'
        OR (
          status = 'processing'
          AND (
            (lease_expires_at IS NOT NULL AND lease_expires_at <= clock_timestamp())
            OR (
              lease_expires_at IS NULL
              AND processed_at <= clock_timestamp() - make_interval(secs => GREATEST(p_lease_seconds, 1))
            )
          )
        )
      );
    IF FOUND THEN
      RETURN jsonb_build_object('result', 'reclaimed', 'token', p_token);
    END IF;
  END IF;

  RETURN jsonb_build_object('result', 'busy');
END;
$$;

CREATE OR REPLACE FUNCTION public.renew_whatsapp_webhook_lease(
  p_message_id TEXT,
  p_token TEXT,
  p_now TIMESTAMPTZ,
  p_lease_seconds INTEGER
) RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_updated TEXT;
BEGIN
  UPDATE public.whatsapp_processed_events
  SET lease_expires_at = clock_timestamp() + make_interval(secs => GREATEST(p_lease_seconds, 1))
  WHERE message_id = p_message_id
    AND claim_token = p_token
    AND status = 'processing'
    AND lease_expires_at > clock_timestamp()
  RETURNING message_id INTO v_updated;
  RETURN v_updated IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_whatsapp_webhook_event(
  p_message_id TEXT,
  p_token TEXT,
  p_status TEXT,
  p_error TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_updated TEXT;
BEGIN
  IF p_status NOT IN ('processed', 'failed') THEN
    RETURN FALSE;
  END IF;
  UPDATE public.whatsapp_processed_events
  SET status = p_status,
      error_message = CASE WHEN p_status = 'failed' THEN left(COALESCE(p_error, ''), 500) ELSE NULL END,
      processed_at = clock_timestamp(),
      lease_expires_at = NULL
  WHERE message_id = p_message_id
    AND claim_token = p_token
    AND status = 'processing'
  RETURNING message_id INTO v_updated;
  RETURN v_updated IS NOT NULL;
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
  RETURN jsonb_build_object('action', 'send', 'record_id', v_row.record_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_whatsapp_effect(
  p_key TEXT,
  p_token TEXT,
  p_status TEXT,
  p_provider_message_id TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_updated TEXT;
BEGIN
  IF p_status NOT IN ('sent', 'failed') THEN
    RETURN FALSE;
  END IF;
  UPDATE public.whatsapp_effect_outbox
  SET status = p_status,
      provider_message_id = COALESCE(p_provider_message_id, provider_message_id),
      updated_at = clock_timestamp()
  WHERE idempotency_key = p_key
    AND claim_token = p_token
    AND status = 'sending'
  RETURNING idempotency_key INTO v_updated;
  RETURN v_updated IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_whatsapp_webhook_event(TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.renew_whatsapp_webhook_lease(TEXT, TEXT, TIMESTAMPTZ, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finish_whatsapp_webhook_event(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.begin_whatsapp_effect(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finish_whatsapp_effect(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;

DO $$
DECLARE
  fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.claim_whatsapp_webhook_event(TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT, TEXT, TEXT)',
    'public.renew_whatsapp_webhook_lease(TEXT, TEXT, TIMESTAMPTZ, INTEGER)',
    'public.finish_whatsapp_webhook_event(TEXT, TEXT, TEXT, TEXT)',
    'public.begin_whatsapp_effect(TEXT, TEXT, TEXT, TEXT, TEXT)',
    'public.finish_whatsapp_effect(TEXT, TEXT, TEXT, TEXT)'
  ]
  LOOP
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
