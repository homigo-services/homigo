import { AsyncLocalStorage } from "node:async_hooks";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  currentWebhookLease,
  isWebhookRpcMissing,
  parseRpcObject,
  WebhookOwnershipLost,
} from "./webhook-lease";

/** Latest messages loaded for one turn. Older rows stay in the database. */
export const RECENT_MESSAGE_LIMIT = 20;

export type MessageDirection = "inbound" | "outbound";
export type MessageProcessingStatus =
  | "received"
  | "processed"
  | "accepted"
  | "rejected"
  | "delivered"
  | "read"
  | "failed"
  | "duplicate";

export type OutboundOutcome = "accepted" | "rejected" | "failed";

export interface StoredChatMessage {
  customerId: string;
  conversationId: string | null;
  sessionId?: string | null;
  bookingId: string | null;
  direction: MessageDirection;
  providerMessageId: string | null;
  body: string;
  processingStatus: MessageProcessingStatus;
  providerTimestamp?: string | null;
  createdAt: string;
}

export interface MessageScope {
  supabase: SupabaseClient;
  customerId: string;
  conversationId: string;
  sessionId?: string | null;
  bookingId?: string | null;
}

export interface PersistenceGap {
  code: string;
  count: number;
  since: string;
  lastDetail: string | null;
}

const scopeStore = new AsyncLocalStorage<MessageScope>();
const gaps = new Map<string, PersistenceGap>();
const lastGapLogAt = new Map<string, number>();
const STATUS_RANK: Record<MessageProcessingStatus, number> = {
  duplicate: 0,
  received: 1,
  processed: 2,
  accepted: 3,
  rejected: 3,
  failed: 3,
  delivered: 4,
  read: 5,
};

export function clipMessageBody(body: string, max = 1000): string {
  return body.replace(/\s+/g, " ").trim().slice(0, max);
}

export function isPersistentWrite(result: { stored: boolean }): boolean {
  return result.stored === true;
}

export function noteOperationalGap(code: string, detail?: string): void {
  const existing = gaps.get(code) ?? {
    code,
    count: 0,
    since: new Date().toISOString(),
    lastDetail: null,
  };
  existing.count += 1;
  existing.lastDetail = detail ?? existing.lastDetail;
  gaps.set(code, existing);
  const now = Date.now();
  if (now - (lastGapLogAt.get(code) ?? 0) < 60_000) return;
  lastGapLogAt.set(code, now);
  console.error("[whatsapp] persistence gap", {
    code,
    count: existing.count,
    detail: detail ?? null,
  });
}

export function getHistoryPersistenceStatus(): {
  historyPersistent: boolean;
  gaps: PersistenceGap[];
} {
  return {
    historyPersistent:
      !gaps.has("HISTORY_PERSISTENCE_UNAVAILABLE") &&
      !gaps.has("SESSION_STORE_UNAVAILABLE"),
    gaps: [...gaps.values()],
  };
}

export function resetPersistenceGapsForTests(): void {
  gaps.clear();
  lastGapLogAt.clear();
}

/** Newest first, only this customer's rows, never the full history. */
export function selectRecentMessages<T extends { customerId: string; createdAt: string }>(
  rows: readonly T[],
  customerId: string,
  limit = RECENT_MESSAGE_LIMIT,
): T[] {
  const cap = Math.min(Math.max(1, limit), RECENT_MESSAGE_LIMIT);
  return rows
    .filter((row) => row.customerId === customerId)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, cap);
}

export function nextProcessingStatus(
  current: MessageProcessingStatus | null,
  incoming: MessageProcessingStatus,
): MessageProcessingStatus {
  if (!current) return incoming;
  if (current === "read") return "read";
  if (
    current === "delivered" &&
    (incoming === "failed" ||
      incoming === "rejected" ||
      incoming === "accepted" ||
      incoming === "received" ||
      incoming === "processed")
  ) {
    return current;
  }
  if (
    (current === "failed" || current === "rejected") &&
    incoming !== "delivered" &&
    incoming !== "read"
  ) {
    return current;
  }
  if (STATUS_RANK[incoming] < STATUS_RANK[current]) return current;
  return incoming;
}

export function deliveryToHistoryStatus(status: string): MessageProcessingStatus | null {
  switch (status.trim().toLowerCase()) {
    case "sent":
    case "accepted":
      return "accepted";
    case "delivered":
      return "delivered";
    case "read":
      return "read";
    case "failed":
      return "failed";
    case "rejected":
      return "rejected";
    default:
      return null;
  }
}

export function enterMessageScope(scope: MessageScope): void {
  scopeStore.enterWith(scope);
}

function missingRelation(message: string, table: string): boolean {
  return (
    new RegExp(table, "i").test(message) &&
    /schema cache|does not exist|could not find the table|could not find the function/i.test(
      message,
    )
  );
}

function missingColumn(message: string, column: string): boolean {
  return new RegExp(column, "i").test(message) && /column|schema cache/i.test(message);
}

export async function appendWhatsAppMessage(
  supabase: SupabaseClient,
  row: StoredChatMessage,
): Promise<{ stored: boolean; degraded?: boolean; reason?: "unavailable" | "duplicate" | "failed" }> {
  if (!row.customerId) {
    noteOperationalGap("HISTORY_WRITE_FAILED", "missing customer");
    return { stored: false, reason: "failed" };
  }
  const body = clipMessageBody(row.body);
  if (!body) {
    noteOperationalGap("HISTORY_WRITE_FAILED", "empty body");
    return { stored: false, reason: "failed" };
  }

  const payload: Record<string, unknown> = {
    customer_id: row.customerId,
    conversation_id: row.conversationId,
    booking_id: row.bookingId,
    direction: row.direction,
    provider_message_id: row.providerMessageId,
    body,
    processing_status: row.processingStatus,
    created_at: row.createdAt,
  };
  if (row.sessionId) payload.session_id = row.sessionId;
  if (row.providerTimestamp) payload.provider_timestamp = row.providerTimestamp;

  const lease = currentWebhookLease();
  if (lease) {
    if (lease.lost) throw new WebhookOwnershipLost();
    const fenced = await supabase.rpc("append_whatsapp_message_as_owner", {
      p_message_id: lease.messageId,
      p_token: lease.token,
      p_row: payload,
    });
    if (fenced.error) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      noteOperationalGap("HISTORY_WRITE_FAILED", fenced.error.message);
      return { stored: false, reason: "failed" };
    }
    const bodyResult = parseRpcObject(fenced.data);
    if (bodyResult?.error === "ownership_lost") throw new WebhookOwnershipLost();
    if (bodyResult?.error === "unavailable") {
      noteOperationalGap("HISTORY_PERSISTENCE_UNAVAILABLE");
      return { stored: false, reason: "unavailable" };
    }
    if (bodyResult?.duplicate === true) return { stored: false, reason: "duplicate" };
    if (bodyResult?.ok === true) return { stored: true };
    noteOperationalGap("HISTORY_WRITE_FAILED", String(bodyResult?.error ?? "insert"));
    return { stored: false, reason: "failed" };
  }

  let degraded = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { error } = await supabase.from("whatsapp_messages").insert(payload);
    if (!error) {
      gaps.delete("HISTORY_PERSISTENCE_UNAVAILABLE");
      console.log("[whatsapp] message stored", {
        direction: row.direction,
        status: row.processingStatus,
        messageSuffix: row.providerMessageId?.slice(-8) ?? null,
        degraded,
      });
      return { stored: true, degraded };
    }

    if (missingRelation(error.message, "whatsapp_messages")) {
      noteOperationalGap("HISTORY_PERSISTENCE_UNAVAILABLE");
      return { stored: false, reason: "unavailable" };
    }
    if (error.code === "23505") {
      console.log("[whatsapp] message deduplicated", {
        messageSuffix: row.providerMessageId?.slice(-8) ?? null,
      });
      return { stored: false, reason: "duplicate" };
    }
    const optional = ["session_id", "provider_timestamp"].find((column) =>
      missingColumn(error.message, column),
    );
    if (optional && payload[optional] !== undefined) {
      noteOperationalGap("HISTORY_SCHEMA_MISMATCH", optional);
      delete payload[optional];
      degraded = true;
      continue;
    }
    noteOperationalGap("HISTORY_WRITE_FAILED", error.code ?? "insert");
    return { stored: false, reason: "failed" };
  }

  noteOperationalGap("HISTORY_WRITE_FAILED", "retries exhausted");
  return { stored: false, reason: "failed" };
}

export async function applyHistoryDeliveryStatus(
  supabase: SupabaseClient,
  providerMessageId: string,
  incomingStatus: string,
): Promise<{ updated: boolean; reason: string }> {
  const next = deliveryToHistoryStatus(incomingStatus);
  if (!next || !providerMessageId) return { updated: false, reason: "ignored" };

  const { data, error } = await supabase
    .from("whatsapp_messages")
    .select("id, processing_status")
    .eq("provider_message_id", providerMessageId)
    .limit(1);

  if (error) {
    if (missingRelation(error.message, "whatsapp_messages")) {
      noteOperationalGap("HISTORY_PERSISTENCE_UNAVAILABLE");
      return { updated: false, reason: "unavailable" };
    }
    noteOperationalGap("HISTORY_WRITE_FAILED", error.code ?? "delivery-read");
    return { updated: false, reason: "failed" };
  }

  const row = Array.isArray(data) ? data[0] : null;
  if (!row?.id) return { updated: false, reason: "missing" };

  const current = String(row.processing_status ?? "") as MessageProcessingStatus;
  const resolved = nextProcessingStatus(current, next);
  if (resolved === current) return { updated: false, reason: "unchanged" };

  const { data: written, error: updateError } = await supabase
    .from("whatsapp_messages")
    .update({ processing_status: resolved })
    .eq("id", row.id)
    .eq("processing_status", current)
    .select("id");

  if (updateError) {
    if (missingRelation(updateError.message, "whatsapp_messages")) {
      noteOperationalGap("HISTORY_PERSISTENCE_UNAVAILABLE");
      return { updated: false, reason: "unavailable" };
    }
    noteOperationalGap("HISTORY_WRITE_FAILED", updateError.code ?? "delivery-update");
    return { updated: false, reason: "failed" };
  }

  const updated = Array.isArray(written) ? written.length > 0 : Boolean(written);
  if (updated) {
    console.log("[whatsapp] delivery status stored", {
      messageSuffix: providerMessageId.slice(-8),
      status: resolved,
    });
  }
  return { updated, reason: updated ? "updated" : "unchanged" };
}

export async function recordOutboundFromScope(input: {
  providerMessageId?: string | null;
  body: string;
  outcome: OutboundOutcome;
}): Promise<void> {
  const scope = scopeStore.getStore();
  if (!scope) return;
  await appendWhatsAppMessage(scope.supabase, {
    customerId: scope.customerId,
    conversationId: scope.conversationId,
    sessionId: scope.sessionId ?? null,
    bookingId: scope.bookingId ?? null,
    direction: "outbound",
    providerMessageId: input.providerMessageId ?? null,
    body: input.body,
    processingStatus: input.outcome,
    createdAt: new Date().toISOString(),
  });
}

export async function archiveActiveSession(
  supabase: SupabaseClient,
  snapshot: {
    customerId: string | null;
    conversationId: string;
    bookingId: string | null;
    serviceRequestId: string | null;
    state: string;
    context: Record<string, unknown>;
    reason: string;
  },
): Promise<{ stored: boolean; reason?: "unavailable" | "failed" | "duplicate" }> {
  const lease = currentWebhookLease();
  if (lease) {
    if (lease.lost) throw new WebhookOwnershipLost();
    const fenced = await supabase.rpc("archive_whatsapp_session_as_owner", {
      p_message_id: lease.messageId,
      p_token: lease.token,
      p_row: {
        customer_id: snapshot.customerId,
        conversation_id: snapshot.conversationId,
        booking_id: snapshot.bookingId,
        service_request_id: snapshot.serviceRequestId,
        state: snapshot.state,
        context: snapshot.context,
        archived_reason: snapshot.reason,
      },
    });
    if (fenced.error) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      noteOperationalGap("ARCHIVE_WRITE_FAILED", fenced.error.message);
      return { stored: false, reason: "failed" };
    }
    const body = parseRpcObject(fenced.data);
    if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
    if (body?.error === "unavailable") {
      noteOperationalGap("ARCHIVE_PERSISTENCE_UNAVAILABLE");
      return { stored: false, reason: "unavailable" };
    }
    if (body?.duplicate === true) return { stored: true, reason: "duplicate" };
    if (body?.ok === true) return { stored: true };
    noteOperationalGap("ARCHIVE_WRITE_FAILED", String(body?.error ?? "insert"));
    return { stored: false, reason: "failed" };
  }
  const { error } = await supabase.from("whatsapp_session_archives").insert({
    customer_id: snapshot.customerId,
    conversation_id: snapshot.conversationId,
    booking_id: snapshot.bookingId,
    service_request_id: snapshot.serviceRequestId,
    state: snapshot.state,
    context: snapshot.context,
    archived_reason: snapshot.reason,
  });
  if (!error) {
    gaps.delete("ARCHIVE_PERSISTENCE_UNAVAILABLE");
    return { stored: true };
  }
  if (missingRelation(error.message, "whatsapp_session_archives")) {
    noteOperationalGap("ARCHIVE_PERSISTENCE_UNAVAILABLE");
    return { stored: false, reason: "unavailable" };
  }
  noteOperationalGap("ARCHIVE_WRITE_FAILED", error.code ?? "insert");
  return { stored: false, reason: "failed" };
}

export async function loadMessagePage(
  supabase: SupabaseClient,
  customerId: string,
  options: { limit: number; before?: string | null },
): Promise<{ rows: Array<Record<string, unknown>>; nextCursor: string | null; reason?: string }> {
  const cap = Math.min(Math.max(1, options.limit), 50);
  let query = supabase
    .from("whatsapp_messages")
    .select("id, booking_id, direction, processing_status, created_at")
    .eq("customer_id", customerId)
    .order("created_at", { ascending: false })
    .limit(cap + 1);
  if (options.before) query = query.lt("created_at", options.before);

  const { data, error } = await query;
  if (error) {
    if (missingRelation(error.message, "whatsapp_messages")) {
      noteOperationalGap("HISTORY_PERSISTENCE_UNAVAILABLE");
      return { rows: [], nextCursor: null, reason: "unavailable" };
    }
    noteOperationalGap("HISTORY_WRITE_FAILED", error.code ?? "page");
    return { rows: [], nextCursor: null, reason: "failed" };
  }

  const rows = (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>;
  const page = rows.slice(0, cap);
  const nextCursor =
    rows.length > cap ? String(page[page.length - 1]?.created_at ?? "") || null : null;
  return { rows: page, nextCursor };
}
