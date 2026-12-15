import { NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { verifyCronSecret } from "@/lib/cron/auth";
import { isCashOnlyPilotEnabled, isRazorpayMockModeEnabled } from "@/lib/env/runtime";
import { markOnlinePaymentAttempt } from "@/lib/payments/lifecycle";
import { mockRazorpayEventId, mockRazorpayPaymentId } from "@/lib/payments/mock-ids";
import { notifyCustomerUpiPaymentSuccess } from "@/lib/payments/customer-paid-notify";
import { markBookingPaymentCompleted } from "@/lib/payments/upi-payment";
import { HOMIGO_UPI_PAYMENT_AMOUNT } from "@/lib/whatsapp/homigo-services";

type MockOutcome = "success" | "failure" | "cancelled" | "expired";

function isMockSimulateAllowed(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  return isRazorpayMockModeEnabled();
}

/** Staging/dev-only payment outcome simulator. Requires CRON_SECRET. Never live in production. */
export async function POST(request: Request) {
  if (isCashOnlyPilotEnabled()) {
    return NextResponse.json({ ok: false, error: "cash_only_pilot" }, { status: 403 });
  }
  if (!isMockSimulateAllowed()) {
    return NextResponse.json({ ok: false, error: "mock_disabled" }, { status: 403 });
  }
  if (!verifyCronSecret(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    bookingId?: string;
    outcome?: MockOutcome;
  };
  const bookingId = String(body.bookingId ?? "").trim();
  const outcome = body.outcome;
  if (!bookingId || !outcome) {
    return NextResponse.json({ ok: false, error: "bookingId_and_outcome_required" }, { status: 400 });
  }

  const supabase = createSupabaseServiceClient();

  if (outcome === "success") {
    const { data: booking } = await supabase
      .from("booking")
      .select("final_amount")
      .eq("id", bookingId)
      .maybeSingle();
    const amountInr = Number(booking?.final_amount) || HOMIGO_UPI_PAYMENT_AMOUNT;
    const result = await markBookingPaymentCompleted(supabase, {
      bookingId,
      providerPaymentId: mockRazorpayPaymentId(bookingId, "sim"),
      webhookEventId: mockRazorpayEventId(bookingId, "sim"),
      amountPaise: Math.round(amountInr * 100),
      currency: "INR",
    });
    if (result.ok) {
      await notifyCustomerUpiPaymentSuccess(supabase, {
        bookingId,
        alreadyCompleted: result.alreadyCompleted,
      });
    }
    return NextResponse.json({
      ok: result.ok,
      already: result.alreadyCompleted ?? false,
      error: result.error,
    });
  }

  if (outcome === "failure" || outcome === "cancelled" || outcome === "expired") {
    const result = await markOnlinePaymentAttempt(supabase, {
      bookingId,
      status: outcome === "failure" ? "failed" : outcome,
    });
    return NextResponse.json({
      ok: result.ok,
      already: result.already ?? false,
      error: result.error,
    });
  }

  return NextResponse.json({ ok: false, error: "unsupported_outcome" }, { status: 400 });
}
