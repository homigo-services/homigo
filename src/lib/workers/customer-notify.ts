import type { SupabaseClient } from "@supabase/supabase-js";
import { isWhatsappMockSendEnabled } from "@/lib/env/runtime";
import { deliverDurableWhatsApp, sendWhatsAppText } from "@/lib/whatsapp/client";
import { getConversationByMobile, updateConversation } from "@/lib/whatsapp/conversation";
import { customerCareWindowAllowsFreeForm } from "@/lib/whatsapp/conversation-inactivity";
import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import { WORKER_NOT_FOUND_CUSTOMER } from "./worker-messages";

/** Notify one customer that no worker was found. Idempotent via conversation flag. */
export async function sendWorkerNotFoundForServiceRequest(
  supabase: SupabaseClient,
  serviceRequestId: string,
): Promise<{ ok: boolean; notified: boolean; alreadyNotified: boolean; error?: string }> {
  const { data: sr } = await supabase
    .from("service-request")
    .select("id, customer_mobile, status")
    .eq("id", serviceRequestId)
    .maybeSingle();

  if (!sr) return { ok: false, notified: false, alreadyNotified: false, error: "service_request_not_found" };
  if (String(sr.status) !== "worker_not_found") {
    return { ok: false, notified: false, alreadyNotified: false, error: "invalid_status" };
  }

  const mobile = String(sr.customer_mobile ?? "");
  if (!mobile) return { ok: false, notified: false, alreadyNotified: false, error: "customer_mobile_missing" };

  const conv = await getConversationByMobile(supabase, mobile);
  const lang = (conv.data?.preferred_language ?? "mr") as CustomerPreferredLanguage;
  const ctx = (conv.data?.context as Record<string, unknown> | undefined) ?? {};
  if (ctx.worker_not_found_notified) {
    return { ok: true, notified: false, alreadyNotified: true };
  }

  const message = WORKER_NOT_FOUND_CUSTOMER[lang] ?? WORKER_NOT_FOUND_CUSTOMER.mr;
  if (
    !isWhatsappMockSendEnabled() &&
    !(await customerCareWindowAllowsFreeForm(supabase, mobile))
  ) {
    return { ok: false, notified: false, alreadyNotified: false, error: "outside_whatsapp_care_window" };
  }
  const result = await deliverDurableWhatsApp({
    supabase,
    key: `worker-not-found:${serviceRequestId}`,
    kind: "worker_not_found",
    send: () => sendWhatsAppText(mobile, message, { outbox: false }),
  });
  if (!result.ok && !result.mocked) {
    return { ok: false, notified: false, alreadyNotified: false, error: result.error ?? "send_failed" };
  }

  if (conv.data) {
    await updateConversation(supabase, conv.data.id, {
      context: { ...ctx, worker_not_found_notified: true },
      last_message_at: new Date().toISOString(),
    });
  }
  return { ok: true, notified: true, alreadyNotified: false };
}

/** Notify customers whose service request reached worker_not_found. */
export async function sendWorkerNotFoundMessages(supabase: SupabaseClient): Promise<number> {
  const { data: rows } = await supabase
    .from("service-request")
    .select("id, customer_mobile, status")
    .eq("status", "worker_not_found")
    .limit(50);

  let sent = 0;
  for (const sr of rows ?? []) {
    const mobile = String(sr.customer_mobile ?? "");
    if (!mobile) continue;

    const conv = await getConversationByMobile(supabase, mobile);
    const lang = (conv.data?.preferred_language ?? "mr") as CustomerPreferredLanguage;
    const ctx = conv.data?.context as Record<string, unknown> | undefined;
    if (ctx?.worker_not_found_notified) continue;

    const message = WORKER_NOT_FOUND_CUSTOMER[lang] ?? WORKER_NOT_FOUND_CUSTOMER.mr;
    if (
      !isWhatsappMockSendEnabled() &&
      !(await customerCareWindowAllowsFreeForm(supabase, mobile))
    ) {
      continue;
    }
    const result = await deliverDurableWhatsApp({
      supabase,
      key: `worker-not-found:${String(sr.id)}`,
      kind: "worker_not_found",
      send: () => sendWhatsAppText(mobile, message, { outbox: false }),
    });
    if (!result.ok) continue;

    if (conv.data) {
      await updateConversation(supabase, conv.data.id, {
        context: { ...ctx, worker_not_found_notified: true },
        last_message_at: new Date().toISOString(),
      });
    }
    sent += 1;
  }

  return sent;
}
