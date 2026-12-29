import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingFinanceSchema } from "./schema";
import {
  DEFAULT_FINANCE_SETTINGS,
  type CommissionRule,
  type FinanceSettings,
} from "./types";

export async function loadFinanceSettings(
  supabase: SupabaseClient,
): Promise<FinanceSettings> {
  const { data, error } = await supabase
    .from("finance_settings")
    .select(
      "visit_charge_amount, visit_commission_amount, visit_worker_earning, default_commission_percent, grace_period_hours, settlement_timezone, activated_at, approved_payout_methods",
    )
    .eq("id", 1)
    .maybeSingle();

  if (error || !data) {
    if (error && /activated_at|approved_payout_methods/i.test(error.message)) {
      const fallback = await supabase
        .from("finance_settings")
        .select(
          "visit_charge_amount, visit_commission_amount, visit_worker_earning, default_commission_percent, grace_period_hours, settlement_timezone, updated_at",
        )
        .eq("id", 1)
        .maybeSingle();
      if (fallback.data) {
        return {
          visit_charge_amount: Number(fallback.data.visit_charge_amount),
          visit_commission_amount: Number(fallback.data.visit_commission_amount),
          visit_worker_earning: Number(fallback.data.visit_worker_earning),
          default_commission_percent: Number(fallback.data.default_commission_percent),
          grace_period_hours: Number(fallback.data.grace_period_hours),
          settlement_timezone: String(fallback.data.settlement_timezone || "Asia/Kolkata"),
          activated_at: fallback.data.updated_at ? String(fallback.data.updated_at) : null,
          approved_payout_methods: ["upi", "bank_transfer"],
        };
      }
    }
    if (error && !isMissingFinanceSchema(error.message)) {
      console.error("[finance] settings load failed:", error.message);
    }
    return DEFAULT_FINANCE_SETTINGS;
  }

  return {
    visit_charge_amount: Number(data.visit_charge_amount),
    visit_commission_amount: Number(data.visit_commission_amount),
    visit_worker_earning: Number(data.visit_worker_earning),
    default_commission_percent: Number(data.default_commission_percent),
    grace_period_hours: Number(data.grace_period_hours),
    settlement_timezone: String(data.settlement_timezone || "Asia/Kolkata"),
    activated_at: data.activated_at ? String(data.activated_at) : null,
    approved_payout_methods: Array.isArray(data.approved_payout_methods)
      ? data.approved_payout_methods.map(String)
      : ["upi", "bank_transfer"],
  };
}

export async function loadActiveCommissionRule(
  supabase: SupabaseClient,
  serviceId: string | null | undefined,
  at: Date = new Date(),
): Promise<CommissionRule | null> {
  if (!serviceId) return null;
  const { data, error } = await supabase
    .from("service_commission_rules")
    .select("id, service_id, commission_percent, effective_from, effective_to, is_active")
    .eq("service_id", serviceId)
    .eq("is_active", true)
    .lte("effective_from", at.toISOString())
    .or(`effective_to.is.null,effective_to.gt.${at.toISOString()}`)
    .order("effective_from", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;
  return {
    id: String(data.id),
    service_id: String(data.service_id),
    commission_percent: Number(data.commission_percent),
    effective_from: String(data.effective_from),
    effective_to: data.effective_to ? String(data.effective_to) : null,
    is_active: Boolean(data.is_active),
  };
}

export async function resolveServiceIdForBooking(
  supabase: SupabaseClient,
  serviceRequestId: string | null | undefined,
): Promise<string | null> {
  if (!serviceRequestId) return null;
  const { data: sr } = await supabase
    .from("service-request")
    .select("service_type")
    .eq("id", serviceRequestId)
    .maybeSingle();
  const serviceType = String(sr?.service_type ?? "").trim();
  if (!serviceType) return null;

  const byName = await supabase
    .from("services")
    .select("id")
    .eq("service_name", serviceType)
    .maybeSingle();
  if (byName.data?.id) return String(byName.data.id);

  const byAlt = await supabase
    .from("services")
    .select("id")
    .eq("name", serviceType)
    .maybeSingle();
  return byAlt.data?.id ? String(byAlt.data.id) : null;
}
