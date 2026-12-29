"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { FinanceSubnav } from "@/components/admin/finance/FinanceSubnav";

function rupee(value: number | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString("en-IN")}`;
}

export default function AdminFinanceTransactionDetailPage() {
  const params = useParams<{ id: string }>();
  const [payload, setPayload] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await fetch(`/api/admin/finance/transactions/${params.id}`, { cache: "no-store" });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setError(String(json.error ?? "Transaction not found"));
        return;
      }
      setPayload(json);
    })();
  }, [params.id]);

  if (error) return <p className="text-red-600">{error}</p>;
  if (!payload) return <p className="text-slate-500">Loading transaction…</p>;

  const tx = (payload.transaction ?? {}) as Record<string, unknown>;
  const history = (payload.history ?? []) as Array<Record<string, unknown>>;
  const adjustments = (payload.adjustments ?? []) as Array<Record<string, unknown>>;
  const audit = (payload.audit ?? []) as Array<Record<string, unknown>>;

  return (
    <div className="space-y-6">
      <Link href="/admin/finance/transactions" className="text-sm text-homigo-primary underline">← All transactions</Link>
      <h1 className="text-3xl font-bold text-homigo-primary">Transaction history</h1>
      <FinanceSubnav />
      <section className="rounded-2xl border bg-white p-5 text-sm">
        <p>Transaction {String(tx.id ?? "")}</p>
        <p>Booking {String(tx.booking_ref ?? "—")} · {String(tx.booking_id ?? "")}</p>
        <p>Customer {String(tx.customer_name ?? "—")} {String(tx.customer_mobile_masked ?? "")}</p>
        <p>Worker {String(tx.worker_name ?? "—")} · {String(tx.worker_code ?? "")}</p>
        <p>Service {String(tx.service_name ?? "—")} · {String(tx.payment_mode ?? "—")}</p>
        <p>Gross {rupee(Number(tx.gross_amount))} · Commission {rupee(Number(tx.commission_amount))} · Worker {rupee(Number(tx.worker_earning))}</p>
        <p>{String(tx.occurred_at ?? "")} · payment {String(tx.payment_status ?? "—")} · settlement {String(tx.settlement_status ?? "—")} · payout {String(tx.payout_status ?? "—")}</p>
        <p>Reference {String(tx.payment_reference ?? "—")} · adjustment {String(tx.related_adjustment ?? "none")}</p>
      </section>
      <section className="rounded-2xl border bg-white p-5">
        <h2 className="font-semibold">Ledger history</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {history.map((row) => (
            <li key={String(row.id)}>{String(row.occurred_at)} · {String(row.entry_type)} · {String(row.direction)} · {rupee(Number(row.amount))}</li>
          ))}
        </ul>
      </section>
      <section className="rounded-2xl border bg-white p-5">
        <h2 className="font-semibold">Related refunds and adjustments</h2>
        {adjustments.length === 0 ? <p className="mt-2 text-sm text-slate-500">None</p> : (
          <ul className="mt-3 space-y-2 text-sm">
            {adjustments.map((row) => (
              <li key={String(row.id)}>{String(row.created_at)} · {rupee(Number(row.amount))} · {String(row.reason)} · {String(row.created_by)}</li>
            ))}
          </ul>
        )}
      </section>
      <section className="rounded-2xl border bg-white p-5">
        <h2 className="font-semibold">Audit trail</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {audit.map((row) => (
            <li key={String(row.id)}>{String(row.created_at)} · {String(row.actor_type)} {String(row.actor_id ?? "")} · {String(row.action)}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
