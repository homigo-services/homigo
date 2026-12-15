import type { SupabaseClient } from "@supabase/supabase-js";
import { MOCK_NOTIFICATION_MARKER, isMockProviderMessageId } from "@/lib/env/runtime";
import { sendSmsText } from "@/lib/sms/client";
import { sendWhatsAppText } from "@/lib/whatsapp/client";
import { formatIsoAsDdMmYyyy } from "@/lib/whatsapp/slots";
import type { CreatedOfferRecord } from "./offers";
import { workerLog } from "./worker-log";
import {
  shortOfferReference,
  workerOfferNotificationMessage,
  workerOfferSmsMessage,
} from "./worker-messages";

type NotifyChannel = "app" | "whatsapp" | "sms";

export function resolveWorkerNotificationLang(value?: string | null): "mr" | "hi" | "en" {
  const lang = String(value ?? "").trim().toLowerCase();
  if (lang === "mr" || lang === "hi" || lang === "en") return lang;
  return "mr";
}

export function notificationStoreFieldsFromSend(result: {
  ok: boolean;
  mocked?: boolean;
  messageId?: string;
  error?: string;
}): {
  status: "sent" | "failed";
  providerMessageId?: string;
  errorMessage?: string;
  mocked: boolean;
} {
  if (result.mocked) {
    return {
      status: "sent",
      providerMessageId: result.messageId,
      errorMessage: MOCK_NOTIFICATION_MARKER,
      mocked: true,
    };
  }
  return {
    status: result.ok ? "sent" : "failed",
    providerMessageId: result.messageId,
    errorMessage: result.error,
    mocked: false,
  };
}

export function isMockNotificationRecord(row: {
  provider_message_id?: string | null;
  error_message?: string | null;
  sent_at?: string | null;
}): boolean {
  return (
    row.error_message === MOCK_NOTIFICATION_MARKER ||
    isMockProviderMessageId(row.provider_message_id)
  );
}

/** Skip resend only for genuine delivery, or a mock already recorded for this key. */
export function shouldSkipNotificationResend(
  existing:
    | {
        status?: string | null;
        provider_message_id?: string | null;
        error_message?: string | null;
        sent_at?: string | null;
      }
    | null
    | undefined,
  next: { mocked?: boolean } = {},
): boolean {
  if (!existing) return false;
  const mock = isMockNotificationRecord(existing);
  if (existing.status === "sent" && !mock) return true;
  if (mock && next.mocked) return true;
  return false;
}

async function upsertNotificationRecord(
  supabase: SupabaseClient,
  input: {
    offerId: string;
    workerId: string;
    channel: NotifyChannel;
    idempotencyKey: string;
    status: "pending" | "sent" | "failed";
    providerMessageId?: string;
    errorMessage?: string;
    mocked?: boolean;
  },
): Promise<void> {
  const now = new Date().toISOString();
  const { data: existing } = await supabase
    .from("notification_records")
    .select("id, status, provider_message_id, error_message, sent_at")
    .eq("idempotency_key", input.idempotencyKey)
    .maybeSingle();

  if (
    shouldSkipNotificationResend(existing, { mocked: input.mocked })
  ) {
    return;
  }

  const deliveredAt = input.status === "sent" && !input.mocked ? now : null;

  if (existing?.id) {
    await supabase
      .from("notification_records")
      .update({
        status: input.status,
        provider_message_id: input.providerMessageId ?? null,
        sent_at: deliveredAt,
        failed_at: input.status === "failed" ? now : null,
        error_message: input.errorMessage ?? null,
        updated_at: now,
      })
      .eq("id", existing.id);
    return;
  }

  await supabase.from("notification_records").insert({
    offer_id: input.offerId,
    worker_id: input.workerId,
    channel: input.channel,
    notification_type: "worker_offer",
    status: input.status,
    idempotency_key: input.idempotencyKey,
    provider_message_id: input.providerMessageId ?? null,
    sent_at: deliveredAt,
    failed_at: input.status === "failed" ? now : null,
    error_message: input.errorMessage ?? null,
    updated_at: now,
  });
}

export interface OfferNotificationContext {
  serviceType: string;
  area: string;
  serviceDate: string;
  preferredTimeSlot: string;
  bookingReference?: string;
  workerEarning?: number;
}

async function loadOfferNotificationContext(
  supabase: SupabaseClient,
  serviceRequestId: string,
): Promise<OfferNotificationContext | null> {
  const { data: sr } = await supabase
    .from("service-request")
    .select("service_type, area, service_date, preferred_time_slot")
    .eq("id", serviceRequestId)
    .maybeSingle();

  if (!sr) return null;

  return {
    serviceType: String(sr.service_type ?? "Service"),
    area: String(sr.area ?? ""),
    serviceDate: formatIsoAsDdMmYyyy(String(sr.service_date ?? "")),
    preferredTimeSlot: String(sr.preferred_time_slot ?? "").replace(/:00$/, ""),
  };
}

/** Notify one worker about one offer across app + WhatsApp + SMS. */
export async function notifyWorkerOffer(
  supabase: SupabaseClient,
  input: {
    offerId: string;
    workerId: string;
    serviceRequestId: string;
    context: OfferNotificationContext;
    workerMobile: string;
    lang?: "mr" | "hi" | "en";
  },
): Promise<void> {
  const lang = resolveWorkerNotificationLang(input.lang);
  const context = {
    ...input.context,
    bookingReference:
      input.context.bookingReference?.trim() || shortOfferReference(input.offerId),
  };
  const waBody = workerOfferNotificationMessage(lang, context);

  // App/in-app record (visible in worker PWA)
  const appKey = `offer:${input.offerId}:app`;
  await upsertNotificationRecord(supabase, {
    offerId: input.offerId,
    workerId: input.workerId,
    channel: "app",
    idempotencyKey: appKey,
    status: "sent",
    providerMessageId: "in_app",
  });

  workerLog("WORKER-NOTIFICATION", {
    offerId: input.offerId,
    workerId: input.workerId,
    channel: "app",
    status: "sent",
  });

  // WhatsApp
  const waKey = `offer:${input.offerId}:whatsapp`;
  const waResult = await sendWhatsAppText(input.workerMobile, waBody);
  const waStore = notificationStoreFieldsFromSend(waResult);
  await upsertNotificationRecord(supabase, {
    offerId: input.offerId,
    workerId: input.workerId,
    channel: "whatsapp",
    idempotencyKey: waKey,
    status: waStore.status,
    providerMessageId: waStore.providerMessageId,
    errorMessage: waStore.errorMessage,
    mocked: waStore.mocked,
  });

  workerLog("WORKER-NOTIFICATION", {
    offerId: input.offerId,
    workerId: input.workerId,
    channel: "whatsapp",
    status: waStore.mocked ? "mocked" : waStore.status,
    result: waStore.mocked ? MOCK_NOTIFICATION_MARKER : waResult.error,
  });

  // SMS
  const smsBody = workerOfferSmsMessage(context);
  const smsKey = `offer:${input.offerId}:sms`;
  const smsResult = await sendSmsText(input.workerMobile, smsBody);
  const smsStore = notificationStoreFieldsFromSend(smsResult);
  await upsertNotificationRecord(supabase, {
    offerId: input.offerId,
    workerId: input.workerId,
    channel: "sms",
    idempotencyKey: smsKey,
    status: smsStore.status,
    providerMessageId: smsStore.providerMessageId,
    errorMessage: smsStore.errorMessage,
    mocked: smsStore.mocked,
  });

  workerLog("WORKER-NOTIFICATION", {
    offerId: input.offerId,
    workerId: input.workerId,
    channel: "sms",
    status: smsStore.mocked ? "mocked" : smsStore.status,
    result: smsStore.mocked ? MOCK_NOTIFICATION_MARKER : smsResult.error,
  });
}

export async function notifyWorkersForOffers(
  supabase: SupabaseClient,
  input: {
    serviceRequestId: string;
    offers: CreatedOfferRecord[];
  },
): Promise<void> {
  const ctx = await loadOfferNotificationContext(supabase, input.serviceRequestId);
  if (!ctx) return;

  const workerIds = input.offers.map((o) => o.worker_id);
  const { data: workers } = await supabase
    .from("workers")
    .select('id, mobile_number, preferred_language')
    .in("id", workerIds);

  const workerMap = new Map(
    (workers ?? []).map((w) => [
      String(w.id),
      {
        mobile: String(w.mobile_number ?? ""),
        lang: resolveWorkerNotificationLang(w.preferred_language),
      },
    ]),
  );

  for (const offer of input.offers) {
    const worker = workerMap.get(offer.worker_id);
    if (!worker?.mobile) continue;

    await notifyWorkerOffer(supabase, {
      offerId: offer.id,
      workerId: offer.worker_id,
      serviceRequestId: input.serviceRequestId,
      context: ctx,
      workerMobile: worker.mobile,
      lang: worker.lang,
    });
  }
}
