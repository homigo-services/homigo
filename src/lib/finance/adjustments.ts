import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingFinanceSchema } from "./schema";
import type { FinanceDirection } from "./types";

function rpcResult(data: unknown, fallback: string) {
  const payload = (data ?? {}) as { ok?: boolean; error?: string; already?: boolean; adjustment_id?: string };
  return payload.ok
    ? { ok: true as const, already: payload.already === true, adjustment_id: payload.adjustment_id }
    : { ok: false as const, error: payload.error ?? fallback };
}

export async function applyFinanceAdjustment(
  supabase: SupabaseClient,
  input: {
    workerId: string;
    bookingId?: string | null;
    settlementId?: string | null;
    direction: FinanceDirection;
    amount: number;
    reason: string;
    adminId: string;
    idempotencyKey: string;
    effect?: "increase" | "reverse";
  },
) {
  const rpc = await supabase.rpc("apply_finance_adjustment", {
    p_worker_id: input.workerId,
    p_booking_id: input.bookingId ?? null,
    p_settlement_id: input.settlementId ?? null,
    p_direction: input.direction,
    p_amount: input.amount,
    p_reason: input.reason,
    p_admin_id: input.adminId,
    p_idempotency_key: input.idempotencyKey,
    p_effect: input.effect ?? "increase",
  });
  if (rpc.error) {
    return {
      ok: false,
      error: isMissingFinanceSchema(rpc.error.message) ? "finance_schema_unavailable" : rpc.error.message,
    };
  }
  return rpcResult(rpc.data, "adjustment_failed");
}

export async function refundBookingCollection(
  supabase: SupabaseClient,
  input: {
    bookingId: string;
    amount: number;
    reason: string;
    adminId: string;
    idempotencyKey: string;
  },
) {
  const rpc = await supabase.rpc("refund_booking_collection", {
    p_booking_id: input.bookingId,
    p_refund_amount: input.amount,
    p_reason: input.reason,
    p_admin_id: input.adminId,
    p_idempotency_key: input.idempotencyKey,
  });
  if (rpc.error) {
    return {
      ok: false,
      error: isMissingFinanceSchema(rpc.error.message) ? "finance_schema_unavailable" : rpc.error.message,
    };
  }
  return rpcResult(rpc.data, "refund_failed");
}

export async function failWorkerPayout(
  supabase: SupabaseClient,
  input: { payoutId: string; reason: string; adminId: string },
) {
  const rpc = await supabase.rpc("fail_worker_payout", {
    p_payout_id: input.payoutId,
    p_reason: input.reason,
    p_admin_id: input.adminId,
  });
  if (rpc.error) {
    return {
      ok: false,
      error: isMissingFinanceSchema(rpc.error.message) ? "finance_schema_unavailable" : rpc.error.message,
    };
  }
  const payload = (rpc.data ?? {}) as { ok?: boolean; error?: string; already?: boolean };
  return payload.ok
    ? { ok: true, already: payload.already === true }
    : { ok: false, error: payload.error ?? "payout_fail_failed" };
}

export async function upsertWorkerPayoutProfile(
  supabase: SupabaseClient,
  input: {
    workerId: string;
    preferredMethod: string;
    upiId?: string | null;
    bankAccountName?: string | null;
    bankAccountLast4?: string | null;
    bankIfsc?: string | null;
  },
) {
  const rpc = await supabase.rpc("upsert_worker_payout_profile", {
    p_worker_id: input.workerId,
    p_preferred_method: input.preferredMethod,
    p_upi_id: input.upiId ?? null,
    p_bank_account_name: input.bankAccountName ?? null,
    p_bank_account_last4: input.bankAccountLast4 ?? null,
    p_bank_ifsc: input.bankIfsc ?? null,
  });
  if (rpc.error) {
    return {
      ok: false,
      error: isMissingFinanceSchema(rpc.error.message) ? "finance_schema_unavailable" : rpc.error.message,
    };
  }
  const payload = (rpc.data ?? {}) as { ok?: boolean; error?: string };
  return payload.ok ? { ok: true } : { ok: false, error: payload.error ?? "profile_save_failed" };
}
