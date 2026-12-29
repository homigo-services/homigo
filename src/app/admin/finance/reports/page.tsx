"use client";

import { useCallback, useEffect, useState } from "react";
import { FinanceFiltersBar, emptyFinanceFilters, financeFilterQuery, type FinanceFilterState } from "@/components/admin/finance/FinanceFiltersBar";
import { FinanceSubnav } from "@/components/admin/finance/FinanceSubnav";

function rupee(value: number | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString("en-IN")}`;
}

export default function AdminFinanceReportsPage() {
  const [filters, setFilters] = useState<FinanceFilterState>(emptyFinanceFilters());
  const [payload, setPayload] = useState<Record<string, unknown> | null>(null);
  const [workers, setWorkers] = useState<Array<{ id: string; label: string }>>([]);
  const [services, setServices] = useState<Array<{ id: string; label: string }>>([]);

  const load = useCallback(async () => {
    const query = financeFilterQuery(filters);
    const [reportRes, centreRes] = await Promise.all([
      fetch(`/api/admin/finance/reports${query ? `?${query}` : ""}`, { cache: "no-store" }),
      fetch("/api/admin/finance", { cache: "no-store" }),
    ]);
    setPayload((await reportRes.json()) as Record<string, unknown>);
    const centre = (await centreRes.json()) as {
      workers?: Array<{ worker_id: string; worker_name: string; worker_code: string }>;
      services?: Array<{ id: string; service_name: string }>;
    };
    setWorkers((centre.workers ?? []).map((row) => ({ id: row.worker_id, label: `${row.worker_name} · ${row.worker_code}` })));
    setServices((centre.services ?? []).map((row) => ({ id: String(row.id), label: String(row.service_name) })));
  }, [filters]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!payload) return <p className="text-slate-500">Loading finance reports…</p>;

  const daily = (payload.daily ?? []) as Array<{ date: string; collections: number; commission: number; cash: number; online: number }>;
  const monthly = (payload.monthly ?? []) as Array<{ month: string; collections: number; commission: number }>;
  const serviceRows = (payload.services ?? []) as Array<{ service: string; collections: number; commission: number; count: number }>;
  const workerRows = (payload.workers ?? []) as Array<{ worker: string; commission: number; cash_outstanding: number; online_payable: number }>;
  const cashOutstanding = (payload.cash_outstanding ?? []) as Array<{ worker: string; amount: number }>;
  const onlinePayable = (payload.online_payable ?? []) as Array<{ worker: string; amount: number }>;
  const settlements = (payload.settlements ?? []) as Array<Record<string, unknown>>;
  const payouts = (payload.payouts ?? []) as Array<Record<string, unknown>>;
  const adjustments = (payload.adjustments ?? []) as Array<Record<string, unknown>>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-homigo-primary">Financial reports</h1>
        <p className="mt-2 text-slate-500">
          Collection totals reconcile to booking financial snapshots. Outstanding, settlement, payout, and adjustment totals come from the same ledger records used by the dashboard.
        </p>
      </div>
      <FinanceSubnav />
      <FinanceFiltersBar filters={filters} workers={workers} services={services} onChange={setFilters} />
      <p className="text-sm text-slate-500">
        Snapshot collections {rupee(Number(payload.collection_total))} · commission {rupee(Number(payload.commission_total))}
      </p>

      <ReportTable title="Daily collection report" headers={["Date", "Collections", "Cash", "Online", "Commission"]} rows={daily.map((row) => [row.date, rupee(row.collections), rupee(row.cash), rupee(row.online), rupee(row.commission)])} />
      <ReportTable title="Monthly collection report" headers={["Month", "Collections", "Commission"]} rows={monthly.map((row) => [row.month, rupee(row.collections), rupee(row.commission)])} />
      <ReportTable title="Service-wise revenue report" headers={["Service", "Collections", "Commission", "Jobs"]} rows={serviceRows.map((row) => [row.service, rupee(row.collections), rupee(row.commission), String(row.count)])} />
      <ReportTable title="Worker-wise commission report" headers={["Worker", "Cash commission", "Cash outstanding", "Online payable"]} rows={workerRows.map((row) => [row.worker, rupee(row.commission), rupee(row.cash_outstanding), rupee(row.online_payable)])} />
      <ReportTable title="Cash outstanding report" headers={["Worker", "Amount"]} rows={cashOutstanding.map((row) => [row.worker, rupee(row.amount)])} />
      <ReportTable title="Online payable report" headers={["Worker", "Amount"]} rows={onlinePayable.map((row) => [row.worker, rupee(row.amount)])} />
      <ReportTable title="Settlement report" headers={["Date", "Direction", "Status", "Due", "Settled"]} rows={settlements.map((row) => [String(row.business_date), String(row.direction), String(row.status), rupee(Number(row.amount_due)), rupee(Number(row.amount_settled))])} />
      <ReportTable title="Payout report" headers={["When", "Amount", "Method", "Reference", "Status"]} rows={payouts.map((row) => [String(row.recorded_at), rupee(Number(row.amount)), String(row.method), String(row.transaction_ref), String(row.status)])} />
      <ReportTable title="Refund and adjustment report" headers={["When", "Amount", "Reason", "Admin"]} rows={adjustments.map((row) => [String(row.created_at), rupee(Number(row.amount)), String(row.reason), String(row.created_by)])} />
    </div>
  );
}

function ReportTable({ title, headers, rows }: { title: string; headers: string[]; rows: string[][] }) {
  return (
    <section className="rounded-2xl border bg-white p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="text-slate-500">
              {headers.map((header) => <th key={header} className="py-2 pr-4">{header}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td className="py-2 text-slate-500" colSpan={headers.length}>No rows in this filter.</td></tr>
            ) : rows.map((row, index) => (
              <tr key={`${title}-${index}`} className="border-t">
                {row.map((cell, cellIndex) => <td key={`${title}-${index}-${cellIndex}`} className="py-2 pr-4">{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
