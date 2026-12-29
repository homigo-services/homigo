/**
 * Admin financial management tests for dashboard helpers and migration 037 RPCs.
 * Offline PGlite only. Does not connect to hosted Supabase, send WhatsApp,
 * enable Razorpay, or initiate payouts.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-finance-admin-management.mjs
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { parseFinanceFilters, inDateRange, kolkataDay } from "../src/lib/finance/filters.ts";
import { money, maskMobile, bookingRef } from "../src/lib/finance/money.ts";
import { transactionsToCsv } from "../src/lib/finance/reporting.ts";
import { buildCollectionPosting } from "../src/lib/finance/calculate.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const migration035 = readFileSync(resolve("supabase/migrations/035_visit_charge_commission_daily_settlement.sql"), "utf8");
const migration036 = readFileSync(resolve("supabase/migrations/036_worker_wallets_payouts_and_finance_security.sql"), "utf8");
const migration037 = readFileSync(resolve("supabase/migrations/037_finance_refunds_adjustments_and_payout_fail.sql"), "utf8");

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
  await db.exec(migration035);
  await db.exec(migration036);

  const dummyWorker = await db.query(`INSERT INTO public.workers DEFAULT VALUES RETURNING id`);
  await db.query(
    `INSERT INTO public.worker_daily_settlements (worker_id, business_date, direction, amount_due, grace_expires_at, status)
     VALUES ($1, '2026-01-01', 'worker_owes_homigo', 999, now() - interval '30 days', 'open')`,
    [dummyWorker.rows[0].id],
  );

  await db.exec(migration037);
  const dummyAfter = await db.query(
    `SELECT amount_due, amount_collected FROM public.worker_daily_settlements WHERE worker_id = $1`,
    [dummyWorker.rows[0].id],
  );
  log(
    "Migration 037 does not rewrite historical dummy settlements",
    Number(dummyAfter.rows[0]?.amount_due) === 999 && Number(dummyAfter.rows[0]?.amount_collected) === 0,
  );

  const cashId = await insertBooking(db, actors, { payment_mode: "cash", otp_verified: true, final_amount: 1000 });
  await db.query(`SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid)`, [cashId, actors.workerId]);
  const cashSnap = await db.query(
    `SELECT customer_bill_amount, commission_amount, worker_earning_amount, payment_mode
     FROM public.booking_financial_snapshots WHERE booking_id = $1`,
    [cashId],
  );
  const cashLedger = await db.query(
    `SELECT direction, amount, entry_type FROM public.worker_commission_ledger WHERE booking_id = $1`,
    [cashId],
  );
  log(
    "Cash collection records ₹1000, configured commission, and worker commission payable",
    Number(cashSnap.rows[0]?.customer_bill_amount) === 1000 &&
      Number(cashSnap.rows[0]?.commission_amount) === 200 &&
      Number(cashSnap.rows[0]?.worker_earning_amount) === 800 &&
      cashLedger.rows[0]?.direction === "worker_owes_homigo" &&
      Number(cashLedger.rows[0]?.amount) === 200,
  );

  const onlineId = await insertBooking(db, actors, { payment_mode: "upi", otp_verified: true, final_amount: 1000 });
  await db.query(
    `INSERT INTO public.booking_online_payments (booking_id, amount, currency, payment_status, expires_at)
     VALUES ($1, 1000, 'INR', 'pending', now() + interval '30 minutes')`,
    [onlineId],
  );
  await db.query(
    `SELECT public.complete_booking_after_online_payment_v2($1::uuid, 'pay_admin', 'evt_admin', 100000, 'INR', $2::uuid)`,
    [onlineId, actors.customerId],
  );
  await db.query(`SELECT public.post_booking_financial_collection($1::uuid, 'upi', now())`, [onlineId]);
  const onlineLedger = await db.query(
    `SELECT direction, amount FROM public.worker_commission_ledger WHERE booking_id = $1 AND entry_type = 'earning_due'`,
    [onlineId],
  );
  log(
    "Online collection records worker payable earnings separately from cash",
    onlineLedger.rows[0]?.direction === "homigo_owes_worker" && Number(onlineLedger.rows[0]?.amount) === 800,
  );

  const wallets = await db.query(
    `SELECT direction, amount_due, amount_collected
     FROM public.worker_daily_settlements
     WHERE worker_id = $1 AND amount_collected > 0
     ORDER BY direction`,
    [actors.workerId],
  );
  const cashWallet = wallets.rows.find((row) => row.direction === "worker_owes_homigo");
  const onlineWallet = wallets.rows.find((row) => row.direction === "homigo_owes_worker");
  log(
    "Cash and online wallets stay independent and are never netted",
    Number(cashWallet?.amount_due) === 200 && Number(onlineWallet?.amount_due) === 800,
  );

  const cashDup = await db.query(
    `SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid) AS result`,
    [cashId, actors.workerId],
  );
  const cashLedgerCount = await db.query(
    `SELECT count(*)::int AS n FROM public.worker_commission_ledger WHERE booking_id = $1 AND entry_type = 'commission_due'`,
    [cashId],
  );
  log("Duplicate cash posting is prevented", cashDup.rows[0].result.already === true && cashLedgerCount.rows[0].n === 1);

  const cashSettlement = await db.query(
    `SELECT id, amount_due FROM public.worker_daily_settlements
     WHERE worker_id = $1 AND direction = 'worker_owes_homigo' AND amount_collected > 0`,
    [actors.workerId],
  );
  const submit1 = await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'upi', 200, 'cash-settle-1', NULL) AS result`,
    [actors.workerId, cashSettlement.rows[0].id],
  );
  const submitDup = await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'upi', 200, 'cash-settle-2', NULL) AS result`,
    [actors.workerId, cashSettlement.rows[0].id],
  );
  log(
    "Duplicate settlement submission is prevented",
    submit1.rows[0].result.ok === true && submitDup.rows[0].result.ok === false,
  );

  const reject = await db.query(
    `SELECT public.review_worker_cash_settlement($1::uuid, false, 'admin-user', 'ref not credited') AS result`,
    [cashSettlement.rows[0].id],
  );
  const afterReject = await db.query(
    `SELECT status, amount_due FROM public.worker_daily_settlements WHERE id = $1`,
    [cashSettlement.rows[0].id],
  );
  log(
    "Settlement rejection keeps commission outstanding",
    reject.rows[0].result.ok === true && afterReject.rows[0].status === "rejected" && Number(afterReject.rows[0].amount_due) === 200,
  );

  await db.query(
    `SELECT public.submit_worker_cash_settlement($1::uuid, $2::uuid, 'upi', 200, 'cash-settle-3', NULL)`,
    [actors.workerId, cashSettlement.rows[0].id],
  );
  const approve = await db.query(
    `SELECT public.review_worker_cash_settlement($1::uuid, true, 'admin-user', 'bank credit confirmed') AS result`,
    [cashSettlement.rows[0].id],
  );
  const afterApprove = await db.query(
    `SELECT status, amount_due, amount_settled FROM public.worker_daily_settlements WHERE id = $1`,
    [cashSettlement.rows[0].id],
  );
  log(
    "Settlement approval clears cash outstanding through a ledger credit",
    approve.rows[0].result.ok === true &&
      afterApprove.rows[0].status === "verified" &&
      Number(afterApprove.rows[0].amount_due) === 0 &&
      Number(afterApprove.rows[0].amount_settled) === 200,
  );

  const onlineSettlement = await db.query(
    `SELECT id, amount_due FROM public.worker_daily_settlements
     WHERE worker_id = $1 AND direction = 'homigo_owes_worker' AND amount_collected > 0`,
    [actors.workerId],
  );
  const payout = await db.query(
    `SELECT public.record_homigo_worker_payout($1::uuid, $2::uuid, $3, 'upi', 'payout-admin-1', 'admin-user', NULL) AS result`,
    [actors.workerId, onlineSettlement.rows[0].id, onlineSettlement.rows[0].amount_due],
  );
  const payoutDup = await db.query(
    `SELECT public.record_homigo_worker_payout($1::uuid, $2::uuid, $3, 'upi', 'payout-admin-1', 'admin-user', NULL) AS result`,
    [actors.workerId, onlineSettlement.rows[0].id, onlineSettlement.rows[0].amount_due],
  );
  log(
    "Payout creation is recorded once and duplicate payout is prevented",
    payout.rows[0].result.ok === true && payoutDup.rows[0].result.already === true,
  );

  const payoutId = payout.rows[0].result.payout_id;
  const fail = await db.query(
    `SELECT public.fail_worker_payout($1::uuid, 'bank returned', 'admin-user') AS result`,
    [payoutId],
  );
  const afterFail = await db.query(
    `SELECT status, amount_due, amount_settled FROM public.worker_daily_settlements WHERE id = $1`,
    [onlineSettlement.rows[0].id],
  );
  const failLedger = await db.query(
    `SELECT count(*)::int AS n FROM public.worker_commission_ledger WHERE idempotency_key = $1`,
    [`payout-fail:${payoutId}`],
  );
  log(
    "Failed payout restores online payable with a new reversal row",
    fail.rows[0].result.ok === true &&
      Number(afterFail.rows[0].amount_due) === 800 &&
      Number(afterFail.rows[0].amount_settled) === 0 &&
      failLedger.rows[0].n === 1,
  );

  const refundBooking = await insertBooking(db, actors, { payment_mode: "cash", otp_verified: true, final_amount: 1000 });
  await db.query(`SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid)`, [refundBooking, actors.workerId]);
  const originalLedger = await db.query(
    `SELECT id, amount FROM public.worker_commission_ledger WHERE booking_id = $1 AND entry_type = 'commission_due'`,
    [refundBooking],
  );
  const partial = await db.query(
    `SELECT public.refund_booking_collection($1::uuid, 500, 'partial customer refund', 'admin-user', 'refund-partial-1') AS result`,
    [refundBooking],
  );
  const afterPartial = await db.query(
    `SELECT amount FROM public.worker_commission_ledger WHERE id = $1`,
    [originalLedger.rows[0].id],
  );
  const reversalRows = await db.query(
    `SELECT amount FROM public.worker_commission_ledger WHERE booking_id = $1 AND entry_type = 'reversal'`,
    [refundBooking],
  );
  log(
    "Partial refund writes a reversal and leaves the original ledger row unchanged",
    partial.rows[0].result.ok === true &&
      Number(afterPartial.rows[0].amount) === Number(originalLedger.rows[0].amount) &&
      Number(reversalRows.rows[0]?.amount) === 100,
  );

  const partialDup = await db.query(
    `SELECT public.refund_booking_collection($1::uuid, 500, 'partial customer refund', 'admin-user', 'refund-partial-1') AS result`,
    [refundBooking],
  );
  log("Duplicate refund idempotency key does not post twice", partialDup.rows[0].result.already === true);

  const fullRefundBooking = await insertBooking(db, actors, { payment_mode: "cash", otp_verified: true, final_amount: 1000 });
  await db.query(`SELECT public.complete_cash_booking_and_post_finance($1::uuid, $2::uuid)`, [fullRefundBooking, actors.workerId]);
  const full = await db.query(
    `SELECT public.refund_booking_collection($1::uuid, 1000, 'full cancellation refund', 'admin-user', 'refund-full-1') AS result`,
    [fullRefundBooking],
  );
  const fullReversal = await db.query(
    `SELECT count(*)::int AS n FROM public.worker_commission_ledger WHERE booking_id = $1 AND entry_type = 'reversal'`,
    [fullRefundBooking],
  );
  log("Full refund reverses the booking collection", full.rows[0].result.ok === true && fullReversal.rows[0].n === 1);

  const liveCash = await db.query(
    `SELECT id, direction, amount_due FROM public.worker_daily_settlements
     WHERE worker_id = $1 AND direction = 'worker_owes_homigo' AND amount_collected > 0
     ORDER BY business_date DESC LIMIT 1`,
    [actors.workerId],
  );
  const beforeAdjust = Number(liveCash.rows[0].amount_due);
  const increase = await db.query(
    `SELECT public.apply_finance_adjustment($1::uuid, NULL, $2::uuid, 'worker_owes_homigo', 25, 'late fee correction', 'admin-user', 'adjust-inc-1', 'increase') AS result`,
    [actors.workerId, liveCash.rows[0].id],
  );
  const afterIncrease = await db.query(`SELECT amount_due FROM public.worker_daily_settlements WHERE id = $1`, [liveCash.rows[0].id]);
  const reverseAdj = await db.query(
    `SELECT public.apply_finance_adjustment($1::uuid, NULL, $2::uuid, 'worker_owes_homigo', 25, 'late fee reversed', 'admin-user', 'adjust-rev-1', 'reverse') AS result`,
    [actors.workerId, liveCash.rows[0].id],
  );
  const afterReverse = await db.query(`SELECT amount_due FROM public.worker_daily_settlements WHERE id = $1`, [liveCash.rows[0].id]);
  const originalStill = await db.query(
    `SELECT amount FROM public.worker_commission_ledger WHERE id = $1`,
    [originalLedger.rows[0].id],
  );
  log(
    "Adjustments increase or reverse outstanding without editing posted ledger rows",
    increase.rows[0].result.ok === true &&
      Number(afterIncrease.rows[0].amount_due) === beforeAdjust + 25 &&
      reverseAdj.rows[0].result.ok === true &&
      Number(afterReverse.rows[0].amount_due) === beforeAdjust &&
      Number(originalStill.rows[0].amount) === 200,
  );

  const missingReason = await db.query(
    `SELECT public.apply_finance_adjustment($1::uuid, NULL, $2::uuid, 'worker_owes_homigo', 10, '', 'admin-user', 'adjust-bad', 'increase') AS result`,
    [actors.workerId, liveCash.rows[0].id],
  );
  log("Adjustment without a reason is rejected", missingReason.rows[0].result.error === "reason_required");

  const profile = await db.query(
    `SELECT public.upsert_worker_payout_profile($1::uuid, 'upi', 'worker@upi', 'Worker', '1234', 'HDFC0001') AS result`,
    [actors.workerId],
  );
  const savedProfile = await db.query(`SELECT bank_account_last4, upi_id FROM public.worker_payout_profiles WHERE worker_id = $1`, [
    actors.workerId,
  ]);
  log(
    "Worker payout profile stores UPI and last-four bank digits only",
    profile.rows[0].result.ok === true && savedProfile.rows[0].bank_account_last4 === "1234",
  );

  const snapshots = await db.query(
    `SELECT coalesce(sum(customer_bill_amount),0) AS collections, coalesce(sum(commission_amount),0) AS commission
     FROM public.booking_financial_snapshots WHERE worker_id = $1`,
    [actors.workerId],
  );
  const cashCollections = await db.query(
    `SELECT coalesce(sum(customer_bill_amount),0) AS collections
     FROM public.booking_financial_snapshots WHERE worker_id = $1 AND payment_mode = 'cash'`,
    [actors.workerId],
  );
  log(
    "Daily collection totals reconcile to booking financial snapshots",
    Number(snapshots.rows[0].collections) === Number(cashCollections.rows[0].collections) + 1000,
  );

  const audit = await db.query(
    `SELECT count(*)::int AS n FROM public.finance_audit_logs WHERE actor_id = 'admin-user'`,
  );
  log("Financial audit trail records admin refund, adjustment, and payout actions", audit.rows[0].n >= 4);

  const anon = await db.query(`
    SELECT
      has_function_privilege('anon', 'public.apply_finance_adjustment(uuid,uuid,uuid,text,numeric,text,text,text,text)', 'EXECUTE') AS adjust_allowed,
      has_function_privilege('authenticated', 'public.refund_booking_collection(uuid,numeric,text,text,text)', 'EXECUTE') AS refund_allowed,
      has_function_privilege('anon', 'public.fail_worker_payout(uuid,text,text)', 'EXECUTE') AS fail_allowed,
      has_table_privilege('anon', 'public.finance_adjustments', 'SELECT') AS adjustments_allowed
  `);
  log(
    "Anon and authenticated cannot execute 037 finance RPCs or read adjustments",
    anon.rows[0].adjust_allowed === false &&
      anon.rows[0].refund_allowed === false &&
      anon.rows[0].fail_allowed === false &&
      anon.rows[0].adjustments_allowed === false,
  );
}

async function run() {
  log("Money helper rounds to paise", money("10.126") === 10.13);
  log("Customer mobile masking keeps last four digits", maskMobile("919876543210") === "****3210");
  log("Booking reference is a short uppercase id", bookingRef("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee") === "AAAAAAAA");

  const cash = buildCollectionPosting({
    financeKind: "service_completed",
    paymentMode: "cash",
    billAmount: 1000,
    commissionPercent: 20,
  });
  const online = buildCollectionPosting({
    financeKind: "service_completed",
    paymentMode: "upi",
    billAmount: 1000,
    commissionPercent: 20,
  });
  log(
    "Commission calculation uses the configured service rule and keeps wallets separate",
    cash.direction === "worker_owes_homigo" &&
      cash.ledger_amount === 200 &&
      online.direction === "homigo_owes_worker" &&
      online.ledger_amount === 800,
  );

  const today = parseFinanceFilters(new URL("http://local/api/admin/finance?range=today"));
  log("Today filter uses a single Kolkata business date", today.from === today.to && Boolean(today.from));
  log("Date range helper includes the Kolkata calendar day", inDateRange("2026-12-29T10:00:00+05:30", "2026-12-29", "2026-12-29"));
  log("Kolkata day helper accepts date-only values", kolkataDay("2026-12-29") === "2026-12-29");

  const csv = transactionsToCsv([
    {
      id: "tx-1",
      booking_id: "b1",
      booking_ref: "B1",
      customer_id: "c1",
      customer_name: "Asha",
      customer_mobile_masked: "****3210",
      worker_id: "w1",
      worker_name: "Ravi",
      worker_code: "W1",
      service_id: "s1",
      service_name: "Electrician",
      payment_mode: "cash",
      gross_amount: 1000,
      commission_amount: 200,
      worker_earning: 800,
      occurred_at: "2026-12-29T10:00:00Z",
      payment_status: "completed",
      booking_status: "completed",
      settlement_status: "open",
      payout_status: null,
      payment_reference: null,
      related_adjustment: null,
      entry_type: "commission_due",
      direction: "worker_owes_homigo",
      ledger_amount: 200,
    },
  ]);
  log("CSV export includes transaction, booking, commission, and masked customer mobile", csv.includes("tx-1") && csv.includes("****3210") && csv.includes("200"));

  const adminFinance = readFileSync(resolve("src/app/api/admin/finance/route.ts"), "utf8");
  const workerFinance = readFileSync(resolve("src/app/api/worker/finance/route.ts"), "utf8");
  const txRoute = readFileSync(resolve("src/app/api/admin/finance/transactions/route.ts"), "utf8");
  log("Admin finance actions require an authenticated admin actor", adminFinance.includes("requireAdminApiAccess") && adminFinance.includes("resolveAdminActorId"));
  log("Worker finance APIs use the session worker id only", workerFinance.includes("auth.workerId") && !workerFinance.includes("body.worker_id"));
  log("Transaction export stays behind admin access", txRoute.includes("requireAdminApiAccess"));
  log(
    "Migration 037 is marked manual and does not enable Razorpay",
    migration037.includes("MANUAL EXECUTION ONLY") &&
      migration037.includes("Does not enable Razorpay") &&
      !/RAZORPAY_|razorpay_mock/i.test(migration037),
  );
  log("Migration 037 does not grant finance RPCs to anon or authenticated", !/GRANT EXECUTE ON FUNCTION public\.(apply_finance_adjustment|refund_booking_collection|fail_worker_payout).*TO (anon|authenticated)/.test(migration037));

  try {
    await runSqlCases();
  } catch (err) {
    log("PGlite migration 037 RPC cases", false, err instanceof Error ? err.message : String(err));
  }

  console.log(`\n${passCount}/${tests.length} passed`);
  console.log("Hosted Supabase was not written. Migration 036 and 037 were not applied remotely. Razorpay was not enabled.");
  if (passCount !== tests.length) process.exit(1);
}

await run();
