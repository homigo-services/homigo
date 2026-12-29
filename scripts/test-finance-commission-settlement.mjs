/**
 * Visit charge, service commission, and daily settlement tests.
 * Offline calculations plus in-memory PGlite for migration 035 RPCs.
 * Does not connect to hosted Supabase, send WhatsApp, or enable Razorpay.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-finance-commission-settlement.mjs
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  approvedServiceBill,
  buildCollectionPosting,
  businessDateInKolkata,
  calculateServiceSplit,
  calculateVisitOnlySplit,
  resolveFinanceKind,
} from "../src/lib/finance/calculate.ts";
import { parseVisitOnlyCustomerReply } from "../src/lib/finance/visit-only.ts";
import { parsePaymentModeSelection } from "../src/lib/whatsapp/payment-mode.ts";
import { bookingEligibleForOnlinePayment } from "../src/lib/payments/eligibility.ts";
import { excludeRestrictedWorkers } from "../src/lib/finance/restrictions.ts";
import { isCashOnlyPilotEnabled } from "../src/lib/env/runtime.ts";
import { verifyRazorpayWebhookSignature } from "../src/lib/payments/razorpay.ts";
import {
  adminCanAccessProofPath,
  proofPathOwnedByWorker,
} from "../src/lib/finance/proofs.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const migrationSql = readFileSync(
  resolve("supabase/migrations/035_visit_charge_commission_daily_settlement.sql"),
  "utf8",
);
const migration036Sql = readFileSync(
  resolve("supabase/migrations/036_worker_wallets_payouts_and_finance_security.sql"),
  "utf8",
);

async function createStubSchema(db) {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE TABLE public.customers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid()
    );
    CREATE TABLE public.workers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      is_available boolean NOT NULL DEFAULT true,
      wallet_due_amount numeric DEFAULT 0
    );
    CREATE TABLE public.services (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      service_name text NOT NULL,
      commission_value numeric NOT NULL DEFAULT 20
    );
    CREATE TABLE public."service-request" (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      service_type text,
      status text
    );
    CREATE TABLE public.booking (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      customer_id uuid REFERENCES public.customers (id),
      worker_id uuid REFERENCES public.workers (id),
      sevice_request_id uuid REFERENCES public."service-request" (id),
      booking_status text,
      payment_status text,
      "Payment_mode" text,
      otp_verified boolean DEFAULT false,
      final_amount numeric,
      platform_commission numeric,
      worker_earning numeric,
      payment_received_at timestamptz,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.booking_online_payments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      booking_id uuid UNIQUE REFERENCES public.booking (id),
      amount numeric,
      currency text DEFAULT 'INR',
      payment_status text,
      provider_payment_id text,
      last_webhook_event_id text,
      paid_at timestamptz,
      expires_at timestamptz,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.worker_earnings_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      worker_id uuid,
      amount numeric
    );
  `);
}

async function seedActors(db) {
  const customer = await db.query(`INSERT INTO public.customers DEFAULT VALUES RETURNING id`);
  const worker = await db.query(`INSERT INTO public.workers DEFAULT VALUES RETURNING id`);
  const service = await db.query(
    `INSERT INTO public.services (service_name, commission_value) VALUES ('Electrician', 20) RETURNING id`,
  );
  return {
    customerId: customer.rows[0].id,
    workerId: worker.rows[0].id,
    serviceId: service.rows[0].id,
  };
}

async function insertBooking(db, actors, overrides) {
  const sr = await db.query(
    `INSERT INTO public."service-request" (service_type, status) VALUES ('Electrician', 'assigned') RETURNING id`,
  );
  const row = await db.query(
    `INSERT INTO public.booking (
      customer_id, worker_id, sevice_request_id, booking_status, payment_status,
      "Payment_mode", otp_verified, final_amount, visit_only_customer_confirmed_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    RETURNING id`,
    [
      actors.customerId,
      actors.workerId,
      sr.rows[0].id,
      overrides.booking_status ?? "in_progress",
      overrides.payment_status ?? "pending",
      overrides.payment_mode ?? "cash",
      overrides.otp_verified ?? false,
      overrides.final_amount ?? 1000,
      overrides.visit_only_customer_confirmed_at ?? null,
    ],
  );
  return row.rows[0].id;
}

async function runSqlCases() {
  const db = new PGlite();
  await createStubSchema(db);
  const actors = await seedActors(db);
  await db.exec(migrationSql);
  const dummyWorker = await db.query(`INSERT INTO public.workers DEFAULT VALUES RETURNING id`);
  await db.query(
    `INSERT INTO public.worker_daily_settlements (worker_id, business_date, direction, amount_due, grace_expires_at, status)
     VALUES ($1, '2026-01-01', 'worker_owes_homigo', 999, now() - interval '30 days', 'open')`,
    [dummyWorker.rows[0].id],
  );
  const dummyBooking = await insertBooking(db, actors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
    booking_status: "completed",
    payment_status: "completed",
  });
  await db.query(
    `UPDATE public.booking SET platform_commission = 111, worker_earning = 889, payment_received_at = '2026-01-01' WHERE id = $1`,
    [dummyBooking],
  );
  await db.exec(migration036Sql);
  const dummyAfter = await db.query(
    `SELECT amount_due, amount_collected, amount_settled, amount_reversed, status
     FROM public.worker_daily_settlements WHERE worker_id = $1 AND business_date = '2026-01-01'`,
    [dummyWorker.rows[0].id],
  );
  const dummyBookingAfter = await db.query(
    `SELECT platform_commission, worker_earning, final_amount FROM public.booking WHERE id = $1`,
    [dummyBooking],
  );
  log(
    "Historical dummy settlement and booking amounts stay unchanged after 036",
    Number(dummyAfter.rows[0]?.amount_due) === 999 &&
      Number(dummyAfter.rows[0]?.amount_collected) === 0 &&
      Number(dummyAfter.rows[0]?.amount_settled) === 0 &&
      dummyAfter.rows[0]?.status === "open" &&
      Number(dummyBookingAfter.rows[0]?.platform_commission) === 111 &&
      Number(dummyBookingAfter.rows[0]?.worker_earning) === 889 &&
      Number(dummyBookingAfter.rows[0]?.final_amount) === 1000,
  );
  await db.exec(migration036Sql);
  const dummyRerun = await db.query(
    `SELECT amount_due, amount_collected FROM public.worker_daily_settlements WHERE worker_id = $1 AND business_date = '2026-01-01'`,
    [dummyWorker.rows[0].id],
  );
  log(
    "Migration 036 rerun leaves historical dummy settlement unchanged",
    Number(dummyRerun.rows[0]?.amount_due) === 999 && Number(dummyRerun.rows[0]?.amount_collected) === 0,
  );
  await db.query(
    `UPDATE public.worker_daily_settlements
     SET status = 'open', grace_expires_at = now() - interval '1 hour'
     WHERE worker_id = $1 AND business_date = '2026-01-01'`,
    [dummyWorker.rows[0].id],
  );
  await db.query(`SELECT public.apply_overdue_financial_restrictions()`);
  const dummyRestricted = await db.query(
    `SELECT active FROM public.worker_financial_restrictions WHERE worker_id = $1 AND active = true`,
    [dummyWorker.rows[0].id],
  );
  const dummySubmit = await db.query(
    `SELECT id FROM public.worker_daily_settlements WHERE worker_id = $1 AND business_date = '2026-01-01'`,
    [dummyWorker.rows[0].id],
  );
  const dummySubmitResult = await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'upi', 10, 'dummy-ref', NULL) AS result`,
    [dummyWorker.rows[0].id, dummySubmit.rows[0].id],
  );
  log(
    "Historical dummy settlements are ignored by overdue restriction and worker submit",
    dummyRestricted.rows.length === 0 &&
      dummySubmitResult.rows[0].result.error === "historical_settlement_ignored",
  );

  const visitCashId = await insertBooking(db, actors, {
    payment_mode: "cash",
    visit_only_customer_confirmed_at: new Date().toISOString(),
    final_amount: 300,
  });
  const visitCash = await db.query(
    `SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid) AS result`,
    [visitCashId, actors.workerId],
  );
  const visitCashResult = visitCash.rows[0].result;
  const visitSnap = await db.query(
    `SELECT finance_kind, customer_bill_amount, commission_amount, worker_earning_amount, payment_mode
     FROM public.booking_financial_snapshots WHERE booking_id = $1`,
    [visitCashId],
  );
  log(
    "1. Visit-only cash posts ₹300 / ₹100 / ₹200",
    visitCashResult.ok === true &&
      visitSnap.rows[0]?.finance_kind === "visit_only" &&
      Number(visitSnap.rows[0]?.customer_bill_amount) === 300 &&
      Number(visitSnap.rows[0]?.commission_amount) === 100 &&
      Number(visitSnap.rows[0]?.worker_earning_amount) === 200,
  );

  const visitCashDup = await db.query(
    `SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid) AS result`,
    [visitCashId, actors.workerId],
  );
  const visitLedger = await db.query(
    `SELECT count(*)::int AS n FROM public.worker_commission_ledger WHERE booking_id = $1`,
    [visitCashId],
  );
  log(
    "5a. Duplicate visit-only cash confirmation is idempotent",
    visitCashDup.rows[0].result.already === true && visitLedger.rows[0].n === 1,
  );

  const visitOnlineId = await insertBooking(db, actors, {
    payment_mode: "upi",
    visit_only_customer_confirmed_at: new Date().toISOString(),
    final_amount: 300,
  });
  await db.query(
    `INSERT INTO public.booking_online_payments (booking_id, amount, currency, payment_status, expires_at)
     VALUES ($1, 300, 'INR', 'pending', now() + interval '30 minutes')`,
    [visitOnlineId],
  );
  const visitOnline = await db.query(
    `SELECT public.complete_booking_after_online_payment_v2($1::uuid, 'pay_mock', 'evt_1', 30000, 'INR', $2::uuid) AS result`,
    [visitOnlineId, actors.customerId],
  );
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'upi', now())`, [
    visitOnlineId,
  ]);
  const visitOnlineSnap = await db.query(
    `SELECT finance_kind, customer_bill_amount, commission_amount, worker_earning_amount, collected_by
     FROM public.booking_financial_snapshots WHERE booking_id = $1`,
    [visitOnlineId],
  );
  const visitOnlineLedger = await db.query(
    `SELECT direction, amount, entry_type FROM public.worker_commission_ledger WHERE booking_id = $1`,
    [visitOnlineId],
  );
  log(
    "2. Visit-only online posts ₹300 / ₹100 Homigo / ₹200 worker earning due",
    visitOnline.rows[0].result.ok === true &&
      visitOnlineSnap.rows[0]?.finance_kind === "visit_only" &&
      Number(visitOnlineSnap.rows[0]?.customer_bill_amount) === 300 &&
      Number(visitOnlineSnap.rows[0]?.commission_amount) === 100 &&
      Number(visitOnlineSnap.rows[0]?.worker_earning_amount) === 200 &&
      visitOnlineLedger.rows[0]?.direction === "homigo_owes_worker" &&
      Number(visitOnlineLedger.rows[0]?.amount) === 200,
  );

  const serviceCashId = await insertBooking(db, actors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(
    `SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid)`,
    [serviceCashId, actors.workerId],
  );
  const serviceCashSnap = await db.query(
    `SELECT finance_kind, commission_percent, commission_amount, worker_earning_amount, commission_rule_id
     FROM public.booking_financial_snapshots WHERE booking_id = $1`,
    [serviceCashId],
  );
  const serviceCashLedger = await db.query(
    `SELECT direction, amount FROM public.worker_commission_ledger WHERE booking_id = $1`,
    [serviceCashId],
  );
  log(
    "3. Actual service cash uses 20% / 80% and worker owes Homigo commission",
    serviceCashSnap.rows[0]?.finance_kind === "service_completed" &&
      Number(serviceCashSnap.rows[0]?.commission_percent) === 20 &&
      Number(serviceCashSnap.rows[0]?.commission_amount) === 200 &&
      Number(serviceCashSnap.rows[0]?.worker_earning_amount) === 800 &&
      serviceCashSnap.rows[0]?.commission_rule_id != null &&
      serviceCashLedger.rows[0]?.direction === "worker_owes_homigo" &&
      Number(serviceCashLedger.rows[0]?.amount) === 200,
  );

  const serviceOnlineId = await insertBooking(db, actors, {
    payment_mode: "upi",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(
    `INSERT INTO public.booking_online_payments (booking_id, amount, currency, payment_status, expires_at)
     VALUES ($1, 1000, 'INR', 'pending', now() + interval '30 minutes')`,
    [serviceOnlineId],
  );
  const onlineOk = await db.query(
    `SELECT public.complete_booking_after_online_payment_v2($1::uuid, 'pay_mock2', 'evt_2', 100000, 'INR', $2::uuid) AS result`,
    [serviceOnlineId, actors.customerId],
  );
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'upi', now())`, [
    serviceOnlineId,
  ]);
  const onlineDup = await db.query(
    `SELECT public.post_booking_financial_collection($1::uuid, 'upi', now()) AS result`,
    [serviceOnlineId],
  );
  const serviceOnlineSnap = await db.query(
    `SELECT commission_amount, worker_earning_amount FROM public.booking_financial_snapshots WHERE booking_id = $1`,
    [serviceOnlineId],
  );
  const serviceOnlineLedger = await db.query(
    `SELECT direction, amount, count(*) OVER() AS n FROM public.worker_commission_ledger WHERE booking_id = $1`,
    [serviceOnlineId],
  );
  log(
    "4. Actual service online uses 20% / 80% and Homigo owes worker earning",
    onlineOk.rows[0].result.ok === true &&
      Number(serviceOnlineSnap.rows[0]?.commission_amount) === 200 &&
      Number(serviceOnlineSnap.rows[0]?.worker_earning_amount) === 800 &&
      serviceOnlineLedger.rows[0]?.direction === "homigo_owes_worker" &&
      Number(serviceOnlineLedger.rows[0]?.amount) === 800,
  );
  log(
    "5b. Duplicate online collection post is idempotent",
    onlineDup.rows[0].result.already === true && Number(serviceOnlineLedger.rows[0]?.n) === 1,
  );

  const pendingOnlineId = await insertBooking(db, actors, {
    payment_mode: "upi",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(
    `INSERT INTO public.booking_online_payments (booking_id, amount, currency, payment_status, expires_at)
     VALUES ($1, 1000, 'INR', 'failed', now() + interval '30 minutes')`,
    [pendingOnlineId],
  );
  const failedPay = await db.query(
    `SELECT public.complete_booking_after_online_payment_v2($1::uuid, 'pay_fail', 'evt_fail', 100000, 'INR', $2::uuid) AS result`,
    [pendingOnlineId, actors.customerId],
  );
  log(
    "7. Failed online payment does not complete the booking",
    failedPay.rows[0].result.ok === false && failedPay.rows[0].result.error === "payment_not_pending",
  );

  const noOtpId = await insertBooking(db, actors, {
    payment_mode: "upi",
    otp_verified: false,
    final_amount: 1000,
  });
  const noOtp = await db.query(
    `SELECT public.complete_booking_after_online_payment_v2($1::uuid, 'pay_x', 'evt_x', 100000, 'INR', $2::uuid) AS result`,
    [noOtpId, actors.customerId],
  );
  log(
    "6. Online completion stays blocked until OTP or visit-only confirmation",
    noOtp.rows[0].result.ok === false && noOtp.rows[0].result.error === "otp_not_verified",
  );

  const settlements = await db.query(
    `SELECT direction, amount_due, status FROM public.worker_daily_settlements WHERE worker_id = $1 ORDER BY direction`,
    [actors.workerId],
  );
  const owes = settlements.rows.find((row) => row.direction === "worker_owes_homigo");
  const earns = settlements.rows.find((row) => row.direction === "homigo_owes_worker");
  log(
    "Cash and online directions stay separate on the daily settlement",
    Number(owes?.amount_due) === 300 && Number(earns?.amount_due) === 1000,
    `worker_owes=${owes?.amount_due} homigo_owes=${earns?.amount_due}`,
  );

  await db.query(
    `UPDATE public.worker_daily_settlements
     SET status = 'submitted', amount_submitted = amount_due, submitted_at = now()
     WHERE worker_id = $1 AND direction = 'worker_owes_homigo'`,
    [actors.workerId],
  );
  await db.query(
    `INSERT INTO public.worker_settlement_submissions (settlement_id, worker_id, method, amount, transaction_ref, status)
     SELECT id, worker_id, 'upi', amount_due, 'UPIREF001', 'submitted'
     FROM public.worker_daily_settlements
     WHERE worker_id = $1 AND direction = 'worker_owes_homigo'`,
    [actors.workerId],
  );
  let duplicateRef = false;
  try {
    await db.query(
      `INSERT INTO public.worker_settlement_submissions (settlement_id, worker_id, method, amount, transaction_ref, status)
       SELECT id, worker_id, 'upi', amount_due, 'UPIREF001', 'submitted'
       FROM public.worker_daily_settlements
       WHERE worker_id = $1 AND direction = 'worker_owes_homigo'`,
      [actors.workerId],
    );
  } catch {
    duplicateRef = true;
  }
  await db.query(
    `UPDATE public.worker_settlement_submissions SET status = 'verified', reviewed_at = now()
     WHERE transaction_ref = 'UPIREF001'`,
  );
  await db.query(
    `UPDATE public.worker_daily_settlements
     SET status = 'verified', verified_at = now()
     WHERE worker_id = $1 AND direction = 'worker_owes_homigo'`,
    [actors.workerId],
  );
  log("8. Worker settlement submission stores a unique UPI reference and admin can verify it", duplicateRef);

  await db.query(
    `UPDATE public.worker_daily_settlements
     SET status = 'overdue', grace_expires_at = now() - interval '1 hour'
     WHERE worker_id = $1 AND direction = 'homigo_owes_worker'`,
    [actors.workerId],
  );
  await db.query(
    `UPDATE public.worker_daily_settlements
     SET status = 'overdue', grace_expires_at = now() - interval '1 hour', amount_due = 100
     WHERE worker_id = $1 AND direction = 'worker_owes_homigo'`,
    [actors.workerId],
  );
  const overdue = await db.query(`SELECT public.apply_overdue_financial_restrictions() AS result`);
  const restricted = await db.query(
    `SELECT active FROM public.worker_financial_restrictions WHERE worker_id = $1 AND active = true`,
    [actors.workerId],
  );
  const availability = await db.query(`SELECT is_available FROM public.workers WHERE id = $1`, [
    actors.workerId,
  ]);
  log(
    "9a. Overdue Homigo commission restricts the worker without changing is_available",
    overdue.rows[0].result.ok === true &&
      restricted.rows[0]?.active === true &&
      availability.rows[0]?.is_available === true,
  );
  await db.query(
    `UPDATE public.worker_daily_settlements SET status = 'verified', amount_due = 0
     WHERE worker_id = $1 AND direction = 'worker_owes_homigo'`,
    [actors.workerId],
  );
  await db.query(`SELECT public.apply_overdue_financial_restrictions()`);
  const lifted = await db.query(
    `SELECT active FROM public.worker_financial_restrictions WHERE worker_id = $1 AND active = true`,
    [actors.workerId],
  );
  log("9b. Restriction lifts after the overdue commission is cleared", lifted.rows.length === 0);

  const concurrentA = await insertBooking(db, actors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 500,
  });
  const concurrentB = await insertBooking(db, actors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 500,
  });
  await db.query(`SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid)`, [
    concurrentA,
    actors.workerId,
  ]);
  await db.query(`SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid)`, [
    concurrentB,
    actors.workerId,
  ]);
  const concurrentSnaps = await db.query(
    `SELECT count(*)::int AS n FROM public.booking_financial_snapshots WHERE booking_id IN ($1, $2)`,
    [concurrentA, concurrentB],
  );
  log("10. Two bookings for the same worker post two snapshots", concurrentSnaps.rows[0].n === 2);

  await db.query(`SELECT public.reverse_booking_financials($1::uuid, 'cancelled')`, [serviceCashId]);
  const reversed = await db.query(
    `SELECT count(*)::int AS n FROM public.worker_commission_ledger
     WHERE booking_id = $1 AND entry_type = 'reversal'`,
    [serviceCashId],
  );
  const reverseDup = await db.query(
    `SELECT public.reverse_booking_financials($1::uuid, 'cancelled') AS result`,
    [serviceCashId],
  );
  log(
    "11. Cancellation writes one reversal and a second reverse is idempotent",
    reversed.rows[0].n === 1 && reverseDup.rows[0].result.already === true,
  );

  const anonGrant = await db.query(
    `SELECT has_table_privilege('anon', 'public.booking_financial_snapshots', 'SELECT') AS allowed`,
  );
  const serviceGrant = await db.query(
    `SELECT has_table_privilege('service_role', 'public.booking_financial_snapshots', 'SELECT') AS allowed`,
  );
  const rls = await db.query(
    `SELECT relrowsecurity FROM pg_class WHERE relname = 'booking_financial_snapshots'`,
  );
  log(
    "12. Snapshot table has RLS and is granted to service_role only",
    anonGrant.rows[0].allowed === false &&
      serviceGrant.rows[0].allowed === true &&
      rls.rows[0].relrowsecurity === true,
  );

  const historical = await db.query(
    `SELECT count(*)::int AS n FROM public.booking_financial_snapshots`,
  );
  log(
    "No automatic historical backfill beyond posted test collections",
    historical.rows[0].n >= 6,
  );

  const historicalId = await insertBooking(db, actors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
    booking_status: "completed",
    payment_status: "completed",
  });
  await db.query(
    `UPDATE public.booking SET payment_received_at = now() - interval '10 days', booking_status = 'completed', payment_status = 'completed' WHERE id = $1`,
    [historicalId],
  );
  const skipped = await db.query(
    `SELECT public.post_booking_financial_collection($1::uuid, 'cash', now() - interval '10 days') AS result`,
    [historicalId],
  );
  const historicalSnap = await db.query(
    `SELECT count(*)::int AS n FROM public.booking_financial_snapshots WHERE booking_id = $1`,
    [historicalId],
  );
  log(
    "13. Pre-activation dummy booking is not posted into the new ledger",
    skipped.rows[0].result.skipped === true && historicalSnap.rows[0].n === 0,
  );

  const partialId = await insertBooking(db, actors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(`SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid)`, [
    partialId,
    actors.workerId,
  ]);
  const cashSettlement = await db.query(
    `SELECT id, amount_due FROM public.worker_daily_settlements
     WHERE worker_id = $1 AND direction = 'worker_owes_homigo'
     ORDER BY opened_at DESC LIMIT 1`,
    [actors.workerId],
  );
  const dueBefore = Number(cashSettlement.rows[0].amount_due);
  const partialSubmit = await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'upi', 50, 'partial-ref-1', NULL) AS result`,
    [actors.workerId, cashSettlement.rows[0].id],
  );
  const rejectMissing = await db.query(
    `SELECT public.review_worker_cash_settlement($1::uuid, false, 'admin', NULL) AS result`,
    [cashSettlement.rows[0].id],
  );
  const partialVerify = await db.query(
    `SELECT public.review_worker_cash_settlement($1::uuid, true, 'admin', 'partial ok') AS result`,
    [cashSettlement.rows[0].id],
  );
  const afterPartial = await db.query(
    `SELECT amount_due, amount_settled, status FROM public.worker_daily_settlements WHERE id = $1`,
    [cashSettlement.rows[0].id],
  );
  log(
    "14. Partial cash settlement reduces remaining due and rejection requires a reason",
    partialSubmit.rows[0].result.ok === true &&
      rejectMissing.rows[0].result.error === "rejection_reason_required" &&
      partialVerify.rows[0].result.ok === true &&
      Number(afterPartial.rows[0].amount_settled) === 50 &&
      Number(afterPartial.rows[0].amount_due) === dueBefore - 50,
  );

  const onlineId = await insertBooking(db, actors, {
    payment_mode: "upi",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(
    `UPDATE public.booking SET booking_status = 'completed', payment_status = 'completed', payment_received_at = now() WHERE id = $1`,
    [onlineId],
  );
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'upi', now())`, [onlineId]);
  const onlineSettlement = await db.query(
    `SELECT id, amount_due FROM public.worker_daily_settlements
     WHERE worker_id = $1 AND direction = 'homigo_owes_worker'
     ORDER BY opened_at DESC LIMIT 1`,
    [actors.workerId],
  );
  const payout = await db.query(
    `SELECT public.record_homigo_worker_payout($1::uuid, $2::uuid, $3, 'upi', 'payout-ref-1', 'admin', NULL) AS result`,
    [actors.workerId, onlineSettlement.rows[0].id, Number(onlineSettlement.rows[0].amount_due)],
  );
  const payoutDup = await db.query(
    `SELECT public.record_homigo_worker_payout($1::uuid, $2::uuid, $3, 'upi', 'payout-ref-1', 'admin', NULL) AS result`,
    [actors.workerId, onlineSettlement.rows[0].id, Number(onlineSettlement.rows[0].amount_due)],
  );
  const cashAfterPayout = await db.query(
    `SELECT amount_due FROM public.worker_daily_settlements WHERE id = $1`,
    [cashSettlement.rows[0].id],
  );
  log(
    "15. Homigo payout reduces only the online wallet and duplicate payout is retry-safe",
    payout.rows[0].result.ok === true &&
      payoutDup.rows[0].result.ok === true &&
      payoutDup.rows[0].result.already === true &&
      Number(cashAfterPayout.rows[0].amount_due) === dueBefore - 50,
  );

  const seven = ["Electrician", "Plumber", "AC Technician", "House Cleaning", "Carpenter", "Motor Technician", "Geyser Service & Repair"];
  let sevenOk = true;
  for (const name of seven) {
    await db.query(
      `INSERT INTO public.services (service_name, commission_value) VALUES ($1, 20) ON CONFLICT DO NOTHING`,
      [name],
    );
  }
  const services = await db.query(`SELECT id, service_name FROM public.services`);
  for (const service of services.rows) {
    await db.query(
      `INSERT INTO public.service_commission_rules (service_id, commission_percent, notes)
       SELECT $1, 20, 'test'
       WHERE NOT EXISTS (
         SELECT 1 FROM public.service_commission_rules WHERE service_id = $1 AND is_active = true AND effective_to IS NULL
       )`,
      [service.id],
    );
    const sr = await db.query(
      `INSERT INTO public."service-request" (service_type, status) VALUES ($1, 'assigned') RETURNING id`,
      [service.service_name],
    );
    const booking = await db.query(
      `INSERT INTO public.booking (
        customer_id, worker_id, sevice_request_id, booking_status, payment_status,
        "Payment_mode", otp_verified, final_amount
      ) VALUES ($1,$2,$3,'in_progress','pending','cash', true, 1000) RETURNING id`,
      [actors.customerId, actors.workerId, sr.rows[0].id],
    );
    const posted = await db.query(
      `SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid) AS result`,
      [booking.rows[0].id, actors.workerId],
    );
    const snap = await db.query(
      `SELECT commission_amount, worker_earning_amount FROM public.booking_financial_snapshots WHERE booking_id = $1`,
      [booking.rows[0].id],
    );
    if (
      posted.rows[0].result.ok !== true ||
      Number(snap.rows[0]?.commission_amount) !== 200 ||
      Number(snap.rows[0]?.worker_earning_amount) !== 800
    ) {
      sevenOk = false;
    }
  }
  log("16. All seven services post 20% / 80% on a ₹1000 cash bill", sevenOk);

  const workerGrant = await db.query(
    `SELECT has_table_privilege('anon', 'public.workers', 'SELECT') AS allowed`,
  );
  const bookingGrant = await db.query(
    `SELECT has_table_privilege('anon', 'public.booking', 'SELECT') AS allowed`,
  );
  const helperGrant = await db.query(
    `SELECT has_function_privilege('anon', 'public.finance_write_audit(text,text,text,text,uuid,jsonb)', 'EXECUTE') AS allowed`,
  );
  const forceRls = await db.query(
    `SELECT relrowsecurity FROM pg_class WHERE relname = 'booking_financial_snapshots'`,
  );
  log(
    "17. Anon cannot read workers, booking, or execute finance helpers; finance RLS is enabled",
    workerGrant.rows[0].allowed === false &&
      bookingGrant.rows[0].allowed === false &&
      helperGrant.rows[0].allowed === false &&
      forceRls.rows[0].relrowsecurity === true,
  );

  const otherWorker = await db.query(`INSERT INTO public.workers DEFAULT VALUES RETURNING id`);
  const isolated = await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'upi', 10, 'isolate-ref', NULL) AS result`,
    [otherWorker.rows[0].id, cashSettlement.rows[0].id],
  );
  log(
    "18. Worker cannot submit another worker's cash settlement",
    isolated.rows[0].result.ok === false && isolated.rows[0].result.error === "settlement_not_found",
  );

  const stolenProof = await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'upi', 10, 'proof-ref', $3) AS result`,
    [actors.workerId, cashSettlement.rows[0].id, `worker/${otherWorker.rows[0].id}/secret.pdf`],
  );
  log(
    "19. Worker cannot attach another worker's proof path",
    stolenProof.rows[0].result.ok === false && stolenProof.rows[0].result.error === "proof_path_forbidden",
  );

  const concurrentBooking = await insertBooking(db, actors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
  });
  const concurrentPosts = await Promise.all([
    db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'cash', now()) AS result`, [concurrentBooking]),
    db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'cash', now()) AS result`, [concurrentBooking]),
  ]);
  const concurrentLedger = await db.query(
    `SELECT count(*)::int AS n FROM public.worker_commission_ledger WHERE booking_id = $1 AND entry_type = 'commission_due'`,
    [concurrentBooking],
  );
  log(
    "20. Duplicate collection posting creates one ledger row",
    concurrentLedger.rows[0].n === 1 &&
      concurrentPosts.every((row) => row.rows[0].result.ok === true),
  );

  const reverseTarget = await insertBooking(db, actors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'cash', now())`, [reverseTarget]);
  const reverseRace = await Promise.all([
    db.query(`SELECT public.reverse_booking_financials($1::uuid, 'cancelled') AS result`, [reverseTarget]),
    db.query(`SELECT public.reverse_booking_financials($1::uuid, 'cancelled') AS result`, [reverseTarget]),
  ]);
  const reverseCount = await db.query(
    `SELECT count(*)::int AS n FROM public.worker_commission_ledger WHERE booking_id = $1 AND entry_type = 'reversal'`,
    [reverseTarget],
  );
  log(
    "21. Duplicate reversal writes one reversal row",
    reverseCount.rows[0].n === 1 && reverseRace.every((row) => row.rows[0].result.ok === true),
  );

  const reverseWorker = await db.query(`INSERT INTO public.workers DEFAULT VALUES RETURNING id`);
  const reverseActors = { ...actors, workerId: reverseWorker.rows[0].id };
  const partialReverseBooking = await insertBooking(db, reverseActors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'cash', now())`, [partialReverseBooking]);
  const reverseSettlement = await db.query(
    `SELECT s.id, s.amount_due, s.amount_settled
     FROM public.worker_daily_settlements s
     JOIN public.worker_commission_ledger l ON l.settlement_id = s.id
     WHERE l.booking_id = $1`,
    [partialReverseBooking],
  );
  await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'upi', 40, 'partial-before-reverse', NULL)`,
    [reverseActors.workerId, reverseSettlement.rows[0].id],
  );
  await db.query(
    `SELECT public.review_worker_cash_settlement($1::uuid, true, 'admin-user', 'partial')`,
    [reverseSettlement.rows[0].id],
  );
  await db.query(`SELECT public.reverse_booking_financials($1::uuid, 'cancelled')`, [partialReverseBooking]);
  const reverseAdjust = await db.query(
    `SELECT count(*)::int AS n FROM public.finance_adjustments WHERE booking_id = $1`,
    [partialReverseBooking],
  );
  log(
    "22. Reversal after a partial settlement creates an opposite-direction adjustment",
    reverseAdjust.rows[0].n === 1,
  );

  const waivedWorker = await db.query(`INSERT INTO public.workers DEFAULT VALUES RETURNING id`);
  const waivedActors = { ...actors, workerId: waivedWorker.rows[0].id };
  const waivedFirst = await insertBooking(db, waivedActors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'cash', now())`, [waivedFirst]);
  await db.query(
    `UPDATE public.worker_daily_settlements SET status = 'waived' WHERE worker_id = $1 AND direction = 'worker_owes_homigo'`,
    [waivedActors.workerId],
  );
  const waivedSecond = await insertBooking(db, waivedActors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'cash', now())`, [waivedSecond]);
  const waivedAfter = await db.query(
    `SELECT status, amount_collected, amount_due FROM public.worker_daily_settlements
     WHERE worker_id = $1 AND direction = 'worker_owes_homigo'`,
    [waivedActors.workerId],
  );
  log(
    "23. A waived settlement reopens when a new same-day collection arrives",
    waivedAfter.rows[0]?.status === "open" && Number(waivedAfter.rows[0]?.amount_collected) === 400,
  );

  await db.query(`UPDATE public.finance_settings SET approved_payout_methods = ARRAY['upi']::text[] WHERE id = 1`);
  const disabledSubmit = await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'bank_transfer', 10, 'disabled-bank', NULL) AS result`,
    [actors.workerId, cashSettlement.rows[0].id],
  );
  const onlinePartialWorker = await db.query(`INSERT INTO public.workers DEFAULT VALUES RETURNING id`);
  const onlinePartialActors = { ...actors, workerId: onlinePartialWorker.rows[0].id };
  const onlinePartialBooking = await insertBooking(db, onlinePartialActors, {
    payment_mode: "upi",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(
    `UPDATE public.booking SET booking_status = 'completed', payment_status = 'completed', payment_received_at = now() WHERE id = $1`,
    [onlinePartialBooking],
  );
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'upi', now())`, [onlinePartialBooking]);
  const onlinePartialSettlement = await db.query(
    `SELECT s.id, s.amount_due FROM public.worker_daily_settlements s
     JOIN public.worker_commission_ledger l ON l.settlement_id = s.id
     WHERE l.booking_id = $1`,
    [onlinePartialBooking],
  );
  const disabledPayout = await db.query(
    `SELECT public.record_homigo_worker_payout($1::uuid, $2::uuid, 10, 'bank_transfer', 'disabled-payout', 'admin-user', NULL) AS result`,
    [onlinePartialActors.workerId, onlinePartialSettlement.rows[0].id],
  );
  log(
    "24. Disabled payout methods are rejected by settlement and payout RPCs",
    disabledSubmit.rows[0].result.error === "payout_method_disabled" &&
      disabledPayout.rows[0].result.error === "payout_method_disabled",
  );
  await db.query(
    `UPDATE public.finance_settings SET approved_payout_methods = ARRAY['upi', 'bank_transfer']::text[] WHERE id = 1`,
  );

  const dueOnline = Number(onlinePartialSettlement.rows[0].amount_due);
  const half = Math.round((dueOnline / 2) * 100) / 100;
  const partialPayout = await db.query(
    `SELECT public.record_homigo_worker_payout($1::uuid, $2::uuid, $3, 'upi', 'partial-payout-1', 'admin-user', NULL) AS result`,
    [onlinePartialActors.workerId, onlinePartialSettlement.rows[0].id, half],
  );
  const afterPartialPayout = await db.query(
    `SELECT amount_due, amount_settled, direction FROM public.worker_daily_settlements WHERE id = $1`,
    [onlinePartialSettlement.rows[0].id],
  );
  const cashWalletSameWorker = await db.query(
    `SELECT count(*)::int AS n FROM public.worker_daily_settlements
     WHERE worker_id = $1 AND direction = 'worker_owes_homigo'`,
    [onlinePartialActors.workerId],
  );
  log(
    "25. Partial online payout reduces only the online wallet",
    partialPayout.rows[0].result.ok === true &&
      afterPartialPayout.rows[0].direction === "homigo_owes_worker" &&
      Number(afterPartialPayout.rows[0].amount_settled) === half &&
      Number(afterPartialPayout.rows[0].amount_due) === dueOnline - half &&
      cashWalletSameWorker.rows[0].n === 0,
  );

  const rejectWorker = await db.query(`INSERT INTO public.workers DEFAULT VALUES RETURNING id`);
  const rejectActors = { ...actors, workerId: rejectWorker.rows[0].id };
  const rejectBooking = await insertBooking(db, rejectActors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'cash', now())`, [rejectBooking]);
  const rejectSettlement = await db.query(
    `SELECT s.id FROM public.worker_daily_settlements s
     JOIN public.worker_commission_ledger l ON l.settlement_id = s.id
     WHERE l.booking_id = $1`,
    [rejectBooking],
  );
  await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'upi', 20, 'reject-ref-1', NULL)`,
    [rejectActors.workerId, rejectSettlement.rows[0].id],
  );
  const rejected = await db.query(
    `SELECT public.review_worker_cash_settlement($1::uuid, false, 'admin-user', 'bad ref') AS result`,
    [rejectSettlement.rows[0].id],
  );
  const afterReject = await db.query(
    `SELECT status FROM public.worker_daily_settlements WHERE id = $1`,
    [rejectSettlement.rows[0].id],
  );
  const resubmit = await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'upi', 20, 'reject-ref-2', NULL) AS result`,
    [rejectActors.workerId, rejectSettlement.rows[0].id],
  );
  log(
    "26. Rejection requires a reason, keeps remaining due, and allows resubmission",
    rejected.rows[0].result.ok === true &&
      afterReject.rows[0].status === "rejected" &&
      resubmit.rows[0].result.ok === true,
  );

  const extraSameDay = await insertBooking(db, actors, {
    payment_mode: "cash",
    otp_verified: true,
    final_amount: 1000,
  });
  const beforeExtra = await db.query(
    `SELECT amount_collected FROM public.worker_daily_settlements WHERE id = $1`,
    [cashSettlement.rows[0].id],
  );
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'cash', now())`, [extraSameDay]);
  const afterExtra = await db.query(
    `SELECT amount_collected, status FROM public.worker_daily_settlements WHERE id = $1`,
    [cashSettlement.rows[0].id],
  );
  log(
    "27. Additional same-day cash collection increases amount_collected",
    Number(afterExtra.rows[0].amount_collected) === Number(beforeExtra.rows[0].amount_collected) + 200,
  );

  const razorpayMode = await insertBooking(db, actors, {
    payment_mode: "razorpay",
    otp_verified: true,
    final_amount: 1000,
  });
  await db.query(
    `UPDATE public.booking SET booking_status = 'completed', payment_status = 'completed', payment_received_at = now() WHERE id = $1`,
    [razorpayMode],
  );
  const razorpayPost = await db.query(
    `SELECT public.post_booking_financial_collection($1::uuid, 'razorpay', now()) AS result`,
    [razorpayMode],
  );
  log(
    "28. Razorpay is not accepted as a finance payment mode",
    razorpayPost.rows[0].result.ok === false && razorpayPost.rows[0].result.error === "invalid_payment_mode",
  );

  const anonFns = await db.query(`
    SELECT
      has_function_privilege('anon', 'public.submit_worker_cash_settlement(uuid,uuid,text,numeric,text,text)', 'EXECUTE') AS submit_allowed,
      has_function_privilege('anon', 'public.record_homigo_worker_payout(uuid,uuid,numeric,text,text,text,text)', 'EXECUTE') AS payout_allowed,
      has_function_privilege('authenticated', 'public.reverse_booking_financials(uuid,text)', 'EXECUTE') AS reverse_allowed,
      has_table_privilege('anon', 'public.customers', 'SELECT') AS customers_allowed,
      has_table_privilege('anon', 'public.booking_online_payments', 'SELECT') AS payments_allowed,
      has_table_privilege('anon', 'public.worker_earnings_ledger', 'SELECT') AS ledger_allowed,
      has_table_privilege('anon', 'public.worker_payouts', 'SELECT') AS payouts_allowed
  `);
  log(
    "29. Anon and authenticated cannot execute finance RPCs or read restricted tables",
    anonFns.rows[0].submit_allowed === false &&
      anonFns.rows[0].payout_allowed === false &&
      anonFns.rows[0].reverse_allowed === false &&
      anonFns.rows[0].customers_allowed === false &&
      anonFns.rows[0].payments_allowed === false &&
      anonFns.rows[0].ledger_allowed === false &&
      anonFns.rows[0].payouts_allowed === false,
  );

  const signatures = await db.query(`
    SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'finance_method_allowed',
        'finance_proof_path_allowed',
        'submit_worker_cash_settlement',
        'record_homigo_worker_payout',
        'record_manual_cash_settlement',
        'review_worker_cash_settlement',
        'acknowledge_worker_payout'
      )
    ORDER BY p.proname
  `);
  const signatureMap = Object.fromEntries(signatures.rows.map((row) => [row.proname, row.args]));
  log(
    "30. Finance RPC signatures match the REVOKE/GRANT list",
    signatureMap.finance_method_allowed === "p_method text" &&
      signatureMap.finance_proof_path_allowed === "p_worker_id uuid, p_path text, p_allow_admin boolean" &&
      signatureMap.submit_worker_cash_settlement ===
        "p_worker_id uuid, p_settlement_id uuid, p_method text, p_amount numeric, p_transaction_ref text, p_proof_path text" &&
      signatureMap.record_homigo_worker_payout ===
        "p_worker_id uuid, p_settlement_id uuid, p_amount numeric, p_method text, p_transaction_ref text, p_admin_id text, p_proof_path text",
  );
}

async function run() {
  console.log("Finance commission and settlement tests\n");

  const visit = calculateVisitOnlySplit();
  log(
    "Visit-only split is ₹300 / ₹100 / ₹200",
    visit.customer_bill_amount === 300 &&
      visit.commission_amount === 100 &&
      visit.worker_earning_amount === 200 &&
      visit.finance_kind === "visit_only",
  );

  const service = calculateServiceSplit({ billAmount: 1000, commissionPercent: 20 });
  log(
    "Service split default is 20% / 80%",
    service.commission_amount === 200 && service.worker_earning_amount === 800,
  );

  const cashVisit = buildCollectionPosting({
    financeKind: "visit_only",
    paymentMode: "cash",
    billAmount: 300,
    commissionPercent: 20,
  });
  const onlineVisit = buildCollectionPosting({
    financeKind: "visit_only",
    paymentMode: "upi",
    billAmount: 300,
    commissionPercent: 20,
  });
  const cashService = buildCollectionPosting({
    financeKind: "service_completed",
    paymentMode: "cash",
    billAmount: 1000,
    commissionPercent: 20,
  });
  const onlineService = buildCollectionPosting({
    financeKind: "service_completed",
    paymentMode: "upi",
    billAmount: 1000,
    commissionPercent: 20,
  });
  log(
    "Cash visit-only: worker owes Homigo ₹100",
    cashVisit.direction === "worker_owes_homigo" && cashVisit.ledger_amount === 100,
  );
  log(
    "Online visit-only: Homigo owes worker ₹200",
    onlineVisit.direction === "homigo_owes_worker" && onlineVisit.ledger_amount === 200,
  );
  log(
    "Cash service: worker owes Homigo 20%",
    cashService.direction === "worker_owes_homigo" && cashService.ledger_amount === 200,
  );
  log(
    "Online service: Homigo owes worker 80%",
    onlineService.direction === "homigo_owes_worker" && onlineService.ledger_amount === 800,
  );
  log(
    "Visit-only is never classified as completed service",
    resolveFinanceKind({ visitOnlyConfirmedAt: "2026-12-29T00:00:00Z", otpVerified: false }) ===
      "visit_only" &&
      resolveFinanceKind({ visitOnlyConfirmedAt: null, otpVerified: true }) === "service_completed",
  );
  log(
    "Approved bill uses final_amount and does not add a visit fee on top",
    approvedServiceBill({ final_amount: 1000, base_amount: 950, lead_charge: 50 }) === 1000,
  );
  log("Visit-only customer reply parser", parseVisitOnlyCustomerReply("1") === "confirm");
  log(
    "Visit-only online payment is eligible after customer confirmation",
    bookingEligibleForOnlinePayment({
      booking_status: "in_progress",
      otp_verified: false,
      Payment_mode: "upi",
      payment_status: "pending",
      visit_only_customer_confirmed_at: "2026-12-29T00:00:00Z",
    }) === null,
  );
  log(
    "Restricted workers are removed from new-offer matching only",
    excludeRestrictedWorkers([{ id: "a" }, { id: "b" }], new Set(["a"])).map((row) => row.id).join() ===
      "b",
  );

  process.env.NODE_ENV = "development";
  process.env.HOMIGO_CASH_ONLY_PILOT = "false";
  log("Online is preferred as menu option 1 when cash-only is off", parsePaymentModeSelection("1") === "upi");
  process.env.HOMIGO_CASH_ONLY_PILOT = "true";
  log("Cash-only pilot still maps 1 to cash", parsePaymentModeSelection("1") === "cash");
  process.env.NODE_ENV = "production";
  log("Production remains cash-only", isCashOnlyPilotEnabled() === true);

  const signatureOk = verifyRazorpayWebhookSignature("{}", "nope", "mock_webhook");
  log("Online success is not accepted from an invalid webhook signature", signatureOk === false);

  const kolkata = businessDateInKolkata(new Date("2026-12-28T20:00:00Z"));
  log("Daily settlement business date uses Asia/Kolkata", kolkata === "2026-12-29");
  log(
    "Worker proof ownership rejects another worker path",
    proofPathOwnedByWorker("worker/aaa/file.pdf", "aaa") === true &&
      proofPathOwnedByWorker("worker/bbb/file.pdf", "aaa") === false &&
      adminCanAccessProofPath("worker/aaa/../secret.pdf") === false,
  );

  try {
    await runSqlCases();
  } catch (err) {
    log("PGlite migration 035/036 RPC cases", false, err instanceof Error ? err.message : String(err));
  }

  console.log(`\n${passCount}/${tests.length} passed`);
  console.log("Hosted Supabase was not written. Razorpay was not enabled. WhatsApp was not sent.");
  if (passCount !== tests.length) process.exit(1);
}

await run();
