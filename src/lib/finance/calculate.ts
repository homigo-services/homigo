import {
  DEFAULT_FINANCE_SETTINGS,
  type CollectionPosting,
  type FinanceKind,
  type FinanceSettings,
  type FinanceSplit,
} from "./types";

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculateVisitOnlySplit(
  settings: FinanceSettings = DEFAULT_FINANCE_SETTINGS,
): FinanceSplit {
  return {
    finance_kind: "visit_only",
    customer_bill_amount: roundMoney(settings.visit_charge_amount),
    commission_percent: null,
    commission_amount: roundMoney(settings.visit_commission_amount),
    worker_earning_amount: roundMoney(settings.visit_worker_earning),
    commission_rule_id: null,
  };
}

export function calculateServiceSplit(input: {
  billAmount: number;
  commissionPercent: number;
  commissionRuleId?: string | null;
}): FinanceSplit {
  const bill = roundMoney(input.billAmount);
  const percent = roundMoney(input.commissionPercent);
  const commission = roundMoney((bill * percent) / 100);
  return {
    finance_kind: "service_completed",
    customer_bill_amount: bill,
    commission_percent: percent,
    commission_amount: commission,
    worker_earning_amount: roundMoney(bill - commission),
    commission_rule_id: input.commissionRuleId ?? null,
  };
}

export function resolveFinanceKind(input: {
  visitOnlyConfirmedAt?: string | null;
  otpVerified?: boolean | null;
}): FinanceKind | null {
  if (input.visitOnlyConfirmedAt) return "visit_only";
  if (input.otpVerified) return "service_completed";
  return null;
}

export function buildCollectionPosting(input: {
  financeKind: FinanceKind;
  paymentMode: "cash" | "upi";
  billAmount: number;
  commissionPercent: number;
  commissionRuleId?: string | null;
  settings?: FinanceSettings;
}): CollectionPosting {
  const split =
    input.financeKind === "visit_only"
      ? calculateVisitOnlySplit(input.settings)
      : calculateServiceSplit({
          billAmount: input.billAmount,
          commissionPercent: input.commissionPercent,
          commissionRuleId: input.commissionRuleId,
        });

  if (input.paymentMode === "cash") {
    return {
      finance_kind: input.financeKind,
      payment_mode: "cash",
      collected_by: "worker",
      direction: "worker_owes_homigo",
      entry_type: "commission_due",
      ledger_amount: split.commission_amount,
      split,
    };
  }

  return {
    finance_kind: input.financeKind,
    payment_mode: "upi",
    collected_by: "homigo",
    direction: "homigo_owes_worker",
    entry_type: "earning_due",
    ledger_amount: split.worker_earning_amount,
    split,
  };
}

export function businessDateInKolkata(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

export function approvedServiceBill(input: {
  final_amount?: number | null;
  base_amount?: number | null;
  lead_charge?: number | null;
}): number {
  const finalAmount = Number(input.final_amount ?? 0);
  if (Number.isFinite(finalAmount) && finalAmount > 0) return roundMoney(finalAmount);
  const base = Number(input.base_amount ?? 0);
  const lead = Number(input.lead_charge ?? 0);
  const sum = roundMoney(base + lead);
  return sum > 0 ? sum : 0;
}
