import type { SupabaseClient } from "@supabase/supabase-js";
import { applyOverdueFinancialRestrictions } from "./posting";
import { proofPathOwnedByWorker } from "./proofs";
import { isMissingFinanceSchema } from "./schema";
import { loadFinanceSettings } from "./settings";
import type { SettlementMethod } from "./types";

async function methodAllowed(supabase: SupabaseClient, method: string): Promise<boolean> {
  const settings = await loadFinanceSettings(supabase);
  const approved = settings.approved_payout_methods ?? ["upi", "bank_transfer"];
  return approved.map((item) => item.toLowerCase()).includes(method.toLowerCase());
}

function rpcMissing(message: string | undefined): boolean {
  return isMissingFinanceSchema(message);
}

export async function listWorkerSettlements(
  supabase: SupabaseClient,
  workerId: string,
) {
  const { data, error } = await supabase
    .from("worker_daily_settlements")
    .select("*")
    .eq("worker_id", workerId)
    .order("business_date", { ascending: false })
    .limit(60);
  if (error) {
    return { data: [], error: isMissingFinanceSchema(error.message) ? "finance_schema_unavailable" : error.message };
  }
  return { data: data ?? [], error: null };
}

export async function listAdminSettlements(supabase: SupabaseClient) {
  const { data, error } = await supabase
    .from("worker_daily_settlements")
    .select("*")
    .order("business_date", { ascending: false })
    .limit(200);
  if (error) {
    return { data: [], error: isMissingFinanceSchema(error.message) ? "finance_schema_unavailable" : error.message };
  }
  return { data: data ?? [], error: null };
}

export async function submitWorkerSettlement(
  supabase: SupabaseClient,
  input: {
    workerId: string;
    settlementId: string;
    method: SettlementMethod;
    amount: number;
    transactionRef: string;
    proofPath?: string | null;
  },
) {
  const rpc = await supabase.rpc("submit_worker_cash_settlement", {
    p_worker_id: input.workerId,
    p_settlement_id: input.settlementId,
    p_method: input.method,
    p_amount: input.amount,
    p_transaction_ref: input.transactionRef,
    p_proof_path: input.proofPath ?? null,
  });
  if (!rpc.error) {
    const payload = (rpc.data ?? {}) as { ok?: boolean; error?: string };
    return payload.ok ? { ok: true } : { ok: false, error: payload.error ?? "submit_failed" };
  }
  if (!rpcMissing(rpc.error.message)) {
    return { ok: false, error: rpc.error.message };
  }

  const ref = input.transactionRef.trim();
  if (!ref) return { ok: false, error: "transaction_ref_required" };
  if (input.method !== "upi" && input.method !== "bank_transfer") {
    return { ok: false, error: "invalid_method" };
  }
  if (!(await methodAllowed(supabase, input.method))) {
    return { ok: false, error: "payout_method_disabled" };
  }
  if (input.proofPath && !proofPathOwnedByWorker(input.proofPath, input.workerId)) {
    return { ok: false, error: "proof_path_forbidden" };
  }

  const { data: settlement } = await supabase
    .from("worker_daily_settlements")
    .select("*")
    .eq("id", input.settlementId)
    .eq("worker_id", input.workerId)
    .maybeSingle();
  if (!settlement) return { ok: false, error: "settlement_not_found" };
  if (settlement.direction !== "worker_owes_homigo") {
    return { ok: false, error: "homigo_payout_not_worker_submit" };
  }
  if (!["open", "rejected", "overdue"].includes(String(settlement.status))) {
    return { ok: false, error: "settlement_not_open" };
  }
  if (Number(input.amount) <= 0 || Number(input.amount) > Number(settlement.amount_due)) {
    return { ok: false, error: "amount_mismatch" };
  }

  const { error: insertError } = await supabase.from("worker_settlement_submissions").insert({
    settlement_id: settlement.id,
    worker_id: input.workerId,
    method: input.method,
    amount: input.amount,
    transaction_ref: ref,
    proof_path: input.proofPath ?? null,
    status: "submitted",
  });
  if (insertError) {
    if (insertError.code === "23505") return { ok: false, error: "duplicate_submission" };
    return { ok: false, error: insertError.message };
  }

  await supabase
    .from("worker_daily_settlements")
    .update({
      status: "submitted",
      amount_submitted: input.amount,
      submitted_at: new Date().toISOString(),
    })
    .eq("id", settlement.id);

  await supabase.from("finance_audit_logs").insert({
    actor_type: "worker",
    actor_id: input.workerId,
    action: "settlement_submitted",
    entity_type: "settlement",
    entity_id: settlement.id,
    after_json: { method: input.method, amount: input.amount },
  });

  return { ok: true };
}

export async function reviewWorkerSettlement(
  supabase: SupabaseClient,
  input: {
    settlementId: string;
    approve: boolean;
    adminId: string;
    note?: string | null;
  },
) {
  if (!input.approve && !String(input.note ?? "").trim()) {
    return { ok: false, error: "rejection_reason_required" };
  }

  const rpc = await supabase.rpc("review_worker_cash_settlement", {
    p_settlement_id: input.settlementId,
    p_approve: input.approve,
    p_admin_id: input.adminId,
    p_note: input.note ?? null,
  });
  if (!rpc.error) {
    const payload = (rpc.data ?? {}) as { ok?: boolean; error?: string; status?: string };
    return payload.ok
      ? { ok: true, status: payload.status }
      : { ok: false, error: payload.error ?? "review_failed" };
  }
  if (!rpcMissing(rpc.error.message)) {
    return { ok: false, error: rpc.error.message };
  }

  const { data: settlement } = await supabase
    .from("worker_daily_settlements")
    .select("*")
    .eq("id", input.settlementId)
    .maybeSingle();
  if (!settlement) return { ok: false, error: "settlement_not_found" };
  if (String(settlement.status) !== "submitted") {
    return { ok: false, error: "settlement_not_submitted" };
  }

  const now = new Date().toISOString();
  const nextStatus = input.approve ? "verified" : "rejected";
  await supabase
    .from("worker_settlement_submissions")
    .update({
      status: input.approve ? "verified" : "rejected",
      reviewed_at: now,
      review_note: input.note ?? null,
    })
    .eq("settlement_id", settlement.id)
    .eq("status", "submitted");

  await supabase
    .from("worker_daily_settlements")
    .update({
      status: nextStatus,
      verified_at: input.approve ? now : null,
      verified_by: input.approve ? input.adminId : null,
    })
    .eq("id", settlement.id);

  if (input.approve) {
    await supabase.from("worker_commission_ledger").insert({
      worker_id: settlement.worker_id,
      settlement_id: settlement.id,
      entry_type: "settled",
      direction: settlement.direction,
      amount: settlement.amount_submitted ?? settlement.amount_due,
      business_date: settlement.business_date,
      idempotency_key: `settle:${settlement.id}`,
    });
  }

  await supabase.from("finance_audit_logs").insert({
    actor_type: "admin",
    actor_id: input.adminId,
    action: input.approve ? "settlement_verified" : "settlement_rejected",
    entity_type: "settlement",
    entity_id: settlement.id,
    after_json: { note: input.note ?? null },
  });

  await applyOverdueFinancialRestrictions(supabase);
  return { ok: true, status: nextStatus };
}

export async function recordHomigoPayout(
  supabase: SupabaseClient,
  input: {
    workerId: string;
    settlementId: string;
    amount: number;
    method: SettlementMethod;
    transactionRef: string;
    adminId: string;
    proofPath?: string | null;
  },
) {
  const rpc = await supabase.rpc("record_homigo_worker_payout", {
    p_worker_id: input.workerId,
    p_settlement_id: input.settlementId,
    p_amount: input.amount,
    p_method: input.method,
    p_transaction_ref: input.transactionRef,
    p_admin_id: input.adminId,
    p_proof_path: input.proofPath ?? null,
  });
  if (rpc.error) return { ok: false, error: rpc.error.message };
  const payload = (rpc.data ?? {}) as { ok?: boolean; error?: string; payout_id?: string; already?: boolean };
  return payload.ok
    ? { ok: true, payout_id: payload.payout_id, already: payload.already === true }
    : { ok: false, error: payload.error ?? "payout_failed" };
}

export async function acknowledgeWorkerPayout(
  supabase: SupabaseClient,
  input: { workerId: string; payoutId: string },
) {
  const rpc = await supabase.rpc("acknowledge_worker_payout", {
    p_worker_id: input.workerId,
    p_payout_id: input.payoutId,
  });
  if (rpc.error) return { ok: false, error: rpc.error.message };
  const payload = (rpc.data ?? {}) as { ok?: boolean; error?: string };
  return payload.ok ? { ok: true } : { ok: false, error: payload.error ?? "ack_failed" };
}

export async function recordManualCashSettlement(
  supabase: SupabaseClient,
  input: {
    settlementId: string;
    amount: number;
    method: SettlementMethod;
    transactionRef: string;
    adminId: string;
    note: string;
    proofPath?: string | null;
  },
) {
  const rpc = await supabase.rpc("record_manual_cash_settlement", {
    p_settlement_id: input.settlementId,
    p_amount: input.amount,
    p_method: input.method,
    p_transaction_ref: input.transactionRef,
    p_admin_id: input.adminId,
    p_note: input.note,
    p_proof_path: input.proofPath ?? null,
  });
  if (rpc.error) return { ok: false, error: rpc.error.message };
  const payload = (rpc.data ?? {}) as { ok?: boolean; error?: string };
  return payload.ok ? { ok: true } : { ok: false, error: payload.error ?? "manual_settlement_failed" };
}

export async function loadWorkerFinanceSummary(
  supabase: SupabaseClient,
  workerId: string,
) {
  const { loadWorkerMoneyDashboard } = await import("./wallet");
  const dashboard = await loadWorkerMoneyDashboard(supabase, workerId);
  if ("error" in dashboard && dashboard.schema_unavailable) {
    return {
      schema_unavailable: true,
      commission_due: 0,
      earnings_due: 0,
      restricted: false,
      settlements: [],
      ledger: [],
    };
  }
  if ("error" in dashboard && dashboard.error && !dashboard.cash_wallet) {
    const settlements = await listWorkerSettlements(supabase, workerId);
    return {
      schema_unavailable: settlements.error === "finance_schema_unavailable",
      commission_due: 0,
      earnings_due: 0,
      restricted: false,
      settlements: settlements.data,
      ledger: [],
    };
  }
  const money = dashboard as Awaited<ReturnType<typeof loadWorkerMoneyDashboard>> & {
    cash_wallet: { total_commission_outstanding: number };
    online_wallet: { total_earnings_payable: number };
    restricted: boolean;
    settlements: unknown[];
    transactions: unknown[];
  };
  return {
    schema_unavailable: false,
    commission_due: money.cash_wallet.total_commission_outstanding,
    earnings_due: money.online_wallet.total_earnings_payable,
    restricted: money.restricted,
    settlements: money.settlements,
    ledger: money.transactions,
  };
}
