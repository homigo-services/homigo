import type { SupabaseClient } from "@supabase/supabase-js";
import { MOCK_NOTIFICATION_MARKER } from "@/lib/env/runtime";
import { sendSmsText } from "@/lib/sms/client";
import { sendWhatsAppText } from "@/lib/whatsapp/client";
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
  },
): Promise<CustomerNotifyResult> {
  const idempotencyKey = customerNotificationIdempotencyKey({
    bookingId: input.bookingId,
    type: input.notificationType,
    channel: input.channel,
  });

  const send =
    input.channel === "whatsapp"
      ? await sendWhatsAppText(input.customerMobile, input.body)
      : await sendSmsText(input.customerMobile, input.body);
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
    smsBody: string;
  },
): Promise<{ whatsapp: CustomerNotifyResult; sms: CustomerNotifyResult }> {
  const whatsapp = await notifyCustomerChannel(supabase, {
    ...input,
    channel: "whatsapp",
    body: input.whatsappBody,
  });
  const sms = await notifyCustomerChannel(supabase, {
    ...input,
    channel: "sms",
    body: input.smsBody,
  });
  return { whatsapp, sms };
}
