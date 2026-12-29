"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { FinanceFiltersBar, emptyFinanceFilters, financeFilterQuery, type FinanceFilterState } from "@/components/admin/finance/FinanceFiltersBar";
import { FinanceSubnav } from "@/components/admin/finance/FinanceSubnav";

type WorkerRow = {
  worker_id: string;
  worker_name: string;
  worker_code: string;
  mobile_number: string;
  cash_wallet_balance: number;
  online_wallet_balance: number;
  total_earnings: number;
  paid_to_homigo: number;
  paid_by_homigo: number;
  overdue_amount: number;
  financial_status: string;
};

type Rule = {
  id: string;
  service_id: string;
  commission_percent: number;
  is_active: boolean;
  effective_to: string | null;
};

function rupee(value: number | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString("en-IN")}`;
}

export default function AdminFinancePage() {
  const [payload, setPayload] = useState<Record<string, unknown> | null>(null);
  const [filters, setFilters] = useState<FinanceFilterState>(emptyFinanceFilters());
  const [percentByService, setPercentByService] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [settingsForm, setSettingsForm] = useState({
    visit_charge_amount: "300",
    visit_commission_amount: "100",
    visit_worker_earning: "200",
    grace_period_hours: "24",
    settlement_timezone: "Asia/Kolkata",
  });

  const load = useCallback(async () => {
    const query = financeFilterQuery(filters);
    const res = await fetch(`/api/admin/finance${query ? `?${query}` : ""}`, { cache: "no-store" });
    const data = (await res.json()) as Record<string, unknown>;
    setPayload(data);
    const settings = (data.settings ?? {}) as Record<string, unknown>;
    setSettingsForm({
      visit_charge_amount: String(settings.visit_charge_amount ?? 300),
      visit_commission_amount: String(settings.visit_commission_amount ?? 100),
      visit_worker_earning: String(settings.visit_worker_earning ?? 200),
      grace_period_hours: String(settings.grace_period_hours ?? 24),
      settlement_timezone: String(settings.settlement_timezone ?? "Asia/Kolkata"),
    });
  }, [filters]);

  useEffect(() => {
    void load();
  }, [load]);

  async function post(body: Record<string, unknown>) {
    setError(null);
    const res = await fetch("/api/admin/finance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setError(json.error ?? "Action failed");
      return;
    }
    await load();
  }

  if (!payload) return <p className="text-slate-500">Loading finance…</p>;

  const dashboard = (payload.dashboard ?? {}) as Record<string, number>;
  const workers = (payload.workers ?? []) as WorkerRow[];
  const services = ((payload.services ?? []) as Array<{ id: string; service_name: string }>).map((row) => ({
    id: String(row.id),
    label: String(row.service_name),
  }));
  const rules = ((payload.rules ?? []) as Rule[]).filter((rule) => rule.is_active && !rule.effective_to);
  const issues = (((payload.reconciliation ?? {}) as { issues?: Array<{ type: string; detail: string }> }).issues ?? []);

  const metrics = [
    ["Total customer collections", dashboard.total_customer_collections, "Gross collections"],
    ["Total cash collections", dashboard.total_cash_collections, "Gross cash"],
    ["Total online collections", dashboard.total_online_collections, "Gross online"],
    ["Homigo commission earned", dashboard.homigo_commission_earned, "Commission"],
    ["Worker cash outstanding", dashboard.worker_cash_outstanding, "Outstanding"],
    ["Worker online payable", dashboard.worker_online_payable, "Outstanding"],
    ["Pending cash settlements", dashboard.pending_cash_settlements, "Pending"],
    ["Pending online payouts", dashboard.pending_online_payouts, "Pending"],
    ["Completed settlements", dashboard.completed_settlements, "Completed"],
    ["Refunds and adjustments", dashboard.refunds_and_adjustments, "Corrections"],
  ] as const;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-homigo-primary">Financial management</h1>
        <p className="mt-2 text-slate-500">
          Cash and online wallets stay separate. Amounts come from verified snapshots, settlements, payouts, and adjustments after finance activation.
        </p>
      </div>
      <FinanceSubnav />
      {Boolean(payload.schema_unavailable) && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Finance schema is not fully applied on this database yet.
        </p>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}

      <FinanceFiltersBar
        filters={filters}
        workers={workers.map((worker) => ({ id: worker.worker_id, label: `${worker.worker_name} · ${worker.worker_code}` }))}
        services={services}
        onChange={setFilters}
      />

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        {metrics.map(([label, value, kind]) => (
          <div key={label} className="rounded-2xl border bg-white p-5">
            <p className="text-xs uppercase tracking-wide text-slate-400">{kind}</p>
            <p className="mt-1 text-sm text-slate-500">{label}</p>
            <p className="mt-2 text-2xl font-semibold">{rupee(value)}</p>
          </div>
        ))}
      </section>

      <section className="rounded-2xl border bg-white p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Worker-wise wallets</h2>
          <Link href="/admin/finance/transactions" className="text-sm text-homigo-primary underline">Open all transactions</Link>
        </div>
        <p className="mt-1 text-sm text-slate-500">Cash due is commission the worker owes Homigo. Online due is earnings Homigo owes the worker. These balances are never netted.</p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="text-slate-500">
                <th className="py-2">Worker</th>
                <th>Cash due</th>
                <th>Online due</th>
                <th>Earnings</th>
                <th>Paid to Homigo</th>
                <th>Paid by Homigo</th>
                <th>Overdue</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {workers.map((worker) => (
                <tr key={worker.worker_id} className="border-t">
                  <td className="py-2">
                    <Link href={`/admin/workers/${worker.worker_id}`} className="text-homigo-primary underline">
                      {worker.worker_name} · {worker.worker_code}
                    </Link>
                  </td>
                  <td>{rupee(worker.cash_wallet_balance)}</td>
                  <td>{rupee(worker.online_wallet_balance)}</td>
                  <td>{rupee(worker.total_earnings)}</td>
                  <td>{rupee(worker.paid_to_homigo)}</td>
                  <td>{rupee(worker.paid_by_homigo)}</td>
                  <td>{rupee(worker.overdue_amount)}</td>
                  <td>{worker.financial_status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Reconciliation</h2>
        {issues.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No post-activation reconciliation issues.</p>
        ) : (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
            {issues.map((issue, index) => (
              <li key={`${issue.type}-${index}`}>
                {issue.type}: {issue.detail}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Finance settings</h2>
        <p className="mt-1 text-sm text-slate-500">Visit charge and visit allocation stay on the existing configured split. Cash collection remains ₹1,000 until separately approved.</p>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          {Object.entries(settingsForm).map(([key, value]) => (
            <label key={key} className="text-sm">
              {key}
              <input
                className="mt-1 w-full rounded-lg border px-2 py-1"
                value={value}
                onChange={(e) => setSettingsForm((prev) => ({ ...prev, [key]: e.target.value }))}
              />
            </label>
          ))}
        </div>
        <button
          type="button"
          className="mt-3 rounded-lg bg-homigo-primary px-3 py-1 text-sm text-white"
          onClick={() =>
            void post({
              action: "set_settings",
              visit_charge_amount: Number(settingsForm.visit_charge_amount),
              visit_commission_amount: Number(settingsForm.visit_commission_amount),
              visit_worker_earning: Number(settingsForm.visit_worker_earning),
              grace_period_hours: Number(settingsForm.grace_period_hours),
              settlement_timezone: settingsForm.settlement_timezone,
            })
          }
        >
          Save settings version
        </button>
      </section>

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Service commission rules</h2>
        <div className="mt-4 space-y-3">
          {rules.map((rule) => (
            <div key={rule.id} className="flex flex-wrap items-center gap-3">
              <span className="min-w-48 text-sm">{rule.service_id}</span>
              <input
                className="w-24 rounded-lg border px-2 py-1 text-sm"
                value={percentByService[rule.service_id] ?? String(rule.commission_percent)}
                onChange={(e) =>
                  setPercentByService((prev) => ({
                    ...prev,
                    [rule.service_id]: e.target.value,
                  }))
                }
              />
              <span className="text-sm">%</span>
              <button
                type="button"
                className="rounded-lg bg-homigo-primary px-3 py-1 text-sm text-white"
                onClick={() =>
                  void post({
                    action: "set_rule",
                    service_id: rule.service_id,
                    commission_percent: Number(percentByService[rule.service_id] ?? rule.commission_percent),
                  })
                }
              >
                Save new version
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
