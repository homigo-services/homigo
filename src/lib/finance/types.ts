export type FinanceKind = "visit_only" | "service_completed";
export type FinanceDirection = "worker_owes_homigo" | "homigo_owes_worker";
export type SettlementStatus =
  | "open"
  | "submitted"
  | "verified"
  | "rejected"
  | "overdue"
  | "waived";
export type SettlementMethod = "upi" | "bank_transfer";

export interface FinanceSettings {
  visit_charge_amount: number;
  visit_commission_amount: number;
  visit_worker_earning: number;
  default_commission_percent: number;
  grace_period_hours: number;
  settlement_timezone: string;
  activated_at?: string | null;
  approved_payout_methods?: string[];
}

export interface CommissionRule {
  id: string;
  service_id: string;
  commission_percent: number;
  effective_from: string;
  effective_to: string | null;
  is_active: boolean;
}

export interface FinanceSplit {
  finance_kind: FinanceKind;
  customer_bill_amount: number;
  commission_percent: number | null;
  commission_amount: number;
  worker_earning_amount: number;
  commission_rule_id: string | null;
}

export interface CollectionPosting {
  finance_kind: FinanceKind;
  payment_mode: "cash" | "upi";
  collected_by: "worker" | "homigo";
  direction: FinanceDirection;
  entry_type: "commission_due" | "earning_due";
  ledger_amount: number;
  split: FinanceSplit;
}

export const DEFAULT_FINANCE_SETTINGS: FinanceSettings = {
  visit_charge_amount: 300,
  visit_commission_amount: 100,
  visit_worker_earning: 200,
  default_commission_percent: 20,
  grace_period_hours: 24,
  settlement_timezone: "Asia/Kolkata",
};
