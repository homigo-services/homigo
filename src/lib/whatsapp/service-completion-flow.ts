import type { SupabaseClient } from "@supabase/supabase-js";
import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import type { PaymentMode } from "@/lib/bookings/types";
import { sendWhatsAppButtons, sendWhatsAppText } from "./client";
import { type ConversationContext, updateConversation, finalizeConversationAfterBookingCompleted } from "./conversation";
import { clearActiveBookingNavContext } from "./conversation-context";
import {
  bookingConfirmedAwaitOtpMessage,
  cashPaymentPendingMessage,
  customerAwaitingWorkerOtpMessage,
  invalidPaymentModeReply,
  noOtpPendingMessage,
  paymentModeAlreadySelectedMessage,
  paymentModeButtons,
  paymentModeMenu,
  paymentModePromptBody,
  paymentModeSavedMessage,
  upiPaymentLinkMessage,
  upiPaymentPendingMessage,
} from "./completion-messages";
import { COMPLETED_BOOKING_NUDGE } from "./messages";
import { resolveCollectableAmount } from "@/lib/finance/collectable";
import {
  confirmVisitOnlyByCustomer,
  parseVisitOnlyCustomerReply,
} from "@/lib/finance/visit-only";
import type { WhatsappConversation } from "./types";
import { extractBookingIntent } from "./intent-extract";
import { parsePaymentModeSelection } from "./payment-mode";
import {
  locationChangeLockedMessage,
  looksLikeLocationCorrection,
  messageHasLocationPayload,
} from "./location-correction";

export { parsePaymentModeSelection } from "./payment-mode";

export interface ServiceFlowResult {
  handled: boolean;
  replied: boolean;
  error?: string;
}

export type StoredPaymentMode = "cash" | "upi";

export function isBookingTerminal(
  booking:
    | {
        payment_status?: string | null;
        booking_status?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!booking) return false;
  return (
    String(booking.payment_status ?? "") === "completed" ||
    String(booking.booking_status ?? "") === "completed"
  );
}

function bookingRefFromId(bookingId: string): string {
  return bookingId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

async function paymentFinalAmount(
  supabase: SupabaseClient,
  booking: {
    final_amount?: number | null;
    visit_only_customer_confirmed_at?: string | null;
  },
  _mode: StoredPaymentMode,
): Promise<number> {
  return resolveCollectableAmount(supabase, booking);
}

type ConversationBookingRow = {
  id: string;
  Payment_mode: string | null;
  payment_status: string | null;
  payment_received_at: string | null;
  booking_status: string | null;
  customer_id: string;
  worker_id: string | null;
  otp_verified: boolean | null;
  completion_otp_hash: string | null;
  otp_expires_at: string | null;
  otp_attempts: number | null;
  final_amount: number | null;
  sevice_request_id: string | null;
  visit_only_customer_confirmed_at?: string | null;
  visit_only_requested_at?: string | null;
};

async function loadBookingForConversation(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
) {
  const bookingId =
    conversation.booking_id ??
    ((conversation.context as ConversationContext).booking_id as string | undefined);

  if (!bookingId) return { booking: null, error: "No booking linked" };

  const full = await supabase
    .from("booking")
    .select(
      "id, Payment_mode, payment_status, payment_received_at, booking_status, customer_id, worker_id, otp_verified, completion_otp_hash, otp_expires_at, otp_attempts, final_amount, sevice_request_id, visit_only_customer_confirmed_at, visit_only_requested_at",
    )
    .eq("id", bookingId)
    .maybeSingle();
  const fallback = full.error
    ? await supabase
        .from("booking")
        .select(
          "id, Payment_mode, payment_status, payment_received_at, booking_status, customer_id, worker_id, otp_verified, completion_otp_hash, otp_expires_at, otp_attempts, final_amount, sevice_request_id",
        )
        .eq("id", bookingId)
        .maybeSingle()
    : full;
  const data = fallback.data as ConversationBookingRow | null;
  const error = fallback.error;

  if (error || !data) return { booking: null, error: error?.message ?? "Booking not found" };

  if (
    conversation.customer_id &&
    String(data.customer_id) !== String(conversation.customer_id)
  ) {
    return { booking: null, error: "Booking customer mismatch" };
  }

  return { booking: data, error: null };
}

function normalizePaymentMode(value: string | null | undefined): StoredPaymentMode | null {
  const v = String(value ?? "").trim().toLowerCase();
  if (v === "cash") return "cash";
  if (v === "upi") return "upi";
  return null;
}

async function resolveTerminalBookingReply(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  customerMobile: string,
  lang: CustomerPreferredLanguage,
  messageId: string,
  booking: {
    id: string;
    Payment_mode?: string | null;
    final_amount?: number | null;
    sevice_request_id?: string | null;
  },
): Promise<ServiceFlowResult> {
  const mode = normalizePaymentMode(booking.Payment_mode) ?? "upi";
  await finalizeConversationAfterBookingCompleted(supabase, {
    customerMobile,
    bookingId: booking.id,
    serviceRequestId: booking.sevice_request_id,
    paymentMode: mode,
    finalAmount: Number(booking.final_amount) || 0,
    messageId,
  });
  const send = await sendWhatsAppText(customerMobile, COMPLETED_BOOKING_NUDGE[lang]);
  await updateConversation(supabase, conversation.id, {
    state: "completed",
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
  });
  return { handled: true, replied: send.ok };
}

async function savePaymentMode(
  supabase: SupabaseClient,
  bookingId: string,
  mode: StoredPaymentMode,
): Promise<string | null> {
  const loaded = await supabase
    .from("booking")
    .select("id, final_amount, otp_verified, visit_only_customer_confirmed_at")
    .eq("id", bookingId)
    .maybeSingle();
  const fallback = loaded.error
    ? await supabase
        .from("booking")
        .select("id, final_amount, otp_verified")
        .eq("id", bookingId)
        .maybeSingle()
    : loaded;
  const booking = (fallback.data ?? {
    id: bookingId,
    final_amount: null,
    otp_verified: true,
  }) as {
    id: string;
    final_amount: number | null;
    otp_verified: boolean | null;
    visit_only_customer_confirmed_at?: string | null;
  };
  const finalAmount = await paymentFinalAmount(supabase, booking, mode);
  let query = supabase
    .from("booking")
    .update({
      Payment_mode: mode satisfies PaymentMode,
      final_amount: finalAmount,
      payment_status: "pending",
      updated_at: new Date().toISOString(),
    })
    .eq("id", bookingId)
    .is("payment_received_at", null);
  if (!booking.visit_only_customer_confirmed_at) {
    query = query.eq("otp_verified", true);
  }
  const { error } = await query;

  return error?.message ?? null;
}

/** booking_confirmed — wait for worker OTP; no payment menu. */
function locationChangeAfterPayment(text: string): boolean {
  const extracted = extractBookingIntent(text);
  return looksLikeLocationCorrection(text) || messageHasLocationPayload(extracted);
}

export async function handleBookingConfirmedInbound(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  customerMobile: string,
  lang: CustomerPreferredLanguage,
  messageId: string,
  text = "",
): Promise<ServiceFlowResult> {
  if (text && locationChangeAfterPayment(text)) {
    const send = await sendWhatsAppText(customerMobile, locationChangeLockedMessage(lang));
    await updateConversation(supabase, conversation.id, {
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
    });
    return { handled: true, replied: send.ok };
  }
  const send = await sendWhatsAppText(customerMobile, bookingConfirmedAwaitOtpMessage(lang));
  await updateConversation(supabase, conversation.id, {
    state: "booking_confirmed",
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...(conversation.context as ConversationContext),
      phase: "awaiting_service_completion",
    },
  });
  return { handled: true, replied: send.ok };
}

/** service_in_progress — service ongoing. */
export async function handleServiceInProgressInbound(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  customerMobile: string,
  lang: CustomerPreferredLanguage,
  messageId: string,
  text: string,
): Promise<ServiceFlowResult> {
  const ctx = conversation.context as ConversationContext;
  if (ctx.phase === "otp_pending") {
    return handleServiceCompletionInbound(
      supabase,
      conversation,
      customerMobile,
      lang,
      messageId,
      text,
    );
  }
  const send = await sendWhatsAppText(customerMobile, bookingConfirmedAwaitOtpMessage(lang));
  await updateConversation(supabase, conversation.id, {
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
  });
  return { handled: true, replied: send.ok };
}

/** service_completion — customer waits for worker OTP verify; payment only after verify. */
export async function handleServiceCompletionInbound(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  customerMobile: string,
  lang: CustomerPreferredLanguage,
  messageId: string,
  text: string,
): Promise<ServiceFlowResult> {
  const ctx = conversation.context as ConversationContext;
  const loaded = await loadBookingForConversation(supabase, conversation);

  if (!loaded.booking) {
    const send = await sendWhatsAppText(customerMobile, noOtpPendingMessage(lang));
    await updateConversation(supabase, conversation.id, {
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
    });
    return { handled: true, replied: send.ok };
  }

  const booking = loaded.booking;

  if (ctx.phase === "visit_only_confirmation" || booking.visit_only_requested_at) {
    const choice = parseVisitOnlyCustomerReply(text);
    if (choice === "confirm") {
      const confirmed = await confirmVisitOnlyByCustomer(supabase, booking.id);
      if (!confirmed.ok) {
        const send = await sendWhatsAppText(customerMobile, customerAwaitingWorkerOtpMessage(lang));
        return { handled: true, replied: send.ok };
      }
      return handlePaymentSelectionInbound(
        supabase,
        conversation,
        customerMobile,
        lang,
        messageId,
        "",
      );
    }
    if (choice === "service") {
      const send = await sendWhatsAppText(customerMobile, customerAwaitingWorkerOtpMessage(lang));
      await updateConversation(supabase, conversation.id, {
        last_message_id: messageId,
        last_message_at: new Date().toISOString(),
        context: { ...ctx, phase: "otp_pending", booking_id: booking.id },
      });
      return { handled: true, replied: send.ok };
    }
    if (ctx.phase === "visit_only_confirmation") {
      const send = await sendWhatsAppText(
        customerMobile,
        "Reply 1 to confirm visit only, or 2 if service work was done.",
      );
      return { handled: true, replied: send.ok };
    }
  }

  if (
    booking.otp_verified ||
    booking.visit_only_customer_confirmed_at ||
    ctx.phase === "payment_selection"
  ) {
    return handlePaymentSelectionInbound(
      supabase,
      conversation,
      customerMobile,
      lang,
      messageId,
      text,
    );
  }

  // Customer must NOT enter OTP — worker verifies via authenticated flow.
  const body = customerAwaitingWorkerOtpMessage(lang);
  const send = await sendWhatsAppText(customerMobile, body);
  await updateConversation(supabase, conversation.id, {
    state: "service_completion",
    booking_id: booking.id,
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      phase: "otp_pending",
      booking_id: booking.id,
    },
  });
  return { handled: true, replied: send.ok };
}

/** Payment selection — only when otp_verified. */
export async function handlePaymentSelectionInbound(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  customerMobile: string,
  lang: CustomerPreferredLanguage,
  messageId: string,
  text: string,
): Promise<ServiceFlowResult> {
  const ctx = conversation.context as ConversationContext;
  const loaded = await loadBookingForConversation(supabase, conversation);

  if (!loaded.booking?.otp_verified && !loaded.booking?.visit_only_customer_confirmed_at) {
    const send = await sendWhatsAppText(customerMobile, customerAwaitingWorkerOtpMessage(lang));
    await updateConversation(supabase, conversation.id, {
      state: "service_completion",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: { ...ctx, phase: "otp_pending" },
    });
    return { handled: true, replied: send.ok };
  }

  const booking = loaded.booking;
  const bookingRef = bookingRefFromId(booking.id);
  const existingMode = normalizePaymentMode(booking.Payment_mode);
  const modeWasExplicitlySelected =
    Boolean(ctx.payment_mode_selected_at) &&
    normalizePaymentMode(ctx.payment_mode as string | undefined) === existingMode;
  const awaitingCashSelection =
    Boolean(booking.otp_verified || booking.visit_only_customer_confirmed_at) &&
    String(booking.payment_status ?? "") === "pending" &&
    !existingMode;
  const awaitingExplicitSelection =
    awaitingCashSelection ||
    ctx.phase === "payment_selection" ||
    (!modeWasExplicitlySelected &&
      (ctx.phase === "cash_payment_pending" || ctx.phase === "upi_payment_pending"));

  if (isBookingTerminal(booking)) {
    return resolveTerminalBookingReply(
      supabase,
      conversation,
      customerMobile,
      lang,
      messageId,
      booking,
    );
  }

  if (existingMode && !awaitingExplicitSelection) {
    const amount = await paymentFinalAmount(supabase, booking, existingMode);
    const body = paymentModeAlreadySelectedMessage(lang, {
      bookingRef,
      mode: existingMode,
      amount,
    });
    const send = await sendWhatsAppText(customerMobile, body);
    const phase =
      existingMode === "cash" ? "cash_payment_pending" : "upi_payment_pending";
    await updateConversation(supabase, conversation.id, {
      state: "payment_pending",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...clearActiveBookingNavContext(ctx),
        phase,
        payment_mode: existingMode,
        final_amount: amount,
      },
    });
    return { handled: true, replied: send.ok };
  }

  const selected = parsePaymentModeSelection(text);
  if (selected === "upi") {
    const { isCashOnlyPilotEnabled } = await import("@/lib/env/runtime");
    if (isCashOnlyPilotEnabled()) {
      const send = await sendWhatsAppText(customerMobile, invalidPaymentModeReply(lang));
      return { handled: true, replied: send.ok };
    }
  }
  if (!selected) {
    const invalid = text.trim().length > 0;
    const body = invalid ? invalidPaymentModeReply(lang) : paymentModePromptBody(lang);
    const amount = await paymentFinalAmount(supabase, booking, "cash");
    const fallbackBody = invalid ? body : paymentModeMenu(lang, amount);
    const send = await sendWhatsAppButtons(
      customerMobile,
      body,
      paymentModeButtons(amount),
      fallbackBody,
    );
    await updateConversation(supabase, conversation.id, {
      state: "service_completion",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...clearActiveBookingNavContext(ctx),
        phase: "payment_selection",
        booking_id: booking.id,
      },
    });
    return { handled: true, replied: send.ok };
  }

  const saveError = await savePaymentMode(supabase, booking.id, selected);
  if (saveError) return { handled: false, replied: false, error: saveError };

  const amount = await paymentFinalAmount(supabase, booking, selected);
  let body = paymentModeSavedMessage(lang, { bookingRef, mode: selected, amount });
  let upiNotified = false;

  if (selected === "upi") {
    const { data: customer } = await supabase
      .from("customers")
      .select("mobile")
      .eq("id", booking.customer_id)
      .maybeSingle();

    const { initiateUpiPaymentForBooking } = await import("@/lib/payments/upi-payment");
    const { notifyCustomerWhatsAppAndSms } = await import("@/lib/customers/notify");
    const upi = await initiateUpiPaymentForBooking(supabase, {
      bookingId: booking.id,
      customerMobile: String(customer?.mobile ?? customerMobile),
      amountInr: amount,
      customerId: booking.customer_id ? String(booking.customer_id) : undefined,
    });

    if (upi.ok && upi.paymentLinkUrl) {
      body = upiPaymentLinkMessage(lang, { bookingRef, amount, url: upi.paymentLinkUrl });
      await notifyCustomerWhatsAppAndSms(supabase, {
        bookingId: booking.id,
        customerId: booking.customer_id,
        workerId: booking.worker_id,
        customerMobile: String(customer?.mobile ?? customerMobile),
        notificationType: "customer_payment_pending",
        whatsappBody: body,
        sms: { kind: "payment", status: "pending", ref: bookingRef },
      });
      upiNotified = true;
    } else if (upi.error) {
      body = `${body}\n\n(UPI link unavailable: ${upi.error})`;
    }
  }

  const send = upiNotified ? { ok: true } : await sendWhatsAppText(customerMobile, body);
  const phase = selected === "cash" ? "cash_payment_pending" : "upi_payment_pending";
  await updateConversation(supabase, conversation.id, {
    state: "payment_pending",
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...clearActiveBookingNavContext(ctx),
      phase,
      booking_id: booking.id,
      payment_mode: selected,
      final_amount: amount,
      payment_mode_selected_at: new Date().toISOString(),
    },
  });
  return { handled: true, replied: send.ok };
}

/** payment_pending — cash/upi pending; stable replies. */
export async function handlePaymentPendingInbound(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  customerMobile: string,
  lang: CustomerPreferredLanguage,
  messageId: string,
  text = "",
): Promise<ServiceFlowResult> {
  if (text && locationChangeAfterPayment(text)) {
    const send = await sendWhatsAppText(customerMobile, locationChangeLockedMessage(lang));
    await updateConversation(supabase, conversation.id, {
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
    });
    return { handled: true, replied: send.ok };
  }
  const ctx = conversation.context as ConversationContext;
  const loaded = await loadBookingForConversation(supabase, conversation);

  if (!loaded.booking) {
    const send = await sendWhatsAppText(
      customerMobile,
      {
        en: "Payment status: Pending.",
        mr: "Payment status: Pending.",
        hi: "Payment status: Pending.",
      }[lang],
    );
    await updateConversation(supabase, conversation.id, {
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
    });
    return { handled: true, replied: send.ok };
  }

  if (isBookingTerminal(loaded.booking)) {
    return resolveTerminalBookingReply(
      supabase,
      conversation,
      customerMobile,
      lang,
      messageId,
      loaded.booking,
    );
  }

  const mode =
    normalizePaymentMode(loaded.booking.Payment_mode) ??
    normalizePaymentMode(ctx.payment_mode as string | undefined);
  const bookingRef = bookingRefFromId(loaded.booking.id);

  if (!loaded.booking.otp_verified && !loaded.booking.visit_only_customer_confirmed_at) {
    return handleServiceCompletionInbound(
      supabase,
      conversation,
      customerMobile,
      lang,
      messageId,
      "",
    );
  }

  const modeWasExplicitlySelected =
    Boolean(ctx.payment_mode_selected_at) &&
    normalizePaymentMode(ctx.payment_mode as string | undefined) === mode;
  if (mode && modeWasExplicitlySelected) {
    const amount =
      Number(ctx.final_amount) ||
      (await paymentFinalAmount(supabase, loaded.booking, mode));
    const body =
      mode === "cash"
        ? cashPaymentPendingMessage(lang, bookingRef, amount)
        : upiPaymentPendingMessage(lang, bookingRef, amount);
    const send = await sendWhatsAppText(customerMobile, body);
    await updateConversation(supabase, conversation.id, {
      state: "payment_pending",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
    });
    return { handled: true, replied: send.ok };
  }

  if (mode) {
    return handlePaymentSelectionInbound(
      supabase,
      conversation,
      customerMobile,
      lang,
      messageId,
      text,
    );
  }

  return handlePaymentSelectionInbound(
    supabase,
    conversation,
    customerMobile,
    lang,
    messageId,
    text,
  );
}
