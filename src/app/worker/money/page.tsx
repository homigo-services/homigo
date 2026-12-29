"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Settlement = {
  id: string;
  business_date: string;
  direction: string;
  status: string;
  amount_due: number;
  amount_submitted?: number | null;
};

type Transaction = {
  id: string;
  booking_ref: string | null;
  service_name: string | null;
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
};

type Payout = {
  id: string;
  amount: number;
  method: string;
  transaction_ref: string;
  status: string;
  recorded_at: string;
  paid_at: string | null;
  worker_acknowledged_at: string | null;
  proof_path: string | null;
};

function rupee(value: number | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString("en-IN")}`;
}

export default function WorkerMoneyPage() {
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [mode, setMode] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [proofs, setProofs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState({
    preferred_method: "upi",
    upi_id: "",
    bank_account_name: "",
    bank_account_last4: "",
    bank_ifsc: "",
  });

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (mode !== "all") params.set("mode", mode);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const res = await fetch(`/api/worker/finance?${params.toString()}`, { credentials: "include" });
    if (res.status === 401) {
      window.location.href = "/worker/login?expired=1";
      return;
    }
    const json = (await res.json()) as Record<string, unknown>;
    setData(json);
    const saved = (json.payout_profile ?? {}) as Record<string, string | null>;
    setProfile({
      preferred_method: String(saved.preferred_method ?? "upi"),
      upi_id: String(saved.upi_id ?? ""),
      bank_account_name: String(saved.bank_account_name ?? ""),
      bank_account_last4: String(saved.bank_account_last4 ?? ""),
      bank_ifsc: String(saved.bank_ifsc ?? ""),
    });
  }, [mode, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const cash = (data?.cash_wallet ?? {}) as Record<string, number>;
  const online = (data?.online_wallet ?? {}) as Record<string, number>;
  const earnings = (data?.earnings ?? {}) as Record<string, number>;
  const settlements = (data?.settlements ?? []) as Settlement[];
  const transactions = (data?.transactions ?? []) as Transaction[];
  const payouts = (data?.payouts ?? []) as Payout[];
  const approvedMethods = ((data?.approved_payout_methods as string[] | undefined) ?? ["upi", "bank_transfer"]).map(
    (item) => item.toLowerCase(),
  );
  const submissions = (data?.submissions ?? []) as Array<{
    settlement_id: string;
    status: string;
    review_note: string | null;
    transaction_ref: string;
  }>;

  const cashOpen = useMemo(
    () =>
      settlements.filter(
        (row) =>
          row.direction === "worker_owes_homigo" &&
          ["open", "rejected", "overdue"].includes(row.status),
      ),
    [settlements],
  );

  async function uploadProof(settlementId: string, file: File | null) {
    if (!file) return;
    const form = new FormData();
    form.set("file", file);
    const res = await fetch("/api/worker/finance/proof", {
      method: "POST",
      credentials: "include",
      body: form,
    });
    const json = (await res.json().catch(() => ({}))) as { proof_path?: string; error?: string };
    if (!res.ok) {
      setError(json.error ?? "Proof upload failed");
      return;
    }
    setProofs((prev) => ({ ...prev, [settlementId]: json.proof_path ?? "" }));
  }

  async function submit(settlement: Settlement, method: "upi" | "bank_transfer") {
    setError(null);
    const res = await fetch("/api/worker/finance", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        settlement_id: settlement.id,
        method,
        amount: Number(amounts[settlement.id] ?? settlement.amount_due),
        transaction_ref: refs[settlement.id] ?? "",
        proof_path: proofs[settlement.id] ?? null,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setError(json.error ?? "Unable to submit settlement");
      return;
    }
    await load();
  }

  async function saveProfile() {
    setError(null);
    const res = await fetch("/api/worker/finance", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save_payout_profile", ...profile }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setError(json.error ?? "Unable to save payout details");
      return;
    }
    await load();
  }

  async function acknowledge(payoutId: string) {
    const res = await fetch("/api/worker/finance", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "acknowledge_payout", payout_id: payoutId }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      setError(json.error ?? "Unable to acknowledge payout");
      return;
    }
    await load();
  }

  if (!data) return <p className="text-zinc-600">Loading money…</p>;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">My Money</h2>
        <p className="text-sm text-zinc-500">
          Cash and online wallets stay separate. Old test payments are not included.
        </p>
      </div>
      {Boolean(data.schema_unavailable) && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Finance schema is not applied yet.
        </p>
      )}
      {Boolean(data.restricted) && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          New booking offers are paused until overdue Homigo commission is verified.
        </p>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}

      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
        <p className="text-xs font-medium uppercase tracking-wide text-amber-800">Cash wallet · You owe Homigo</p>
        <p className="mt-1 text-2xl font-semibold text-amber-950">{rupee(cash.total_commission_outstanding)}</p>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
          <div><dt className="text-zinc-500">Cash collected</dt><dd>{rupee((cash.cash_service_collections ?? 0) + (cash.cash_visit_only_collections ?? 0))}</dd></div>
          <div><dt className="text-zinc-500">Already paid</dt><dd>{rupee(cash.paid_to_homigo)}</dd></div>
          <div><dt className="text-zinc-500">Pending verification</dt><dd>{rupee(cash.pending_verification)}</dd></div>
          <div><dt className="text-zinc-500">Overdue</dt><dd>{rupee(cash.overdue_commission)}</dd></div>
        </dl>
      </section>

      <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
        <p className="text-xs font-medium uppercase tracking-wide text-emerald-800">Online wallet · Homigo owes you</p>
        <p className="mt-1 text-2xl font-semibold text-emerald-950">{rupee(online.total_earnings_payable)}</p>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
          <div><dt className="text-zinc-500">Online collections</dt><dd>{rupee((online.online_service_collections ?? 0) + (online.online_visit_only_collections ?? 0))}</dd></div>
          <div><dt className="text-zinc-500">Already received</dt><dd>{rupee(online.payout_transferred)}</dd></div>
          <div><dt className="text-zinc-500">Your online earning</dt><dd>{rupee((online.service_earnings ?? 0) + (online.visit_only_earnings ?? 0))}</dd></div>
          <div><dt className="text-zinc-500">Pending payout</dt><dd>{rupee(online.pending_payout)}</dd></div>
        </dl>
      </section>

      <section className="rounded-2xl border border-zinc-200 bg-white p-4">
        <h3 className="font-semibold">Earnings summary</h3>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
          <div><dt className="text-zinc-500">Gross service bills</dt><dd>{rupee(earnings.gross_service_earnings)}</dd></div>
          <div><dt className="text-zinc-500">Visit-only earnings</dt><dd>{rupee(earnings.visit_only_earnings)}</dd></div>
          <div><dt className="text-zinc-500">Homigo commission</dt><dd>{rupee(earnings.homigo_commission)}</dd></div>
          <div><dt className="text-zinc-500">Your net earnings</dt><dd>{rupee(earnings.worker_net_earnings)}</dd></div>
          <div><dt className="text-zinc-500">Cash earnings</dt><dd>{rupee(earnings.cash_earnings)}</dd></div>
          <div><dt className="text-zinc-500">Online earnings</dt><dd>{rupee(earnings.online_earnings)}</dd></div>
        </dl>
      </section>

      {Boolean(data.empty) && (
        <p className="rounded-xl border border-zinc-200 bg-white p-4 text-sm text-zinc-600">
          No new wallet transactions yet. Completed jobs after finance activation will appear here.
        </p>
      )}

      <section className="space-y-3">
        <h3 className="font-semibold">Pay Homigo</h3>
        {cashOpen.length === 0 && <p className="text-sm text-zinc-500">No cash commission is waiting for payment.</p>}
        {cashOpen.map((row) => {
          const rejected = submissions.find((item) => item.settlement_id === row.id && item.status === "rejected");
          return (
            <article key={row.id} className="rounded-xl border border-zinc-200 bg-white p-4">
              <p className="font-medium">{row.business_date} · {rupee(row.amount_due)} · {row.status}</p>
              {rejected?.review_note && (
                <p className="mt-1 text-sm text-red-600">Rejected: {rejected.review_note}</p>
              )}
              <input
                className="mt-3 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm"
                placeholder="Amount to pay"
                value={amounts[row.id] ?? String(row.amount_due)}
                onChange={(e) => setAmounts((prev) => ({ ...prev, [row.id]: e.target.value }))}
              />
              <input
                className="mt-2 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm"
                placeholder="UPI or bank transaction reference"
                value={refs[row.id] ?? ""}
                onChange={(e) => setRefs((prev) => ({ ...prev, [row.id]: e.target.value }))}
              />
              <input
                className="mt-2 w-full text-sm"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                onChange={(e) => void uploadProof(row.id, e.target.files?.[0] ?? null)}
              />
              <div className="mt-3 flex gap-2">
                {approvedMethods.includes("upi") && (
                  <button type="button" className="flex-1 rounded-lg bg-emerald-600 px-3 py-2 text-sm text-white" onClick={() => void submit(row, "upi")}>
                    Submit UPI
                  </button>
                )}
                {approvedMethods.includes("bank_transfer") && (
                  <button type="button" className="flex-1 rounded-lg bg-zinc-800 px-3 py-2 text-sm text-white" onClick={() => void submit(row, "bank_transfer")}>
                    Submit bank transfer
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4">
        <h3 className="font-semibold">Payout details</h3>
        <p className="text-sm text-zinc-500">Homigo uses these details only to record a confirmed payout. Bank account numbers are stored as last four digits.</p>
        <select className="w-full rounded-lg border px-3 py-2 text-sm" value={profile.preferred_method} onChange={(e) => setProfile((prev) => ({ ...prev, preferred_method: e.target.value }))}>
          <option value="upi">UPI</option>
          <option value="bank_transfer">Bank transfer</option>
        </select>
        <input className="w-full rounded-lg border px-3 py-2 text-sm" placeholder="UPI ID" value={profile.upi_id} onChange={(e) => setProfile((prev) => ({ ...prev, upi_id: e.target.value }))} />
        <input className="w-full rounded-lg border px-3 py-2 text-sm" placeholder="Bank account name" value={profile.bank_account_name} onChange={(e) => setProfile((prev) => ({ ...prev, bank_account_name: e.target.value }))} />
        <input className="w-full rounded-lg border px-3 py-2 text-sm" placeholder="Account last 4 digits" value={profile.bank_account_last4} onChange={(e) => setProfile((prev) => ({ ...prev, bank_account_last4: e.target.value }))} />
        <input className="w-full rounded-lg border px-3 py-2 text-sm" placeholder="IFSC" value={profile.bank_ifsc} onChange={(e) => setProfile((prev) => ({ ...prev, bank_ifsc: e.target.value }))} />
        <button type="button" className="rounded-lg bg-zinc-800 px-3 py-2 text-sm text-white" onClick={() => void saveProfile()}>
          Save payout details
        </button>
      </section>

      <section className="space-y-3">
        <h3 className="font-semibold">Homigo payouts</h3>
        {payouts.length === 0 && <p className="text-sm text-zinc-500">No online payouts recorded yet.</p>}
        {payouts.map((payout) => (
          <article key={payout.id} className="rounded-xl border border-zinc-200 bg-white p-4 text-sm">
            <p className="font-medium">{rupee(payout.amount)} · {payout.method} · {payout.status}</p>
            <p className="text-zinc-500">Ref {payout.transaction_ref}</p>
            <p className="text-zinc-500">{payout.paid_at ?? payout.recorded_at}</p>
            {!payout.worker_acknowledged_at && (
              <button type="button" className="mt-2 rounded-lg bg-emerald-600 px-3 py-2 text-white" onClick={() => void acknowledge(payout.id)}>
                I received this payout
              </button>
            )}
          </article>
        ))}
      </section>

      <section className="space-y-3">
        <h3 className="font-semibold">Transaction history</h3>
        <div className="flex flex-wrap gap-2">
          {["all", "cash", "online"].map((value) => (
            <button
              key={value}
              type="button"
              className={`rounded-full px-3 py-1 text-sm ${mode === value ? "bg-emerald-700 text-white" : "bg-white border"}`}
              onClick={() => setMode(value)}
            >
              {value}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input type="date" className="rounded-lg border px-2 py-1 text-sm" value={from} onChange={(e) => setFrom(e.target.value)} />
          <input type="date" className="rounded-lg border px-2 py-1 text-sm" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        {transactions.length === 0 && <p className="text-sm text-zinc-500">No transactions in this filter.</p>}
        {transactions.map((row) => (
          <article key={row.id} className="rounded-xl border border-zinc-200 bg-white p-4 text-sm">
            <p className="font-medium">{row.booking_ref ?? row.entry_type} · {rupee(row.amount)}</p>
            <p className="text-zinc-600">{row.service_name ?? "Settlement"} · {row.finance_kind ?? row.entry_type} · {row.payment_mode ?? row.direction}</p>
            <p className="text-zinc-500">Bill {rupee(row.gross_bill)} · Homigo {rupee(row.commission_amount)} · You {rupee(row.worker_earning)}</p>
            <p className="text-zinc-500">{row.occurred_at} · {row.settlement_status ?? "posted"} · {row.payment_reference ?? "no payment ref"} · proof {row.proof_status ?? "n/a"}</p>
          </article>
        ))}
      </section>
    </div>
  );
}
