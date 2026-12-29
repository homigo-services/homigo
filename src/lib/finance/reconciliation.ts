import type { SupabaseClient } from "@supabase/supabase-js";
import { loadFinanceSettings } from "./settings";

export async function buildFinanceReconciliation(supabase: SupabaseClient) {
  const settings = await loadFinanceSettings(supabase);
  const activatedAt = settings.activated_at;
  const [snapshotsRes, ledgerRes, settlementsRes, submissionsRes, payoutsRes, bookingsRes] =
    await Promise.all([
      supabase.from("booking_financial_snapshots").select("*"),
      supabase.from("worker_commission_ledger").select("*"),
      supabase.from("worker_daily_settlements").select("*"),
      supabase.from("worker_settlement_submissions").select("*"),
      supabase.from("worker_payouts").select("*"),
      supabase
        .from("booking")
        .select("id, booking_status, payment_status, Payment_mode, payment_received_at, worker_id, final_amount, finance_kind"),
    ]);

  const snapshots = snapshotsRes.data ?? [];
  const ledger = ledgerRes.data ?? [];
  const settlements = settlementsRes.data ?? [];
  const submissions = submissionsRes.data ?? [];
  const payouts = payoutsRes.data ?? [];
  const bookings = (bookingsRes.data ?? []).filter((row) => {
    if (!activatedAt || !row.payment_received_at) return false;
    return String(row.payment_received_at) >= activatedAt;
  });

  const snapshotByBooking = new Map(snapshots.map((row) => [String(row.booking_id), row]));
  const issues: Array<{ type: string; booking_id?: string; detail: string }> = [];

  for (const booking of bookings) {
    const paid =
      String(booking.booking_status) === "completed" &&
      ["completed", "paid"].includes(String(booking.payment_status));
    if (!paid) continue;
    const snap = snapshotByBooking.get(String(booking.id));
    if (!snap) {
      issues.push({
        type: "missing_snapshot",
        booking_id: String(booking.id),
        detail: "Completed post-activation booking has no financial snapshot",
      });
      continue;
    }
    if (Number(snap.customer_bill_amount) !== Number(booking.final_amount ?? snap.customer_bill_amount)) {
      issues.push({
        type: "amount_mismatch",
        booking_id: String(booking.id),
        detail: "Booking bill does not match snapshot bill",
      });
    }
    const expectedDirection =
      String(snap.payment_mode) === "cash" ? "worker_owes_homigo" : "homigo_owes_worker";
    const collection = ledger.find(
      (row) =>
        String(row.booking_id) === String(booking.id) &&
        ["commission_due", "earning_due"].includes(String(row.entry_type)),
    );
    if (!collection) {
      issues.push({
        type: "missing_snapshot",
        booking_id: String(booking.id),
        detail: "Snapshot exists without a collection ledger row",
      });
    } else if (String(collection.direction) !== expectedDirection) {
      issues.push({
        type: "incorrect_direction",
        booking_id: String(booking.id),
        detail: "Ledger direction does not match payment mode",
      });
    }
  }

  const collectionKeys = ledger
    .filter((row) => ["commission_due", "earning_due"].includes(String(row.entry_type)))
    .map((row) => String(row.booking_id));
  const duplicateCollections = collectionKeys.filter(
    (id, index) => collectionKeys.indexOf(id) !== index,
  );
  for (const bookingId of new Set(duplicateCollections)) {
    issues.push({
      type: "duplicate_collection",
      booking_id: bookingId,
      detail: "More than one collection ledger row for the same booking",
    });
  }

  const submissionRefs = submissions.map((row) => `${row.method}:${row.transaction_ref}`);
  for (const ref of new Set(submissionRefs.filter((value, index) => submissionRefs.indexOf(value) !== index))) {
    issues.push({ type: "duplicate_settlement", detail: `Duplicate settlement reference ${ref}` });
  }

  const payoutRefs = payouts.map((row) => `${row.method}:${row.transaction_ref}`);
  for (const ref of new Set(payoutRefs.filter((value, index) => payoutRefs.indexOf(value) !== index))) {
    issues.push({ type: "duplicate_payout", detail: `Duplicate payout reference ${ref}` });
  }

  for (const submission of submissions.filter((row) => row.status === "submitted")) {
    issues.push({
      type: "unverified_transaction",
      detail: `Settlement submission ${submission.id} is waiting for admin verification`,
    });
  }

  return {
    activated_at: activatedAt ?? null,
    snapshot_count: snapshots.length,
    post_activation_completed_bookings: bookings.filter(
      (row) =>
        String(row.booking_status) === "completed" &&
        ["completed", "paid"].includes(String(row.payment_status)),
    ).length,
    settlement_count: settlements.length,
    payout_count: payouts.length,
    issues,
  };
}
