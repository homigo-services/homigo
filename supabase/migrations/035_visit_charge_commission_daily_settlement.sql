-- Migration 035: visit-only charges, service-wise commission, daily settlement.
-- MANUAL EXECUTION ONLY. Do not apply without explicit approval.
-- Non-destructive. Does not backfill historical bookings.
-- Does not replace complete_booking_after_online_payment.
-- Does not use workers.wallet_due_amount or workers.is_available as finance state.

-- ---------------------------------------------------------------------------
-- 1. Booking visit-only markers. Existing rows stay null.
-- ---------------------------------------------------------------------------
ALTER TABLE public.booking
  ADD COLUMN IF NOT EXISTS finance_kind TEXT,
  ADD COLUMN IF NOT EXISTS visit_only_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS visit_only_customer_confirmed_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'booking_finance_kind_valid'
  ) THEN
    ALTER TABLE public.booking
      ADD CONSTRAINT booking_finance_kind_valid
      CHECK (
        finance_kind IS NULL
        OR finance_kind IN ('visit_only', 'service_completed')
      );
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. Settings
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.finance_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  visit_charge_amount NUMERIC(12,2) NOT NULL DEFAULT 300 CHECK (visit_charge_amount > 0),
  visit_commission_amount NUMERIC(12,2) NOT NULL DEFAULT 100 CHECK (visit_commission_amount >= 0),
  visit_worker_earning NUMERIC(12,2) NOT NULL DEFAULT 200 CHECK (visit_worker_earning >= 0),
  default_commission_percent NUMERIC(5,2) NOT NULL DEFAULT 20
    CHECK (default_commission_percent >= 0 AND default_commission_percent <= 100),
  grace_period_hours INTEGER NOT NULL DEFAULT 24 CHECK (grace_period_hours >= 0),
  settlement_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT finance_settings_visit_split
    CHECK (visit_commission_amount + visit_worker_earning = visit_charge_amount)
);

INSERT INTO public.finance_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Versioned service commission rules
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.service_commission_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id UUID NOT NULL REFERENCES public.services (id),
  commission_type TEXT NOT NULL DEFAULT 'percentage'
    CHECK (commission_type = 'percentage'),
  commission_percent NUMERIC(5,2) NOT NULL
    CHECK (commission_percent >= 0 AND commission_percent <= 100),
  effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  effective_to TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT service_commission_rules_effective_range
    CHECK (effective_to IS NULL OR effective_to > effective_from)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_service_commission_rules_one_open
  ON public.service_commission_rules (service_id)
  WHERE is_active = true AND effective_to IS NULL;

CREATE INDEX IF NOT EXISTS idx_service_commission_rules_lookup
  ON public.service_commission_rules (service_id, effective_from DESC);

INSERT INTO public.service_commission_rules (
  service_id, commission_percent, notes
)
SELECT
  s.id,
  COALESCE(s.commission_value, fs.default_commission_percent),
  'Seeded from services.commission_value at migration 035. Not a booking backfill.'
FROM public.services s
CROSS JOIN public.finance_settings fs
WHERE NOT EXISTS (
  SELECT 1
  FROM public.service_commission_rules r
  WHERE r.service_id = s.id
    AND r.is_active = true
    AND r.effective_to IS NULL
);

-- ---------------------------------------------------------------------------
-- 4. Snapshots, ledger, settlements, restrictions, audit
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.booking_financial_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL UNIQUE REFERENCES public.booking (id),
  service_id UUID REFERENCES public.services (id),
  worker_id UUID NOT NULL REFERENCES public.workers (id),
  customer_id UUID NOT NULL REFERENCES public.customers (id),
  commission_rule_id UUID REFERENCES public.service_commission_rules (id),
  finance_kind TEXT NOT NULL CHECK (finance_kind IN ('visit_only', 'service_completed')),
  payment_mode TEXT NOT NULL,
  collected_by TEXT NOT NULL CHECK (collected_by IN ('worker', 'homigo')),
  customer_bill_amount NUMERIC(12,2) NOT NULL CHECK (customer_bill_amount >= 0),
  commission_percent NUMERIC(5,2),
  commission_amount NUMERIC(12,2) NOT NULL CHECK (commission_amount >= 0),
  worker_earning_amount NUMERIC(12,2) NOT NULL CHECK (worker_earning_amount >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  collected_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT booking_financial_snapshots_split
    CHECK (commission_amount + worker_earning_amount = customer_bill_amount)
);

CREATE TABLE IF NOT EXISTS public.worker_daily_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id UUID NOT NULL REFERENCES public.workers (id),
  business_date DATE NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('worker_owes_homigo', 'homigo_owes_worker')),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'submitted', 'verified', 'rejected', 'overdue', 'waived')),
  amount_due NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (amount_due >= 0),
  amount_submitted NUMERIC(12,2),
  grace_expires_at TIMESTAMPTZ NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  verified_by TEXT,
  UNIQUE (worker_id, business_date, direction)
);

CREATE TABLE IF NOT EXISTS public.worker_commission_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id UUID NOT NULL REFERENCES public.workers (id),
  booking_id UUID REFERENCES public.booking (id),
  snapshot_id UUID REFERENCES public.booking_financial_snapshots (id),
  settlement_id UUID REFERENCES public.worker_daily_settlements (id),
  finance_kind TEXT CHECK (finance_kind IN ('visit_only', 'service_completed')),
  entry_type TEXT NOT NULL
    CHECK (entry_type IN ('commission_due', 'earning_due', 'settled', 'adjustment', 'reversal')),
  direction TEXT NOT NULL CHECK (direction IN ('worker_owes_homigo', 'homigo_owes_worker')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  payment_mode TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  business_date DATE NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_commission_ledger_one_collection
  ON public.worker_commission_ledger (booking_id, entry_type)
  WHERE booking_id IS NOT NULL
    AND entry_type IN ('commission_due', 'earning_due');

CREATE INDEX IF NOT EXISTS idx_worker_commission_ledger_worker_date
  ON public.worker_commission_ledger (worker_id, business_date, direction);

CREATE TABLE IF NOT EXISTS public.worker_settlement_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_id UUID NOT NULL REFERENCES public.worker_daily_settlements (id),
  worker_id UUID NOT NULL REFERENCES public.workers (id),
  method TEXT NOT NULL CHECK (method IN ('upi', 'bank_transfer')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  transaction_ref TEXT NOT NULL,
  proof_path TEXT,
  status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted', 'verified', 'rejected')),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  UNIQUE (method, transaction_ref)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_settlement_submissions_one_open
  ON public.worker_settlement_submissions (settlement_id)
  WHERE status = 'submitted';

CREATE TABLE IF NOT EXISTS public.worker_financial_restrictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id UUID NOT NULL REFERENCES public.workers (id),
  reason TEXT NOT NULL DEFAULT 'overdue_commission'
    CHECK (reason = 'overdue_commission'),
  settlement_id UUID REFERENCES public.worker_daily_settlements (id),
  active BOOLEAN NOT NULL DEFAULT true,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  lifted_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_financial_restrictions_one_active
  ON public.worker_financial_restrictions (worker_id)
  WHERE active = true;

CREATE TABLE IF NOT EXISTS public.finance_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('admin', 'worker', 'system')),
  actor_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  before_json JSONB,
  after_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_finance_audit_logs_entity
  ON public.finance_audit_logs (entity_type, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_worker_daily_settlements_status
  ON public.worker_daily_settlements (status, grace_expires_at);

-- ---------------------------------------------------------------------------
-- 5. RLS: backend/service_role only
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'finance_settings',
    'service_commission_rules',
    'booking_financial_snapshots',
    'worker_daily_settlements',
    'worker_commission_ledger',
    'worker_settlement_submissions',
    'worker_financial_restrictions',
    'finance_audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 6. Helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finance_business_date(p_at TIMESTAMPTZ)
RETURNS DATE
LANGUAGE sql
STABLE
AS $$
  SELECT (p_at AT TIME ZONE 'Asia/Kolkata')::date;
$$;

CREATE OR REPLACE FUNCTION public.finance_grace_expires_at(p_business_date DATE)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_hours INTEGER;
BEGIN
  SELECT grace_period_hours INTO v_hours FROM public.finance_settings WHERE id = 1;
  RETURN ((p_business_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
    + make_interval(hours => COALESCE(v_hours, 24));
END;
$$;

CREATE OR REPLACE FUNCTION public.finance_active_commission_rule(
  p_service_id UUID,
  p_at TIMESTAMPTZ
)
RETURNS public.service_commission_rules
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_rule public.service_commission_rules%ROWTYPE;
BEGIN
  SELECT * INTO v_rule
  FROM public.service_commission_rules
  WHERE service_id = p_service_id
    AND is_active = true
    AND effective_from <= p_at
    AND (effective_to IS NULL OR effective_to > p_at)
  ORDER BY effective_from DESC
  LIMIT 1;
  RETURN v_rule;
END;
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
AS $$
  INSERT INTO public.finance_audit_logs (
    actor_type, actor_id, action, entity_type, entity_id, after_json
  ) VALUES (
    p_actor_type, p_actor_id, p_action, p_entity_type, p_entity_id, p_after
  );
$$;

-- ---------------------------------------------------------------------------
-- 7. Post collection snapshot + ledger. Idempotent. No historical backfill.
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
  v_existing public.booking_financial_snapshots%ROWTYPE;
BEGIN
  SELECT * INTO v_booking FROM public.booking WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'booking_not_found');
  END IF;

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

  SELECT * INTO v_settings FROM public.finance_settings WHERE id = 1;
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

  IF lower(p_payment_mode) = 'cash' THEN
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
    v_kind, lower(p_payment_mode), v_collected_by, v_bill,
    v_percent, v_commission, v_earning, p_collected_at
  )
  RETURNING id INTO v_snapshot_id;

  INSERT INTO public.worker_daily_settlements (
    worker_id, business_date, direction, amount_due, grace_expires_at
  ) VALUES (
    v_booking.worker_id, v_date, v_direction, v_amount,
    public.finance_grace_expires_at(v_date)
  )
  ON CONFLICT (worker_id, business_date, direction)
  DO UPDATE SET
    amount_due = public.worker_daily_settlements.amount_due + EXCLUDED.amount_due,
    status = CASE
      WHEN public.worker_daily_settlements.status = 'submitted' THEN 'open'
      ELSE public.worker_daily_settlements.status
    END,
    amount_submitted = CASE
      WHEN public.worker_daily_settlements.status = 'submitted' THEN NULL
      ELSE public.worker_daily_settlements.amount_submitted
    END
  WHERE public.worker_daily_settlements.status IN ('open', 'rejected', 'overdue', 'submitted');

  INSERT INTO public.worker_commission_ledger (
    worker_id, booking_id, snapshot_id, finance_kind, entry_type, direction,
    amount, payment_mode, occurred_at, business_date, idempotency_key
  ) VALUES (
    v_booking.worker_id, v_booking.id, v_snapshot_id, v_kind, v_entry, v_direction,
    v_amount, lower(p_payment_mode), p_collected_at, v_date,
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
      'direction', v_direction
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
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Atomic cash completion + finance post
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_cash_booking_and_post_finance(
  p_booking_id UUID,
  p_worker_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking public.booking%ROWTYPE;
  v_now TIMESTAMPTZ := now();
  v_post JSONB;
  v_visit BOOLEAN;
BEGIN
  SELECT * INTO v_booking FROM public.booking WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'booking_not_found');
  END IF;
  IF v_booking.worker_id IS DISTINCT FROM p_worker_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'worker_not_assigned');
  END IF;
  IF lower(coalesce(v_booking.booking_status, '')) IN ('cancelled', 'canceled') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'booking_ineligible');
  END IF;

  IF v_booking.payment_status = 'completed'
     AND v_booking.booking_status = 'completed'
     AND v_booking.payment_received_at IS NOT NULL THEN
    v_post := public.post_booking_financial_collection(p_booking_id, 'cash', v_booking.payment_received_at);
    RETURN jsonb_build_object('ok', true, 'already', true, 'finance', v_post);
  END IF;

  IF lower(coalesce(v_booking."Payment_mode", '')) <> 'cash' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_payment_mode');
  END IF;
  IF coalesce(v_booking.payment_status, '') <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'payment_not_pending');
  END IF;

  v_visit := v_booking.visit_only_customer_confirmed_at IS NOT NULL;
  IF v_visit AND v_booking.otp_verified IS TRUE THEN
    RETURN jsonb_build_object('ok', false, 'error', 'visit_only_conflicts_with_service');
  END IF;
  IF NOT v_visit AND v_booking.otp_verified IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'error', 'otp_not_verified');
  END IF;

  UPDATE public.booking
  SET
    payment_status = 'completed',
    payment_received_at = v_now,
    booking_status = 'completed',
    updated_at = v_now
  WHERE id = p_booking_id
    AND worker_id = p_worker_id
    AND payment_status = 'pending';

  UPDATE public."service-request"
  SET status = 'completed'
  WHERE id = v_booking.sevice_request_id
    AND status IS DISTINCT FROM 'completed';

  v_post := public.post_booking_financial_collection(p_booking_id, 'cash', v_now);
  IF coalesce((v_post->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'finance_post_failed:%', v_post->>'error';
  END IF;

  RETURN jsonb_build_object('ok', true, 'already', false, 'finance', v_post);
END;
$$;

-- ---------------------------------------------------------------------------
-- 9. Reversal for cancellation/refund after collection. No historical backfill.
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
BEGIN
  SELECT * INTO v_snap FROM public.booking_financial_snapshots WHERE booking_id = p_booking_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'already', true, 'reason', 'no_snapshot');
  END IF;

  SELECT * INTO v_ledger
  FROM public.worker_commission_ledger
  WHERE booking_id = p_booking_id
    AND entry_type IN ('commission_due', 'earning_due')
  LIMIT 1;

  IF EXISTS (
    SELECT 1 FROM public.worker_commission_ledger
    WHERE idempotency_key = 'reverse:' || p_booking_id::text
  ) THEN
    RETURN jsonb_build_object('ok', true, 'already', true);
  END IF;

  INSERT INTO public.worker_commission_ledger (
    worker_id, booking_id, snapshot_id, finance_kind, entry_type, direction,
    amount, payment_mode, business_date, idempotency_key
  ) VALUES (
    v_snap.worker_id, p_booking_id, v_snap.id, v_snap.finance_kind, 'reversal',
    v_ledger.direction, v_ledger.amount, v_snap.payment_mode, v_ledger.business_date,
    'reverse:' || p_booking_id::text
  );

  UPDATE public.worker_daily_settlements
  SET amount_due = GREATEST(amount_due - v_ledger.amount, 0)
  WHERE worker_id = v_snap.worker_id
    AND business_date = v_ledger.business_date
    AND direction = v_ledger.direction
    AND status IN ('open', 'rejected', 'overdue');

  PERFORM public.finance_write_audit(
    'system', NULL, 'collection_reversed', 'booking', p_booking_id,
    jsonb_build_object('reason', p_reason)
  );

  RETURN jsonb_build_object('ok', true, 'already', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- 10. Overdue restriction. Does not touch is_available or accepted jobs.
-- ---------------------------------------------------------------------------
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
    AND grace_expires_at <= now();

  INSERT INTO public.worker_financial_restrictions (worker_id, settlement_id, reason, active)
  SELECT s.worker_id, s.id, 'overdue_commission', true
  FROM public.worker_daily_settlements s
  WHERE s.direction = 'worker_owes_homigo'
    AND s.status = 'overdue'
    AND s.amount_due > 0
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
    );
  GET DIAGNOSTICS v_lifted = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'applied', v_applied, 'lifted', v_lifted);
END;
$$;

-- ---------------------------------------------------------------------------
-- 11. Versioned online completion. Leaves 021 complete_booking_after_online_payment unchanged.
--     Allows visit-only confirmation without a completion OTP.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_booking_after_online_payment_v2(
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
  v_ready BOOLEAN;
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

  v_ready := (v_booking.otp_verified IS TRUE)
    OR (v_booking.visit_only_customer_confirmed_at IS NOT NULL);
  IF NOT v_ready THEN
    RETURN jsonb_build_object('ok', false, 'error', 'otp_not_verified');
  END IF;
  IF v_booking.visit_only_customer_confirmed_at IS NOT NULL
     AND v_booking.otp_verified IS TRUE THEN
    RETURN jsonb_build_object('ok', false, 'error', 'visit_only_conflicts_with_service');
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

  v_expected_amount := coalesce(v_pay.amount, v_booking.final_amount);
  IF v_expected_amount IS NULL OR v_expected_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'amount_mismatch');
  END IF;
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

REVOKE ALL ON FUNCTION public.post_booking_financial_collection(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_cash_booking_and_post_finance(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reverse_booking_financials(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_overdue_financial_restrictions() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_booking_after_online_payment_v2(UUID, TEXT, TEXT, INTEGER, TEXT, UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.post_booking_financial_collection(UUID, TEXT, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_cash_booking_and_post_finance(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.reverse_booking_financials(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_overdue_financial_restrictions() TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_booking_after_online_payment_v2(UUID, TEXT, TEXT, INTEGER, TEXT, UUID) TO service_role;
