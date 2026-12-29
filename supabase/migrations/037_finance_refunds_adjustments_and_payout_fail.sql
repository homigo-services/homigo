-- Migration 037: admin refunds, adjustments, payout failure, worker payout profiles.
-- MANUAL EXECUTION ONLY. Do not apply without explicit approval.
-- Depends on migrations 035 and 036.
-- Does not backfill, rewrite, or delete historical bookings, payments, or ledger rows.
-- Does not enable Razorpay or initiate bank transfers.
-- Ledger history stays immutable. Corrections are new reversal or adjustment rows.

DROP FUNCTION IF EXISTS public.apply_finance_adjustment(UUID, UUID, UUID, TEXT, NUMERIC, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.apply_finance_adjustment(
  p_worker_id UUID,
  p_booking_id UUID,
  p_settlement_id UUID,
  p_direction TEXT,
  p_amount NUMERIC,
  p_reason TEXT,
  p_admin_id TEXT,
  p_idempotency_key TEXT,
  p_effect TEXT DEFAULT 'increase'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason TEXT := btrim(coalesce(p_reason, ''));
  v_admin TEXT := btrim(coalesce(p_admin_id, ''));
  v_key TEXT := btrim(coalesce(p_idempotency_key, ''));
  v_amount NUMERIC(12,2) := round(coalesce(p_amount, 0)::numeric, 2);
  v_settlement public.worker_daily_settlements%ROWTYPE;
  v_adjustment_id UUID;
  v_business_date DATE;
  v_effect TEXT := lower(btrim(coalesce(p_effect, 'increase')));
BEGIN
  IF v_effect NOT IN ('increase', 'reverse') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_effect');
  END IF;
  IF v_admin = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'admin_required');
  END IF;
  IF v_reason = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;
  IF p_direction NOT IN ('worker_owes_homigo', 'homigo_owes_worker') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_direction');
  END IF;
  IF v_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'amount_invalid');
  END IF;
  IF p_booking_id IS NULL AND p_settlement_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reference_required');
  END IF;

  SELECT id INTO v_adjustment_id
  FROM public.finance_adjustments
  WHERE idempotency_key = v_key;
  IF v_adjustment_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', true, 'adjustment_id', v_adjustment_id);
  END IF;

  IF p_settlement_id IS NOT NULL THEN
    SELECT * INTO v_settlement
    FROM public.worker_daily_settlements
    WHERE id = p_settlement_id AND worker_id = p_worker_id
    FOR UPDATE;
  ELSIF p_booking_id IS NOT NULL THEN
    SELECT s.* INTO v_settlement
    FROM public.worker_commission_ledger l
    JOIN public.worker_daily_settlements s ON s.id = l.settlement_id
    WHERE l.booking_id = p_booking_id
      AND l.worker_id = p_worker_id
      AND l.entry_type IN ('commission_due', 'earning_due')
    LIMIT 1
    FOR UPDATE OF s;
  END IF;

  IF v_settlement.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'settlement_not_found');
  END IF;
  IF v_settlement.direction <> p_direction THEN
    RETURN jsonb_build_object('ok', false, 'error', 'direction_mismatch');
  END IF;
  IF coalesce(v_settlement.amount_collected, 0) <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'historical_settlement_ignored');
  END IF;

  v_business_date := v_settlement.business_date;

  INSERT INTO public.finance_adjustments (
    worker_id, booking_id, settlement_id, direction, amount, reason, created_by, idempotency_key
  ) VALUES (
    p_worker_id, p_booking_id, v_settlement.id, p_direction, v_amount, v_reason, v_admin, v_key
  )
  RETURNING id INTO v_adjustment_id;

  INSERT INTO public.worker_commission_ledger (
    worker_id, booking_id, settlement_id, entry_type, direction, amount, business_date, idempotency_key
  ) VALUES (
    p_worker_id, p_booking_id, v_settlement.id,
    CASE WHEN v_effect = 'reverse' THEN 'reversal' ELSE 'adjustment' END,
    p_direction, v_amount, v_business_date,
    'adjust:' || v_key
  );

  IF v_effect = 'reverse' THEN
    UPDATE public.worker_daily_settlements
    SET amount_reversed = amount_reversed + v_amount
    WHERE id = v_settlement.id;
  ELSE
    UPDATE public.worker_daily_settlements
    SET amount_collected = amount_collected + v_amount
    WHERE id = v_settlement.id;
  END IF;

  PERFORM public.finance_refresh_settlement(v_settlement.id);
  PERFORM public.finance_write_audit(
    'admin', v_admin, 'finance_adjustment_posted', 'adjustment', v_adjustment_id,
    jsonb_build_object(
      'amount', v_amount,
      'direction', p_direction,
      'reason', v_reason,
      'effect', v_effect,
      'booking_id', p_booking_id,
      'settlement_id', v_settlement.id
    )
  );

  RETURN jsonb_build_object('ok', true, 'already', false, 'adjustment_id', v_adjustment_id);
EXCEPTION
  WHEN unique_violation THEN
    SELECT id INTO v_adjustment_id FROM public.finance_adjustments WHERE idempotency_key = v_key;
    IF v_adjustment_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'already', true, 'adjustment_id', v_adjustment_id);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'duplicate_adjustment');
END;
$$;

CREATE OR REPLACE FUNCTION public.refund_booking_collection(
  p_booking_id UUID,
  p_refund_amount NUMERIC,
  p_reason TEXT,
  p_admin_id TEXT,
  p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason TEXT := btrim(coalesce(p_reason, ''));
  v_admin TEXT := btrim(coalesce(p_admin_id, ''));
  v_key TEXT := btrim(coalesce(p_idempotency_key, ''));
  v_snap public.booking_financial_snapshots%ROWTYPE;
  v_ledger public.worker_commission_ledger%ROWTYPE;
  v_settlement public.worker_daily_settlements%ROWTYPE;
  v_refund NUMERIC(12,2) := round(coalesce(p_refund_amount, 0)::numeric, 2);
  v_already NUMERIC(12,2);
  v_ratio NUMERIC(12,6);
  v_ledger_reversal NUMERIC(12,2);
  v_adjustment_id UUID;
BEGIN
  IF v_admin = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'admin_required');
  END IF;
  IF v_reason = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  SELECT id INTO v_adjustment_id
  FROM public.finance_adjustments
  WHERE idempotency_key = v_key;
  IF v_adjustment_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', true, 'adjustment_id', v_adjustment_id);
  END IF;

  SELECT * INTO v_snap
  FROM public.booking_financial_snapshots
  WHERE booking_id = p_booking_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'snapshot_not_found');
  END IF;

  IF v_refund <= 0 THEN
    v_refund := v_snap.customer_bill_amount;
  END IF;
  IF v_refund > v_snap.customer_bill_amount THEN
    RETURN jsonb_build_object('ok', false, 'error', 'refund_exceeds_bill');
  END IF;

  SELECT coalesce(sum(amount), 0) INTO v_already
  FROM public.finance_adjustments
  WHERE booking_id = p_booking_id
    AND reason LIKE 'refund:%';
  IF v_already + v_refund > v_snap.customer_bill_amount THEN
    RETURN jsonb_build_object('ok', false, 'error', 'refund_exceeds_remaining');
  END IF;

  IF v_refund = v_snap.customer_bill_amount AND v_already = 0 THEN
    PERFORM public.reverse_booking_financials(p_booking_id, v_reason);
    INSERT INTO public.finance_adjustments (
      worker_id, booking_id, settlement_id, direction, amount, reason, created_by, idempotency_key
    )
    SELECT
      v_snap.worker_id, p_booking_id, l.settlement_id, l.direction, v_refund,
      'refund:' || v_reason, v_admin, v_key
    FROM public.worker_commission_ledger l
    WHERE l.booking_id = p_booking_id
      AND l.entry_type IN ('commission_due', 'earning_due')
    LIMIT 1
    RETURNING id INTO v_adjustment_id;

    PERFORM public.finance_write_audit(
      'admin', v_admin, 'booking_refund_posted', 'booking', p_booking_id,
      jsonb_build_object('amount', v_refund, 'reason', v_reason, 'kind', 'full')
    );
    RETURN jsonb_build_object('ok', true, 'already', false, 'adjustment_id', v_adjustment_id, 'kind', 'full');
  END IF;

  SELECT * INTO v_ledger
  FROM public.worker_commission_ledger
  WHERE booking_id = p_booking_id
    AND entry_type IN ('commission_due', 'earning_due')
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'collection_ledger_missing');
  END IF;

  SELECT * INTO v_settlement
  FROM public.worker_daily_settlements
  WHERE id = v_ledger.settlement_id
  FOR UPDATE;

  v_ratio := v_refund / v_snap.customer_bill_amount;
  v_ledger_reversal := round(v_ledger.amount * v_ratio, 2);
  IF v_ledger_reversal <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'refund_too_small');
  END IF;

  INSERT INTO public.finance_adjustments (
    worker_id, booking_id, settlement_id, direction, amount, reason, created_by, idempotency_key
  ) VALUES (
    v_snap.worker_id, p_booking_id, v_ledger.settlement_id, v_ledger.direction, v_refund,
    'refund:' || v_reason, v_admin, v_key
  )
  RETURNING id INTO v_adjustment_id;

  INSERT INTO public.worker_commission_ledger (
    worker_id, booking_id, snapshot_id, settlement_id, finance_kind, entry_type, direction,
    amount, payment_mode, business_date, idempotency_key
  ) VALUES (
    v_snap.worker_id, p_booking_id, v_snap.id, v_ledger.settlement_id, v_snap.finance_kind, 'reversal',
    v_ledger.direction, v_ledger_reversal, v_snap.payment_mode, v_ledger.business_date,
    'refund:' || v_key
  );

  IF v_settlement.id IS NOT NULL THEN
    UPDATE public.worker_daily_settlements
    SET amount_reversed = amount_reversed + v_ledger_reversal
    WHERE id = v_settlement.id;
    PERFORM public.finance_refresh_settlement(v_settlement.id);
  END IF;

  PERFORM public.finance_write_audit(
    'admin', v_admin, 'booking_refund_posted', 'booking', p_booking_id,
    jsonb_build_object('amount', v_refund, 'ledger_reversal', v_ledger_reversal, 'reason', v_reason, 'kind', 'partial')
  );

  RETURN jsonb_build_object(
    'ok', true,
    'already', false,
    'adjustment_id', v_adjustment_id,
    'kind', 'partial',
    'ledger_reversal', v_ledger_reversal
  );
EXCEPTION
  WHEN unique_violation THEN
    SELECT id INTO v_adjustment_id FROM public.finance_adjustments WHERE idempotency_key = v_key;
    IF v_adjustment_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'already', true, 'adjustment_id', v_adjustment_id);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'duplicate_refund');
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_worker_payout(
  p_payout_id UUID,
  p_reason TEXT,
  p_admin_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason TEXT := btrim(coalesce(p_reason, ''));
  v_admin TEXT := btrim(coalesce(p_admin_id, ''));
  v_payout public.worker_payouts%ROWTYPE;
  v_settlement public.worker_daily_settlements%ROWTYPE;
BEGIN
  IF v_admin = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'admin_required');
  END IF;
  IF v_reason = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;

  SELECT * INTO v_payout
  FROM public.worker_payouts
  WHERE id = p_payout_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'payout_not_found');
  END IF;
  IF v_payout.status = 'failed' THEN
    RETURN jsonb_build_object('ok', true, 'already', true);
  END IF;

  IF v_payout.settlement_id IS NOT NULL THEN
    SELECT * INTO v_settlement
    FROM public.worker_daily_settlements
    WHERE id = v_payout.settlement_id
    FOR UPDATE;
  END IF;

  UPDATE public.worker_payouts
  SET status = 'failed', failure_reason = v_reason
  WHERE id = v_payout.id;

  IF v_settlement.id IS NOT NULL THEN
    UPDATE public.worker_daily_settlements
    SET amount_settled = GREATEST(amount_settled - v_payout.amount, 0)
    WHERE id = v_settlement.id;

    INSERT INTO public.worker_commission_ledger (
      worker_id, settlement_id, entry_type, direction, amount, business_date, idempotency_key
    ) VALUES (
      v_payout.worker_id, v_settlement.id, 'reversal', 'homigo_owes_worker', v_payout.amount,
      v_settlement.business_date, 'payout-fail:' || v_payout.id::text
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    PERFORM public.finance_refresh_settlement(v_settlement.id);
  END IF;

  PERFORM public.finance_write_audit(
    'admin', v_admin, 'payout_failed', 'payout', v_payout.id,
    jsonb_build_object('reason', v_reason, 'amount', v_payout.amount)
  );
  RETURN jsonb_build_object('ok', true, 'already', false);
EXCEPTION
  WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', true, 'already', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_worker_payout_profile(
  p_worker_id UUID,
  p_preferred_method TEXT,
  p_upi_id TEXT,
  p_bank_account_name TEXT,
  p_bank_account_last4 TEXT,
  p_bank_ifsc TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_method TEXT := lower(btrim(coalesce(p_preferred_method, 'upi')));
  v_last4 TEXT := btrim(coalesce(p_bank_account_last4, ''));
BEGIN
  IF v_method NOT IN ('upi', 'bank_transfer') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_method');
  END IF;
  IF v_last4 <> '' AND v_last4 !~ '^[0-9]{4}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_account_last4');
  END IF;

  INSERT INTO public.worker_payout_profiles (
    worker_id, preferred_method, upi_id, bank_account_name, bank_account_last4, bank_ifsc, updated_at
  ) VALUES (
    p_worker_id, v_method, nullif(btrim(coalesce(p_upi_id, '')), ''),
    nullif(btrim(coalesce(p_bank_account_name, '')), ''),
    nullif(v_last4, ''),
    nullif(btrim(coalesce(p_bank_ifsc, '')), ''),
    now()
  )
  ON CONFLICT (worker_id) DO UPDATE SET
    preferred_method = EXCLUDED.preferred_method,
    upi_id = EXCLUDED.upi_id,
    bank_account_name = EXCLUDED.bank_account_name,
    bank_account_last4 = EXCLUDED.bank_account_last4,
    bank_ifsc = EXCLUDED.bank_ifsc,
    updated_at = now();

  PERFORM public.finance_write_audit(
    'worker', p_worker_id::text, 'payout_profile_updated', 'worker', p_worker_id,
    jsonb_build_object('preferred_method', v_method)
  );
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.apply_finance_adjustment(UUID, UUID, UUID, TEXT, NUMERIC, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_booking_collection(UUID, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_worker_payout(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.upsert_worker_payout_profile(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_finance_adjustment(UUID, UUID, UUID, TEXT, NUMERIC, TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.refund_booking_collection(UUID, NUMERIC, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_worker_payout(UUID, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.upsert_worker_payout_profile(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['finance_adjustments', 'worker_payouts', 'worker_payout_profiles']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
      EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
    END IF;
  END LOOP;
END;
$$;
