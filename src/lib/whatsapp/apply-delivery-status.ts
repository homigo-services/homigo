import type { SupabaseClient } from "@supabase/supabase-js";
import { isMockNotificationRecord } from "@/lib/workers/notify-offer";
import { decideDeliveryUpdate, parseDeliveryStatuses } from "@/lib/whatsapp/delivery-status";
import { applyHistoryDeliveryStatus } from "@/lib/whatsapp/message-log";

/**
 * Reconcile Meta status callbacks onto notification_records.
 * Does not send another WhatsApp or SMS message.
 */
export async function recordWhatsAppDeliveryStatuses(
  supabase: SupabaseClient,
  statuses: unknown[],
): Promise<{ updated: number; ignored: number }> {
  const events = parseDeliveryStatuses(statuses);
  let updated = 0;
  let ignored = 0;

  for (const event of events) {
    await applyHistoryDeliveryStatus(supabase, event.id, event.status);
    if (typeof supabase.rpc === "function") {
      await supabase.rpc("apply_whatsapp_effect_delivery", {
        p_provider_message_id: event.id,
        p_status: event.status,
      });
    }
    const { data: rows, error } = await supabase
      .from("notification_records")
      .select("id, status, error_message, provider_message_id, sent_at")
      .eq("provider_message_id", event.id);

    if (error || !rows?.length) {
      ignored += 1;
      continue;
    }

    for (const row of rows) {
      if (isMockNotificationRecord(row)) {
        ignored += 1;
        continue;
      }
      const next = decideDeliveryUpdate(
        { status: row.status, errorMessage: row.error_message },
        { status: event.status, timestamp: event.timestamp, errorCode: event.errorCode },
      );
      if (!next) {
        ignored += 1;
        continue;
      }

      const patch = {
        status: next.status,
        error_message: next.errorMessage,
        failed_at: next.failedAt,
        updated_at: new Date().toISOString(),
      };
      const update = supabase.from("notification_records").update(patch).eq("id", row.id);
      const guarded =
        row.error_message == null
          ? update.is("error_message", null)
          : update.eq("error_message", row.error_message);
      const { data: written, error: updateError } = await guarded.select("id").maybeSingle();

      if (updateError || !written?.id) ignored += 1;
      else updated += 1;
    }
  }

  return { updated, ignored };
}
