import { NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { markBookingPaymentCompleted } from "@/lib/payments/upi-payment";
import {
  isCashOnlyPilotEnabled,
  isRazorpayMockModeEnabled,
  isWhatsappMockSendEnabled,
} from "@/lib/env/runtime";
import { notifyCustomerUpiPaymentSuccess } from "@/lib/payments/customer-paid-notify";
import { mockRazorpayEventId, mockRazorpayPaymentId } from "@/lib/payments/mock-ids";
import { HOMIGO_UPI_PAYMENT_AMOUNT } from "@/lib/whatsapp/homigo-services";

function isMockPayAllowed(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  return isRazorpayMockModeEnabled() || isWhatsappMockSendEnabled();
}

/** Dev-only mock UPI completion — never available in production. */
export async function GET(request: Request) {
  if (isCashOnlyPilotEnabled()) {
    return NextResponse.json({ ok: false, error: "cash_only_pilot" }, { status: 403 });
  }
  if (!isMockPayAllowed()) {
    return NextResponse.json({ ok: false, error: "mock_disabled" }, { status: 403 });
  }

  const ref = new URL(request.url).searchParams.get("ref");
  if (!ref) {
    return NextResponse.json({ ok: false, error: "ref required" }, { status: 400 });
  }

  const supabase = createSupabaseServiceClient();
  const { data: booking } = await supabase
    .from("booking")
    .select("final_amount, otp_verified")
    .eq("id", ref)
    .maybeSingle();

  const amountInr = Number(booking?.final_amount) || HOMIGO_UPI_PAYMENT_AMOUNT;
  const result = await markBookingPaymentCompleted(supabase, {
    bookingId: ref,
    providerPaymentId: mockRazorpayPaymentId(ref, "link"),
    webhookEventId: mockRazorpayEventId(ref, "link"),
    amountPaise: Math.round(amountInr * 100),
    currency: "INR",
  });

  if (result.ok) {
    await notifyCustomerUpiPaymentSuccess(supabase, {
      bookingId: ref,
      alreadyCompleted: result.alreadyCompleted,
    });
  }

  return NextResponse.json({
    ok: result.ok,
    booking_id: ref,
    already: result.alreadyCompleted,
    error: result.error,
  });
}
