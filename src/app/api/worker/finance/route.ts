import { NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { isUiFixtureMode } from "@/lib/dev/ui-fixture";
import { requireWorkerApiSession } from "@/lib/workers/auth";
import { loadWorkerMoneyDashboard } from "@/lib/finance/wallet";
import {
  acknowledgeWorkerPayout,
  submitWorkerSettlement,
} from "@/lib/finance/settlements";
import { proofPathOwnedByWorker } from "@/lib/finance/proofs";
import { upsertWorkerPayoutProfile } from "@/lib/finance/adjustments";
import type { SettlementMethod } from "@/lib/finance/types";

const FIXTURE_MONEY = {
  ok: true,
  schema_unavailable: false,
  empty: true,
  restricted: false,
  cash_wallet: {
    cash_service_collections: 0,
    cash_visit_only_collections: 0,
    service_commission_payable: 0,
    visit_only_commission_payable: 0,
    total_commission_outstanding: 0,
    paid_to_homigo: 0,
    pending_verification: 0,
    overdue_commission: 0,
    available_outstanding: 0,
  },
  online_wallet: {
    online_service_collections: 0,
    online_visit_only_collections: 0,
    service_earnings: 0,
    visit_only_earnings: 0,
    total_earnings_payable: 0,
    payout_transferred: 0,
    pending_payout: 0,
    available_receivable: 0,
  },
  earnings: {
    gross_service_earnings: 0,
    visit_only_earnings: 0,
    homigo_commission: 0,
    worker_net_earnings: 0,
    cash_earnings: 0,
    online_earnings: 0,
    amount_settled: 0,
    amount_outstanding_cash: 0,
    amount_outstanding_online: 0,
  },
  settlements: [],
  submissions: [],
  payouts: [],
  transactions: [],
  recent_transactions: [],
  commission_due: 0,
  earnings_due: 0,
  ledger: [],
};

export async function GET(request: Request) {
  if (isUiFixtureMode()) {
    return NextResponse.json(FIXTURE_MONEY);
  }
  const supabase = createSupabaseServiceClient();
  const auth = await requireWorkerApiSession(supabase, request);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const dashboard = await loadWorkerMoneyDashboard(supabase, auth.workerId, {
    mode: url.searchParams.get("mode"),
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    service: url.searchParams.get("service"),
    status: url.searchParams.get("status"),
  });
  if ("error" in dashboard && dashboard.schema_unavailable) {
    return NextResponse.json({ ...FIXTURE_MONEY, schema_unavailable: true });
  }
  const cashDue =
    "cash_wallet" in dashboard && dashboard.cash_wallet
      ? dashboard.cash_wallet.total_commission_outstanding
      : 0;
  const onlineDue =
    "online_wallet" in dashboard && dashboard.online_wallet
      ? dashboard.online_wallet.total_earnings_payable
      : 0;
  return NextResponse.json({
    ok: true,
    ...dashboard,
    commission_due: cashDue,
    earnings_due: onlineDue,
    ledger: "transactions" in dashboard ? dashboard.transactions : [],
  });
}

export async function POST(request: Request) {
  const supabase = createSupabaseServiceClient();
  const auth = await requireWorkerApiSession(supabase, request);
  if (!auth.ok) return auth.response;

  let body: {
    action?: string;
    settlement_id?: string;
    payout_id?: string;
    method?: SettlementMethod;
    amount?: number;
    transaction_ref?: string;
    proof_path?: string;
    preferred_method?: string;
    upi_id?: string;
    bank_account_name?: string;
    bank_account_last4?: string;
    bank_ifsc?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  if (body.action === "save_payout_profile") {
    const result = await upsertWorkerPayoutProfile(supabase, {
      workerId: auth.workerId,
      preferredMethod: String(body.preferred_method ?? "upi"),
      upiId: body.upi_id ?? null,
      bankAccountName: body.bank_account_name ?? null,
      bankAccountLast4: body.bank_account_last4 ?? null,
      bankIfsc: body.bank_ifsc ?? null,
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  if (body.action === "acknowledge_payout") {
    const result = await acknowledgeWorkerPayout(supabase, {
      workerId: auth.workerId,
      payoutId: String(body.payout_id ?? ""),
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  if (body.proof_path && !proofPathOwnedByWorker(body.proof_path, auth.workerId)) {
    return NextResponse.json({ ok: false, error: "proof_path_forbidden" }, { status: 403 });
  }

  const result = await submitWorkerSettlement(supabase, {
    workerId: auth.workerId,
    settlementId: String(body.settlement_id ?? ""),
    method: (body.method ?? "upi") as SettlementMethod,
    amount: Number(body.amount ?? 0),
    transactionRef: String(body.transaction_ref ?? ""),
    proofPath: body.proof_path ?? null,
  });

  if (!result.ok) {
    return NextResponse.json(result, { status: 400 });
  }
  return NextResponse.json(result);
}
