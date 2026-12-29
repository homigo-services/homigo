"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

function rupee(value: number | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString("en-IN")}`;
}

export function WorkerFinanceSummary({ workerId }: { workerId: string }) {
  const [data, setData] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await fetch(`/api/admin/finance/workers/${workerId}`, { cache: "no-store" });
      setData((await res.json()) as Record<string, unknown>);
    })();
  }, [workerId]);

  if (!data) return <p className="text-sm text-slate-500">Loading financial summary…</p>;
  if (data.schema_unavailable) {
    return <p className="text-sm text-amber-800">Finance schema is not applied yet.</p>;
  }

  const transactions = (data.transactions ?? []) as Array<Record<string, unknown>>;
  const cards = [
    ["Completed bookings", String(data.completed_bookings ?? 0), false],
    ["Total cash collected", rupee(Number(data.cash_collected)), true],
    ["Cash commission outstanding", rupee(Number(data.cash_commission_outstanding)), true],
    ["Total online earnings", rupee(Number(data.online_earnings)), true],
    ["Online payable", rupee(Number(data.online_payable)), true],
    ["Settlements submitted", String(data.settlements_submitted ?? 0), false],
    ["Verified settlements", String(data.settlements_verified ?? 0), false],
    ["Payouts completed", rupee(Number(data.payouts_completed)), true],
    ["Pending payouts", rupee(Number(data.payouts_pending)), true],
  ] as const;

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-500">Cash and online balances stay separate. Open a figure to review the underlying ledger.</p>
      <div className="grid gap-3 md:grid-cols-3">
        {cards.map(([label, value]) => (
          <Link
            key={label}
            href={`/admin/finance/transactions?worker_id=${workerId}`}
            className="rounded-xl border p-3"
          >
            <p className="text-xs text-slate-500">{label}</p>
            <p className="mt-1 text-lg font-semibold">{value}</p>
          </Link>
        ))}
      </div>
      <div>
        <h3 className="font-semibold">Financial transaction history</h3>
        <ul className="mt-2 space-y-1 text-sm">
          {transactions.slice(0, 20).map((row) => (
            <li key={String(row.id)}>
              <Link href={`/admin/finance/transactions/${row.id}`} className="text-homigo-primary underline">
                {String(row.booking_ref ?? row.entry_type)} · {rupee(Number(row.amount))} · {String(row.occurred_at)}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
