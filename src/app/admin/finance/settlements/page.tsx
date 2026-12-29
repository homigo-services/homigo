"use client";

import { useCallback, useEffect, useState } from "react";
import { FinanceSubnav } from "@/components/admin/finance/FinanceSubnav";

type Settlement = {
  id: string;
  worker_id: string;
  business_date: string;
  direction: string;
  status: string;
  amount_due: number;
};

type Submission = {
  id: string;
  settlement_id: string;
  worker_id: string;
  method: string;
  amount: number;
  transaction_ref: string;
  proof_path: string | null;
  status: string;
  review_note: string | null;
};

function rupee(value: number | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString("en-IN")}`;
}

export default function AdminFinanceSettlementsPage() {
  const [payload, setPayload] = useState<Record<string, unknown> | null>(null);
  const [rejectNote, setRejectNote] = useState<Record<string, string>>({});
  const [manualRef, setManualRef] = useState<Record<string, string>>({});
  const [manualNote, setManualNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/finance", { cache: "no-store" });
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

  async function openProof(path: string) {
    const res = await fetch(`/api/admin/finance?proof_path=${encodeURIComponent(path)}`);
    const json = (await res.json()) as { url?: string };
    if (json.url) window.open(json.url, "_blank", "noopener,noreferrer");
  }

  if (!payload) return <p className="text-slate-500">Loading settlements…</p>;

  const settlements = (payload.settlements ?? []) as Settlement[];
  const submissions = (payload.submissions ?? []) as Submission[];
  const workers = (payload.workers ?? []) as Array<{ worker_id: string; worker_name: string; worker_code: string }>;
  const workerName = (id: string) => {
    const worker = workers.find((row) => row.worker_id === id);
    return worker ? `${worker.worker_name} · ${worker.worker_code}` : id.slice(0, 8);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-homigo-primary">Cash settlement management</h1>
        <p className="mt-2 text-slate-500">
          Review the worker reference and uploaded proof, then confirm the actual bank or UPI credit independently before approving. A screenshot is supporting evidence only.
        </p>
      </div>
      <FinanceSubnav />
      {error && <p className="text-sm text-red-600">{error}</p>}

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Pending settlement requests</h2>
        <div className="mt-4 space-y-3">
          {submissions.map((row) => (
            <div key={row.id} className="rounded-xl border p-3 text-sm">
              <p>{workerName(row.worker_id)} · {row.method} · {rupee(row.amount)} · {row.transaction_ref} · {row.status}</p>
              {row.proof_path && (
                <button type="button" className="mt-2 text-homigo-primary underline" onClick={() => void openProof(row.proof_path!)}>
                  View uploaded proof
                </button>
              )}
              {row.status === "submitted" && (
                <div className="mt-2 space-y-2">
                  <input
                    className="w-full rounded-lg border px-2 py-1"
                    placeholder="Rejection reason"
                    value={rejectNote[row.settlement_id] ?? ""}
                    onChange={(e) => setRejectNote((prev) => ({ ...prev, [row.settlement_id]: e.target.value }))}
                  />
                  <div className="flex gap-2">
                    <button type="button" className="rounded-lg bg-emerald-600 px-3 py-1 text-white" onClick={() => void post({ action: "verify", settlement_id: row.settlement_id })}>
                      Approve after bank/UPI confirmation
                    </button>
                    <button
                      type="button"
                      className="rounded-lg bg-red-600 px-3 py-1 text-white"
                      onClick={() => void post({ action: "reject", settlement_id: row.settlement_id, note: rejectNote[row.settlement_id] ?? "" })}
                    >
                      Reject
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Manual verified cash settlement</h2>
        <p className="mt-1 text-sm text-slate-500">Enter the actual UPI or bank reference. Homigo does not generate a payment reference.</p>
        <input
          className="mt-3 w-full rounded-lg border px-2 py-1 text-sm"
          placeholder="Evidence note"
          value={manualNote}
          onChange={(e) => setManualNote(e.target.value)}
        />
        {settlements
          .filter((row) => row.direction === "worker_owes_homigo" && ["open", "overdue", "rejected"].includes(row.status))
          .map((row) => (
            <div key={row.id} className="mt-3 rounded-xl border p-3 text-sm">
              <p>{workerName(row.worker_id)} · {row.business_date} · {rupee(row.amount_due)}</p>
              <input
                className="mt-2 w-full rounded-lg border px-2 py-1"
                placeholder="Actual UPI or bank transaction reference"
                value={manualRef[row.id] ?? ""}
                onChange={(e) => setManualRef((prev) => ({ ...prev, [row.id]: e.target.value }))}
              />
              <button
                type="button"
                className="mt-2 rounded-lg border px-3 py-1"
                onClick={() =>
                  void post({
                    action: "manual_settlement",
                    settlement_id: row.id,
                    amount: row.amount_due,
                    method: "upi",
                    transaction_ref: manualRef[row.id] ?? "",
                    note: manualNote,
                  })
                }
              >
                Record verified settlement
              </button>
            </div>
          ))}
      </section>
    </div>
  );
}
