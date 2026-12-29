"use client";

import { useCallback, useEffect, useState } from "react";
import { FinanceSubnav } from "@/components/admin/finance/FinanceSubnav";

type Settlement = {
  id: string;
  worker_id: string;
  business_date: string;
  amount_due: number;
  status: string;
};

type Payout = {
  id: string;
  worker_id: string;
  worker_name?: string | null;
  amount: number;
  method: string;
  transaction_ref: string;
  status: string;
  recorded_at: string;
  failure_reason?: string | null;
};

type Profile = {
  worker_id: string;
  worker_name?: string | null;
  preferred_method: string;
  upi_id: string | null;
  bank_account_name: string | null;
  bank_account_last4: string | null;
  bank_ifsc: string | null;
};

function rupee(value: number | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString("en-IN")}`;
}

export default function AdminFinancePayoutsPage() {
  const [payload, setPayload] = useState<Record<string, unknown> | null>(null);
  const [payoutRef, setPayoutRef] = useState<Record<string, string>>({});
  const [failReason, setFailReason] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/finance/payouts", { cache: "no-store" });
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

  if (!payload) return <p className="text-slate-500">Loading payouts…</p>;

  const settlements = (payload.settlements ?? []) as Settlement[];
  const payouts = (payload.payouts ?? []) as Payout[];
  const profiles = (payload.profiles ?? []) as Profile[];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-homigo-primary">Online payout management</h1>
        <p className="mt-2 text-slate-500">
          Record a payout only after the actual transfer is confirmed. Homigo does not initiate bank transfers or enable a payout provider from this screen.
        </p>
      </div>
      <FinanceSubnav />
      {Boolean(payload.schema_unavailable) && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Payout tables are not applied on this database yet.
        </p>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Worker payout details</h2>
        <div className="mt-3 space-y-2 text-sm">
          {profiles.length === 0 && <p className="text-slate-500">No worker payout profiles saved yet.</p>}
          {profiles.map((row) => (
            <p key={row.worker_id}>
              {row.worker_name ?? row.worker_id.slice(0, 8)} · {row.preferred_method} · UPI {row.upi_id ?? "—"} · bank {row.bank_account_name ?? "—"} ****{row.bank_account_last4 ?? ""} · {row.bank_ifsc ?? ""}
            </p>
          ))}
        </div>
      </section>

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Eligible online payables</h2>
        <div className="mt-4 space-y-3">
          {settlements.map((row) => {
            const profile = profiles.find((item) => item.worker_id === row.worker_id);
            return (
              <div key={row.id} className="rounded-xl border p-3 text-sm">
                <p>{row.business_date} · worker {row.worker_id.slice(0, 8)} · {rupee(row.amount_due)}</p>
                <p className="text-slate-500">Pay to {profile?.upi_id ?? profile?.bank_account_last4 ?? "profile not saved"}</p>
                <input
                  className="mt-2 w-full rounded-lg border px-2 py-1"
                  placeholder="Confirmed payout UPI or bank reference"
                  value={payoutRef[row.id] ?? ""}
                  onChange={(e) => setPayoutRef((prev) => ({ ...prev, [row.id]: e.target.value }))}
                />
                <button
                  type="button"
                  className="mt-2 rounded-lg bg-homigo-primary px-3 py-1 text-white"
                  onClick={() =>
                    void post({
                      action: "record_payout",
                      worker_id: row.worker_id,
                      settlement_id: row.id,
                      amount: row.amount_due,
                      method: profile?.preferred_method ?? "upi",
                      transaction_ref: payoutRef[row.id] ?? "",
                    })
                  }
                >
                  Record completed payout
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <section className="rounded-2xl border bg-white p-5">
        <h2 className="text-lg font-semibold">Payout history</h2>
        <div className="mt-4 space-y-3">
          {payouts.map((row) => (
            <div key={row.id} className="rounded-xl border p-3 text-sm">
              <p>{row.worker_name ?? row.worker_id.slice(0, 8)} · {rupee(row.amount)} · {row.method} · {row.transaction_ref} · {row.status}</p>
              <p className="text-slate-500">{row.recorded_at} {row.failure_reason ? `· ${row.failure_reason}` : ""}</p>
              {row.status !== "failed" && (
                <div className="mt-2 flex gap-2">
                  <input
                    className="flex-1 rounded-lg border px-2 py-1"
                    placeholder="Failure or rejection reason"
                    value={failReason[row.id] ?? ""}
                    onChange={(e) => setFailReason((prev) => ({ ...prev, [row.id]: e.target.value }))}
                  />
                  <button
                    type="button"
                    className="rounded-lg bg-red-600 px-3 py-1 text-white"
                    onClick={() => void post({ action: "fail_payout", payout_id: row.id, reason: failReason[row.id] ?? "" })}
                  >
                    Mark failed
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
