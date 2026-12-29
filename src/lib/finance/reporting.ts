import type { SupabaseClient } from "@supabase/supabase-js";
import { inDateRange, kolkataDay, type FinanceFilters } from "./filters";
import { bookingRef, maskMobile, money } from "./money";
import { isMissingFinanceSchema } from "./schema";
import { loadFinanceSettings } from "./settings";

export interface FinanceTransactionRow {
  id: string;
  booking_id: string | null;
  booking_ref: string | null;
  customer_id: string | null;
  customer_name: string | null;
  customer_mobile_masked: string | null;
  worker_id: string | null;
  worker_name: string | null;
  worker_code: string | null;
  service_id: string | null;
  service_name: string | null;
  payment_mode: string | null;
  gross_amount: number | null;
  commission_amount: number | null;
  worker_earning: number | null;
  occurred_at: string;
  payment_status: string | null;
  booking_status: string | null;
  settlement_status: string | null;
  payout_status: string | null;
  payment_reference: string | null;
  related_adjustment: string | null;
  entry_type: string;
  direction: string;
  ledger_amount: number;
}

function emptyFilters(): FinanceFilters {
  return {
    range: "all",
    from: null,
    to: null,
    paymentMode: null,
    workerId: null,
    serviceId: null,
    bookingStatus: null,
    paymentStatus: null,
    query: null,
  };
}

async function loadFinanceRecords(supabase: SupabaseClient) {
  const settings = await loadFinanceSettings(supabase);
  const [
    snapshotsRes,
    ledgerRes,
    settlementsRes,
    submissionsRes,
    payoutsRes,
    adjustmentsRes,
    auditRes,
    workersRes,
    customersRes,
    servicesRes,
    bookingsRes,
    profilesRes,
  ] = await Promise.all([
    supabase.from("booking_financial_snapshots").select("*"),
    supabase.from("worker_commission_ledger").select("*").order("occurred_at", { ascending: false }),
    supabase.from("worker_daily_settlements").select("*"),
    supabase.from("worker_settlement_submissions").select("*"),
    supabase.from("worker_payouts").select("*"),
    supabase.from("finance_adjustments").select("*"),
    supabase.from("finance_audit_logs").select("*").order("created_at", { ascending: false }).limit(500),
    supabase.from("workers").select('id, worker_code, "Full name", mobile_number'),
    supabase.from("customers").select("id, name, mobile"),
    supabase.from("services").select("id, service_name"),
    supabase.from("booking").select('id, booking_status, payment_status, "Payment_mode", customer_id, worker_id'),
    supabase.from("worker_payout_profiles").select("*"),
  ]);

  if (snapshotsRes.error) {
    return {
      schema_unavailable: isMissingFinanceSchema(snapshotsRes.error.message),
      error: snapshotsRes.error.message,
    };
  }

  return {
    schema_unavailable: false,
    settings,
    snapshots: snapshotsRes.data ?? [],
    ledger: ledgerRes.data ?? [],
    settlements: settlementsRes.data ?? [],
    submissions: submissionsRes.data ?? [],
    payouts: payoutsRes.error ? [] : (payoutsRes.data ?? []),
    adjustments: adjustmentsRes.error ? [] : (adjustmentsRes.data ?? []),
    audit: auditRes.data ?? [],
    workers: workersRes.data ?? [],
    customers: customersRes.data ?? [],
    services: servicesRes.data ?? [],
    bookings: bookingsRes.data ?? [],
    profiles: profilesRes.error ? [] : (profilesRes.data ?? []),
  };
}

function liveSettlement(row: { amount_collected?: unknown; amount_settled?: unknown }) {
  return money(row.amount_collected) > 0 || money(row.amount_settled) > 0;
}

export async function loadAdminFinanceDashboard(
  supabase: SupabaseClient,
  filters: FinanceFilters = emptyFilters(),
) {
  const records = await loadFinanceRecords(supabase);
  if ("error" in records && records.schema_unavailable) {
    return { schema_unavailable: true, error: records.error };
  }
  if ("error" in records) {
    return { schema_unavailable: false, error: records.error };
  }

  const bookingById = new Map(records.bookings.map((row) => [String(row.id), row]));
  const snapshots = records.snapshots.filter((row) => {
    if (!inDateRange(String(row.collected_at ?? ""), filters.from, filters.to)) return false;
    if (filters.paymentMode && String(row.payment_mode) !== filters.paymentMode) return false;
    if (filters.workerId && String(row.worker_id) !== filters.workerId) return false;
    if (filters.serviceId && String(row.service_id) !== filters.serviceId) return false;
    const booking = bookingById.get(String(row.booking_id));
    if (filters.bookingStatus && String(booking?.booking_status ?? "") !== filters.bookingStatus) return false;
    if (filters.paymentStatus && String(booking?.payment_status ?? "") !== filters.paymentStatus) return false;
    return true;
  });

  const snapshotBookingIds = new Set(snapshots.map((row) => String(row.booking_id)));
  const settlements = records.settlements.filter((row) => {
    if (!liveSettlement(row)) return false;
    if (filters.workerId && String(row.worker_id) !== filters.workerId) return false;
    if (filters.paymentMode === "cash" && row.direction !== "worker_owes_homigo") return false;
    if (filters.paymentMode === "upi" && row.direction !== "homigo_owes_worker") return false;
    if (!inDateRange(`${row.business_date}T00:00:00.000Z`, filters.from, filters.to) && filters.from) {
      return inDateRange(String(row.verified_at ?? row.opened_at ?? ""), filters.from, filters.to);
    }
    return true;
  });
  const adjustments = records.adjustments.filter((row) => {
    if (filters.workerId && String(row.worker_id) !== filters.workerId) return false;
    if (row.booking_id && snapshotBookingIds.size > 0 && filters.from && !snapshotBookingIds.has(String(row.booking_id))) {
      return inDateRange(String(row.created_at ?? ""), filters.from, filters.to);
    }
    return inDateRange(String(row.created_at ?? ""), filters.from, filters.to);
  });

  const cashSnaps = snapshots.filter((row) => String(row.payment_mode) === "cash");
  const onlineSnaps = snapshots.filter((row) => String(row.payment_mode) !== "cash");
  const refunds = adjustments.filter((row) => String(row.reason ?? "").startsWith("refund:"));
  const otherAdjustments = adjustments.filter((row) => !String(row.reason ?? "").startsWith("refund:"));

  const cashOutstanding = settlements
    .filter((row) => row.direction === "worker_owes_homigo" && ["open", "submitted", "rejected", "overdue"].includes(String(row.status)))
    .reduce((sum, row) => sum + money(row.amount_due), 0);
  const onlinePayable = settlements
    .filter((row) => row.direction === "homigo_owes_worker" && ["open", "submitted", "rejected", "overdue"].includes(String(row.status)))
    .reduce((sum, row) => sum + money(row.amount_due), 0);

  return {
    schema_unavailable: false,
    filters,
    dashboard: {
      total_customer_collections: snapshots.reduce((sum, row) => sum + money(row.customer_bill_amount), 0),
      total_cash_collections: cashSnaps.reduce((sum, row) => sum + money(row.customer_bill_amount), 0),
      total_online_collections: onlineSnaps.reduce((sum, row) => sum + money(row.customer_bill_amount), 0),
      homigo_commission_earned: snapshots.reduce((sum, row) => sum + money(row.commission_amount), 0),
      worker_cash_outstanding: cashOutstanding,
      worker_online_payable: onlinePayable,
      pending_cash_settlements: settlements
        .filter((row) => row.direction === "worker_owes_homigo" && row.status === "submitted")
        .reduce((sum, row) => sum + money(row.amount_submitted ?? row.amount_due), 0),
      pending_online_payouts: onlinePayable,
      completed_settlements: settlements
        .filter((row) => row.status === "verified")
        .reduce((sum, row) => sum + money(row.amount_settled), 0),
      refunds_and_adjustments:
        refunds.reduce((sum, row) => sum + money(row.amount), 0) +
        otherAdjustments.reduce((sum, row) => sum + money(row.amount), 0),
    },
    workers: records.workers,
    services: records.services,
  };
}

export async function loadAdminFinanceTransactions(
  supabase: SupabaseClient,
  filters: FinanceFilters = emptyFilters(),
) {
  const records = await loadFinanceRecords(supabase);
  if ("error" in records && records.schema_unavailable) {
    return { schema_unavailable: true, error: records.error, transactions: [] as FinanceTransactionRow[] };
  }
  if ("error" in records) {
    return { schema_unavailable: false, error: records.error, transactions: [] as FinanceTransactionRow[] };
  }

  const snapshotByBooking = new Map(records.snapshots.map((row) => [String(row.booking_id), row]));
  const workerById = new Map(records.workers.map((row) => [String(row.id), row]));
  const customerById = new Map(records.customers.map((row) => [String(row.id), row]));
  const serviceById = new Map(records.services.map((row) => [String(row.id), row]));
  const bookingById = new Map(records.bookings.map((row) => [String(row.id), row]));
  const settlementById = new Map(records.settlements.map((row) => [String(row.id), row]));
  const submissionBySettlement = new Map(
    records.submissions.map((row) => [String(row.settlement_id), row]),
  );
  const payoutBySettlement = new Map(
    records.payouts
      .filter((row) => row.settlement_id)
      .map((row) => [String(row.settlement_id), row]),
  );
  const adjustmentByBooking = new Map<string, string>();
  for (const row of records.adjustments) {
    if (row.booking_id) adjustmentByBooking.set(String(row.booking_id), String(row.reason));
  }

  let transactions: FinanceTransactionRow[] = records.ledger.map((row) => {
    const snap = row.booking_id ? snapshotByBooking.get(String(row.booking_id)) : null;
    const booking = row.booking_id ? bookingById.get(String(row.booking_id)) : null;
    const worker = workerById.get(String(row.worker_id));
    const customer = snap?.customer_id ? customerById.get(String(snap.customer_id)) : null;
    const service = snap?.service_id ? serviceById.get(String(snap.service_id)) : null;
    const settlement = row.settlement_id ? settlementById.get(String(row.settlement_id)) : null;
    const submission = row.settlement_id ? submissionBySettlement.get(String(row.settlement_id)) : null;
    const payout = row.settlement_id ? payoutBySettlement.get(String(row.settlement_id)) : null;
    return {
      id: String(row.id),
      booking_id: row.booking_id ? String(row.booking_id) : null,
      booking_ref: bookingRef(row.booking_id ? String(row.booking_id) : null),
      customer_id: snap?.customer_id ? String(snap.customer_id) : null,
      customer_name: customer?.name ? String(customer.name) : null,
      customer_mobile_masked: customer?.mobile ? maskMobile(String(customer.mobile)) : null,
      worker_id: String(row.worker_id),
      worker_name: worker?.["Full name"] ? String(worker["Full name"]) : null,
      worker_code: worker?.worker_code ? String(worker.worker_code) : null,
      service_id: snap?.service_id ? String(snap.service_id) : null,
      service_name: service?.service_name ? String(service.service_name) : null,
      payment_mode: row.payment_mode ? String(row.payment_mode) : snap?.payment_mode ?? null,
      gross_amount: snap ? money(snap.customer_bill_amount) : null,
      commission_amount: snap ? money(snap.commission_amount) : null,
      worker_earning: snap ? money(snap.worker_earning_amount) : null,
      occurred_at: String(row.occurred_at),
      payment_status: booking?.payment_status ? String(booking.payment_status) : null,
      booking_status: booking?.booking_status ? String(booking.booking_status) : null,
      settlement_status: settlement ? String(settlement.status) : null,
      payout_status: payout ? String(payout.status) : null,
      payment_reference: submission?.transaction_ref
        ? String(submission.transaction_ref)
        : payout?.transaction_ref
          ? String(payout.transaction_ref)
          : null,
      related_adjustment: row.booking_id ? adjustmentByBooking.get(String(row.booking_id)) ?? null : null,
      entry_type: String(row.entry_type),
      direction: String(row.direction),
      ledger_amount: money(row.amount),
    };
  });

  transactions = transactions.filter((row) => {
    if (!inDateRange(row.occurred_at, filters.from, filters.to)) return false;
    if (filters.paymentMode && row.payment_mode !== filters.paymentMode) return false;
    if (filters.workerId && row.worker_id !== filters.workerId) return false;
    if (filters.serviceId && row.service_id !== filters.serviceId) return false;
    if (filters.bookingStatus && row.booking_status !== filters.bookingStatus) return false;
    if (filters.paymentStatus && row.payment_status !== filters.paymentStatus) return false;
    if (filters.query) {
      const hay = [
        row.id,
        row.booking_ref,
        row.customer_name,
        row.worker_name,
        row.worker_code,
        row.service_name,
        row.payment_reference,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(filters.query.toLowerCase())) return false;
    }
    return true;
  });

  return { schema_unavailable: false, transactions };
}

export async function loadAdminFinanceTransactionDetail(
  supabase: SupabaseClient,
  transactionId: string,
) {
  const list = await loadAdminFinanceTransactions(supabase);
  if (list.schema_unavailable) return list;
  const transaction = list.transactions.find((row) => row.id === transactionId) ?? null;
  if (!transaction) return { schema_unavailable: false, transaction: null };

  const [ledgerRes, auditRes, adjustmentsRes] = await Promise.all([
    supabase
      .from("worker_commission_ledger")
      .select("*")
      .eq(transaction.booking_id ? "booking_id" : "id", transaction.booking_id ?? transaction.id)
      .order("occurred_at", { ascending: true }),
    supabase
      .from("finance_audit_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100),
    transaction.booking_id
      ? supabase.from("finance_adjustments").select("*").eq("booking_id", transaction.booking_id)
      : Promise.resolve({ data: [] }),
  ]);

  const relatedAudit = (auditRes.data ?? []).filter((row) => {
    const entityId = row.entity_id ? String(row.entity_id) : "";
    return (
      entityId === transaction.id ||
      entityId === transaction.booking_id ||
      entityId === transaction.worker_id
    );
  });

  return {
    schema_unavailable: false,
    transaction,
    history: ledgerRes.data ?? [],
    adjustments: adjustmentsRes.data ?? [],
    audit: relatedAudit,
  };
}

export function transactionsToCsv(rows: FinanceTransactionRow[]): string {
  const header = [
    "transaction_id",
    "booking_id",
    "customer_name",
    "customer_mobile",
    "worker_name",
    "service",
    "payment_method",
    "gross_amount",
    "commission",
    "worker_earnings",
    "occurred_at",
    "payment_status",
    "settlement_status",
    "payout_status",
    "payment_reference",
    "related_adjustment",
    "entry_type",
  ];
  const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const lines = [
    header.join(","),
    ...rows.map((row) =>
      [
        row.id,
        row.booking_id,
        row.customer_name,
        row.customer_mobile_masked,
        row.worker_name,
        row.service_name,
        row.payment_mode,
        row.gross_amount,
        row.commission_amount,
        row.worker_earning,
        row.occurred_at,
        row.payment_status,
        row.settlement_status,
        row.payout_status,
        row.payment_reference,
        row.related_adjustment,
        row.entry_type,
      ]
        .map(escape)
        .join(","),
    ),
  ];
  return lines.join("\n");
}

export async function loadAdminFinanceReports(
  supabase: SupabaseClient,
  filters: FinanceFilters = emptyFilters(),
) {
  const dashboard = await loadAdminFinanceDashboard(supabase, filters);
  if (dashboard.schema_unavailable) {
    return { schema_unavailable: true };
  }
  const records = await loadFinanceRecords(supabase);
  if ("error" in records) return { schema_unavailable: Boolean(records.schema_unavailable) };

  const bookingById = new Map(records.bookings.map((row) => [String(row.id), row]));
  const serviceById = new Map(records.services.map((row) => [String(row.id), row]));
  const snapshots = records.snapshots.filter((row) => {
    if (!inDateRange(String(row.collected_at ?? ""), filters.from, filters.to)) return false;
    if (filters.paymentMode && String(row.payment_mode) !== filters.paymentMode) return false;
    if (filters.workerId && String(row.worker_id) !== filters.workerId) return false;
    if (filters.serviceId && String(row.service_id) !== filters.serviceId) return false;
    const booking = bookingById.get(String(row.booking_id));
    if (filters.bookingStatus && String(booking?.booking_status ?? "") !== filters.bookingStatus) return false;
    if (filters.paymentStatus && String(booking?.payment_status ?? "") !== filters.paymentStatus) return false;
    return true;
  });
  const byDay = new Map<string, { collections: number; commission: number; cash: number; online: number }>();
  const byMonth = new Map<string, { collections: number; commission: number }>();
  const byService = new Map<string, { collections: number; commission: number; count: number }>();
  const byWorker = new Map<string, { commission: number; cash_outstanding: number; online_payable: number }>();

  for (const row of snapshots) {
    const day = kolkataDay(String(row.collected_at ?? "")) ?? "";
    const month = day.slice(0, 7);
    const dayRow = byDay.get(day) ?? { collections: 0, commission: 0, cash: 0, online: 0 };
    dayRow.collections += money(row.customer_bill_amount);
    dayRow.commission += money(row.commission_amount);
    if (String(row.payment_mode) === "cash") dayRow.cash += money(row.customer_bill_amount);
    else dayRow.online += money(row.customer_bill_amount);
    byDay.set(day, dayRow);

    const monthRow = byMonth.get(month) ?? { collections: 0, commission: 0 };
    monthRow.collections += money(row.customer_bill_amount);
    monthRow.commission += money(row.commission_amount);
    byMonth.set(month, monthRow);

    const serviceKey = serviceById.get(String(row.service_id))?.service_name
      ? String(serviceById.get(String(row.service_id))?.service_name)
      : "Unknown";
    const serviceRow = byService.get(serviceKey) ?? { collections: 0, commission: 0, count: 0 };
    serviceRow.collections += money(row.customer_bill_amount);
    serviceRow.commission += money(row.commission_amount);
    serviceRow.count += 1;
    byService.set(serviceKey, serviceRow);
  }

  for (const settlement of records.settlements.filter(liveSettlement)) {
    if (filters.workerId && String(settlement.worker_id) !== filters.workerId) continue;
    const worker = records.workers.find((row) => String(row.id) === String(settlement.worker_id));
    const key = worker ? `${worker["Full name"]} (${worker.worker_code})` : String(settlement.worker_id);
    const current = byWorker.get(key) ?? { commission: 0, cash_outstanding: 0, online_payable: 0 };
    if (settlement.direction === "worker_owes_homigo") {
      current.commission += money(settlement.amount_collected);
      if (["open", "submitted", "rejected", "overdue"].includes(String(settlement.status))) {
        current.cash_outstanding += money(settlement.amount_due);
      }
    } else if (["open", "submitted", "rejected", "overdue"].includes(String(settlement.status))) {
      current.online_payable += money(settlement.amount_due);
    }
    byWorker.set(key, current);
  }

  return {
    schema_unavailable: false,
    dashboard: "dashboard" in dashboard ? dashboard.dashboard : null,
    daily: [...byDay.entries()].map(([date, row]) => ({ date, ...row })),
    monthly: [...byMonth.entries()].map(([month, row]) => ({ month, ...row })),
    services: [...byService.entries()].map(([service, row]) => ({ service, ...row })),
    workers: [...byWorker.entries()].map(([worker, row]) => ({ worker, ...row })),
    cash_outstanding: [...byWorker.entries()]
      .filter(([, row]) => row.cash_outstanding > 0)
      .map(([worker, row]) => ({ worker, amount: row.cash_outstanding })),
    online_payable: [...byWorker.entries()]
      .filter(([, row]) => row.online_payable > 0)
      .map(([worker, row]) => ({ worker, amount: row.online_payable })),
    settlements: records.settlements.filter(liveSettlement),
    payouts: records.payouts,
    adjustments: records.adjustments,
    collection_total: snapshots.reduce((sum, row) => sum + money(row.customer_bill_amount), 0),
    commission_total: snapshots.reduce((sum, row) => sum + money(row.commission_amount), 0),
    audit: records.audit,
  };
}

export async function loadAdminWorkerFinanceSummary(
  supabase: SupabaseClient,
  workerId: string,
) {
  const { loadWorkerMoneyDashboard } = await import("./wallet");
  const dashboard = await loadWorkerMoneyDashboard(supabase, workerId);
  if (!("cash_wallet" in dashboard) || !dashboard.cash_wallet) {
    return { schema_unavailable: true };
  }
  const moneyDash = dashboard;
  const snapshotsRes = await supabase
    .from("booking_financial_snapshots")
    .select("id")
    .eq("worker_id", workerId);
  return {
    schema_unavailable: false,
    completed_bookings: snapshotsRes.data?.length ?? 0,
    cash_collected:
      money(moneyDash.cash_wallet.cash_service_collections) +
      money(moneyDash.cash_wallet.cash_visit_only_collections),
    cash_commission_outstanding: money(moneyDash.cash_wallet.total_commission_outstanding),
    online_earnings:
      money(moneyDash.online_wallet.service_earnings) +
      money(moneyDash.online_wallet.visit_only_earnings),
    online_payable: money(moneyDash.online_wallet.total_earnings_payable),
    settlements_submitted: (moneyDash.submissions ?? []).length,
    settlements_verified: (moneyDash.submissions ?? []).filter((row) => row.status === "verified").length,
    payouts_completed: (moneyDash.payouts ?? [])
      .filter((row) => ["processed", "paid"].includes(String(row.status)))
      .reduce((sum, row) => sum + money(row.amount), 0),
    payouts_pending: money(moneyDash.online_wallet.pending_payout),
    transactions: moneyDash.transactions ?? [],
    cash_wallet: moneyDash.cash_wallet,
    online_wallet: moneyDash.online_wallet,
  };
}

export async function loadAdminPayoutCentre(supabase: SupabaseClient) {
  const records = await loadFinanceRecords(supabase);
  if ("error" in records) {
    return { schema_unavailable: Boolean(records.schema_unavailable), payouts: [], profiles: [], settlements: [] };
  }
  const workerById = new Map(records.workers.map((row) => [String(row.id), row]));
  return {
    schema_unavailable: false,
    payouts: records.payouts.map((row) => ({
      ...row,
      worker_name: workerById.get(String(row.worker_id))?.["Full name"] ?? null,
    })),
    profiles: records.profiles.map((row) => ({
      ...row,
      worker_name: workerById.get(String(row.worker_id))?.["Full name"] ?? null,
    })),
    settlements: records.settlements.filter(
      (row) =>
        liveSettlement(row) &&
        row.direction === "homigo_owes_worker" &&
        ["open", "overdue", "rejected"].includes(String(row.status)) &&
        money(row.amount_due) > 0,
    ),
  };
}
