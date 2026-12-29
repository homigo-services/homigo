import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingFinanceSchema } from "./schema";

export interface FinancePostResult {
  ok: boolean;
  skipped?: boolean;
  already?: boolean;
  error?: string;
  finance?: Record<string, unknown>;
}

export async function postBookingFinancialCollection(
  supabase: SupabaseClient,
  input: { bookingId: string; paymentMode: string; collectedAt?: string },
): Promise<FinancePostResult> {
  const { data, error } = await supabase.rpc("post_booking_financial_collection", {
    p_booking_id: input.bookingId,
    p_payment_mode: input.paymentMode,
    p_collected_at: input.collectedAt ?? new Date().toISOString(),
  });

  if (error) {
    if (isMissingFinanceSchema(error.message)) {
      return { ok: true, skipped: true, error: "finance_schema_unavailable" };
    }
    return { ok: false, error: error.message };
  }

  const payload = (data ?? {}) as Record<string, unknown>;
  if (payload.ok === true) {
    return {
      ok: true,
      skipped: payload.skipped === true,
      already: payload.already === true,
      finance: payload,
    };
  }
  return { ok: false, error: String(payload.error ?? "finance_post_failed") };
}

export async function completeCashBookingAndPostFinance(
  supabase: SupabaseClient,
  input: { bookingId: string; workerId: string },
): Promise<FinancePostResult & { rpcMissing?: boolean }> {
  const { data, error } = await supabase.rpc("complete_cash_booking_and_post_finance", {
    p_booking_id: input.bookingId,
    p_worker_id: input.workerId,
  });

  if (error) {
    if (isMissingFinanceSchema(error.message)) {
      return { ok: false, rpcMissing: true, error: "finance_schema_unavailable" };
    }
    return { ok: false, error: error.message };
  }

  const payload = (data ?? {}) as Record<string, unknown>;
  if (payload.ok === true) {
    return {
      ok: true,
      already: payload.already === true,
      finance: (payload.finance as Record<string, unknown> | undefined) ?? payload,
    };
  }
  return { ok: false, error: String(payload.error ?? "cash_finance_failed") };
}

export async function reverseBookingFinancials(
  supabase: SupabaseClient,
  bookingId: string,
  reason = "cancelled",
): Promise<FinancePostResult> {
  const { data, error } = await supabase.rpc("reverse_booking_financials", {
    p_booking_id: bookingId,
    p_reason: reason,
  });
  if (error) {
    if (isMissingFinanceSchema(error.message)) {
      return { ok: true, skipped: true };
    }
    return { ok: false, error: error.message };
  }
  const payload = (data ?? {}) as Record<string, unknown>;
  return {
    ok: payload.ok === true,
    already: payload.already === true,
    error: payload.ok === true ? undefined : String(payload.error ?? "reverse_failed"),
  };
}

export async function applyOverdueFinancialRestrictions(
  supabase: SupabaseClient,
): Promise<FinancePostResult> {
  const { data, error } = await supabase.rpc("apply_overdue_financial_restrictions");
  if (error) {
    if (isMissingFinanceSchema(error.message)) {
      return { ok: true, skipped: true };
    }
    return { ok: false, error: error.message };
  }
  return { ok: true, finance: (data ?? {}) as Record<string, unknown> };
}

export async function bookingHasFinancialSnapshot(
  supabase: SupabaseClient,
  bookingId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("booking_financial_snapshots")
    .select("id")
    .eq("booking_id", bookingId)
    .maybeSingle();
  if (error) return false;
  return Boolean(data?.id);
}
