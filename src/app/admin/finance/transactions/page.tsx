"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { FinanceFiltersBar, emptyFinanceFilters, financeFilterQuery, type FinanceFilterState } from "@/components/admin/finance/FinanceFiltersBar";
import { FinanceSubnav } from "@/components/admin/finance/FinanceSubnav";

type Tx = {
  id: string;
  booking_id: string | null;
  booking_ref: string | null;
  customer_name: string | null;
  customer_mobile_masked: string | null;
  worker_name: string | null;
  service_name: string | null;
  payment_mode: string | null;
  gross_amount: number | null;
  commission_amount: number | null;
  worker_earning: number | null;
  occurred_at: string;
  payment_status: string | null;
  settlement_status: string | null;
  payout_status: string | null;
  payment_reference: string | null;
  related_adjustment: string | null;
  entry_type: string;
};

function rupee(value: number | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString("en-IN")}`;
}

export default function AdminFinanceTransactionsPage() {
  const searchParams = useSearchParams();
  const [filters, setFilters] = useState<FinanceFilterState>({
    ...emptyFinanceFilters(),
    worker_id: searchParams.get("worker_id") ?? "",
  });
  const [rows, setRows] = useState<Tx[]>([]);
  const [workers, setWorkers] = useState<Array<{ id: string; label: string }>>([]);
  const [services, setServices] = useState<Array<{ id: string; label: string }>>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const query = financeFilterQuery(filters);
    const [txRes, centreRes] = await Promise.all([
      fetch(`/api/admin/finance/transactions${query ? `?${query}` : ""}`, { cache: "no-store" }),
      fetch("/api/admin/finance", { cache: "no-store" }),
    ]);
    const tx = (await txRes.json()) as { transactions?: Tx[]; error?: string };
    const centre = (await centreRes.json()) as {
      workers?: Array<{ worker_id: string; worker_name: string; worker_code: string }>;
      services?: Array<{ id: string; service_name: string }>;
    };
    if (!txRes.ok) {
      setError(tx.error ?? "Unable to load transactions");
      return;
    }
    setRows(tx.transactions ?? []);
    setWorkers((centre.workers ?? []).map((row) => ({ id: row.worker_id, label: `${row.worker_name} · ${row.worker_code}` })));
    setServices((centre.services ?? []).map((row) => ({ id: String(row.id), label: String(row.service_name) })));
  }, [filters]);

  useEffect(() => {
    void load();
  }, [load]);

  const query = financeFilterQuery(filters);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-homigo-primary">All transactions</h1>
        <p className="mt-2 text-slate-500">Ledger rows from verified finance records. Open a row for the complete history.</p>
      </div>
      <FinanceSubnav />
      {error && <p className="text-sm text-red-600">{error}</p>}
      <FinanceFiltersBar filters={filters} workers={workers} services={services} showSearch onChange={setFilters} />
      <a
        className="inline-block rounded-lg border px-3 py-1 text-sm"
        href={`/api/admin/finance/transactions?format=csv${query ? `&${query}` : ""}`}
      >
        Export CSV
      </a>
      <div className="overflow-x-auto rounded-2xl border bg-white">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="text-slate-500">
              <th className="px-3 py-2">Transaction</th>
              <th>Booking</th>
              <th>Customer</th>
              <th>Worker</th>
              <th>Service</th>
              <th>Method</th>
              <th>Gross</th>
              <th>Commission</th>
              <th>Worker earning</th>
              <th>When</th>
              <th>Payment</th>
              <th>Settlement / payout</th>
              <th>Reference</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-t">
                <td className="px-3 py-2">
                  <Link href={`/admin/finance/transactions/${row.id}`} className="text-homigo-primary underline">
                    {row.id.slice(0, 8)}
                  </Link>
                  <div className="text-xs text-slate-500">{row.entry_type}</div>
                </td>
                <td>{row.booking_ref ?? "—"}</td>
                <td>{row.customer_name ?? "—"} {row.customer_mobile_masked ?? ""}</td>
                <td>{row.worker_name ?? "—"}</td>
                <td>{row.service_name ?? "—"}</td>
                <td>{row.payment_mode ?? "—"}</td>
                <td>{rupee(row.gross_amount)}</td>
                <td>{rupee(row.commission_amount)}</td>
                <td>{rupee(row.worker_earning)}</td>
                <td>{row.occurred_at}</td>
                <td>{row.payment_status ?? "—"}</td>
                <td>{row.settlement_status ?? "—"} / {row.payout_status ?? "—"}</td>
                <td>{row.payment_reference ?? row.related_adjustment ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
