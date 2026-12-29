import type { SupabaseClient } from "@supabase/supabase-js";
import { isCashOnlyPilotEnabled, isRazorpayMockModeEnabled } from "@/lib/env/runtime";
import { HOMIGO_UPI_PAYMENT_AMOUNT } from "@/lib/whatsapp/homigo-services";
import {
  assertPaymentAmountAndCurrency,
  bookingEligibleForOnlinePayment,
  expectedUpiAmountInr,
  isCancelledServiceRequestStatus,
  isOnlinePaymentExpired,
  isRetryableOnlinePaymentStatus,
  loadBookingForPayment,
  loadOnlinePaymentRow,
  paymentExpiresAt,
  type PaymentEligibilityError,
} from "./eligibility";
import { mockRazorpayOrderId } from "./mock-ids";
import { createRazorpayPaymentLink } from "./razorpay";

export type PaymentCompletionError = PaymentEligibilityError;

export async function initiateUpiPaymentForBooking(
  supabase: SupabaseClient,
  input: {
    bookingId: string;
    customerMobile: string;
    amountInr?: number;
    customerId?: string;
  },
): Promise<{ ok: boolean; paymentLinkUrl?: string; orderId?: string; error?: string }> {
  if (isCashOnlyPilotEnabled()) {
    return { ok: false, error: "cash_only_pilot" };
  }

  const booking = await loadBookingForPayment(supabase, input.bookingId);
  if (!booking) {
    return { ok: false, error: "Booking not found" };
  }

  if (input.customerId && String(booking.customer_id) !== String(input.customerId)) {
    return { ok: false, error: "ownership_mismatch" };
  }

  if (booking.sevice_request_id) {
    const { data: sr } = await supabase
      .from("service-request")
      .select("status")
      .eq("id", booking.sevice_request_id)
      .maybeSingle();
    if (isCancelledServiceRequestStatus(sr?.status)) {
      return { ok: false, error: "booking_ineligible" };
    }
  }

  const eligibility = bookingEligibleForOnlinePayment(booking);
  if (eligibility === "already_completed") {
    const { data: existingPaid } = await supabase
      .from("booking_online_payments")
      .select("payment_link_url, provider_order_id")
      .eq("booking_id", input.bookingId)
      .maybeSingle();
    return {
      ok: true,
      paymentLinkUrl: existingPaid?.payment_link_url ?? undefined,
      orderId: existingPaid?.provider_order_id ?? undefined,
    };
  }
  if (eligibility) {
    return { ok: false, error: eligibility };
  }

  const expectedAmount = Number(booking.final_amount ?? 0) || expectedUpiAmountInr();
  const amountError = assertPaymentAmountAndCurrency({
    expectedAmountInr: expectedAmount,
    amountInr: input.amountInr ?? expectedAmount,
    currency: "INR",
  });
  if (amountError) return { ok: false, error: amountError };

  const existing = await loadOnlinePaymentRow(supabase, input.bookingId);

  if (existing?.payment_status === "completed") {
    return {
      ok: true,
      paymentLinkUrl: existing.payment_link_url ?? undefined,
      orderId: existing.provider_order_id ?? undefined,
    };
  }

  const pendingReusable =
    existing?.payment_status === "pending" &&
    existing.payment_link_url &&
    !isOnlinePaymentExpired(existing);

  if (pendingReusable) {
    return {
      ok: true,
      paymentLinkUrl: String(existing.payment_link_url),
      orderId: existing.provider_order_id ?? undefined,
    };
  }

  const canCreate =
    !existing ||
    isRetryableOnlinePaymentStatus(existing.payment_status) ||
    (existing.payment_status === "pending" && isOnlinePaymentExpired(existing));

  if (!canCreate) {
    return { ok: false, error: "payment_not_pending" };
  }

  const link = await createRazorpayPaymentLink({
    amountInr: expectedAmount,
    description: `Homigo booking ${input.bookingId.slice(0, 8)}`,
    customerMobile: input.customerMobile,
    referenceId: input.bookingId,
  });

  if (!link.ok || !link.url) {
    return { ok: false, error: link.error ?? "Failed to create payment link" };
  }

  const orderId = isRazorpayMockModeEnabled()
    ? mockRazorpayOrderId(input.bookingId)
    : (link.linkId ?? null);

  const now = new Date().toISOString();
  const payload = {
    booking_id: input.bookingId,
    payment_mode: "upi",
    payment_status: "pending",
    amount: expectedAmount,
    currency: "INR",
    provider: "razorpay",
    payment_link_url: link.url,
    provider_payment_link_id: link.linkId ?? null,
    provider_order_id: orderId,
    provider_payment_id: null,
    paid_at: null,
    expires_at: paymentExpiresAt(),
    updated_at: now,
  };

  if (existing?.id) {
    const { error } = await supabase.from("booking_online_payments").update(payload).eq("id", existing.id);
    if (error && /expires_at/i.test(error.message ?? "")) {
      const { expires_at: _ignored, ...withoutExpiry } = payload;
      await supabase.from("booking_online_payments").update(withoutExpiry).eq("id", existing.id);
    }
  } else {
    const { error } = await supabase.from("booking_online_payments").insert(payload);
    if (error && /expires_at/i.test(error.message ?? "")) {
      const { expires_at: _ignored, ...withoutExpiry } = payload;
      const retry = await supabase.from("booking_online_payments").insert(withoutExpiry);
      if (retry.error?.code === "23505") {
        const { data: raced } = await supabase
          .from("booking_online_payments")
          .select("payment_link_url, provider_order_id")
          .eq("booking_id", input.bookingId)
          .maybeSingle();
        return {
          ok: true,
          paymentLinkUrl: raced?.payment_link_url ?? link.url,
          orderId: raced?.provider_order_id ?? orderId ?? undefined,
        };
      }
      if (retry.error) return { ok: false, error: retry.error.message };
    } else if (error?.code === "23505") {
      const { data: raced } = await supabase
        .from("booking_online_payments")
        .select("payment_link_url, provider_order_id")
        .eq("booking_id", input.bookingId)
        .maybeSingle();
      return {
        ok: true,
        paymentLinkUrl: raced?.payment_link_url ?? link.url,
        orderId: raced?.provider_order_id ?? orderId ?? undefined,
      };
    } else if (error) {
      return { ok: false, error: error.message };
    }
  }

  return { ok: true, paymentLinkUrl: link.url, orderId: orderId ?? undefined };
}

async function syncServiceRequestCompleted(
  supabase: SupabaseClient,
  serviceRequestId: string | null | undefined,
): Promise<void> {
  if (!serviceRequestId) return;
  // Staging `service-request` has no updated_at — writing it rejects the whole row update.
  const { error } = await supabase
    .from("service-request")
    .update({ status: "completed" })
    .eq("id", serviceRequestId)
    .neq("status", "completed");
  if (error) {
    console.error("[upi-payment] service-request complete failed:", error.message);
  }
}

async function healPaidPaymentRow(
  supabase: SupabaseClient,
  input: {
    bookingId: string;
    paymentId?: string | null;
    providerPaymentId?: string;
    webhookEventId?: string;
  },
): Promise<void> {
  if (!input.paymentId) return;
  await supabase
    .from("booking_online_payments")
    .update({
      payment_status: "completed",
      provider_payment_id: input.providerPaymentId ?? null,
      last_webhook_event_id: input.webhookEventId ?? null,
      paid_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.paymentId)
    .neq("payment_status", "completed");
}

type CompletionRpcResult = { ok?: boolean; already?: boolean; error?: string };

async function postOnlineFinanceIfEligible(
  supabase: SupabaseClient,
  bookingId: string,
  alreadyCompleted: boolean,
) {
  if (alreadyCompleted) {
    const activation = await supabase
      .from("finance_settings")
      .select("activated_at")
      .eq("id", 1)
      .maybeSingle();
    const activatedAt = activation.data?.activated_at
      ? new Date(String(activation.data.activated_at)).getTime()
      : null;
    if (activatedAt == null || !Number.isFinite(activatedAt)) return;
    const booking = await supabase
      .from("booking")
      .select("payment_received_at")
      .eq("id", bookingId)
      .maybeSingle();
    const receivedAt = booking.data?.payment_received_at
      ? new Date(String(booking.data.payment_received_at)).getTime()
      : null;
    if (receivedAt == null || !Number.isFinite(receivedAt) || receivedAt < activatedAt) return;
  }
  const { postBookingFinancialCollection } = await import("@/lib/finance/posting");
  await postBookingFinancialCollection(supabase, {
    bookingId,
    paymentMode: "upi",
  });
}

let completionRpcUnavailable = false;

export async function markBookingPaymentCompleted(
  supabase: SupabaseClient,
  input: {
    bookingId: string;
    providerPaymentId?: string;
    webhookEventId?: string;
    amountPaise?: number;
    currency?: string;
    customerId?: string;
  },
): Promise<{ ok: boolean; alreadyCompleted?: boolean; error?: PaymentCompletionError }> {
  const rpcArgs = {
    p_booking_id: input.bookingId,
    p_provider_payment_id: input.providerPaymentId ?? null,
    p_webhook_event_id: input.webhookEventId ?? null,
    p_amount_paise: input.amountPaise ?? null,
    p_currency: input.currency ?? null,
    p_customer_id: input.customerId ?? null,
  };

  const v2 = await supabase.rpc("complete_booking_after_online_payment_v2", rpcArgs);
  if (!v2.error) {
    const payload = (v2.data ?? {}) as CompletionRpcResult;
    if (payload.ok) {
      await postOnlineFinanceIfEligible(supabase, input.bookingId, payload.already === true);
      return { ok: true, alreadyCompleted: payload.already === true };
    }
    if (payload.error) {
      return { ok: false, error: payload.error as PaymentCompletionError };
    }
  }

  if (!completionRpcUnavailable) {
    const rpc = await supabase.rpc("complete_booking_after_online_payment", rpcArgs);

    if (!rpc.error) {
      const payload = (rpc.data ?? {}) as CompletionRpcResult;
      if (payload.ok) {
        await postOnlineFinanceIfEligible(supabase, input.bookingId, payload.already === true);
        return { ok: true, alreadyCompleted: payload.already === true };
      }
      if (payload.error) {
        return { ok: false, error: payload.error as PaymentCompletionError };
      }
    } else if (rpc.error.code === "PGRST202" || /could not find the function/i.test(rpc.error.message ?? "")) {
      completionRpcUnavailable = true;
    }
  }

  const booking = await loadBookingForPayment(supabase, input.bookingId);
  if (!booking) return { ok: false, error: "booking_not_found" };

  if (input.customerId && String(booking.customer_id) !== String(input.customerId)) {
    return { ok: false, error: "ownership_mismatch" };
  }

  const alreadyPaid =
    booking.payment_status === "completed" && booking.booking_status === "completed";

  if (booking.sevice_request_id) {
    const { data: sr } = await supabase
      .from("service-request")
      .select("status")
      .eq("id", booking.sevice_request_id)
      .maybeSingle();
    if (isCancelledServiceRequestStatus(sr?.status) && !alreadyPaid) {
      return { ok: false, error: "booking_ineligible" };
    }
  }

  if (alreadyPaid) {
    const paymentRow = await loadOnlinePaymentRow(supabase, input.bookingId);
    await healPaidPaymentRow(supabase, {
      bookingId: input.bookingId,
      paymentId: paymentRow?.id,
      providerPaymentId: input.providerPaymentId,
      webhookEventId: input.webhookEventId,
    });
    await syncServiceRequestCompleted(supabase, booking.sevice_request_id);
    return { ok: true, alreadyCompleted: true };
  }

  const eligibility = bookingEligibleForOnlinePayment(booking);
  if (eligibility && eligibility !== "already_completed") {
    return { ok: false, error: eligibility };
  }

  const paymentRow = await loadOnlinePaymentRow(supabase, input.bookingId);

  const onlineStatus = String(paymentRow?.payment_status ?? "pending").toLowerCase();
  if (onlineStatus === "completed") {
    await syncServiceRequestCompleted(supabase, booking.sevice_request_id);
    return { ok: true, alreadyCompleted: true };
  }
  if (onlineStatus === "expired" || isOnlinePaymentExpired(paymentRow ?? {})) {
    return { ok: false, error: "payment_expired" };
  }
  if (onlineStatus === "cancelled" || onlineStatus === "failed") {
    return { ok: false, error: "payment_not_pending" };
  }

  const expectedAmountInr = Number(
    paymentRow?.amount ?? booking.final_amount ?? HOMIGO_UPI_PAYMENT_AMOUNT,
  );
  const expectedCurrency = String(paymentRow?.currency ?? "INR").toUpperCase();
  const mismatch = assertPaymentAmountAndCurrency({
    expectedAmountInr,
    expectedCurrency,
    amountPaise: input.amountPaise,
    currency: input.currency,
  });
  if (mismatch) return { ok: false, error: mismatch };

  const now = new Date().toISOString();

  const { data: updatedBooking } = await supabase
    .from("booking")
    .update({
      payment_status: "completed",
      booking_status: "completed",
      payment_received_at: now,
      final_amount: expectedAmountInr,
      updated_at: now,
    })
    .eq("id", input.bookingId)
    .neq("payment_status", "completed")
    .neq("booking_status", "cancelled")
    .select("id")
    .maybeSingle();

  if (!updatedBooking) {
    const { data: current } = await supabase
      .from("booking")
      .select("payment_status, booking_status")
      .eq("id", input.bookingId)
      .maybeSingle();
    if (
      current?.payment_status === "completed" &&
      current?.booking_status === "completed"
    ) {
      await healPaidPaymentRow(supabase, {
        bookingId: input.bookingId,
        paymentId: paymentRow?.id,
        providerPaymentId: input.providerPaymentId,
        webhookEventId: input.webhookEventId,
      });
      await syncServiceRequestCompleted(supabase, booking.sevice_request_id);
      return { ok: true, alreadyCompleted: true };
    }
    if (String(current?.booking_status ?? "").toLowerCase() === "cancelled") {
      return { ok: false, error: "booking_ineligible" };
    }
    return { ok: false, error: "otp_not_verified" };
  }

  if (paymentRow?.id) {
    await supabase
      .from("booking_online_payments")
      .update({
        payment_status: "completed",
        provider_payment_id: input.providerPaymentId ?? null,
        last_webhook_event_id: input.webhookEventId ?? null,
        paid_at: now,
        updated_at: now,
      })
      .eq("booking_id", input.bookingId)
      .neq("payment_status", "completed");
  }

  await syncServiceRequestCompleted(supabase, booking.sevice_request_id);
  await postOnlineFinanceIfEligible(supabase, input.bookingId, false);
  return { ok: true };
}
