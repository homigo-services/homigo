-- Migration 036: worker cash/online wallets, payouts, activation cutoff, finance security.
-- MANUAL EXECUTION ONLY. Do not apply without explicit approval.
-- Does not backfill, rewrite, or delete historical bookings, payments, or legacy ledgers.
-- Does not use workers.wallet_due_amount or worker_earnings_ledger as finance sources.
-- Does not replace complete_booking_after_online_payment from migration 021.

-- ---------------------------------------------------------------------------
-- 1. Activation cutoff. New accounting starts here. Old rows stay untouched.
-- ---------------------------------------------------------------------------
ALTER TABLE public.finance_settings
  ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_payout_methods TEXT[] NOT NULL DEFAULT ARRAY['upi', 'bank_transfer']::TEXT[];

UPDATE public.finance_settings
SET activated_at = COALESCE(activated_at, now())
WHERE id = 1;

CREATE TABLE IF NOT EXISTS public.finance_settings_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  settings_json JSONB NOT NULL,
  changed_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.finance_settings_versions (settings_json, changed_by)
SELECT to_jsonb(fs), 'migration_036'
FROM public.finance_settings fs
WHERE fs.id = 1
  AND NOT EXISTS (
    SELECT 1 FROM public.finance_settings_versions v WHERE v.changed_by = 'migration_036'
  );

-- ---------------------------------------------------------------------------
-- 2. Settlement running totals for partial payments and reversals
-- ---------------------------------------------------------------------------
ALTER TABLE public.worker_daily_settlements
  ADD COLUMN IF NOT EXISTS amount_collected NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS amount_reversed NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS amount_settled NUMERIC(12,2) NOT NULL DEFAULT 0;

-- Do not rewrite existing settlement rows. New collections populate amount_collected.
ALTER TABLE public.worker_settlement_submissions
  ADD COLUMN IF NOT EXISTS proof_uploaded_at TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- 3. Homigo payouts and worker payout profiles
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.worker_payout_profiles (
  worker_id UUID PRIMARY KEY REFERENCES public.workers (id),
  preferred_method TEXT NOT NULL DEFAULT 'upi'
    CHECK (preferred_method IN ('upi', 'bank_transfer')),
  upi_id TEXT,
  bank_account_name TEXT,
  bank_account_last4 TEXT,
  bank_ifsc TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.worker_payouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id UUID NOT NULL REFERENCES public.workers (id),
  settlement_id UUID REFERENCES public.worker_daily_settlements (id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  method TEXT NOT NULL CHECK (method IN ('upi', 'bank_transfer')),
  transaction_ref TEXT NOT NULL,
  proof_path TEXT,
  status TEXT NOT NULL DEFAULT 'processed'
    CHECK (status IN ('pending', 'processed', 'paid', 'failed')),
  recorded_by TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  worker_acknowledged_at TIMESTAMPTZ,
  failure_reason TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  UNIQUE (method, transaction_ref)
);

CREATE INDEX IF NOT EXISTS idx_worker_payouts_worker_status
  ON public.worker_payouts (worker_id, status, recorded_at DESC);

CREATE TABLE IF NOT EXISTS public.finance_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id UUID NOT NULL REFERENCES public.workers (id),
  booking_id UUID REFERENCES public.booking (id),
  settlement_id UUID REFERENCES public.worker_daily_settlements (id),
  direction TEXT NOT NULL CHECK (direction IN ('worker_owes_homigo', 'homigo_owes_worker')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  idempotency_key TEXT NOT NULL UNIQUE
);

-- ---------------------------------------------------------------------------
-- 4. Recalculate one settlement from its running totals. Never edits ledger history.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finance_refresh_settlement(p_settlement_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.worker_daily_settlements%ROWTYPE;
  v_remaining NUMERIC(12,2);
BEGIN
  SELECT * INTO v_row FROM public.worker_daily_settlements WHERE id = p_settlement_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_remaining := GREATEST(v_row.amount_collected - v_row.amount_reversed - v_row.amount_settled, 0);

  UPDATE public.worker_daily_settlements
  SET
    amount_due = v_remaining,
    status = CASE
      WHEN v_remaining = 0 AND v_row.amount_settled > 0 THEN 'verified'
      WHEN v_remaining = 0 THEN 'verified'
      WHEN v_row.status = 'submitted' AND v_remaining > 0 THEN 'submitted'
      WHEN v_row.status = 'overdue' AND v_remaining > 0 THEN 'overdue'
      WHEN v_row.status = 'rejected' AND v_remaining > 0 THEN 'rejected'
      WHEN v_row.status = 'waived' AND v_remaining > 0 THEN 'waived'
      ELSE 'open'
    END
  WHERE id = p_settlement_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.finance_method_allowed(p_method TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.finance_settings fs
    WHERE fs.id = 1
      AND lower(btrim(coalesce(p_method, ''))) IN (
        SELECT lower(btrim(method))
        FROM unnest(coalesce(fs.approved_payout_methods, ARRAY[]::TEXT[])) AS method
      )
      AND lower(btrim(coalesce(p_method, ''))) IN ('upi', 'bank_transfer')
  );
$$;

CREATE OR REPLACE FUNCTION public.finance_proof_path_allowed(
  p_worker_id UUID,
  p_path TEXT,
  p_allow_admin BOOLEAN DEFAULT false
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_path TEXT := btrim(coalesce(p_path, ''));
BEGIN
  IF v_path = '' THEN
    RETURN true;
  END IF;
  IF position('..' IN v_path) > 0 OR position('\\' IN v_path) > 0 THEN
    RETURN false;
  END IF;
  IF p_worker_id IS NOT NULL AND v_path LIKE ('worker/' || p_worker_id::text || '/%') THEN
    RETURN true;
  END IF;
  IF p_allow_admin AND v_path LIKE 'admin/%' THEN
    RETURN true;
  END IF;
  RETURN false;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Collection posting with activation cutoff and same-day reopen
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.post_booking_financial_collection(
  p_booking_id UUID,
  p_payment_mode TEXT,
  p_collected_at TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking public.booking%ROWTYPE;
  v_settings public.finance_settings%ROWTYPE;
  v_service_id UUID;
  v_rule public.service_commission_rules%ROWTYPE;
  v_kind TEXT;
  v_bill NUMERIC(12,2);
  v_percent NUMERIC(5,2);
  v_commission NUMERIC(12,2);
  v_earning NUMERIC(12,2);
  v_collected_by TEXT;
  v_direction TEXT;
  v_entry TEXT;
  v_amount NUMERIC(12,2);
  v_date DATE;
  v_snapshot_id UUID;
  v_settlement_id UUID;
  v_existing public.booking_financial_snapshots%ROWTYPE;
  v_mode TEXT;
BEGIN
  SELECT * INTO v_booking FROM public.booking WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'booking_not_found');
  END IF;

  SELECT * INTO v_existing
  FROM public.booking_financial_snapshots
  WHERE booking_id = p_booking_id
  FOR UPDATE;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'already', true,
      'snapshot_id', v_existing.id,
      'finance_kind', v_existing.finance_kind
    );
  END IF;

  SELECT * INTO v_settings FROM public.finance_settings WHERE id = 1;
  IF v_settings.activated_at IS NOT NULL
     AND COALESCE(v_booking.payment_received_at, p_collected_at) < v_settings.activated_at THEN
    RETURN jsonb_build_object('ok', true, 'skipped', true, 'reason', 'pre_activation');
  END IF;

  IF lower(coalesce(v_booking.booking_status, '')) IN ('cancelled', 'canceled') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'booking_ineligible');
  END IF;
  IF v_booking.worker_id IS NULL OR v_booking.customer_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'booking_ineligible');
  END IF;

  v_mode := lower(coalesce(v_booking."Payment_mode", ''));
  IF v_mode NOT IN ('cash', 'upi') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_payment_mode');
  END IF;
  IF p_payment_mode IS NOT NULL AND lower(p_payment_mode) IS DISTINCT FROM v_mode THEN
    RETURN jsonb_build_object('ok', false, 'error', 'payment_mode_mismatch');
  END IF;

  IF v_booking.visit_only_customer_confirmed_at IS NOT NULL THEN
    v_kind := 'visit_only';
  ELSIF v_booking.otp_verified IS TRUE THEN
    v_kind := 'service_completed';
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'finance_kind_unresolved');
  END IF;

  IF v_kind = 'visit_only' AND v_booking.otp_verified IS TRUE THEN
    RETURN jsonb_build_object('ok', false, 'error', 'visit_only_conflicts_with_service');
  END IF;

  IF v_kind = 'visit_only' THEN
    v_bill := v_settings.visit_charge_amount;
    v_percent := NULL;
    v_commission := v_settings.visit_commission_amount;
    v_earning := v_settings.visit_worker_earning;
  ELSE
    v_bill := COALESCE(v_booking.final_amount, 0);
    IF v_bill <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_bill_amount');
    END IF;
    SELECT s.id INTO v_service_id
    FROM public.services s
    JOIN public."service-request" sr ON sr.service_type = s.service_name
    WHERE sr.id = v_booking.sevice_request_id
    LIMIT 1;
    v_rule := public.finance_active_commission_rule(v_service_id, p_collected_at);
    v_percent := COALESCE(v_rule.commission_percent, v_settings.default_commission_percent);
    v_commission := round(v_bill * v_percent / 100.0, 2);
    v_earning := v_bill - v_commission;
  END IF;

  IF v_mode = 'cash' THEN
    v_collected_by := 'worker';
    v_direction := 'worker_owes_homigo';
    v_entry := 'commission_due';
    v_amount := v_commission;
  ELSE
    v_collected_by := 'homigo';
    v_direction := 'homigo_owes_worker';
    v_entry := 'earning_due';
    v_amount := v_earning;
  END IF;

  v_date := public.finance_business_date(p_collected_at);

  INSERT INTO public.booking_financial_snapshots (
    booking_id, service_id, worker_id, customer_id, commission_rule_id,
    finance_kind, payment_mode, collected_by, customer_bill_amount,
    commission_percent, commission_amount, worker_earning_amount, collected_at
  ) VALUES (
    v_booking.id, v_service_id, v_booking.worker_id, v_booking.customer_id, v_rule.id,
    v_kind, v_mode, v_collected_by, v_bill,
    v_percent, v_commission, v_earning, p_collected_at
  )
  RETURNING id INTO v_snapshot_id;

  INSERT INTO public.worker_daily_settlements (
    worker_id, business_date, direction, amount_due, amount_collected, grace_expires_at
  ) VALUES (
    v_booking.worker_id, v_date, v_direction, v_amount, v_amount,
    public.finance_grace_expires_at(v_date)
  )
  ON CONFLICT (worker_id, business_date, direction)
  DO UPDATE SET
    amount_collected = public.worker_daily_settlements.amount_collected + EXCLUDED.amount_collected,
    amount_due = GREATEST(
      public.worker_daily_settlements.amount_collected + EXCLUDED.amount_collected
        - public.worker_daily_settlements.amount_reversed
        - public.worker_daily_settlements.amount_settled,
      0
    ),
    status = CASE
      WHEN public.worker_daily_settlements.status IN ('verified', 'submitted', 'rejected', 'waived', 'overdue') THEN 'open'
      ELSE public.worker_daily_settlements.status
    END,
    amount_submitted = CASE
      WHEN public.worker_daily_settlements.status = 'submitted' THEN NULL
      ELSE public.worker_daily_settlements.amount_submitted
    END
  RETURNING id INTO v_settlement_id;

  INSERT INTO public.worker_commission_ledger (
    worker_id, booking_id, snapshot_id, settlement_id, finance_kind, entry_type, direction,
    amount, payment_mode, occurred_at, business_date, idempotency_key
  ) VALUES (
    v_booking.worker_id, v_booking.id, v_snapshot_id, v_settlement_id, v_kind, v_entry, v_direction,
    v_amount, v_mode, p_collected_at, v_date,
    'collect:' || v_booking.id::text
  );

  UPDATE public.booking
  SET
    finance_kind = v_kind,
    platform_commission = v_commission,
    worker_earning = v_earning,
    final_amount = v_bill,
    updated_at = p_collected_at
  WHERE id = v_booking.id;

  PERFORM public.finance_write_audit(
    'system', NULL, 'collection_posted', 'booking', v_booking.id,
    jsonb_build_object(
      'finance_kind', v_kind,
      'bill', v_bill,
      'commission', v_commission,
      'worker_earning', v_earning,
      'direction', v_direction,
      'payment_mode', v_mode
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'already', false,
    'snapshot_id', v_snapshot_id,
    'finance_kind', v_kind,
    'customer_bill_amount', v_bill,
    'commission_amount', v_commission,
    'worker_earning_amount', v_earning,
    'direction', v_direction
  );
EXCEPTION
  WHEN unique_violation THEN
    SELECT * INTO v_existing
    FROM public.booking_financial_snapshots
    WHERE booking_id = p_booking_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true,
        'already', true,
        'snapshot_id', v_existing.id,
        'finance_kind', v_existing.finance_kind
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'duplicate_collection');
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Reversal writes a new ledger row and refreshes settlement remaining
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reverse_booking_financials(
  p_booking_id UUID,
  p_reason TEXT DEFAULT 'cancelled'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_snap public.booking_financial_snapshots%ROWTYPE;
  v_ledger public.worker_commission_ledger%ROWTYPE;
  v_settlement public.worker_daily_settlements%ROWTYPE;
  v_overpaid NUMERIC(12,2);
BEGIN
  SELECT * INTO v_snap
  FROM public.booking_financial_snapshots
  WHERE booking_id = p_booking_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'already', true, 'reason', 'no_snapshot');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.worker_commission_ledger
    WHERE idempotency_key = 'reverse:' || p_booking_id::text
  ) THEN
    RETURN jsonb_build_object('ok', true, 'already', true);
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
  WHERE worker_id = v_snap.worker_id
    AND business_date = v_ledger.business_date
    AND direction = v_ledger.direction
  FOR UPDATE;

  INSERT INTO public.worker_commission_ledger (
    worker_id, booking_id, snapshot_id, settlement_id, finance_kind, entry_type, direction,
    amount, payment_mode, business_date, idempotency_key
  ) VALUES (
    v_snap.worker_id, p_booking_id, v_snap.id, v_ledger.settlement_id, v_snap.finance_kind, 'reversal',
    v_ledger.direction, v_ledger.amount, v_snap.payment_mode, v_ledger.business_date,
    'reverse:' || p_booking_id::text
  );

  IF v_settlement.id IS NOT NULL THEN
    UPDATE public.worker_daily_settlements
    SET amount_reversed = amount_reversed + v_ledger.amount
    WHERE id = v_settlement.id;

    PERFORM public.finance_refresh_settlement(v_settlement.id);

    SELECT * INTO v_settlement FROM public.worker_daily_settlements WHERE id = v_settlement.id;
    v_overpaid := GREATEST(v_settlement.amount_settled - (v_settlement.amount_collected - v_settlement.amount_reversed), 0);
    IF v_overpaid > 0 THEN
      INSERT INTO public.finance_adjustments (
        worker_id, booking_id, settlement_id, direction, amount, reason, created_by, idempotency_key
      ) VALUES (
        v_snap.worker_id, p_booking_id, v_settlement.id,
        CASE WHEN v_ledger.direction = 'worker_owes_homigo' THEN 'homigo_owes_worker' ELSE 'worker_owes_homigo' END,
        v_overpaid,
        'reversal_after_settlement:' || coalesce(p_reason, 'cancelled'),
        'system',
        'adjust-reverse:' || p_booking_id::text
      )
      ON CONFLICT (idempotency_key) DO NOTHING;

      INSERT INTO public.worker_commission_ledger (
        worker_id, booking_id, snapshot_id, settlement_id, finance_kind, entry_type, direction,
        amount, payment_mode, business_date, idempotency_key
      ) VALUES (
        v_snap.worker_id, p_booking_id, v_snap.id, v_settlement.id, v_snap.finance_kind, 'adjustment',
        CASE WHEN v_ledger.direction = 'worker_owes_homigo' THEN 'homigo_owes_worker' ELSE 'worker_owes_homigo' END,
        v_overpaid, v_snap.payment_mode, v_ledger.business_date,
        'adjust-reverse:' || p_booking_id::text
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
  END IF;

  PERFORM public.finance_write_audit(
    'system', NULL, 'collection_reversed', 'booking', p_booking_id,
    jsonb_build_object('reason', p_reason)
  );

  RETURN jsonb_build_object('ok', true, 'already', false);
EXCEPTION
  WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', true, 'already', true);
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Atomic worker settlement submit / admin review / payout
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_worker_cash_settlement(
  p_worker_id UUID,
  p_settlement_id UUID,
  p_method TEXT,
  p_amount NUMERIC,
  p_transaction_ref TEXT,
  p_proof_path TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settlement public.worker_daily_settlements%ROWTYPE;
  v_ref TEXT := btrim(coalesce(p_transaction_ref, ''));
BEGIN
  IF v_ref = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'transaction_ref_required');
  END IF;
  IF p_method NOT IN ('upi', 'bank_transfer') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_method');
  END IF;
  IF NOT public.finance_method_allowed(p_method) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'payout_method_disabled');
  END IF;
  IF NOT public.finance_proof_path_allowed(p_worker_id, p_proof_path, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'proof_path_forbidden');
  END IF;

  SELECT * INTO v_settlement
  FROM public.worker_daily_settlements
  WHERE id = p_settlement_id AND worker_id = p_worker_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'settlement_not_found');
  END IF;
  IF v_settlement.direction <> 'worker_owes_homigo' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'homigo_payout_not_worker_submit');
  END IF;
  IF coalesce(v_settlement.amount_collected, 0) <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'historical_settlement_ignored');
  END IF;
  IF v_settlement.status NOT IN ('open', 'rejected', 'overdue') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'settlement_not_open');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > v_settlement.amount_due THEN
    RETURN jsonb_build_object('ok', false, 'error', 'amount_mismatch');
  END IF;

  INSERT INTO public.worker_settlement_submissions (
    settlement_id, worker_id, method, amount, transaction_ref, proof_path, status, proof_uploaded_at
  ) VALUES (
    v_settlement.id, p_worker_id, p_method, p_amount, v_ref, p_proof_path, 'submitted',
    CASE WHEN p_proof_path IS NULL THEN NULL ELSE now() END
  );

  UPDATE public.worker_daily_settlements
  SET status = 'submitted', amount_submitted = p_amount, submitted_at = now()
  WHERE id = v_settlement.id;

  PERFORM public.finance_write_audit(
    'worker', p_worker_id::text, 'settlement_submitted', 'settlement', v_settlement.id,
    jsonb_build_object('method', p_method, 'amount', p_amount)
  );

  RETURN jsonb_build_object('ok', true);
EXCEPTION
  WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'duplicate_submission');
END;
$$;

CREATE OR REPLACE FUNCTION public.review_worker_cash_settlement(
  p_settlement_id UUID,
  p_approve BOOLEAN,
  p_admin_id TEXT,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settlement public.worker_daily_settlements%ROWTYPE;
  v_submission public.worker_settlement_submissions%ROWTYPE;
  v_now TIMESTAMPTZ := now();
BEGIN
  SELECT * INTO v_settlement
  FROM public.worker_daily_settlements
  WHERE id = p_settlement_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'settlement_not_found');
  END IF;
  IF v_settlement.status <> 'submitted' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'settlement_not_submitted');
  END IF;
  IF btrim(coalesce(p_admin_id, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'admin_required');
  END IF;
  IF p_approve IS NOT TRUE AND btrim(coalesce(p_note, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rejection_reason_required');
  END IF;

  SELECT * INTO v_submission
  FROM public.worker_settlement_submissions
  WHERE settlement_id = v_settlement.id AND status = 'submitted'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'submission_not_found');
  END IF;

  UPDATE public.worker_settlement_submissions
  SET
    status = CASE WHEN p_approve THEN 'verified' ELSE 'rejected' END,
    reviewed_at = v_now,
    review_note = p_note
  WHERE id = v_submission.id;

  IF p_approve THEN
    UPDATE public.worker_daily_settlements
    SET
      amount_settled = amount_settled + v_submission.amount,
      verified_at = v_now,
      verified_by = p_admin_id,
      amount_submitted = NULL
    WHERE id = v_settlement.id;

    INSERT INTO public.worker_commission_ledger (
      worker_id, settlement_id, entry_type, direction, amount, business_date, idempotency_key
    ) VALUES (
      v_settlement.worker_id, v_settlement.id, 'settled', v_settlement.direction,
      v_submission.amount, v_settlement.business_date,
      'settle:' || v_submission.id::text
    );

    PERFORM public.finance_refresh_settlement(v_settlement.id);
  ELSE
    UPDATE public.worker_daily_settlements
    SET status = 'rejected', amount_submitted = NULL
    WHERE id = v_settlement.id;
  END IF;

  PERFORM public.finance_write_audit(
    'admin', p_admin_id,
    CASE WHEN p_approve THEN 'settlement_verified' ELSE 'settlement_rejected' END,
    'settlement', v_settlement.id,
    jsonb_build_object('note', p_note, 'amount', v_submission.amount)
  );

  PERFORM public.apply_overdue_financial_restrictions();
  RETURN jsonb_build_object('ok', true, 'status', CASE WHEN p_approve THEN 'verified' ELSE 'rejected' END);
EXCEPTION
  WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'duplicate_verification');
END;
$$;

CREATE OR REPLACE FUNCTION public.record_homigo_worker_payout(
  p_worker_id UUID,
  p_settlement_id UUID,
  p_amount NUMERIC,
  p_method TEXT,
  p_transaction_ref TEXT,
  p_admin_id TEXT,
  p_proof_path TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settlement public.worker_daily_settlements%ROWTYPE;
  v_ref TEXT := btrim(coalesce(p_transaction_ref, ''));
  v_payout_id UUID;
BEGIN
  IF v_ref = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'transaction_ref_required');
  END IF;
  IF NOT public.finance_method_allowed(p_method) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'payout_method_disabled');
  END IF;
  IF btrim(coalesce(p_admin_id, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'admin_required');
  END IF;
  IF NOT public.finance_proof_path_allowed(p_worker_id, p_proof_path, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'proof_path_forbidden');
  END IF;

  SELECT id INTO v_payout_id
  FROM public.worker_payouts
  WHERE idempotency_key = 'payout:' || p_settlement_id::text || ':' || v_ref;
  IF v_payout_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', true, 'payout_id', v_payout_id);
  END IF;

  SELECT * INTO v_settlement
  FROM public.worker_daily_settlements
  WHERE id = p_settlement_id AND worker_id = p_worker_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'settlement_not_found');
  END IF;

  SELECT id INTO v_payout_id
  FROM public.worker_payouts
  WHERE idempotency_key = 'payout:' || p_settlement_id::text || ':' || v_ref;
  IF v_payout_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', true, 'payout_id', v_payout_id);
  END IF;

  IF v_settlement.direction <> 'homigo_owes_worker' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cash_wallet_not_payout');
  END IF;
  IF coalesce(v_settlement.amount_collected, 0) <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'historical_settlement_ignored');
  END IF;
  IF v_settlement.status NOT IN ('open', 'rejected', 'overdue', 'submitted') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'settlement_not_open');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > v_settlement.amount_due THEN
    RETURN jsonb_build_object('ok', false, 'error', 'amount_mismatch');
  END IF;

  INSERT INTO public.worker_payouts (
    worker_id, settlement_id, amount, method, transaction_ref, proof_path,
    status, recorded_by, paid_at, idempotency_key
  ) VALUES (
    p_worker_id, p_settlement_id, p_amount, p_method, v_ref, p_proof_path,
    'processed', p_admin_id, now(),
    'payout:' || p_settlement_id::text || ':' || v_ref
  )
  RETURNING id INTO v_payout_id;

  UPDATE public.worker_daily_settlements
  SET amount_settled = amount_settled + p_amount, verified_at = now(), verified_by = p_admin_id
  WHERE id = v_settlement.id;

  INSERT INTO public.worker_commission_ledger (
    worker_id, settlement_id, entry_type, direction, amount, business_date, idempotency_key
  ) VALUES (
    p_worker_id, p_settlement_id, 'settled', 'homigo_owes_worker', p_amount,
    v_settlement.business_date, 'payout:' || v_payout_id::text
  );

  PERFORM public.finance_refresh_settlement(v_settlement.id);
  PERFORM public.finance_write_audit(
    'admin', p_admin_id, 'payout_recorded', 'payout', v_payout_id,
    jsonb_build_object('amount', p_amount, 'method', p_method)
  );

  RETURN jsonb_build_object('ok', true, 'payout_id', v_payout_id);
EXCEPTION
  WHEN unique_violation THEN
    SELECT id INTO v_payout_id
    FROM public.worker_payouts
    WHERE idempotency_key = 'payout:' || p_settlement_id::text || ':' || v_ref
      AND settlement_id = p_settlement_id
      AND worker_id = p_worker_id;
    IF v_payout_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'already', true, 'payout_id', v_payout_id);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'duplicate_payout');
END;
$$;

CREATE OR REPLACE FUNCTION public.acknowledge_worker_payout(
  p_worker_id UUID,
  p_payout_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payout public.worker_payouts%ROWTYPE;
BEGIN
  SELECT * INTO v_payout
  FROM public.worker_payouts
  WHERE id = p_payout_id AND worker_id = p_worker_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'payout_not_found');
  END IF;
  IF v_payout.worker_acknowledged_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', true);
  END IF;

  UPDATE public.worker_payouts
  SET worker_acknowledged_at = now(), status = 'paid'
  WHERE id = v_payout.id;

  PERFORM public.finance_write_audit(
    'worker', p_worker_id::text, 'payout_acknowledged', 'payout', v_payout.id, '{}'::jsonb
  );
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_manual_cash_settlement(
  p_settlement_id UUID,
  p_amount NUMERIC,
  p_method TEXT,
  p_transaction_ref TEXT,
  p_admin_id TEXT,
  p_note TEXT,
  p_proof_path TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_submit JSONB;
  v_review JSONB;
  v_worker UUID;
BEGIN
  IF btrim(coalesce(p_note, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'evidence_note_required');
  END IF;
  IF btrim(coalesce(p_admin_id, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'admin_required');
  END IF;
  SELECT worker_id INTO v_worker
  FROM public.worker_daily_settlements
  WHERE id = p_settlement_id
  FOR UPDATE;
  IF v_worker IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'settlement_not_found');
  END IF;
  v_submit := public.submit_worker_cash_settlement(
    v_worker, p_settlement_id, p_method, p_amount, p_transaction_ref, p_proof_path
  );
  IF coalesce((v_submit->>'ok')::boolean, false) IS NOT TRUE THEN
    RETURN v_submit;
  END IF;
  v_review := public.review_worker_cash_settlement(p_settlement_id, true, p_admin_id, p_note);
  RETURN v_review;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_overdue_financial_restrictions()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_applied INTEGER := 0;
  v_lifted INTEGER := 0;
BEGIN
  UPDATE public.worker_daily_settlements
  SET status = 'overdue'
  WHERE direction = 'worker_owes_homigo'
    AND status IN ('open', 'rejected', 'submitted')
    AND amount_due > 0
    AND amount_collected > 0
    AND grace_expires_at <= now();

  INSERT INTO public.worker_financial_restrictions (worker_id, settlement_id, reason, active)
  SELECT s.worker_id, s.id, 'overdue_commission', true
  FROM public.worker_daily_settlements s
  WHERE s.direction = 'worker_owes_homigo'
    AND s.status = 'overdue'
    AND s.amount_due > 0
    AND s.amount_collected > 0
    AND NOT EXISTS (
      SELECT 1 FROM public.worker_financial_restrictions r
      WHERE r.worker_id = s.worker_id AND r.active = true
    );
  GET DIAGNOSTICS v_applied = ROW_COUNT;

  UPDATE public.worker_financial_restrictions r
  SET active = false, lifted_at = now()
  WHERE r.active = true
    AND NOT EXISTS (
      SELECT 1 FROM public.worker_daily_settlements s
      WHERE s.worker_id = r.worker_id
        AND s.direction = 'worker_owes_homigo'
        AND s.status = 'overdue'
        AND s.amount_due > 0
        AND s.amount_collected > 0
    );
  GET DIAGNOSTICS v_lifted = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'applied', v_applied, 'lifted', v_lifted);
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Security: private finance + worker/booking tables
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'finance_settings',
    'finance_settings_versions',
    'service_commission_rules',
    'booking_financial_snapshots',
    'worker_daily_settlements',
    'worker_commission_ledger',
    'worker_settlement_submissions',
    'worker_financial_restrictions',
    'finance_audit_logs',
    'worker_payouts',
    'worker_payout_profiles',
    'finance_adjustments'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END
$$;

DO $$
BEGIN
  IF to_regclass('public.workers') IS NOT NULL THEN
    ALTER TABLE public.workers ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "homigo_workers_select" ON public.workers;
    DROP POLICY IF EXISTS "homigo_workers_insert" ON public.workers;
    DROP POLICY IF EXISTS "homigo_workers_update" ON public.workers;
    REVOKE ALL ON TABLE public.workers FROM PUBLIC, anon, authenticated;
    GRANT ALL ON TABLE public.workers TO service_role;
  END IF;

  IF to_regclass('public.booking') IS NOT NULL THEN
    ALTER TABLE public.booking ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Allow all operations" ON public.booking;
    REVOKE ALL ON TABLE public.booking FROM PUBLIC, anon, authenticated;
    GRANT ALL ON TABLE public.booking TO service_role;
  END IF;

  IF to_regclass('public.customers') IS NOT NULL THEN
    ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.customers FROM PUBLIC, anon, authenticated;
    GRANT ALL ON TABLE public.customers TO service_role;
  END IF;

  IF to_regclass('public.worker_earnings_ledger') IS NOT NULL THEN
    ALTER TABLE public.worker_earnings_ledger ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.worker_earnings_ledger FROM PUBLIC, anon, authenticated;
    GRANT ALL ON TABLE public.worker_earnings_ledger TO service_role;
  END IF;

  IF to_regclass('public.booking_online_payments') IS NOT NULL THEN
    ALTER TABLE public.booking_online_payments ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.booking_online_payments FROM PUBLIC, anon, authenticated;
    GRANT ALL ON TABLE public.booking_online_payments TO service_role;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.finance_write_audit(
  p_actor_type TEXT,
  p_actor_id TEXT,
  p_action TEXT,
  p_entity_type TEXT,
  p_entity_id UUID,
  p_after JSONB
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.finance_audit_logs (
    actor_type, actor_id, action, entity_type, entity_id, after_json
  ) VALUES (
    p_actor_type, p_actor_id, p_action, p_entity_type, p_entity_id, p_after
  );
$$;

REVOKE ALL ON FUNCTION public.finance_business_date(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finance_grace_expires_at(DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finance_active_commission_rule(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finance_write_audit(TEXT, TEXT, TEXT, TEXT, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finance_refresh_settlement(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finance_method_allowed(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finance_proof_path_allowed(UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.post_booking_financial_collection(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_cash_booking_and_post_finance(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reverse_booking_financials(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_overdue_financial_restrictions() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_booking_after_online_payment_v2(UUID, TEXT, TEXT, INTEGER, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_worker_cash_settlement(UUID, UUID, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.review_worker_cash_settlement(UUID, BOOLEAN, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_homigo_worker_payout(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.acknowledge_worker_payout(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_manual_cash_settlement(UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.finance_business_date(TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.finance_grace_expires_at(DATE) TO service_role;
GRANT EXECUTE ON FUNCTION public.finance_active_commission_rule(UUID, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.finance_write_audit(TEXT, TEXT, TEXT, TEXT, UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.finance_refresh_settlement(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.finance_method_allowed(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.finance_proof_path_allowed(UUID, TEXT, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.post_booking_financial_collection(UUID, TEXT, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_cash_booking_and_post_finance(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.reverse_booking_financials(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_overdue_financial_restrictions() TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_booking_after_online_payment_v2(UUID, TEXT, TEXT, INTEGER, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_worker_cash_settlement(UUID, UUID, TEXT, NUMERIC, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_worker_cash_settlement(UUID, BOOLEAN, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_homigo_worker_payout(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.acknowledge_worker_payout(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_manual_cash_settlement(UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public)
    VALUES ('finance-proofs', 'finance-proofs', false)
    ON CONFLICT (id) DO UPDATE SET public = false;
  END IF;

  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS "finance_proofs_anon_select" ON storage.objects;
    DROP POLICY IF EXISTS "finance_proofs_anon_insert" ON storage.objects;
    DROP POLICY IF EXISTS "finance_proofs_authenticated_select" ON storage.objects;
    DROP POLICY IF EXISTS "finance_proofs_authenticated_insert" ON storage.objects;
  END IF;
END
$$;
