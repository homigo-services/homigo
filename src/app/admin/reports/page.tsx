"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { BookingListItem } from "@/lib/bookings/queries";
import { formatCurrency, shortBookingId } from "@/lib/bookings/helpers";
import { isUiFixtureClient } from "@/lib/dev/ui-fixture";
import { getWorkersClient } from "@/lib/workers/client-api";

function isCollected(status: string | null | undefined): boolean {
  const value = String(status ?? "").toLowerCase();
  return value === "paid" || value === "completed";
}

export default function ReportsPage() {
  const [bookings, setBookings] = useState<BookingListItem[]>([]);
  const [workerCount, setWorkerCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [workerError, setWorkerError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const bookingRes = await fetch("/api/bookings", { cache: "no-store" });
      const workers = isUiFixtureClient()
        ? { data: [{ id: "fixture-worker-1" }], error: null }
        : await getWorkersClient();
      const json = (await bookingRes.json()) as {
        success?: boolean;
        message?: string;
        bookings?: BookingListItem[];
      };
      if (!bookingRes.ok || !json.success) {
        setError(json.message ?? "Failed to load reports");
        setBookings([]);
      } else {
        setBookings(json.bookings ?? []);
      }
      if (workers.error) {
        setWorkerCount(null);
        setWorkerError(workers.error);
      } else {
        setWorkerCount(workers.data?.length ?? 0);
        setWorkerError(null);
      }
    } catch {
      setError("Failed to load reports");
      setBookings([]);
      setWorkerCount(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const stats = useMemo(() => {
    const collected = bookings.filter((row) => isCollected(row.payment_status));
    const customers = new Set(bookings.map((row) => row.customer_mobile).filter(Boolean));
    return {
      collectedAmount: collected.reduce((sum, row) => sum + Number(row.final_amount ?? 0), 0),
      bookingCount: bookings.length,
      customerCount: customers.size,
      pendingCount: bookings.filter((row) => row.payment_status === "pending").length,
    };
  }, [bookings]);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-homigo-primary">Reports</h1>
        <p className="mt-2 text-slate-500">
          Counts from live bookings and workers. Collected amounts come from each booking bill, including visit-only charges.
        </p>
      </div>

      {loading ? <p className="text-slate-500">Loading reports…</p> : null}
      {error ? <p className="text-red-600">{error}</p> : null}
      {workerError ? <p className="text-red-600">{workerError}</p> : null}

      {!loading && !error ? (
        <div className="grid gap-4 md:grid-cols-4">
          <div className="rounded-2xl border bg-white p-5">
            <p className="text-sm text-slate-500">Collected cash</p>
            <p className="mt-2 text-2xl font-semibold">{formatCurrency(stats.collectedAmount)}</p>
          </div>
          <div className="rounded-2xl border bg-white p-5">
            <p className="text-sm text-slate-500">Bookings</p>
            <p className="mt-2 text-2xl font-semibold">{stats.bookingCount}</p>
          </div>
          <div className="rounded-2xl border bg-white p-5">
            <p className="text-sm text-slate-500">Workers</p>
            <p className="mt-2 text-2xl font-semibold">{workerCount ?? "—"}</p>
          </div>
          <div className="rounded-2xl border bg-white p-5">
            <p className="text-sm text-slate-500">Customers with bookings</p>
            <p className="mt-2 text-2xl font-semibold">{stats.customerCount}</p>
          </div>
        </div>
      ) : null}

      {!loading && !error && bookings.length === 0 ? (
        <p className="text-slate-500">No bookings yet. Reports stay empty until a real booking exists.</p>
      ) : null}

      {!loading && bookings.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-y-3 text-sm">
            <thead>
              <tr className="text-left text-slate-500">
                <th className="px-4 py-3">Booking</th>
                <th className="px-4 py-3">Service</th>
                <th className="px-4 py-3">Payment</th>
                <th className="px-4 py-3">Amount</th>
                <th className="px-4 py-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {bookings.map((row) => (
                <tr key={row.id} className="bg-white">
                  <td className="px-4 py-3">
                    <Link href={`/admin/bookings/${row.id}`} className="font-medium text-homigo-primary">
                      {shortBookingId(row.id)}
                    </Link>
                  </td>
                  <td className="px-4 py-3">{row.service_type}</td>
                  <td className="px-4 py-3">{row.payment_status}</td>
                  <td className="px-4 py-3">{formatCurrency(row.final_amount)}</td>
                  <td className="px-4 py-3">{row.booking_status}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-slate-500">{stats.pendingCount} payments still pending.</p>
        </div>
      ) : null}
    </div>
  );
}
