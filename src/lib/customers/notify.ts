import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isSmsFallbackEnabled,
  isWhatsappMockSendEnabled,
  MOCK_NOTIFICATION_MARKER,
} from "@/lib/env/runtime";
import { sendSmsTemplate } from "@/lib/sms/client";
import { customerSmsTemplateRequest, type CustomerSmsTemplate } from "@/lib/sms/dlt-templates";
import { classifyWhatsAppProviderResult, sendWhatsAppText } from "@/lib/whatsapp/client";
import { customerCareWindowAllowsFreeForm } from "@/lib/whatsapp/conversation-inactivity";
import {
  beginWhatsAppEffect,
  currentWebhookLease,
  finishWhatsAppEffect,
  isWebhookRpcMissing,
  markWebhookDeliveryAmbiguous,
  parseRpcObject,
  WebhookOwnershipLost,
} from "@/lib/whatsapp/webhook-lease";
import {
  notificationStoreFieldsFromSend,
  shouldSkipNotificationResend,
} from "@/lib/workers/notify-offer";

export type CustomerNotifyChannel = "app" | "whatsapp" | "sms";

export type CustomerNotificationType =
  | "customer_booking_confirmed"
  | "customer_payment_pending"
  | "customer_payment_success"
  | "customer_payment_failed"
  | "customer_payment_cancelled"
  | "customer_payment_expired"
  | "customer_booking_cancelled";

export function customerNotificationIdempotencyKey(input: {
  bookingId: string;
  type: CustomerNotificationType;
  channel: CustomerNotifyChannel;
}): string {
  return `customer:${input.bookingId}:${input.type}:${input.channel}`;
}

async function upsertCustomerNotificationRecord(
  supabase: SupabaseClient,
  input: {
    bookingId: string;
    customerId?: string | null;
    workerId?: string | null;
    channel: CustomerNotifyChannel;
    notificationType: CustomerNotificationType;
    idempotencyKey: string;
    status: "pending" | "sent" | "failed";
    providerMessageId?: string;
    errorMessage?: string;
    mocked?: boolean;
  },
): Promise<"inserted" | "updated" | "skipped"> {
  const now = new Date().toISOString();
  const lease = currentWebhookLease();
  if (lease?.lost) throw new WebhookOwnershipLost();
  if (typeof supabase.rpc !== "function") {
    if (lease) throw new WebhookOwnershipLost();
  } else {
    const fenced = await supabase.rpc("upsert_customer_notification_as_owner", {
      p_message_id: lease?.messageId ?? null,
      p_token: lease?.token ?? "notification",
      p_booking_id: input.bookingId,
      p_customer_id: input.customerId ?? null,
      p_worker_id: input.workerId ?? null,
      p_channel: input.channel,
      p_notification_type: input.notificationType,
      p_idempotency_key: input.idempotencyKey,
      p_status: input.status,
      p_provider_message_id: input.providerMessageId ?? null,
      p_error_message: input.errorMessage ?? null,
      p_mocked: input.mocked === true,
    });
    if (!fenced.error) {
      const body = parseRpcObject(fenced.data);
      if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
      if (body?.ok === true) {
        if (body.preserved === true) return "skipped";
        return body.created === true ? "inserted" : "updated";
      }
      throw new Error(String(body?.error ?? "notification record failed"));
    }
    if (lease) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      throw new Error(fenced.error.message);
    }
    if (!isWebhookRpcMissing(fenced.error.message)) {
      throw new Error(fenced.error.message);
    }
  }

  const { data: existing } = await supabase
    .from("notification_records")
    .select("id, status, provider_message_id, error_message, sent_at")
    .eq("idempotency_key", input.idempotencyKey)
    .maybeSingle();

  if (shouldSkipNotificationResend(existing, { mocked: input.mocked })) {
    return "skipped";
  }

  const deliveredAt = input.status === "sent" && !input.mocked ? now : null;
  const row = {
    offer_id: null,
    worker_id: input.workerId ?? null,
    customer_id: input.customerId ?? null,
    booking_id: input.bookingId,
    channel: input.channel,
    notification_type: input.notificationType,
    status: input.status,
    idempotency_key: input.idempotencyKey,
    provider_message_id: input.providerMessageId ?? null,
    sent_at: deliveredAt,
    failed_at: input.status === "failed" ? now : null,
    error_message: input.errorMessage ?? null,
    updated_at: now,
  };

  if (existing?.id) {
    const { error } = await supabase.from("notification_records").update(row).eq("id", existing.id);
    if (error) await upsertWithoutOptionalColumns(supabase, { ...row, id: existing.id }, true);
    return "updated";
  }

  const { error } = await supabase.from("notification_records").insert(row);
  if (error) {
    await upsertWithoutOptionalColumns(supabase, row, false);
  }
  return "inserted";
}

async function upsertWithoutOptionalColumns(
  supabase: SupabaseClient,
  row: Record<string, unknown> & { id?: string },
  update: boolean,
): Promise<void> {
  const fallback = {
    offer_id: null,
    worker_id: row.worker_id,
    channel: row.channel,
    notification_type: row.notification_type,
    status: row.status,
    idempotency_key: row.idempotency_key,
    provider_message_id: row.provider_message_id,
    sent_at: row.sent_at,
    failed_at: row.failed_at,
    error_message: row.error_message,
    updated_at: row.updated_at,
  };
  if (update && row.id) {
    await supabase.from("notification_records").update(fallback).eq("id", row.id);
    return;
  }
  await supabase.from("notification_records").insert(fallback);
}

export interface CustomerNotifyResult {
  notified: boolean;
  skipped: boolean;
  failed: boolean;
  mocked: boolean;
}

export async function notifyCustomerChannel(
  supabase: SupabaseClient,
  input: {
    bookingId: string;
    customerId?: string | null;
    workerId?: string | null;
    customerMobile: string;
    channel: "whatsapp" | "sms";
    notificationType: CustomerNotificationType;
    body: string;
    sms?: CustomerSmsTemplate;
  },
): Promise<CustomerNotifyResult> {
  const idempotencyKey = customerNotificationIdempotencyKey({
    bookingId: input.bookingId,
    type: input.notificationType,
    channel: input.channel,
  });

  const gate = await beginWhatsAppEffect(supabase, {
    key: idempotencyKey,
    kind: input.notificationType,
    recordId: input.bookingId,
  });
  if (gate.action === "unavailable") {
    return { notified: false, skipped: false, failed: true, mocked: false };
  }
  if (gate.action === "skip") {
    return { notified: false, skipped: true, failed: false, mocked: false };
  }

  if (
    input.channel === "whatsapp" &&
    !isWhatsappMockSendEnabled() &&
    !(await customerCareWindowAllowsFreeForm(supabase, input.customerMobile))
  ) {
    if (gate.action === "send") {
      await finishWhatsAppEffect(supabase, gate.key, "failed", null);
    }
    return {
      notified: false,
      skipped: false,
      failed: true,
      mocked: false,
    };
  }

  const send = input.channel === "whatsapp"
    ? await sendWhatsAppText(input.customerMobile, input.body, { outbox: false })
    : await sendCustomerTemplateSms(input.customerMobile, input.sms);
  if (gate.action === "send") {
    const outcome = classifyWhatsAppProviderResult({
      ok: send.ok,
      error: send.error,
      statusCode: "statusCode" in send && typeof send.statusCode === "number" ? send.statusCode : undefined,
    });
    if (outcome === "sent") {
      if (send.messageId) {
        await supabase.rpc("note_whatsapp_effect_accepted", {
          p_key: gate.key,
          p_token: currentWebhookLease()?.token ?? "notification",
          p_provider_message_id: send.messageId,
        });
      }
      await finishWhatsAppEffect(supabase, gate.key, "sent", send.messageId ?? null);
    } else if (outcome === "failed") {
      await finishWhatsAppEffect(supabase, gate.key, "failed", null);
    } else {
      markWebhookDeliveryAmbiguous();
      return { notified: false, skipped: true, failed: false, mocked: Boolean(send.mocked) };
    }
  }
  const stored = notificationStoreFieldsFromSend(send);

  const outcome = await upsertCustomerNotificationRecord(supabase, {
    bookingId: input.bookingId,
    customerId: input.customerId,
    workerId: input.workerId,
    channel: input.channel,
    notificationType: input.notificationType,
    idempotencyKey,
    status: stored.status,
    providerMessageId: stored.providerMessageId,
    errorMessage: stored.errorMessage,
    mocked: stored.mocked,
  });

  if (outcome === "skipped") {
    return { notified: false, skipped: true, failed: false, mocked: stored.mocked };
  }

  return {
    notified: stored.status === "sent",
    skipped: false,
    failed: stored.status === "failed",
    mocked: stored.mocked || stored.errorMessage === MOCK_NOTIFICATION_MARKER,
  };
}

export async function notifyCustomerWhatsAppAndSms(
  supabase: SupabaseClient,
  input: {
    bookingId: string;
    customerId?: string | null;
    workerId?: string | null;
    customerMobile: string;
    notificationType: CustomerNotificationType;
    whatsappBody: string;
    sms: CustomerSmsTemplate;
  },
): Promise<{ whatsapp: CustomerNotifyResult; sms: CustomerNotifyResult }> {
  const whatsapp = await notifyCustomerChannel(supabase, {
    ...input,
    channel: "whatsapp",
    body: input.whatsappBody,
  });
  const sms = whatsapp.failed && isSmsFallbackEnabled()
    ? await notifyCustomerChannel(supabase, {
        ...input,
        channel: "sms",
        body: input.whatsappBody,
        sms: input.sms,
      })
    : { notified: false, skipped: true, failed: false, mocked: false };
  return { whatsapp, sms };
}

async function sendCustomerTemplateSms(
  to: string,
  template: CustomerSmsTemplate | undefined,
): Promise<{ ok: boolean; mocked?: boolean; messageId?: string; error?: string }> {
  if (!template) {
    return { ok: false, error: "MSG91 template not configured" };
  }
  const request = customerSmsTemplateRequest(template);
  return sendSmsTemplate(to, request.envName, request.variables);
}
