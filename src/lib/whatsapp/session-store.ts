import type { SupabaseClient } from "@supabase/supabase-js";
import { archiveActiveSession, noteOperationalGap } from "./message-log";
import {
  currentWebhookLease,
  isWebhookRpcMissing,
  parseRpcObject,
  WebhookOwnershipLost,
} from "./webhook-lease";
import {
  bookingSnapshotFromContext,
  closedStatusFor,
  isUnfinishedSession,
  pickResumableSession,
  type SessionRecord,
  type SessionStatus,
} from "./session-model";

export interface SessionWriteResult {
  stored: boolean;
  transactional?: boolean;
  sessionId?: string | null;
  reason?: "unavailable" | "failed" | "duplicate";
}

function missingFeature(message: string): boolean {
  return /schema cache|does not exist|could not find the (table|function)/i.test(message);
}

function rowToSession(row: Record<string, unknown>): SessionRecord {
  const context = (row.context as Record<string, unknown> | null) ?? {};
  const snapshot = (row.booking_snapshot as Record<string, unknown> | null) ?? {};
  return {
    id: String(row.id),
    customerId: String(row.customer_id),
    conversationId: String(row.conversation_id ?? ""),
    bookingId: (row.booking_id as string | null) ?? null,
    serviceRequestId: (row.service_request_id as string | null) ?? null,
    status: String(row.status) as SessionStatus,
    state: String(row.state ?? ""),
    context,
    bookingSnapshot: bookingSnapshotFromContext(context, {
      bookingId: (snapshot.bookingId as string | null) ?? (row.booking_id as string | null) ?? null,
      serviceRequestId:
        (snapshot.serviceRequestId as string | null) ??
        (row.service_request_id as string | null) ??
        null,
      service: (snapshot.service as string | null) ?? null,
      problem: (snapshot.problem as string | null) ?? null,
      area: (snapshot.area as string | null) ?? null,
      pincode: (snapshot.pincode as string | null) ?? null,
      addressLine: (snapshot.addressLine as string | null) ?? null,
      flat: (snapshot.flat as string | null) ?? null,
      building: (snapshot.building as string | null) ?? null,
      bookingStatus: (snapshot.bookingStatus as string | null) ?? null,
      paymentStatus: (snapshot.paymentStatus as string | null) ?? null,
      paymentMode: (snapshot.paymentMode as string | null) ?? null,
      workerId: (snapshot.workerId as string | null) ?? null,
      corrections: Array.isArray(snapshot.corrections)
        ? snapshot.corrections.map((item) => String(item))
        : [],
    }),
    startedAt: String(row.started_at ?? row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
    closedAt: (row.closed_at as string | null) ?? null,
  };
}

export async function ensureActiveSession(
  supabase: SupabaseClient,
  input: {
    customerId: string;
    conversationId: string;
    bookingId: string | null;
    serviceRequestId: string | null;
    state: string;
    context: Record<string, unknown>;
  },
): Promise<{ sessionId: string | null; stored: boolean; reason?: "unavailable" | "failed" }> {
  const existing = await supabase
    .from("whatsapp_sessions")
    .select("id")
    .eq("customer_id", input.customerId)
    .eq("status", "active")
    .order("updated_at", { ascending: false })
    .limit(1);

  if (existing.error) {
    if (missingFeature(existing.error.message)) {
      noteOperationalGap("SESSION_STORE_UNAVAILABLE");
      return { sessionId: null, stored: false, reason: "unavailable" };
    }
    noteOperationalGap("SESSION_WRITE_FAILED", existing.error.code ?? "read");
    return { sessionId: null, stored: false, reason: "failed" };
  }

  const found = Array.isArray(existing.data) ? existing.data[0] : null;
  if (found?.id) return { sessionId: String(found.id), stored: true };

  const snapshot = bookingSnapshotFromContext(input.context, {
    bookingId: input.bookingId,
    serviceRequestId: input.serviceRequestId,
  });
  const lease = currentWebhookLease();
  if (lease) {
    if (lease.lost) throw new WebhookOwnershipLost();
    const fenced = await supabase.rpc("insert_whatsapp_session_as_owner", {
      p_message_id: lease.messageId,
      p_token: lease.token,
      p_row: {
        customer_id: input.customerId,
        conversation_id: input.conversationId,
        booking_id: input.bookingId,
        service_request_id: input.serviceRequestId,
        status: "active",
        state: input.state,
        context: input.context,
        booking_snapshot: snapshot,
      },
    });
    if (fenced.error) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      noteOperationalGap("SESSION_WRITE_FAILED", fenced.error.message);
      return { sessionId: null, stored: false, reason: "failed" };
    }
    const body = parseRpcObject(fenced.data);
    if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
    if (body?.error === "unavailable") {
      noteOperationalGap("SESSION_STORE_UNAVAILABLE");
      return { sessionId: null, stored: false, reason: "unavailable" };
    }
    if (body?.ok === true) {
      return { sessionId: body.id ? String(body.id) : null, stored: true };
    }
    noteOperationalGap("SESSION_WRITE_FAILED", String(body?.error ?? "insert"));
    return { sessionId: null, stored: false, reason: "failed" };
  }
  const inserted = await supabase
    .from("whatsapp_sessions")
    .insert({
      customer_id: input.customerId,
      conversation_id: input.conversationId,
      booking_id: input.bookingId,
      service_request_id: input.serviceRequestId,
      status: "active",
      state: input.state,
      context: input.context,
      booking_snapshot: snapshot,
    })
    .select("id")
    .limit(1);

  if (inserted.error || !Array.isArray(inserted.data) || !inserted.data[0]?.id) {
    if (inserted.error && missingFeature(inserted.error.message)) {
      noteOperationalGap("SESSION_STORE_UNAVAILABLE");
      return { sessionId: null, stored: false, reason: "unavailable" };
    }
    noteOperationalGap("SESSION_WRITE_FAILED", inserted.error?.code ?? "insert");
    return { sessionId: null, stored: false, reason: "failed" };
  }
  return { sessionId: String(inserted.data[0].id), stored: true };
}

export async function preserveCustomerSession(
  supabase: SupabaseClient,
  input: {
    customerId: string | null;
    conversationId: string;
    bookingId: string | null;
    serviceRequestId: string | null;
    state: string;
    context: Record<string, unknown>;
    reason: string;
    nextState: string;
    nextContext: Record<string, unknown>;
  },
): Promise<SessionWriteResult> {
  const lease = currentWebhookLease();
  if (lease && input.customerId) {
    if (lease.lost) throw new WebhookOwnershipLost();
    const snapshot = bookingSnapshotFromContext(input.context, {
      bookingId: input.bookingId,
      serviceRequestId: input.serviceRequestId,
    });
    const closedStatus = closedStatusFor({
      state: input.state,
      bookingId: input.bookingId,
      bookingStatus: snapshot.bookingStatus,
    });
    const fenced = await supabase.rpc("rotate_and_archive_whatsapp_session_as_owner", {
      p_message_id: lease.messageId,
      p_token: lease.token,
      p_customer_id: input.customerId,
      p_conversation_id: input.conversationId,
      p_booking_id: input.bookingId,
      p_service_request_id: input.serviceRequestId,
      p_previous_state: input.state,
      p_previous_context: input.context,
      p_snapshot: snapshot,
      p_closed_status: closedStatus,
      p_new_state: input.nextState,
      p_new_context: input.nextContext,
      p_reason: input.reason,
    });
    if (fenced.error) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      noteOperationalGap("SESSION_WRITE_FAILED", fenced.error.message);
      return { stored: false, transactional: false, reason: "failed" };
    }
    const body = parseRpcObject(fenced.data);
    if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
    if (body?.error === "unavailable") {
      noteOperationalGap("SESSION_STORE_UNAVAILABLE");
      return { stored: false, reason: "unavailable" };
    }
    if (body?.ok === true) {
      return {
        stored: true,
        transactional: true,
        sessionId: body.id ? String(body.id) : null,
      };
    }
    noteOperationalGap("SESSION_WRITE_FAILED", String(body?.error ?? "rotate"));
    return { stored: false, transactional: false, reason: "failed" };
  }
  const archived = await archiveActiveSession(supabase, input);
  if (!input.customerId) {
    if (!archived.stored) return { stored: false, reason: archived.reason ?? "failed" };
    return { stored: true, transactional: false };
  }

  const snapshot = bookingSnapshotFromContext(input.context, {
    bookingId: input.bookingId,
    serviceRequestId: input.serviceRequestId,
  });
  const closedStatus = closedStatusFor({
    state: input.state,
    bookingId: input.bookingId,
    bookingStatus: snapshot.bookingStatus,
  });
  const rotated = await supabase.rpc("rotate_whatsapp_session", {
    p_customer_id: input.customerId,
    p_conversation_id: input.conversationId,
    p_booking_id: input.bookingId,
    p_service_request_id: input.serviceRequestId,
    p_previous_state: input.state,
    p_previous_context: input.context,
    p_snapshot: snapshot,
    p_closed_status: closedStatus,
    p_new_state: input.nextState,
    p_new_context: input.nextContext,
  });

  if (!rotated.error) {
    return {
      stored: archived.stored,
      transactional: true,
      sessionId: rotated.data ? String(rotated.data) : null,
      reason: archived.stored ? undefined : archived.reason,
    };
  }

  if (!missingFeature(rotated.error.message)) {
    noteOperationalGap("SESSION_WRITE_FAILED", rotated.error.code ?? "rotate");
    return { stored: false, transactional: false, reason: "failed" };
  }

  const fallback = await fallbackRotate(supabase, input, snapshot, closedStatus);
  if (!fallback.stored) return fallback;
  noteOperationalGap("SESSION_ROTATION_NOT_TRANSACTIONAL");
  return {
    stored: archived.stored && fallback.stored,
    transactional: false,
    sessionId: fallback.sessionId,
    reason: archived.stored ? undefined : archived.reason,
  };
}

async function fallbackRotate(
  supabase: SupabaseClient,
  input: {
    customerId: string | null;
    conversationId: string;
    bookingId: string | null;
    serviceRequestId: string | null;
    state: string;
    context: Record<string, unknown>;
    nextState: string;
    nextContext: Record<string, unknown>;
  },
  snapshot: ReturnType<typeof bookingSnapshotFromContext>,
  closedStatus: SessionStatus,
): Promise<SessionWriteResult> {
  const closed = await supabase
    .from("whatsapp_sessions")
    .update({
      status: closedStatus,
      state: input.state,
      context: input.context,
      booking_snapshot: snapshot,
      closed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("customer_id", input.customerId)
    .eq("status", "active");

  if (closed.error) {
    if (missingFeature(closed.error.message)) {
      noteOperationalGap("SESSION_STORE_UNAVAILABLE");
      return { stored: false, reason: "unavailable" };
    }
    noteOperationalGap("SESSION_WRITE_FAILED", closed.error.code ?? "close");
    return { stored: false, reason: "failed" };
  }

  const opened = await supabase
    .from("whatsapp_sessions")
    .insert({
      customer_id: input.customerId,
      conversation_id: input.conversationId,
      status: "active",
      state: input.nextState,
      context: input.nextContext,
      booking_snapshot: {},
    })
    .select("id")
    .limit(1);

  if (opened.error) {
    if (missingFeature(opened.error.message)) {
      noteOperationalGap("SESSION_STORE_UNAVAILABLE");
      return { stored: false, reason: "unavailable" };
    }
    noteOperationalGap("SESSION_WRITE_FAILED", opened.error.code ?? "open");
    return { stored: false, reason: "failed" };
  }
  const id = Array.isArray(opened.data) ? opened.data[0]?.id : null;
  return { stored: true, transactional: false, sessionId: id ? String(id) : null };
}

export async function recordSessionTransition(
  supabase: SupabaseClient,
  input: {
    customerId: string;
    conversationId: string;
    fromState: string;
    toState: string;
    providerMessageId?: string | null;
  },
): Promise<{ stored: boolean; reason?: "unavailable" | "failed" | "unchanged" }> {
  if (input.fromState === input.toState) return { stored: false, reason: "unchanged" };
  const lease = currentWebhookLease();
  if (lease) {
    if (lease.lost) throw new WebhookOwnershipLost();
    const fenced = await supabase.rpc("insert_session_transition_as_owner", {
      p_message_id: lease.messageId,
      p_token: lease.token,
      p_customer_id: input.customerId,
      p_conversation_id: input.conversationId,
      p_from_state: input.fromState,
      p_to_state: input.toState,
      p_provider_message_id: input.providerMessageId ?? null,
    });
    if (fenced.error) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      noteOperationalGap("SESSION_WRITE_FAILED", fenced.error.message);
      return { stored: false, reason: "failed" };
    }
    const body = parseRpcObject(fenced.data);
    if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
    if (body?.error === "unavailable") {
      noteOperationalGap("SESSION_STORE_UNAVAILABLE");
      return { stored: false, reason: "unavailable" };
    }
    if (body?.unchanged === true) return { stored: false, reason: "unchanged" };
    if (body?.ok === true) return { stored: true };
    noteOperationalGap("SESSION_WRITE_FAILED", String(body?.error ?? "transition"));
    return { stored: false, reason: "failed" };
  }
  const { error } = await supabase.from("whatsapp_session_transitions").insert({
    customer_id: input.customerId,
    conversation_id: input.conversationId,
    from_state: input.fromState,
    to_state: input.toState,
    provider_message_id: input.providerMessageId ?? null,
  });
  if (!error) return { stored: true };
  if (missingFeature(error.message)) {
    noteOperationalGap("SESSION_STORE_UNAVAILABLE");
    return { stored: false, reason: "unavailable" };
  }
  noteOperationalGap("SESSION_WRITE_FAILED", error.code ?? "transition");
  return { stored: false, reason: "failed" };
}

export async function findResumableSession(
  supabase: SupabaseClient,
  customerId: string,
): Promise<{ session: SessionRecord | null; reason?: "unavailable" | "failed" }> {
  const { data, error } = await supabase
    .from("whatsapp_sessions")
    .select(
      "id, customer_id, conversation_id, booking_id, service_request_id, status, state, context, booking_snapshot, started_at, updated_at, closed_at",
    )
    .eq("customer_id", customerId)
    .in("status", ["pending", "archived", "active"])
    .order("updated_at", { ascending: false })
    .limit(10);

  if (error) {
    if (missingFeature(error.message)) {
      noteOperationalGap("SESSION_STORE_UNAVAILABLE");
      return { session: null, reason: "unavailable" };
    }
    noteOperationalGap("SESSION_WRITE_FAILED", error.code ?? "resume-read");
    return { session: null, reason: "failed" };
  }

  const sessions = (Array.isArray(data) ? data : [])
    .map((row) => rowToSession(row as Record<string, unknown>))
    .filter((session) => session.customerId === customerId && isUnfinishedSession(session));
  return { session: pickResumableSession(sessions) };
}

export async function loadCustomerBookingSummaries(
  supabase: SupabaseClient,
  customerId: string,
  limit = 5,
): Promise<
  Array<{
    id: string;
    booking_status: string | null;
    payment_status: string | null;
    worker_id: string | null;
    Payment_mode: string | null;
    created_at: string | null;
  }>
> {
  const cap = Math.min(Math.max(1, limit), 20);
  const { data, error } = await supabase
    .from("booking")
    .select("id, booking_status, payment_status, worker_id, Payment_mode, created_at")
    .eq("customer_id", customerId)
    .order("created_at", { ascending: false })
    .limit(cap);
  if (error || !Array.isArray(data)) return [];
  return data.map((row) => ({
    id: String(row.id),
    booking_status: (row.booking_status as string | null) ?? null,
    payment_status: (row.payment_status as string | null) ?? null,
    worker_id: (row.worker_id as string | null) ?? null,
    Payment_mode: (row.Payment_mode as string | null) ?? null,
    created_at: (row.created_at as string | null) ?? null,
  }));
}
