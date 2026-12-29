import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingFinanceSchema } from "./schema";
import { loadFinanceSettings } from "./settings";

export interface WalletTransaction {
  id: string;
  booking_id: string | null;
  booking_ref: string | null;
  service_name: string | null;
  customer_ref: string | null;
  finance_kind: string | null;
  payment_mode: string | null;
  gross_bill: number | null;
  commission_amount: number | null;
  worker_earning: number | null;
  direction: string;
  entry_type: string;
  amount: number;
  occurred_at: string;
  settlement_status: string | null;
  payment_reference: string | null;
  proof_status: string | null;
}

function bookingRef(id: string | null | undefined): string | null {
  if (!id) return null;
  return id.replace(/-/g, "").slice(0, 8).toUpperCase();
}

function money(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function isLiveSettlement(row: { amount_collected?: unknown; amount_settled?: unknown }): boolean {
  return money(row.amount_collected) > 0 || money(row.amount_settled) > 0;
}

export async function loadWorkerMoneyDashboard(
  supabase: SupabaseClient,
  workerId: string,
  filters?: {
    mode?: string | null;
    from?: string | null;
    to?: string | null;
    service?: string | null;
    status?: string | null;
  },
) {
  const settings = await loadFinanceSettings(supabase);
  const snapshotsRes = await supabase
    .from("booking_financial_snapshots")
    .select("*")
    .eq("worker_id", workerId)
    .order("collected_at", { ascending: false });
  if (snapshotsRes.error) {
    return {
      schema_unavailable: isMissingFinanceSchema(snapshotsRes.error.message),
      error: snapshotsRes.error.message,
    };
  }

  const [settlementsRes, ledgerRes, submissionsRes, payoutsRes, restrictionRes, profileRes] =
    await Promise.all([
      supabase
        .from("worker_daily_settlements")
        .select("*")
        .eq("worker_id", workerId)
        .order("business_date", { ascending: false }),
      supabase
        .from("worker_commission_ledger")
        .select("*")
        .eq("worker_id", workerId)
        .order("occurred_at", { ascending: false })
        .limit(300),
      supabase
        .from("worker_settlement_submissions")
        .select("*")
        .eq("worker_id", workerId)
        .order("submitted_at", { ascending: false }),
      supabase
        .from("worker_payouts")
        .select("*")
        .eq("worker_id", workerId)
        .order("recorded_at", { ascending: false }),
      supabase
        .from("worker_financial_restrictions")
        .select("active, applied_at, reason")
        .eq("worker_id", workerId)
        .eq("active", true)
        .maybeSingle(),
      supabase.from("worker_payout_profiles").select("*").eq("worker_id", workerId).maybeSingle(),
    ]);

  const snapshots = snapshotsRes.data ?? [];
  const settlements = (settlementsRes.data ?? []).filter(isLiveSettlement);
  const ledger = ledgerRes.data ?? [];
  const submissions = submissionsRes.data ?? [];
  const payouts = payoutsRes.error && isMissingFinanceSchema(payoutsRes.error.message)
    ? []
    : (payoutsRes.data ?? []);

  const cashSnaps = snapshots.filter((row) => String(row.payment_mode) === "cash");
  const onlineSnaps = snapshots.filter((row) => String(row.payment_mode) !== "cash");
  const cashSettlements = settlements.filter((row) => row.direction === "worker_owes_homigo");
  const onlineSettlements = settlements.filter((row) => row.direction === "homigo_owes_worker");

  const cashOutstanding = cashSettlements
    .filter((row) => ["open", "submitted", "rejected", "overdue"].includes(String(row.status)))
    .reduce((sum, row) => sum + money(row.amount_due), 0);
  const onlineOutstanding = onlineSettlements
    .filter((row) => ["open", "submitted", "rejected", "overdue"].includes(String(row.status)))
    .reduce((sum, row) => sum + money(row.amount_due), 0);

  const cashWallet = {
    cash_service_collections: cashSnaps
      .filter((row) => row.finance_kind === "service_completed")
      .reduce((sum, row) => sum + money(row.customer_bill_amount), 0),
    cash_visit_only_collections: cashSnaps
      .filter((row) => row.finance_kind === "visit_only")
      .reduce((sum, row) => sum + money(row.customer_bill_amount), 0),
    service_commission_payable: cashSnaps
      .filter((row) => row.finance_kind === "service_completed")
      .reduce((sum, row) => sum + money(row.commission_amount), 0),
    visit_only_commission_payable: cashSnaps
      .filter((row) => row.finance_kind === "visit_only")
      .reduce((sum, row) => sum + money(row.commission_amount), 0),
    total_commission_outstanding: cashOutstanding,
    paid_to_homigo: cashSettlements.reduce((sum, row) => sum + money(row.amount_settled), 0),
    pending_verification: cashSettlements
      .filter((row) => row.status === "submitted")
      .reduce((sum, row) => sum + money(row.amount_submitted ?? row.amount_due), 0),
    overdue_commission: cashSettlements
      .filter((row) => row.status === "overdue")
      .reduce((sum, row) => sum + money(row.amount_due), 0),
    available_outstanding: cashSettlements
      .filter((row) => ["open", "rejected", "overdue"].includes(String(row.status)))
      .reduce((sum, row) => sum + money(row.amount_due), 0),
  };

  const onlineWallet = {
    online_service_collections: onlineSnaps
      .filter((row) => row.finance_kind === "service_completed")
      .reduce((sum, row) => sum + money(row.customer_bill_amount), 0),
    online_visit_only_collections: onlineSnaps
      .filter((row) => row.finance_kind === "visit_only")
      .reduce((sum, row) => sum + money(row.customer_bill_amount), 0),
    service_earnings: onlineSnaps
      .filter((row) => row.finance_kind === "service_completed")
      .reduce((sum, row) => sum + money(row.worker_earning_amount), 0),
    visit_only_earnings: onlineSnaps
      .filter((row) => row.finance_kind === "visit_only")
      .reduce((sum, row) => sum + money(row.worker_earning_amount), 0),
    total_earnings_payable: onlineOutstanding,
    payout_transferred: payouts
      .filter((row) => ["processed", "paid"].includes(String(row.status)))
      .reduce((sum, row) => sum + money(row.amount), 0),
    pending_payout: onlineOutstanding,
    available_receivable: onlineOutstanding,
  };

  const earnings = {
    gross_service_earnings: snapshots
      .filter((row) => row.finance_kind === "service_completed")
      .reduce((sum, row) => sum + money(row.customer_bill_amount), 0),
    visit_only_earnings: snapshots
      .filter((row) => row.finance_kind === "visit_only")
      .reduce((sum, row) => sum + money(row.worker_earning_amount), 0),
    homigo_commission: snapshots.reduce((sum, row) => sum + money(row.commission_amount), 0),
    worker_net_earnings: snapshots.reduce((sum, row) => sum + money(row.worker_earning_amount), 0),
    cash_earnings: cashSnaps.reduce((sum, row) => sum + money(row.worker_earning_amount), 0),
    online_earnings: onlineSnaps.reduce((sum, row) => sum + money(row.worker_earning_amount), 0),
    amount_settled:
      cashWallet.paid_to_homigo + onlineWallet.payout_transferred,
    amount_outstanding_cash: cashOutstanding,
    amount_outstanding_online: onlineOutstanding,
  };

  const serviceIds = [...new Set(snapshots.map((row) => row.service_id).filter(Boolean))];
  const servicesRes = serviceIds.length
    ? await supabase.from("services").select("id, service_name").in("id", serviceIds)
    : { data: [] as Array<{ id: string; service_name: string }> };
  const serviceName = new Map(
    (servicesRes.data ?? []).map((row) => [String(row.id), String(row.service_name)]),
  );
  const snapshotByBooking = new Map(snapshots.map((row) => [String(row.booking_id), row]));
  const settlementById = new Map(settlements.map((row) => [String(row.id), row]));
  const submissionBySettlement = new Map(
    submissions.map((row) => [String(row.settlement_id), row]),
  );

  let transactions: WalletTransaction[] = ledger.map((row) => {
    const snap = row.booking_id ? snapshotByBooking.get(String(row.booking_id)) : null;
    const settlement = row.settlement_id ? settlementById.get(String(row.settlement_id)) : null;
    const submission = row.settlement_id
      ? submissionBySettlement.get(String(row.settlement_id))
      : null;
    return {
      id: String(row.id),
      booking_id: row.booking_id ? String(row.booking_id) : null,
      booking_ref: bookingRef(row.booking_id ? String(row.booking_id) : null),
      service_name: snap?.service_id ? serviceName.get(String(snap.service_id)) ?? null : null,
      customer_ref: snap?.customer_id
        ? String(snap.customer_id).replace(/-/g, "").slice(0, 8).toUpperCase()
        : null,
      finance_kind: row.finance_kind ? String(row.finance_kind) : snap?.finance_kind ?? null,
      payment_mode: row.payment_mode ? String(row.payment_mode) : snap?.payment_mode ?? null,
      gross_bill: snap ? money(snap.customer_bill_amount) : null,
      commission_amount: snap ? money(snap.commission_amount) : null,
      worker_earning: snap ? money(snap.worker_earning_amount) : null,
      direction: String(row.direction),
      entry_type: String(row.entry_type),
      amount: money(row.amount),
      occurred_at: String(row.occurred_at),
      settlement_status: settlement ? String(settlement.status) : null,
      payment_reference: submission?.transaction_ref ? String(submission.transaction_ref) : null,
      proof_status: submission?.proof_path ? "uploaded" : submission ? "missing" : null,
    };
  });

  if (filters?.mode === "cash") {
    transactions = transactions.filter((row) => row.payment_mode === "cash" || row.direction === "worker_owes_homigo");
  } else if (filters?.mode === "online") {
    transactions = transactions.filter((row) => row.payment_mode === "upi" || row.direction === "homigo_owes_worker");
  }
  if (filters?.from) {
    transactions = transactions.filter((row) => row.occurred_at >= filters.from!);
  }
  if (filters?.to) {
    transactions = transactions.filter((row) => row.occurred_at <= `${filters.to}T23:59:59.999Z`);
  }
  if (filters?.service) {
    transactions = transactions.filter((row) => row.service_name === filters.service);
  }
  if (filters?.status) {
    transactions = transactions.filter(
      (row) => row.settlement_status === filters.status || row.entry_type === filters.status,
    );
  }

  return {
    schema_unavailable: false,
    activated_at: settings.activated_at ?? null,
    restricted: Boolean(restrictionRes.data?.active),
    cash_wallet: cashWallet,
    online_wallet: onlineWallet,
    earnings,
    settlements,
    submissions,
    payouts,
    payout_profile: profileRes.error ? null : profileRes.data,
    approved_payout_methods: settings.approved_payout_methods ?? ["upi", "bank_transfer"],
    transactions,
    recent_transactions: transactions.slice(0, 8),
    empty: snapshots.length === 0 && ledger.length === 0,
  };
}

export async function loadAdminFinanceCentre(supabase: SupabaseClient) {
  const settings = await loadFinanceSettings(supabase);
  const [settlementsRes, snapshotsRes, submissionsRes, payoutsRes, workersRes, restrictionsRes, rulesRes] =
    await Promise.all([
      supabase.from("worker_daily_settlements").select("*").order("business_date", { ascending: false }),
      supabase.from("booking_financial_snapshots").select("*"),
      supabase.from("worker_settlement_submissions").select("*").order("submitted_at", { ascending: false }),
      supabase.from("worker_payouts").select("*").order("recorded_at", { ascending: false }),
      supabase.from("workers").select('id, worker_code, "Full name", mobile_number, status'),
      supabase.from("worker_financial_restrictions").select("*").eq("active", true),
      supabase.from("service_commission_rules").select("*").order("effective_from", { ascending: false }),
    ]);

  if (settlementsRes.error) {
    return {
      schema_unavailable: isMissingFinanceSchema(settlementsRes.error.message),
      error: settlementsRes.error.message,
    };
  }

  const settlements = (settlementsRes.data ?? []).filter(isLiveSettlement);
  const snapshots = snapshotsRes.data ?? [];
  const submissions = submissionsRes.data ?? [];
  const payouts = payoutsRes.error ? [] : (payoutsRes.data ?? []);
  const workers = workersRes.data ?? [];
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const month = today.slice(0, 7);

  const cashOutstanding = settlements
    .filter((row) => row.direction === "worker_owes_homigo" && ["open", "submitted", "rejected", "overdue"].includes(String(row.status)))
    .reduce((sum, row) => sum + money(row.amount_due), 0);
  const onlinePayable = settlements
    .filter((row) => row.direction === "homigo_owes_worker" && ["open", "submitted", "rejected", "overdue"].includes(String(row.status)))
    .reduce((sum, row) => sum + money(row.amount_due), 0);

  const workerRows = workers.map((worker) => {
    const workerSettlements = settlements.filter((row) => row.worker_id === worker.id);
    const workerSnaps = snapshots.filter((row) => row.worker_id === worker.id);
    const cashDue = workerSettlements
      .filter((row) => row.direction === "worker_owes_homigo" && ["open", "submitted", "rejected", "overdue"].includes(String(row.status)))
      .reduce((sum, row) => sum + money(row.amount_due), 0);
    const onlineDue = workerSettlements
      .filter((row) => row.direction === "homigo_owes_worker" && ["open", "submitted", "rejected", "overdue"].includes(String(row.status)))
      .reduce((sum, row) => sum + money(row.amount_due), 0);
    const last = workerSettlements[0];
    return {
      worker_id: worker.id,
      worker_name: worker["Full name"],
      worker_code: worker.worker_code,
      mobile_number: worker.mobile_number,
      cash_wallet_balance: cashDue,
      online_wallet_balance: onlineDue,
      total_earnings: workerSnaps.reduce((sum, row) => sum + money(row.worker_earning_amount), 0),
      cash_commission_due: cashDue,
      online_payout_due: onlineDue,
      paid_to_homigo: workerSettlements
        .filter((row) => row.direction === "worker_owes_homigo")
        .reduce((sum, row) => sum + money(row.amount_settled), 0),
      paid_by_homigo: payouts
        .filter((row) => row.worker_id === worker.id && ["processed", "paid"].includes(String(row.status)))
        .reduce((sum, row) => sum + money(row.amount), 0),
      overdue_amount: workerSettlements
        .filter((row) => row.direction === "worker_owes_homigo" && row.status === "overdue")
        .reduce((sum, row) => sum + money(row.amount_due), 0),
      last_settlement_date: last?.business_date ?? null,
      financial_status: (restrictionsRes.data ?? []).some((row) => row.worker_id === worker.id)
        ? "restricted"
        : cashDue > 0 || onlineDue > 0
          ? "outstanding"
          : "clear",
    };
  });

  return {
    schema_unavailable: false,
    settings,
    summary: {
      cash_commission_outstanding: cashOutstanding,
      online_earnings_payable: onlinePayable,
      overdue_cash_commission: settlements
        .filter((row) => row.direction === "worker_owes_homigo" && row.status === "overdue")
        .reduce((sum, row) => sum + money(row.amount_due), 0),
      pending_submissions: submissions.filter((row) => row.status === "submitted").length,
      pending_payouts: settlements.filter(
        (row) => row.direction === "homigo_owes_worker" && ["open", "overdue"].includes(String(row.status)) && money(row.amount_due) > 0,
      ).length,
      settlements_completed_today: settlements.filter(
        (row) => row.status === "verified" && String(row.verified_at ?? "").startsWith(today),
      ).length,
      settlements_completed_month: settlements.filter(
        (row) => row.status === "verified" && String(row.verified_at ?? "").startsWith(month),
      ).length,
    },
    workers: workerRows,
    settlements,
    submissions,
    payouts,
    snapshots,
    rules: rulesRes.data ?? [],
    restrictions: restrictionsRes.data ?? [],
  };
}
