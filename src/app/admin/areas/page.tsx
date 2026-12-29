"use client";

import { useCallback, useEffect, useState } from "react";

interface AreaRow {
  id: string;
  name: string;
  kind: string;
  isActive: boolean;
  isServiceable: boolean;
  pincodes: string[];
}

interface RequestRow {
  id: string;
  enteredName: string;
  pincode: string;
  status: string;
  rejectionReason: string | null;
}

interface AuditRow {
  id: string;
  requestId: string;
  action: string;
  actor: string;
  reason: string | null;
  createdAt: string;
}

export default function AreasPage() {
  const [areas, setAreas] = useState<AreaRow[]>([]);
  const [pending, setPending] = useState<RequestRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [areaName, setAreaName] = useState("");
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch("/api/admin/areas", { cache: "no-store" });
    const json = (await res.json()) as {
      success: boolean;
      message?: string;
      areas?: AreaRow[];
      pending?: RequestRow[];
      audit?: AuditRow[];
    };
    if (!res.ok || !json.success) {
      setError(json.message ?? "Failed to load areas");
      return;
    }
    setAreas(json.areas ?? []);
    setPending(json.pending ?? []);
    setAudit(json.audit ?? []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function post(body: Record<string, unknown>) {
    const res = await fetch("/api/admin/areas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as { success: boolean; message?: string };
    if (!res.ok || !json.success) {
      setError(json.message ?? "Area update failed");
      return;
    }
    await load();
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-homigo-primary">
          Area Management
        </h1>
        <p className="mt-2 text-slate-500">
          Palghar city, PIN 401404, and the agreed Palghar localities are seeded
          in the local catalog. New unlisted localities stay pending until
          approved. This screen does not write hosted Supabase.
        </p>
      </div>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      <section className="rounded-2xl border bg-white p-6">
        <h2 className="text-lg font-semibold text-homigo-primary">
          Approved areas
        </h2>
        {areas.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">
            No approved localities yet. Customers can choose Other Area.
          </p>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {areas.map((area) => (
              <li key={area.id}>
                {area.name} · {area.kind} · PIN {area.pincodes.join(", ")} ·{" "}
                {area.isServiceable ? "serviceable" : "not serviceable"}
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex flex-col gap-2 md:flex-row">
          <input
            className="rounded-lg border px-3 py-2"
            value={areaName}
            onChange={(event) => setAreaName(event.target.value)}
            placeholder="Add approved area name"
          />
          <button
            type="button"
            className="rounded-lg bg-homigo-primary px-4 py-2 text-white"
            onClick={() =>
              post({
                action: "add_area",
                cityId: "city-palghar",
                areaName,
                pincode: "401404",
                serviceable: true,
              })
            }
          >
            Add area
          </button>
        </div>
      </section>

      <section className="rounded-2xl border bg-white p-6">
        <h2 className="text-lg font-semibold text-homigo-primary">
          Pending verification
        </h2>
        {pending.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">
            No pending area requests.
          </p>
        ) : (
          <ul className="mt-3 space-y-4">
            {pending.map((request) => (
              <li key={request.id} className="rounded-xl border p-4">
                <p className="font-medium">
                  {request.enteredName} · {request.pincode}
                </p>
                <div className="mt-3 flex flex-col gap-2 md:flex-row">
                  <button
                    type="button"
                    className="rounded-lg bg-homigo-primary px-4 py-2 text-white"
                    onClick={() =>
                      post({
                        action: "approve",
                        requestId: request.id,
                        serviceable: true,
                      })
                    }
                  >
                    Approve
                  </button>
                  <input
                    className="rounded-lg border px-3 py-2"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="Rejection reason"
                  />
                  <button
                    type="button"
                    className="rounded-lg border px-4 py-2"
                    onClick={() =>
                      post({ action: "reject", requestId: request.id, reason })
                    }
                  >
                    Reject
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border bg-white p-6">
        <h2 className="text-lg font-semibold text-homigo-primary">Audit</h2>
        {audit.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">
            No approval or rejection records yet.
          </p>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {audit.map((row) => (
              <li key={row.id}>
                {row.createdAt} · {row.action} · {row.actor}
                {row.reason ? ` · ${row.reason}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
