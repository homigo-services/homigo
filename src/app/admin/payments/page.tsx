"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { BookingListItem } from "@/lib/bookings/queries";
import { formatCurrency, shortBookingId } from "@/lib/bookings/helpers";

function isCollected(status: string | null | undefined): boolean {
  const value = String(status ?? "").toLowerCase();
  return value === "paid" || value === "completed";
}

export default function PaymentsPage() {
  const [bookings, setBookings] = useState<BookingListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/bookings", { cache: "no-store" });
      const json = (await res.json()) as {
        success?: boolean;
        message?: string;
        bookings?: BookingListItem[];
      };
      if (!res.ok || !json.success) {
        setError(json.message ?? "Failed to load payments");
        setBookings([]);
      } else {
        setBookings(json.bookings ?? []);
      }
    } catch {
      setError("Failed to load payments");
      setBookings([]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const stats = useMemo(() => {
    const collected = bookings.filter((row) => isCollected(row.payment_status));
    const pending = bookings.filter((row) => row.payment_status === "pending");
    return {
      collectedCount: collected.length,
      pendingCount: pending.length,
      collectedAmount: collected.reduce((sum, row) => sum + Number(row.final_amount ?? 0), 0),
    };
  }, [bookings]);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-homigo-primary">Payments</h1>
        <p className="mt-2 text-slate-500">
          Payments recorded on real bookings. Collected amounts follow the visit-only charge or the approved service bill.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <div className="rounded-2xl border bg-white p-5">
          <p className="text-sm text-slate-500">Collected</p>
          <p className="mt-2 text-2xl font-semibold">{formatCurrency(stats.collectedAmount)}</p>
        </div>
        <div className="rounded-2xl border bg-white p-5">
          <p className="text-sm text-slate-500">Completed payments</p>
          <p className="mt-2 text-2xl font-semibold">{stats.collectedCount}</p>
        </div>
        <div className="rounded-2xl border bg-white p-5">
          <p className="text-sm text-slate-500">Pending payments</p>
          <p className="mt-2 text-2xl font-semibold">{stats.pendingCount}</p>
        </div>
      </div>

      {loading ? <p className="text-slate-500">Loading payments…</p> : null}
      {error ? <p className="text-red-600">{error}</p> : null}
      {!loading && !error && bookings.length === 0 ? (
        <p className="text-slate-500">No bookings yet.</p>
      ) : null}

      {!loading && bookings.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-y-3 text-sm">
            <thead>
              <tr className="text-left text-slate-500">
                <th className="px-4 py-3">Booking</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Worker</th>
                <th className="px-4 py-3">Amount</th>
                <th className="px-4 py-3">Mode</th>
                <th className="px-4 py-3">Payment</th>
                <th className="px-4 py-3">Booking status</th>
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
                  <td className="px-4 py-3">{row.customer_name}</td>
                  <td className="px-4 py-3">{row.worker_name || "Not assigned"}</td>
                  <td className="px-4 py-3">{formatCurrency(row.final_amount)}</td>
                  <td className="px-4 py-3">{row.Payment_mode || "cash"}</td>
                  <td className="px-4 py-3">{row.payment_status}</td>
                  <td className="px-4 py-3">{row.booking_status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
