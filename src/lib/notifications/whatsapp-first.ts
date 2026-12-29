import { isSmsFallbackEnabled } from "@/lib/env/runtime";
import { sendSmsTemplate, sendWorkerLoginOtp, type SmsSendResult } from "@/lib/sms/client";
import { SMS_TEMPLATE_ENV } from "@/lib/sms/dlt-templates";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  deliverDurableWhatsApp,
  sendCompletionOtpWhatsApp,
  sendWhatsAppText,
  sendWorkerLoginOtpWhatsApp,
} from "@/lib/whatsapp/client";

/**
 * No production caller. Do not use this for a customer or worker notification.
 * A live send needs deliverDurableWhatsApp and a stable idempotency key.
 */
export async function sendTextWhatsAppFirst(
  to: string,
  body: string,
  sms?: { templateEnvName: string; variables: Record<string, string> },
): Promise<{ whatsapp: { ok: boolean; error?: string }; sms: SmsSendResult | null }> {
  const whatsapp = await sendWhatsAppText(to, body);
  if (whatsapp.ok) return { whatsapp, sms: null };
  if (!isSmsFallbackEnabled()) {
    return { whatsapp, sms: null };
  }
  if (!sms) {
    return { whatsapp, sms: { ok: false, error: "MSG91 template not configured" } };
  }
  const fallback = await sendSmsTemplate(to, sms.templateEnvName, sms.variables);
  return { whatsapp, sms: fallback };
}

/** Completion OTP: WhatsApp text first, MSG91 DLT template only after send failure. */
export async function sendCompletionOtpWhatsAppFirst(
  to: string,
  whatsappBody: string,
  otp: string,
  delivery?: { supabase: SupabaseClient; idempotencyKey: string },
): Promise<{ whatsapp: { ok: boolean; error?: string; mocked?: boolean; ambiguous?: boolean }; sms: SmsSendResult | null }> {
  if (!delivery) return { whatsapp: { ok: false, error: "outbox_unavailable" }, sms: null };
  const whatsapp = await deliverDurableWhatsApp({
    supabase: delivery.supabase,
    key: delivery.idempotencyKey,
    kind: "completion_otp",
    send: () => sendCompletionOtpWhatsApp(to, whatsappBody, otp),
  });
  if (whatsapp.ambiguous || whatsapp.error === "outbox_unavailable" || whatsapp.ok || !isSmsFallbackEnabled()) {
    return { whatsapp, sms: null };
  }
  const sms = await sendSmsTemplate(to, SMS_TEMPLATE_ENV.completionOtp, { otp });
  return { whatsapp, sms };
}

/** Worker login code: Authentication template first, MSG91 OTP API only after send failure. */
export async function sendWorkerLoginWhatsAppFirst(
  to: string,
  otp: string,
  delivery?: { supabase: SupabaseClient; idempotencyKey: string },
): Promise<{ whatsapp: { ok: boolean; error?: string; mocked?: boolean; ambiguous?: boolean }; sms: SmsSendResult | null }> {
  if (!delivery) return { whatsapp: { ok: false, error: "outbox_unavailable" }, sms: null };
  const whatsapp = await deliverDurableWhatsApp({
    supabase: delivery.supabase,
    key: delivery.idempotencyKey,
    kind: "worker_login_otp",
    send: () => sendWorkerLoginOtpWhatsApp(to, otp),
  });
  if (whatsapp.ambiguous || whatsapp.error === "outbox_unavailable" || whatsapp.ok || !isSmsFallbackEnabled()) {
    return { whatsapp, sms: null };
  }
  const sms = await sendWorkerLoginOtp(to, otp);
  return { whatsapp, sms };
}
