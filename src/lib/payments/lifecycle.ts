import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveCustomerNotificationLang } from "@/lib/customers/language";
import {
  customerBookingCancelledMessage,
  customerPaymentCancelledMessage,
  customerPaymentExpiredMessage,
  customerPaymentFailedMessage,
} from "@/lib/customers/messages";
import { notifyCustomerWhatsAppAndSms } from "@/lib/customers/notify";
import { HOMIGO_UPI_PAYMENT_AMOUNT } from "@/lib/whatsapp/homigo-services";
import {
  bookingEligibleForOnlinePayment,
  expectedUpiAmountInr,
  isOnlinePaymentExpired,
  isRetryableOnlinePaymentStatus,
  loadBookingForPayment,
  loadOnlinePaymentRow,
  type OnlinePaymentStatus,
  type PaymentEligibilityError,
} from "./eligibility";

export type PaymentAttemptOutcome = "failed" | "cancelled" | "expired";

async function loadOnlinePayment(supabase: SupabaseClient, bookingId: string) {
  return loadOnlinePaymentRow(supabase, bookingId);
}

async function notifyPaymentOutcome(
  supabase: SupabaseClient,
  input: {
    bookingId: string;
    outcome: PaymentAttemptOutcome;
  },
): Promise<void> {
  const booking = await loadBookingForPayment(supabase, input.bookingId);
  if (!booking?.customer_id) return;

  const { data: customer } = await supabase
    .from("customers")
    .select("id, mobile, preferred_language")
    .eq("id", booking.customer_id)
    .maybeSingle();
  if (!customer?.mobile) return;

  const payment = await loadOnlinePayment(supabase, input.bookingId);
  const lang = resolveCustomerNotificationLang(customer.preferred_language);
  const bookingRef = input.bookingId.replace(/-/g, "").slice(0, 8).toUpperCase();
  const amount = Number(payment?.amount ?? booking.final_amount ?? HOMIGO_UPI_PAYMENT_AMOUNT);
  const type =
    input.outcome === "failed"
      ? "customer_payment_failed"
      : input.outcome === "cancelled"
        ? "customer_payment_cancelled"
        : "customer_payment_expired";
  const body =
    input.outcome === "failed"
      ? customerPaymentFailedMessage(lang, { bookingRef, amount })
      : input.outcome === "cancelled"
        ? customerPaymentCancelledMessage(lang, { bookingRef, amount })
        : customerPaymentExpiredMessage(lang, { bookingRef, amount });

  await notifyCustomerWhatsAppAndSms(supabase, {
    bookingId: input.bookingId,
    customerId: customer.id,
    workerId: booking.worker_id,
    customerMobile: String(customer.mobile),
    notificationType: type,
    whatsappBody: body,
    sms: { kind: "payment", status: input.outcome, ref: bookingRef },
  });
}

export async function markOnlinePaymentAttempt(
  supabase: SupabaseClient,
  input: {
    bookingId: string;
    status: PaymentAttemptOutcome;
    notify?: boolean;
  },
): Promise<{ ok: boolean; already?: boolean; error?: PaymentEligibilityError | "payment_not_found" }> {
  const booking = await loadBookingForPayment(supabase, input.bookingId);
  if (!booking) return { ok: false, error: "booking_not_found" };
  if (String(booking.payment_status ?? "").toLowerCase() === "completed") {
    return { ok: true, already: true };
  }

  const payment = await loadOnlinePayment(supabase, input.bookingId);
  if (!payment?.id) return { ok: false, error: "payment_not_found" };

  const current = String(payment.payment_status ?? "").toLowerCase();
  if (current === input.status) return { ok: true, already: true };
  if (current === "completed") return { ok: true, already: true };
  if (current !== "pending" && !isRetryableOnlinePaymentStatus(current)) {
    return { ok: false, error: "payment_not_pending" };
  }
  if (current !== "pending") {
    return { ok: true, already: true };
  }

  const now = new Date().toISOString();
  await supabase
    .from("booking_online_payments")
    .update({
      payment_status: input.status as OnlinePaymentStatus,
      payment_link_url: null,
      updated_at: now,
    })
    .eq("id", payment.id)
    .eq("payment_status", "pending");

  if (input.notify !== false) {
    await notifyPaymentOutcome(supabase, { bookingId: input.bookingId, outcome: input.status });
  }
  return { ok: true };
}

export async function expireDueOnlinePayments(
  supabase: SupabaseClient,
  now = new Date(),
  options?: { bookingId?: string },
): Promise<{ processed: number; errors: string[] }> {
  const bookingId = options?.bookingId?.trim();
  let pendingQuery = supabase
    .from("booking_online_payments")
    .select("id, booking_id, payment_status, updated_at, expires_at")
    .eq("payment_status", "pending");
  if (bookingId) pendingQuery = pendingQuery.eq("booking_id", bookingId);

  const { data: pending, error } = await pendingQuery;

  const pendingRows = error && /expires_at/i.test(error.message ?? "")
    ? (
        await (() => {
          let fallback = supabase
            .from("booking_online_payments")
            .select("id, booking_id, payment_status, updated_at")
            .eq("payment_status", "pending");
          if (bookingId) fallback = fallback.eq("booking_id", bookingId);
          return fallback;
        })()
      ).data
    : error
      ? null
      : pending;

  if (error && !pendingRows) return { processed: 0, errors: [error.message] };

  let processed = 0;
  const errors: string[] = [];
  const nowMs = now.getTime();

  for (const row of pendingRows ?? []) {
    if (!isOnlinePaymentExpired(row, nowMs)) continue;
    const result = await markOnlinePaymentAttempt(supabase, {
      bookingId: String(row.booking_id),
      status: "expired",
    });
    if (result.ok && !result.already) processed += 1;
    else if (result.error) errors.push(`${row.booking_id}:${result.error}`);
  }

  return { processed, errors };
}

export async function notifyCustomerBookingCancelled(
  supabase: SupabaseClient,
  bookingId: string,
): Promise<void> {
  const booking = await loadBookingForPayment(supabase, bookingId);
  if (!booking?.customer_id) return;
  const { data: customer } = await supabase
    .from("customers")
    .select("id, mobile, preferred_language")
    .eq("id", booking.customer_id)
    .maybeSingle();
  if (!customer?.mobile) return;
  const lang = resolveCustomerNotificationLang(customer.preferred_language);
  const bookingRef = bookingId.replace(/-/g, "").slice(0, 8).toUpperCase();
  const body = customerBookingCancelledMessage(lang, { bookingRef });
  await notifyCustomerWhatsAppAndSms(supabase, {
    bookingId,
    customerId: customer.id,
    workerId: booking.worker_id,
    customerMobile: String(customer.mobile),
    notificationType: "customer_booking_cancelled",
    whatsappBody: body,
    sms: { kind: "booking_cancelled", ref: bookingRef },
  });
}

export {
  bookingEligibleForOnlinePayment,
  expectedUpiAmountInr,
  isOnlinePaymentExpired,
  isRetryableOnlinePaymentStatus,
};
