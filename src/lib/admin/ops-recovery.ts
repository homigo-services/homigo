import type { SupabaseClient } from "@supabase/supabase-js";
import { expireDueOnlinePayments } from "@/lib/payments/lifecycle";
import { tryFinalizeExistingAssignment } from "@/lib/whatsapp/booking-confirmation";
import { getServiceRequestById, updateServiceRequestStatus } from "@/lib/service-requests/queries";
import {
  processExpiredWorkerOffers,
  startNextWorkerMatchingBatch,
} from "@/lib/workers/batch-matching";
import { sendWorkerNotFoundForServiceRequest } from "@/lib/workers/customer-notify";
import { notifyWorkersForOffers } from "@/lib/workers/notify-offer";
import { listOffersForServiceRequest } from "@/lib/workers/offers";
import { workerLog } from "@/lib/workers/worker-log";

export type AdminOpsAction =
  | "resend_booking_confirmation"
  | "resend_worker_offer_notifications"
  | "process_expired_offers"
  | "notify_worker_not_found"
  | "retry_matching"
  | "expire_pending_payments";

export interface AdminOpsResult {
  ok: boolean;
  action: AdminOpsAction;
  alreadyDone?: boolean;
  error?: string;
  details?: Record<string, unknown>;
}

function logOps(action: AdminOpsAction, serviceRequestId: string | undefined, result: string) {
  workerLog("ADMIN-OPS", {
    serviceRequestId: serviceRequestId ?? "",
    status: action,
    result,
  });
}

async function loadAssignedBooking(
  supabase: SupabaseClient,
  serviceRequestId: string,
): Promise<{ id: string; booking_status: string } | null> {
  const { data } = await supabase
    .from("booking")
    .select("id, booking_status")
    .eq("sevice_request_id", serviceRequestId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? { id: String(data.id), booking_status: String(data.booking_status) } : null;
}

export async function executeAdminOpsAction(
  supabase: SupabaseClient,
  input: {
    action: AdminOpsAction;
    serviceRequestId?: string;
    bookingId?: string;
  },
): Promise<AdminOpsResult> {
  const action = input.action;

  if (action === "process_expired_offers") {
    const expired = await processExpiredWorkerOffers(supabase);
    logOps(action, input.serviceRequestId, `processed=${expired.processed} advanced=${expired.advanced}`);
    return {
      ok: true,
      action,
      details: {
        processed: expired.processed,
        advanced: expired.advanced,
        errors: expired.errors,
      },
    };
  }

  if (action === "expire_pending_payments") {
    const scopedBookingId = String(input.bookingId ?? "").trim();
    const srId = String(input.serviceRequestId ?? "").trim();
    if (!scopedBookingId && !srId) {
      return { ok: false, action, error: "booking_or_service_request_required" };
    }
    let bookingId = scopedBookingId;
    if (!bookingId) {
      const booking = await loadAssignedBooking(supabase, srId);
      bookingId = booking?.id ?? "";
    }
    if (!bookingId) {
      logOps(action, srId || undefined, "no_booking");
      return {
        ok: true,
        action,
        alreadyDone: true,
        details: { processed: 0, reason: "no_booking" },
      };
    }
    const expired = await expireDueOnlinePayments(supabase, new Date(), { bookingId });
    logOps(action, srId || undefined, `booking=${bookingId} processed=${expired.processed}`);
    return {
      ok: true,
      action,
      alreadyDone: expired.processed === 0,
      details: {
        processed: expired.processed,
        errors: expired.errors,
        bookingId,
      },
    };
  }

  const srId = String(input.serviceRequestId ?? "").trim();
  if (!srId) {
    return { ok: false, action, error: "service_request_id_required" };
  }

  const sr = await getServiceRequestById(supabase, srId);
  if (sr.notFound || !sr.data) {
    return { ok: false, action, error: "service_request_not_found" };
  }

  if (action === "resend_booking_confirmation") {
    const result = await tryFinalizeExistingAssignment(supabase, srId);
    if (!result.ok && result.error === "No assigned booking") {
      return { ok: false, action, error: "no_assigned_booking" };
    }
    logOps(action, srId, result.alreadyConfirmed ? "already" : result.ok ? "sent" : result.error ?? "failed");
    return {
      ok: result.ok,
      action,
      alreadyDone: result.alreadyConfirmed,
      error: result.ok ? undefined : result.error,
      details: { notified: result.notified, alreadyConfirmed: result.alreadyConfirmed },
    };
  }

  if (action === "notify_worker_not_found") {
    const result = await sendWorkerNotFoundForServiceRequest(supabase, srId);
    logOps(action, srId, result.alreadyNotified ? "already" : result.ok ? "sent" : result.error ?? "failed");
    return {
      ok: result.ok,
      action,
      alreadyDone: result.alreadyNotified,
      error: result.error,
      details: { notified: result.notified },
    };
  }

  if (action === "resend_worker_offer_notifications") {
    const offers = await listOffersForServiceRequest(supabase, srId);
    if (offers.error) return { ok: false, action, error: offers.error };
    const pending = offers.data.filter((o) => o.status === "pending");
    if (pending.length === 0) {
      return { ok: true, action, alreadyDone: true, details: { offerCount: 0 } };
    }
    await notifyWorkersForOffers(supabase, {
      serviceRequestId: srId,
      offers: pending.map((o) => ({
        id: o.id,
        worker_id: o.worker_id,
        expires_at: o.expires_at,
        batch_number: o.batch_number,
      })),
    });
    logOps(action, srId, `offers=${pending.length}`);
    return { ok: true, action, details: { offerCount: pending.length } };
  }

  if (action === "retry_matching") {
    const booking = await loadAssignedBooking(supabase, srId);
    if (booking && (booking.booking_status === "assigned" || booking.booking_status === "completed")) {
      return { ok: false, action, error: "already_assigned" };
    }

    const offers = await listOffersForServiceRequest(supabase, srId);
    if (offers.data.some((o) => o.status === "accepted")) {
      return { ok: false, action, error: "already_assigned" };
    }

    const status = String(sr.data.status ?? "").toLowerCase();
    if (status === "cancelled" || status === "canceled" || status === "completed") {
      return { ok: false, action, error: "invalid_status" };
    }

    if (status === "worker_not_found") {
      await supabase
        .from("worker_service_offers")
        .update({ status: "expired", updated_at: new Date().toISOString() })
        .eq("service_request_id", srId)
        .eq("status", "pending");
      const reset = await updateServiceRequestStatus(supabase, srId, "new");
      if (reset.error) return { ok: false, action, error: reset.error };
    } else if (offers.data.some((o) => o.status === "pending")) {
      return { ok: false, action, error: "offers_pending" };
    }

    const match = await startNextWorkerMatchingBatch(supabase, srId);
    logOps(
      action,
      srId,
      match.error ?? `offers=${match.offers.length} noMore=${Boolean(match.noMoreWorkers)}`,
    );
    return {
      ok: !match.error,
      action,
      error: match.error ?? undefined,
      details: {
        offerCount: match.offers.length,
        noMoreWorkers: Boolean(match.noMoreWorkers),
        matchingStatus: match.batch.status,
      },
    };
  }

  return { ok: false, action, error: "unknown_action" };
}
