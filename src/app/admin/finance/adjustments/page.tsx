"use client";

import { useCallback, useEffect, useState } from "react";
import { FinanceSubnav } from "@/components/admin/finance/FinanceSubnav";

function rupee(value: number | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString("en-IN")}`;
}

export default function AdminFinanceAdjustmentsPage() {
  const [payload, setPayload] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refund, setRefund] = useState({ booking_id: "", amount: "", reason: "" });
  const [adjust, setAdjust] = useState({
    worker_id: "",
    booking_id: "",
    settlement_id: "",
    direction: "worker_owes_homigo",
    effect: "reverse",
    amount: "",
    reason: "",
  });

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/finance/adjustments", { cache: "no-store" });
    setPayload((await res.json()) as Record<string, unknown>);
  }, []);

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

  if (!payload) return <p className="text-slate-500">Loading adjustments…</p>;

  const adjustments = (payload.adjustments ?? []) as Array<Record<string, unknown>>;
  const audit = (payload.audit ?? []) as Array<Record<string, unknown>>;
  const workers = (payload.workers ?? []) as Array<{ id: string; worker_code: string; "Full name": string }>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-homigo-primary">Refunds and financial adjustments</h1>
        <p className="mt-2 text-slate-500">
          Posted ledger rows stay immutable. Refunds and corrections write new reversal or adjustment entries with a reason, booking or settlement reference, admin, and timestamp.
        </p>
      </div>
      <FinanceSubnav />
      {error && <p className="text-sm text-red-600">{error}</p>}

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Full or partial refund</h2>
        <div className="mt-3 grid gap-2 md:grid-cols-3">
          <input className="rounded-lg border px-2 py-1 text-sm" placeholder="Booking ID" value={refund.booking_id} onChange={(e) => setRefund((prev) => ({ ...prev, booking_id: e.target.value }))} />
          <input className="rounded-lg border px-2 py-1 text-sm" placeholder="Refund amount, blank for full" value={refund.amount} onChange={(e) => setRefund((prev) => ({ ...prev, amount: e.target.value }))} />
          <input className="rounded-lg border px-2 py-1 text-sm" placeholder="Reason" value={refund.reason} onChange={(e) => setRefund((prev) => ({ ...prev, reason: e.target.value }))} />
        </div>
        <button
          type="button"
          className="mt-3 rounded-lg bg-homigo-primary px-3 py-1 text-sm text-white"
          onClick={() =>
            void post({
              action: "refund",
              booking_id: refund.booking_id,
              amount: refund.amount ? Number(refund.amount) : 0,
              reason: refund.reason,
              idempotency_key: `refund:${refund.booking_id}:${refund.amount || "full"}:${refund.reason}`,
            })
          }
        >
          Post refund reversal
        </button>
      </section>

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Admin-approved adjustment</h2>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          <select className="rounded-lg border px-2 py-1 text-sm" value={adjust.worker_id} onChange={(e) => setAdjust((prev) => ({ ...prev, worker_id: e.target.value }))}>
            <option value="">Select worker</option>
            {workers.map((worker) => (
              <option key={worker.id} value={worker.id}>{worker["Full name"]} · {worker.worker_code}</option>
            ))}
          </select>
          <input className="rounded-lg border px-2 py-1 text-sm" placeholder="Booking ID or leave blank" value={adjust.booking_id} onChange={(e) => setAdjust((prev) => ({ ...prev, booking_id: e.target.value }))} />
          <input className="rounded-lg border px-2 py-1 text-sm" placeholder="Settlement ID if no booking" value={adjust.settlement_id} onChange={(e) => setAdjust((prev) => ({ ...prev, settlement_id: e.target.value }))} />
          <select className="rounded-lg border px-2 py-1 text-sm" value={adjust.direction} onChange={(e) => setAdjust((prev) => ({ ...prev, direction: e.target.value }))}>
            <option value="worker_owes_homigo">Cash wallet</option>
            <option value="homigo_owes_worker">Online wallet</option>
          </select>
          <select className="rounded-lg border px-2 py-1 text-sm" value={adjust.effect} onChange={(e) => setAdjust((prev) => ({ ...prev, effect: e.target.value }))}>
            <option value="reverse">Reversal / decrease outstanding</option>
            <option value="increase">Increase outstanding</option>
          </select>
          <input className="rounded-lg border px-2 py-1 text-sm" placeholder="Amount" value={adjust.amount} onChange={(e) => setAdjust((prev) => ({ ...prev, amount: e.target.value }))} />
          <input className="rounded-lg border px-2 py-1 text-sm md:col-span-2" placeholder="Reason" value={adjust.reason} onChange={(e) => setAdjust((prev) => ({ ...prev, reason: e.target.value }))} />
        </div>
        <button
          type="button"
          className="mt-3 rounded-lg bg-homigo-primary px-3 py-1 text-sm text-white"
          onClick={() =>
            void post({
              action: "adjust",
              worker_id: adjust.worker_id,
              booking_id: adjust.booking_id || null,
              settlement_id: adjust.settlement_id || null,
              direction: adjust.direction,
              effect: adjust.effect,
              amount: Number(adjust.amount),
              reason: adjust.reason,
              idempotency_key: `adjust:${adjust.worker_id}:${adjust.booking_id}:${adjust.settlement_id}:${adjust.amount}:${adjust.reason}:${adjust.effect}`,
            })
          }
        >
          Post adjustment
        </button>
      </section>

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Posted refunds and adjustments</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {adjustments.map((row) => (
            <li key={String(row.id)}>
              {String(row.created_at)} · {rupee(Number(row.amount))} · {String(row.direction)} · {String(row.reason)} · admin {String(row.created_by)} · booking {String(row.booking_id ?? "—")}
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Financial audit trail</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {audit.map((row) => (
            <li key={String(row.id)}>
              {String(row.created_at)} · {String(row.actor_type)} {String(row.actor_id ?? "")} · {String(row.action)} · {String(row.entity_type)}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
