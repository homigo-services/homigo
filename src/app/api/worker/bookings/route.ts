import { NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { fixtureWorkerBookings, isUiFixtureMode } from "@/lib/dev/ui-fixture";
import { requireWorkerApiSession } from "@/lib/workers/auth";
import { formatIsoAsDdMmYyyy } from "@/lib/whatsapp/slots";
import { resolveCollectableAmount } from "@/lib/finance/collectable";

export async function GET(request: Request) {
  if (isUiFixtureMode()) {
    return NextResponse.json({ ok: true, bookings: fixtureWorkerBookings });
  }
  try {
    const supabase = createSupabaseServiceClient();
    const auth = await requireWorkerApiSession(supabase, request);
    if (!auth.ok) return auth.response;
    const workerId = auth.workerId;

    const full = await supabase
      .from("booking")
      .select(
        "id, booking_status, payment_status, service_date, service_time_slot, final_amount, base_amount, lead_charge, worker_earning, sevice_request_id, otp_verified, completion_otp_hash, otp_expires_at, otp_attempts, Payment_mode, visit_only_requested_at, visit_only_customer_confirmed_at",
      )
      .eq("worker_id", workerId)
      .order("created_at", { ascending: false })
      .limit(30);
    const fallback = full.error
      ? await supabase
          .from("booking")
          .select(
            "id, booking_status, payment_status, service_date, service_time_slot, final_amount, base_amount, lead_charge, worker_earning, sevice_request_id, otp_verified, completion_otp_hash, otp_expires_at, otp_attempts, Payment_mode",
          )
          .eq("worker_id", workerId)
          .order("created_at", { ascending: false })
          .limit(30)
      : full;
    const bookings = fallback.data;

    const now = Date.now();
    const rows = [];
    for (const b of bookings ?? []) {
      const { data: sr } = await supabase
        .from("service-request")
        .select("service_type, area, preferred_time_slot")
        .eq("id", b.sevice_request_id)
        .maybeSingle();

      const otpPending =
        !b.otp_verified &&
        Boolean(b.completion_otp_hash) &&
        (b.otp_attempts ?? 0) < 5 &&
        b.otp_expires_at &&
        new Date(String(b.otp_expires_at)).getTime() > now;

      const visitOnlyConfirmed = Boolean(
        (b as { visit_only_customer_confirmed_at?: string | null }).visit_only_customer_confirmed_at,
      );
      const collectable = await resolveCollectableAmount(supabase, {
        final_amount: b.final_amount,
        base_amount: (b as { base_amount?: number | null }).base_amount,
        lead_charge: (b as { lead_charge?: number | null }).lead_charge,
        visit_only_customer_confirmed_at: visitOnlyConfirmed
          ? String((b as { visit_only_customer_confirmed_at?: string | null }).visit_only_customer_confirmed_at)
          : null,
      });
      const active =
        b.booking_status === "assigned" || b.booking_status === "in_progress";

      rows.push({
        id: b.id,
        booking_status: b.booking_status,
        payment_status: b.payment_status,
        service_date: b.service_date
          ? formatIsoAsDdMmYyyy(String(b.service_date))
          : null,
        time_slot: sr?.preferred_time_slot ?? b.service_time_slot,
        service_type: sr?.service_type,
        area: sr?.area,
        final_amount: collectable || b.final_amount,
        worker_earning: await (async () => {
          const snap = await supabase
            .from("booking_financial_snapshots")
            .select("worker_earning_amount")
            .eq("booking_id", b.id)
            .maybeSingle();
          if (snap.data?.worker_earning_amount != null) {
            return Number(snap.data.worker_earning_amount);
          }
          return null;
        })(),
        otp_verified: Boolean(b.otp_verified),
        otp_pending: otpPending,
        payment_mode: b.Payment_mode,
        visit_only_requested: Boolean(
          (b as { visit_only_requested_at?: string | null }).visit_only_requested_at,
        ),
        visit_only_confirmed: visitOnlyConfirmed,
        can_request_otp: !b.otp_verified && !visitOnlyConfirmed && active,
        can_request_visit_only:
          !b.otp_verified &&
          !visitOnlyConfirmed &&
          active &&
          String(b.payment_status ?? "") !== "completed",
        can_verify_otp: otpPending && !visitOnlyConfirmed,
        can_confirm_cash:
          (Boolean(b.otp_verified) || visitOnlyConfirmed) &&
          String(b.Payment_mode ?? "").toLowerCase() === "cash" &&
          String(b.payment_status ?? "") === "pending",
      });
    }

    return NextResponse.json({ ok: true, bookings: rows });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Server error" },
      { status: 500 },
    );
  }
}
