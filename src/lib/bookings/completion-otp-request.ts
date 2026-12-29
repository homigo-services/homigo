import type { SupabaseClient } from "@supabase/supabase-js";
import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import {
  COMPLETION_OTP_MAX_ATTEMPTS,
  hashCompletionOtp,
  requestCompletionOtp,
  type RequestCompletionOtpResult,
} from "@/lib/bookings/completion-otp";
import { getConversationForCustomer, updateConversation } from "@/lib/whatsapp/conversation";
import { sendCompletionOtpWhatsAppFirst } from "@/lib/notifications/whatsapp-first";
import { canExposeDevOtpInApi, isSmsFallbackEnabled } from "@/lib/env/runtime";
import { completionOtpCustomerMessage } from "@/lib/whatsapp/completion-messages";

export interface CompleteOtpRequestResult extends RequestCompletionOtpResult {
  messageSent?: boolean;
  /** Dev/mock only — never returned from production worker API. */
  devOtp?: string;
}

/** Worker requests completion OTP — updates booking + conversation + notifies customer. */
export async function executeCompletionOtpRequest(
  supabase: SupabaseClient,
  input: { bookingId: string; workerId: string },
  options?: { rawOtpForNotify?: string; lang?: CustomerPreferredLanguage },
): Promise<CompleteOtpRequestResult> {
  const result = await requestCompletionOtp(supabase, input);
  if (!result.ok || !result.customerMobile) {
    return result;
  }

  if (result.alreadySent) {
    return { ...result, messageSent: true };
  }

  const rawOtp = result.internalNotifyOtp;
  if (!rawOtp) {
    return { ...result, messageSent: false };
  }

  const { data: customer } = await supabase
    .from("customers")
    .select("preferred_language")
    .eq("mobile", result.customerMobile)
    .maybeSingle();

  const lang =
    options?.lang ??
    (customer?.preferred_language === "en" ||
    customer?.preferred_language === "mr" ||
    customer?.preferred_language === "hi"
      ? customer.preferred_language
      : "mr");

  const { data: bookingRow } = await supabase
    .from("booking")
    .select("customer_id")
    .eq("id", input.bookingId)
    .maybeSingle();

  const body = completionOtpCustomerMessage(lang, rawOtp);
  const delivered = await sendCompletionOtpWhatsAppFirst(result.customerMobile, body, rawOtp, {
    supabase,
    idempotencyKey: `completion-otp:${input.bookingId}:${hashCompletionOtp(rawOtp)}`,
  });
  if (delivered.whatsapp.ambiguous) {
    return { ...result, ok: false, messageSent: false, error: "delivery_unconfirmed" };
  }
  const messageSent = delivered.whatsapp.ok || (isSmsFallbackEnabled() && Boolean(delivered.sms?.ok));

  if (!messageSent) {
    await supabase
      .from("booking")
      .update({
        completion_otp_hash: null,
        otp_generated_at: null,
        otp_expires_at: null,
        otp_attempts: 0,
        updated_at: new Date().toISOString(),
      })
      .eq("id", input.bookingId)
      .eq("worker_id", input.workerId)
      .eq("otp_verified", false);
    console.error("[completion-otp] WhatsApp send failed", {
      bookingId: input.bookingId,
      error: delivered.whatsapp.error ?? "send_failed",
    });
    return { ...result, ok: false, error: "otp_not_delivered", messageSent: false };
  }

  const conv = await getConversationForCustomer(supabase, {
    mobile: result.customerMobile,
    customerId: bookingRow?.customer_id ? String(bookingRow.customer_id) : null,
  });
  if (conv.data) {
    await updateConversation(supabase, conv.data.id, {
      state: "service_completion",
      booking_id: input.bookingId,
      context: {
        ...(conv.data.context as Record<string, unknown>),
        phase: "otp_pending",
        booking_id: input.bookingId,
        ...(canExposeDevOtpInApi() && (delivered.whatsapp.mocked || delivered.sms?.mocked)
          ? { dev_completion_otp: rawOtp }
          : {}),
      },
    });
  }

  return {
    ...result,
    ...(canExposeDevOtpInApi() && (delivered.whatsapp.mocked || delivered.sms?.mocked)
      ? { devOtp: rawOtp }
      : {}),
    messageSent: true,
  };
}

export { COMPLETION_OTP_MAX_ATTEMPTS };
