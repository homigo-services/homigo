import type { SupabaseClient } from "@supabase/supabase-js";
import {
  currentWebhookLease,
  isWebhookRpcMissing,
  parseRpcObject,
  WebhookOwnershipLost,
} from "@/lib/whatsapp/webhook-lease";
import { fetchServiceCatalog } from "./service-resolver";
import type { Worker } from "./types";

import { WORKER_BATCH_SIZE } from "@/lib/whatsapp/homigo-services";
import { canAssignNearbyWorker, isSpecificArea } from "@/lib/whatsapp/address-validate";
import { assignmentHoldReason } from "@/lib/locations/booking-area";
import {
  validateAreaAndPincode,
  workerMatchesCustomerServiceArea,
} from "@/lib/whatsapp/pincode-validate";
import {
  excludeRestrictedWorkers,
  loadRestrictedWorkerIds,
} from "@/lib/finance/restrictions";

export const MAX_MATCHED_WORKERS = WORKER_BATCH_SIZE;
export const OFFER_BATCH_TTL_MINUTES = 30;

/** Compare timestamptz ISO values using UTC epoch ms. At-or-before expiry is expired. */
export function isOfferPastExpiry(
  expiresAt: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!expiresAt) return false;
  const expiresMs = new Date(expiresAt).getTime();
  if (!Number.isFinite(expiresMs)) return false;
  return expiresMs <= nowMs;
}

const TERMINAL_SERVICE_REQUEST_STATUSES = new Set([
  "assigned",
  "completed",
  "cancelled",
  "canceled",
  "worker_not_found",
  "closed",
]);

export async function expireDuePendingOffers(
  supabase: SupabaseClient,
  nowIso: string = new Date().toISOString(),
): Promise<{ processed: number; serviceRequestIds: string[]; errors: string[] }> {
  const errors: string[] = [];
  const serviceRequestIds = new Set<string>();
  let processed = 0;

  const { data: pendingExpired, error } = await supabase
    .from("worker_service_offers")
    .select("id, service_request_id, batch_number, status")
    .eq("status", "pending")
    .lte("expires_at", nowIso);

  if (error) {
    return { processed: 0, serviceRequestIds: [], errors: [error.message] };
  }

  for (const row of pendingExpired ?? []) {
    const { error: updErr } = await supabase
      .from("worker_service_offers")
      .update({ status: "expired", updated_at: nowIso })
      .eq("id", row.id)
      .eq("status", "pending");

    if (updErr) {
      errors.push(updErr.message);
      continue;
    }

    processed += 1;
    serviceRequestIds.add(String(row.service_request_id));
  }

  return { processed, serviceRequestIds: [...serviceRequestIds], errors };
}

/** Cancel still-pending offers after the customer location changes. */
export async function cancelPendingOffersForServiceRequest(
  supabase: SupabaseClient,
  serviceRequestId: string,
  nowIso: string = new Date().toISOString(),
): Promise<{ cancelled: number; error: string | null }> {
  const id = String(serviceRequestId ?? "").trim();
  if (!id) return { cancelled: 0, error: null };

  const lease = currentWebhookLease();
  if (lease) {
    if (lease.lost) throw new WebhookOwnershipLost();
    const fenced = await supabase.rpc("cancel_pending_offers_as_owner", {
      p_message_id: lease.messageId,
      p_token: lease.token,
      p_service_request_id: id,
    });
    if (fenced.error) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      return { cancelled: 0, error: fenced.error.message };
    }
    const body = parseRpcObject(fenced.data);
    if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
    if (body?.ok !== true) return { cancelled: 0, error: String(body?.error ?? "offer cancel failed") };
    return { cancelled: Number(body.cancelled ?? 0), error: null };
  }

  const { data, error } = await supabase
    .from("worker_service_offers")
    .update({ status: "cancelled", updated_at: nowIso })
    .eq("service_request_id", id)
    .eq("status", "pending")
    .select("id");

  if (error) return { cancelled: 0, error: error.message };
  return { cancelled: data?.length ?? 0, error: null };
}

export async function canAdvanceMatchingAfterExpiry(
  supabase: SupabaseClient,
  serviceRequestId: string,
): Promise<boolean> {
  const { data: sr } = await supabase
    .from("service-request")
    .select("id, status")
    .eq("id", serviceRequestId)
    .maybeSingle();
  if (!sr?.id) return false;
  if (TERMINAL_SERVICE_REQUEST_STATUSES.has(String(sr.status ?? "").toLowerCase())) {
    return false;
  }

  const { data: booking } = await supabase
    .from("booking")
    .select("id")
    .eq("sevice_request_id", serviceRequestId)
    .limit(1)
    .maybeSingle();
  if (booking?.id) return false;

  const { data: accepted } = await supabase
    .from("worker_service_offers")
    .select("id")
    .eq("service_request_id", serviceRequestId)
    .eq("status", "accepted")
    .maybeSingle();
  if (accepted?.id) return false;

  const { data: conversation } = await supabase
    .from("whatsapp_conversations")
    .select("id, last_message_at, state")
    .eq("service_request_id", serviceRequestId)
    .maybeSingle();

  // The customer chat can move on after confirmation. Matching stays on the request.
  if (conversation?.state === "worker_assignment") {
    const lastMs = new Date(String(conversation.last_message_at ?? "")).getTime();
    if (!Number.isFinite(lastMs) || Date.now() - lastMs > 24 * 60 * 60 * 1000) {
      return false;
    }
  }

  return true;
}

export type WorkerMatchRank = "pincode" | "area" | "other";

export interface MatchedWorker {
  id: string;
  name: string;
  mobile: string;
  area: string | null;
  pincode: string | null;
  rank: WorkerMatchRank;
}

export interface MatchWorkersInput {
  serviceId?: string;
  serviceType?: string;
  area: string;
  pincode: string;
  addressLine?: string | null;
  flatNumber?: string | null;
  buildingName?: string | null;
  excludeWorkerIds?: string[];
}

function normalize(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function workerName(row: Record<string, unknown>): string {
  const full = row["Full name"];
  return typeof full === "string" && full.trim() ? full.trim() : "Worker";
}

export async function resolveServiceId(
  supabase: SupabaseClient,
  input: { serviceId?: string; serviceType?: string },
): Promise<{ serviceId: string | null; error: string | null }> {
  if (input.serviceId) {
    return { serviceId: input.serviceId, error: null };
  }

  const name = input.serviceType?.trim();
  if (!name) {
    return { serviceId: null, error: "Service id or service type required" };
  }

  const { data: catalog, error } = await fetchServiceCatalog(supabase);
  if (error) {
    return { serviceId: null, error };
  }

  const target = normalize(name);
  const exact = catalog.find((row) => normalize(row.name) === target);

  if (!exact?.id) {
    return { serviceId: null, error: `Unknown service: ${name}` };
  }

  return { serviceId: exact.id, error: null };
}

export interface RankableWorker {
  id: string;
  name: string;
  mobile: string;
  area: string | null;
  pincode: string | null;
}

/**
 * Rank workers already restricted to the customer's service area.
 * Priority: exact PIN → same area → other workers in that same service area.
 * `other` never means a worker from a different city.
 */
export function rankWorkersInServiceArea(
  workers: RankableWorker[],
  customer: { area: string; pincode: string },
  excludeWorkerIds?: string[],
): MatchedWorker[] {
  const targetPincode = normalize(customer.pincode);
  const targetArea = normalize(customer.area);
  const ranked: MatchedWorker[] = [];
  const seen = new Set<string>();

  const addWorkers = (rows: RankableWorker[], rank: WorkerMatchRank) => {
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      ranked.push({
        id: row.id,
        name: row.name,
        mobile: row.mobile,
        area: row.area,
        pincode: row.pincode,
        rank,
      });
    }
  };

  const eligible = workers.filter((worker) => {
    if (excludeWorkerIds?.includes(worker.id)) return false;
    return workerMatchesCustomerServiceArea(
      { id: worker.id, area: worker.area, pincode: worker.pincode },
      customer,
    );
  });

  addWorkers(
    eligible.filter((w) => normalize(w.pincode) === targetPincode),
    "pincode",
  );
  addWorkers(
    eligible.filter((w) => normalize(w.area) === targetArea),
    "area",
  );
  addWorkers(eligible, "other");

  return ranked.slice(0, MAX_MATCHED_WORKERS);
}

/**
 * Deterministic worker ranking for a service request location.
 * Eligible workers are restricted to the customer's configured service area.
 * Priority: exact pincode → same area → other workers in that same service area.
 * There is no cross-city `other` fallback.
 */
export async function matchWorkersForServiceRequest(
  supabase: SupabaseClient,
  input: MatchWorkersInput,
): Promise<{
  workers: MatchedWorker[];
  serviceId: string | null;
  error: string | null;
}> {
  const resolved = await resolveServiceId(supabase, input);
  if (resolved.error || !resolved.serviceId) {
    return { workers: [], serviceId: null, error: resolved.error };
  }

  const serviceId = resolved.serviceId;

  if (assignmentHoldReason(input.area, input.pincode)) {
    return { workers: [], serviceId, error: "area_verification_pending" };
  }

  if (!isSpecificArea(input.area) || !validateAreaAndPincode({
    area: input.area,
    pincode: input.pincode,
  }).valid) {
    return { workers: [], serviceId, error: "incomplete_location" };
  }

  if (
    input.addressLine != null &&
    input.addressLine.trim() !== "" &&
    !canAssignNearbyWorker({
      area: input.area,
      pincode: input.pincode,
      addressLine: input.addressLine,
      flatNumber: input.flatNumber,
      buildingName: input.buildingName,
    })
  ) {
    return { workers: [], serviceId, error: "incomplete_location" };
  }

  const { data: workerServiceRows, error: wsError } = await supabase
    .from("worker_services")
    .select("worker_id")
    .eq("service_id", serviceId)
    .eq("is_active", true);

  if (wsError) {
    return { workers: [], serviceId, error: wsError.message };
  }

  const workerIds = [
    ...new Set((workerServiceRows ?? []).map((r) => String(r.worker_id))),
  ];

  if (workerIds.length === 0) {
    return { workers: [], serviceId, error: null };
  }

  const { data: workers, error: workerError } = await supabase
    .from("workers")
    .select('id, "Full name", mobile_number, area, pincode, status, is_verified, is_available, deleted_at')
    .in("id", workerIds)
    .eq("status", "active")
    .eq("is_verified", true)
    .eq("is_available", true)
    .is("deleted_at", null);

  if (workerError) {
    return { workers: [], serviceId, error: workerError.message };
  }

  const restrictedIds = await loadRestrictedWorkerIds(supabase);
  const ranked = rankWorkersInServiceArea(
    excludeRestrictedWorkers(
      (workers ?? []).map((row) => {
        const record = row as Record<string, unknown>;
        return {
          id: String(record.id),
          name: workerName(record),
          mobile: String(record.mobile_number ?? ""),
          area: record.area ? String(record.area) : null,
          pincode: record.pincode ? String(record.pincode) : null,
        };
      }),
      restrictedIds,
    ),
    { area: input.area, pincode: input.pincode },
    input.excludeWorkerIds,
  );

  return {
    workers: ranked,
    serviceId,
    error: null,
  };
}

export type BatchMatchingStatus =
  | "not_started"
  | "offers_pending"
  | "accepted"
  | "expired"
  | "no_workers";

export interface BatchStatusSummary {
  batchNumber: number;
  status: BatchMatchingStatus;
  offerCount: number;
  pendingCount: number;
  acceptedWorkerId: string | null;
  earliestExpiry: string | null;
  bookingId: string | null;
}

/** Inspect batch 1 offer state for a service request. */
export async function getBatchStatus(
  supabase: SupabaseClient,
  serviceRequestId: string,
  batchNumber = 1,
): Promise<{ data: BatchStatusSummary; error: string | null }> {
  const { data: offers, error } = await supabase
    .from("worker_service_offers")
    .select("id, worker_id, status, expires_at, batch_number")
    .eq("service_request_id", serviceRequestId)
    .eq("batch_number", batchNumber)
    .order("offered_at", { ascending: true });

  if (error) {
    return {
      data: {
        batchNumber,
        status: "not_started",
        offerCount: 0,
        pendingCount: 0,
        acceptedWorkerId: null,
        earliestExpiry: null,
        bookingId: null,
      },
      error: error.message,
    };
  }

  const rows = offers ?? [];
  if (rows.length === 0) {
    return {
      data: {
        batchNumber,
        status: "not_started",
        offerCount: 0,
        pendingCount: 0,
        acceptedWorkerId: null,
        earliestExpiry: null,
        bookingId: null,
      },
      error: null,
    };
  }

  const accepted = rows.find((r) => r.status === "accepted");
  const pending = rows.filter((r) => r.status === "pending");
  const now = Date.now();

  let status: BatchMatchingStatus = "offers_pending";
  if (accepted) {
    status = "accepted";
  } else if (
    pending.length === 0 &&
    rows.every((r) => r.status === "expired" || r.status === "cancelled")
  ) {
    status = "expired";
  } else if (pending.length === 0) {
    status = "expired";
  } else if (pending.every((r) => new Date(String(r.expires_at)).getTime() <= now)) {
    status = "expired";
  }

  const { data: booking } = await supabase
    .from("booking")
    .select("id")
    .eq("sevice_request_id", serviceRequestId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return {
    data: {
      batchNumber,
      status,
      offerCount: rows.length,
      pendingCount: pending.filter(
        (r) => new Date(String(r.expires_at)).getTime() > now,
      ).length,
      acceptedWorkerId: accepted ? String(accepted.worker_id) : null,
      earliestExpiry: pending[0]?.expires_at ? String(pending[0].expires_at) : null,
      bookingId: booking?.id ? String(booking.id) : null,
    },
    error: null,
  };
}

/** Reusable hook for a future batch 2 — not invoked automatically in Phase 4B. */
export async function canCreateNextBatch(
  supabase: SupabaseClient,
  serviceRequestId: string,
  currentBatch: number,
): Promise<{ allowed: boolean; reason: string | null }> {
  const summary = await getBatchStatus(supabase, serviceRequestId, currentBatch);
  if (summary.error) {
    return { allowed: false, reason: summary.error };
  }

  if (summary.data.status === "accepted") {
    return { allowed: false, reason: "Worker already assigned" };
  }

  if (summary.data.status !== "expired") {
    return { allowed: false, reason: "Current batch still pending" };
  }

  const nextExists = await getBatchStatus(supabase, serviceRequestId, currentBatch + 1);
  if ((nextExists.data.offerCount ?? 0) > 0) {
    return { allowed: false, reason: "Next batch already exists" };
  }

  return { allowed: true, reason: null };
}
