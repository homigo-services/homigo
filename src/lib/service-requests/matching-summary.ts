import type { SupabaseClient } from "@supabase/supabase-js";
import { getBatchStatus } from "@/lib/workers/matching";
import { listOffersForServiceRequest } from "@/lib/workers/offers";

export interface ServiceRequestMatchingSummary {
  matching_status: string;
  service_request_status: string | null;
  batch_number: number;
  latest_batch_number: number;
  offer_count: number;
  pending_offers: number;
  accepted_worker_id: string | null;
  accepted_worker_name: string | null;
  offer_expires_at: string | null;
  booking_id: string | null;
  failed_notifications: number;
  failed_notifications_historical: number;
  offers: Array<{
    id: string;
    worker_id: string;
    worker_name: string;
    status: string;
    expires_at: string;
    batch_number: number;
  }>;
}

export async function getServiceRequestMatchingSummary(
  supabase: SupabaseClient,
  serviceRequestId: string,
): Promise<{ data: ServiceRequestMatchingSummary; error: string | null }> {
  const empty: ServiceRequestMatchingSummary = {
    matching_status: "unknown",
    service_request_status: null,
    batch_number: 1,
    latest_batch_number: 1,
    offer_count: 0,
    pending_offers: 0,
    accepted_worker_id: null,
    accepted_worker_name: null,
    offer_expires_at: null,
    booking_id: null,
    failed_notifications: 0,
    failed_notifications_historical: 0,
    offers: [],
  };

  const { data: sr } = await supabase
    .from("service-request")
    .select("status")
    .eq("id", serviceRequestId)
    .maybeSingle();

  const offers = await listOffersForServiceRequest(supabase, serviceRequestId);
  if (offers.error) {
    return {
      data: { ...empty, service_request_status: sr?.status ? String(sr.status) : null },
      error: offers.error,
    };
  }

  const acceptedOffer = offers.data.find((o) => o.status === "accepted");
  const latestBatch = offers.data.reduce(
    (max, o) => Math.max(max, Number(o.batch_number) || 1),
    1,
  );
  const batch = await getBatchStatus(supabase, serviceRequestId, latestBatch);
  if (batch.error) {
    return {
      data: { ...empty, service_request_status: sr?.status ? String(sr.status) : null },
      error: batch.error,
    };
  }
  const latestBatchIds = offers.data
    .filter((o) => (Number(o.batch_number) || 1) === latestBatch)
    .map((o) => o.id);
  const historicalIds = offers.data
    .filter((o) => (Number(o.batch_number) || 1) !== latestBatch)
    .map((o) => o.id);

  const [failedNotifications, failedHistorical] = await Promise.all([
    countFailedOfferNotifications(supabase, latestBatchIds),
    countFailedOfferNotifications(supabase, historicalIds),
  ]);

  const matchingStatus =
    String(sr?.status ?? "") === "worker_not_found"
      ? "no_workers"
      : acceptedOffer
        ? "accepted"
        : batch.data.status;

  return {
    data: {
      matching_status: matchingStatus,
      service_request_status: sr?.status ? String(sr.status) : null,
      batch_number: batch.data.batchNumber,
      latest_batch_number: latestBatch,
      offer_count: offers.data.length,
      pending_offers: offers.data.filter((o) => o.status === "pending").length,
      accepted_worker_id: batch.data.acceptedWorkerId,
      accepted_worker_name: acceptedOffer?.worker_name ?? null,
      offer_expires_at: batch.data.earliestExpiry,
      booking_id: batch.data.bookingId,
      failed_notifications: failedNotifications,
      failed_notifications_historical: failedHistorical,
      offers: offers.data,
    },
    error: null,
  };
}

async function countFailedOfferNotifications(
  supabase: SupabaseClient,
  offerIds: string[],
): Promise<number> {
  if (!offerIds.length) return 0;
  const { count } = await supabase
    .from("notification_records")
    .select("id", { count: "exact", head: true })
    .in("offer_id", offerIds)
    .eq("status", "failed");
  return count ?? 0;
}
