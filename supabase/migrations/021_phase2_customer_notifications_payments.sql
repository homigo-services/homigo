-- Phase 2 — customer notification audit + payment attempt expiry.
-- Staging/dummy only until production launch. Idempotent.
-- MANUAL: run in the staging Supabase SQL editor if not applied via CLI.

-- ---------------------------------------------------------------------------
-- 1. notification_records: allow customer-scoped rows
-- ---------------------------------------------------------------------------
ALTER TABLE public.notification_records
  ALTER COLUMN worker_id DROP NOT NULL;

ALTER TABLE public.notification_records
  ADD COLUMN IF NOT EXISTS customer_id UUID REFERENCES public.customers (id) ON DELETE SET NULL;

ALTER TABLE public.notification_records
  ADD COLUMN IF NOT EXISTS booking_id UUID REFERENCES public.booking (id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'notification_records_actor_present'
  ) THEN
    ALTER TABLE public.notification_records
      ADD CONSTRAINT notification_records_actor_present
      CHECK (worker_id IS NOT NULL OR customer_id IS NOT NULL);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_notification_records_customer_id
  ON public.notification_records (customer_id)
  WHERE customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notification_records_booking_id
  ON public.notification_records (booking_id)
  WHERE booking_id IS NOT NULL;

COMMENT ON TABLE public.notification_records IS
  'Per-channel notification attempts (worker or customer) with idempotency for safe retries.';

-- ---------------------------------------------------------------------------
-- 2. booking_online_payments: expiry for pending attempts
-- ---------------------------------------------------------------------------
ALTER TABLE public.booking_online_payments
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_booking_online_payments_pending_expires
  ON public.booking_online_payments (expires_at)
  WHERE payment_status = 'pending' AND expires_at IS NOT NULL;

COMMENT ON COLUMN public.booking_online_payments.expires_at IS
  'When a pending online payment attempt expires and cannot be captured without a new retry.';

-- ---------------------------------------------------------------------------
-- 3. Atomic post-OTP online payment completion (booking + payment + SR)
--    service-request has no updated_at on staging; do not write that column.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_booking_after_online_payment(
  p_booking_id UUID,
  p_provider_payment_id TEXT DEFAULT NULL,
  p_webhook_event_id TEXT DEFAULT NULL,
  p_amount_paise INTEGER DEFAULT NULL,
  p_currency TEXT DEFAULT NULL,
  p_customer_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking public.booking%ROWTYPE;
  v_pay public.booking_online_payments%ROWTYPE;
  v_sr_status TEXT;
  v_now TIMESTAMPTZ := now();
  v_expected_amount NUMERIC;
  v_expected_currency TEXT;
  v_received_inr NUMERIC;
BEGIN
  SELECT * INTO v_booking
  FROM public.booking
  WHERE id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'booking_not_found');
  END IF;

  IF p_customer_id IS NOT NULL AND v_booking.customer_id IS DISTINCT FROM p_customer_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_mismatch');
  END IF;

  IF lower(coalesce(v_booking.booking_status, '')) IN ('cancelled', 'canceled') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'booking_ineligible');
  END IF;

  IF v_booking.sevice_request_id IS NOT NULL THEN
    SELECT status INTO v_sr_status
    FROM public."service-request"
    WHERE id = v_booking.sevice_request_id
    FOR UPDATE;
    IF lower(coalesce(v_sr_status, '')) IN ('cancelled', 'canceled') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'booking_ineligible');
    END IF;
  END IF;

  SELECT * INTO v_pay
  FROM public.booking_online_payments
  WHERE booking_id = p_booking_id
  FOR UPDATE;

  IF lower(coalesce(v_booking.payment_status, '')) = 'completed'
     AND lower(coalesce(v_booking.booking_status, '')) = 'completed' THEN
    IF v_booking.sevice_request_id IS NOT NULL THEN
      UPDATE public."service-request"
      SET status = 'completed'
      WHERE id = v_booking.sevice_request_id
        AND lower(coalesce(status, '')) <> 'completed';
    END IF;
    IF v_pay.id IS NOT NULL AND lower(coalesce(v_pay.payment_status, '')) <> 'completed' THEN
      UPDATE public.booking_online_payments
      SET
        payment_status = 'completed',
        provider_payment_id = coalesce(p_provider_payment_id, provider_payment_id),
        last_webhook_event_id = coalesce(p_webhook_event_id, last_webhook_event_id),
        paid_at = coalesce(paid_at, v_now),
        updated_at = v_now
      WHERE id = v_pay.id
        AND payment_status <> 'completed';
    END IF;
    RETURN jsonb_build_object('ok', true, 'already', true);
  END IF;

  IF v_booking.otp_verified IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'error', 'otp_not_verified');
  END IF;

  IF v_booking."Payment_mode" IS NOT NULL AND lower(v_booking."Payment_mode") <> 'upi' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'wrong_payment_mode');
  END IF;

  IF v_pay.id IS NOT NULL THEN
    IF lower(coalesce(v_pay.payment_status, '')) = 'completed' THEN
      UPDATE public.booking
      SET
        payment_status = 'completed',
        booking_status = 'completed',
        payment_received_at = coalesce(payment_received_at, v_now),
        updated_at = v_now
      WHERE id = v_booking.id
        AND otp_verified = true
        AND lower(coalesce(booking_status, '')) NOT IN ('cancelled', 'canceled');
      IF v_booking.sevice_request_id IS NOT NULL THEN
        UPDATE public."service-request"
        SET status = 'completed'
        WHERE id = v_booking.sevice_request_id
          AND lower(coalesce(status, '')) <> 'completed';
      END IF;
      RETURN jsonb_build_object('ok', true, 'already', true);
    END IF;

    IF lower(coalesce(v_pay.payment_status, '')) = 'expired'
       OR (lower(coalesce(v_pay.payment_status, '')) = 'pending'
           AND (
             (v_pay.expires_at IS NOT NULL AND v_pay.expires_at <= v_now)
             OR (v_pay.expires_at IS NULL AND v_pay.updated_at + interval '30 minutes' <= v_now)
           )) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'payment_expired');
    END IF;

    IF lower(coalesce(v_pay.payment_status, '')) IN ('cancelled', 'failed') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'payment_not_pending');
    END IF;
  END IF;

  v_expected_amount := coalesce(v_pay.amount, v_booking.final_amount, 990);
  v_expected_currency := upper(coalesce(v_pay.currency, 'INR'));

  IF p_currency IS NOT NULL AND upper(p_currency) IS DISTINCT FROM v_expected_currency THEN
    RETURN jsonb_build_object('ok', false, 'error', 'currency_mismatch');
  END IF;

  IF p_amount_paise IS NOT NULL THEN
    v_received_inr := p_amount_paise::numeric / 100;
    IF abs(v_received_inr - v_expected_amount) > 0.01 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'amount_mismatch');
    END IF;
  END IF;

  UPDATE public.booking
  SET
    payment_status = 'completed',
    booking_status = 'completed',
    payment_received_at = v_now,
    final_amount = v_expected_amount,
    updated_at = v_now
  WHERE id = v_booking.id
    AND otp_verified = true
    AND payment_status IS DISTINCT FROM 'completed'
    AND lower(coalesce(booking_status, '')) NOT IN ('cancelled', 'canceled');

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'otp_not_verified');
  END IF;

  IF v_pay.id IS NOT NULL THEN
    UPDATE public.booking_online_payments
    SET
      payment_status = 'completed',
      provider_payment_id = coalesce(p_provider_payment_id, provider_payment_id),
      last_webhook_event_id = coalesce(p_webhook_event_id, last_webhook_event_id),
      paid_at = v_now,
      updated_at = v_now
    WHERE id = v_pay.id
      AND payment_status <> 'completed';
  END IF;

  IF v_booking.sevice_request_id IS NOT NULL THEN
    UPDATE public."service-request"
    SET status = 'completed'
    WHERE id = v_booking.sevice_request_id
      AND lower(coalesce(status, '')) <> 'completed';
  END IF;

  RETURN jsonb_build_object('ok', true, 'already', false);
END;
$$;

COMMENT ON FUNCTION public.complete_booking_after_online_payment IS
  'Atomically complete a post-OTP UPI payment: booking, payment row, and service-request. Idempotent.';
