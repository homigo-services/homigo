import type { SupabaseClient } from "@supabase/supabase-js";
import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import type {
  WhatsappConversation,
  WhatsappConversationState,
} from "./types";
import {
  buildFreshOnboardingContext,
  buildLanguagePreservingRestartContext,
  buildLanguageSelectedContext,
} from "./context-builders";
import {
  CONVERSATION_PHASE_READY,
  type ConversationContext,
} from "./conversation-context";
import { normalizeWhatsAppMobile } from "./parser";
import { preserveCustomerSession, recordSessionTransition } from "./session-store";
import {
  claimWebhookLease,
  currentWebhookLease,
  finishWebhookLease,
  isWebhookRpcMissing,
  parseRpcObject,
  WebhookOwnershipLost,
} from "./webhook-lease";

const TABLE = "whatsapp_conversations";

export { CONVERSATION_PHASE_READY, type ConversationContext } from "./conversation-context";

/** Booking-flow fields that must not leak into a fresh onboarding reset. */
const STALE_BOOKING_CONTEXT_KEYS = [
  "service_menu",
  "service_id",
  "service_name",
  "collecting_field",
  "original_message",
  "service_date",
  "preferred_time_slot",
  "service_request_id",
  "rate_card_id",
  "confirmation_sent_at",
  "booking_ref",
  "final_amount",
  "assigned_worker_id",
  "matching_status",
  "booking_id",
  "payment_mode",
  "payment_mode_selected_at",
  "matching_batch",
  "offer_count",
  "dev_accept_links",
  "otp_verified_at",
  "cash_completion_sent_at",
  "payment_status",
] as const;

function normalize(row: Record<string, unknown>): WhatsappConversation {
  return row as unknown as WhatsappConversation;
}

export function isConversationReady(
  conversation: WhatsappConversation,
): boolean {
  const ctx = conversation.context as ConversationContext;
  return ctx.phase === CONVERSATION_PHASE_READY;
}

/** Strip stale booking/matching fields when resetting or re-entering onboarding. */
export function stripStaleBookingContext(
  ctx: ConversationContext,
): ConversationContext {
  const next: ConversationContext = { ...ctx };
  for (const key of STALE_BOOKING_CONTEXT_KEYS) {
    delete next[key];
  }
  return next;
}

export function freshOnboardingContext(
  overrides: Partial<ConversationContext> = {},
): ConversationContext {
  return buildFreshOnboardingContext(overrides);
}

export function readyLanguageContext(
  ctx: ConversationContext,
  language: CustomerPreferredLanguage,
): ConversationContext {
  return {
    whatsapp_onboarding_started: ctx.whatsapp_onboarding_started,
    language_confirmed_at: new Date().toISOString(),
    phase: CONVERSATION_PHASE_READY,
  };
}

/** Re-fetch conversation row after state-changing operations. */
export async function refreshConversation(
  supabase: SupabaseClient,
  conversationId: string,
): Promise<{ data: WhatsappConversation | null; error: string | null }> {
  const { data, error } = await supabase
    .from(TABLE)
    .select("*")
    .eq("id", conversationId)
    .maybeSingle();

  if (error) {
    return { data: null, error: error.message };
  }

  return {
    data: data ? normalize(data as Record<string, unknown>) : null,
    error: null,
  };
}

export async function getConversationByMobile(
  supabase: SupabaseClient,
  rawMobile: string,
): Promise<{ data: WhatsappConversation | null; error: string | null }> {
  const mobile = normalizeWhatsAppMobile(rawMobile);
  const { data, error } = await supabase
    .from(TABLE)
    .select("*")
    .eq("whatsapp_mobile", mobile)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    return { data: null, error: error.message };
  }

  return {
    data: data ? normalize(data as Record<string, unknown>) : null,
    error: null,
  };
}

/** Resolve customer WhatsApp conversation by mobile, falling back to customer_id. */
export async function getConversationForCustomer(
  supabase: SupabaseClient,
  input: { mobile?: string | null; customerId?: string | null },
): Promise<{ data: WhatsappConversation | null; error: string | null }> {
  if (input.mobile) {
    const byMobile = await getConversationByMobile(supabase, input.mobile);
    if (byMobile.data) return byMobile;
  }

  if (input.customerId) {
    const { data, error } = await supabase
      .from(TABLE)
      .select("*")
      .eq("customer_id", input.customerId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) return { data: null, error: error.message };
    return {
      data: data ? normalize(data as Record<string, unknown>) : null,
      error: null,
    };
  }

  return { data: null, error: null };
}

export async function ensureConversation(
  supabase: SupabaseClient,
  rawMobile: string,
  customerId: string,
  preferredLanguage: CustomerPreferredLanguage,
): Promise<{ data: WhatsappConversation | null; error: string | null }> {
  const mobile = normalizeWhatsAppMobile(rawMobile);
  const existing = await getConversationByMobile(supabase, mobile);

  if (existing.error) {
    return { data: null, error: existing.error };
  }

  if (existing.data) {
    return existing;
  }

  const lease = currentWebhookLease();
  if (lease) {
    if (lease.lost) throw new WebhookOwnershipLost();
    const fenced = await supabase.rpc("ensure_whatsapp_conversation_as_owner", {
      p_message_id: lease.messageId,
      p_token: lease.token,
      p_mobile: mobile,
      p_customer_id: customerId,
      p_language: preferredLanguage,
      p_context: buildFreshOnboardingContext({ whatsapp_onboarding_started: false }),
    });
    if (fenced.error) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      return { data: null, error: fenced.error.message };
    }
    const body = parseRpcObject(fenced.data);
    if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
    if (body?.ok !== true || !body.row || typeof body.row !== "object") {
      return { data: null, error: String(body?.error ?? "conversation create failed") };
    }
    return { data: normalize(body.row as Record<string, unknown>), error: null };
  }

  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from(TABLE)
    .insert({
      whatsapp_mobile: mobile,
      customer_id: customerId,
      preferred_language: preferredLanguage,
      state: "language_selection" satisfies WhatsappConversationState,
      context: buildFreshOnboardingContext({ whatsapp_onboarding_started: false }),
      updated_at: now,
    })
    .select("*")
    .single();

  if (error) {
    return { data: null, error: error.message };
  }

  return {
    data: normalize(data as Record<string, unknown>),
    error: null,
  };
}

export async function updateConversation(
  supabase: SupabaseClient,
  conversationId: string,
  patch: {
    state?: WhatsappConversationState;
    preferred_language?: CustomerPreferredLanguage;
    context?: ConversationContext;
    last_message_id?: string;
    last_message_at?: string;
    last_activity_at?: string;
    expires_at?: string;
    customer_id?: string;
    service_request_id?: string | null;
    booking_id?: string | null;
  },
): Promise<{ data: WhatsappConversation | null; error: string | null }> {
  const lease = currentWebhookLease();
  if (lease?.lost) throw new WebhookOwnershipLost();

  let previousState: string | null = null;
  let previousCustomerId: string | null = patch.customer_id ?? null;
  if (patch.state) {
    try {
      const current = await supabase
        .from(TABLE)
        .select("state, customer_id")
        .eq("id", conversationId)
        .maybeSingle();
      if (current.data) {
        previousState = String(current.data.state ?? "") || null;
        previousCustomerId = String(current.data.customer_id ?? previousCustomerId ?? "") || null;
      }
    } catch {
      previousState = null;
    }
  }

  const payload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (patch.state !== undefined) payload.state = patch.state;
  if (patch.preferred_language !== undefined)
    payload.preferred_language = patch.preferred_language;
  if (patch.context !== undefined) payload.context = patch.context;
  if (patch.last_message_id !== undefined)
    payload.last_message_id = patch.last_message_id;
  if (patch.last_message_at !== undefined)
    payload.last_message_at = patch.last_message_at;
  if (patch.last_activity_at !== undefined)
    payload.last_activity_at = patch.last_activity_at;
  if (patch.expires_at !== undefined) payload.expires_at = patch.expires_at;
  if (patch.customer_id !== undefined) payload.customer_id = patch.customer_id;
  if (patch.service_request_id !== undefined)
    payload.service_request_id = patch.service_request_id;
  if (patch.booking_id !== undefined) payload.booking_id = patch.booking_id;

  let data: Record<string, unknown> | null = null;
  if (lease) {
    const fenced = await supabase.rpc("update_whatsapp_conversation_as_owner", {
      p_message_id: lease.messageId,
      p_token: lease.token,
      p_conversation_id: conversationId,
      p_patch: payload,
    });
    if (fenced.error) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      return { data: null, error: fenced.error.message };
    }
    const body = parseRpcObject(fenced.data);
    if (body?.ok !== true) {
      if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
      return { data: null, error: String(body?.error ?? "conversation update failed") };
    }
    data = (body.row ?? null) as Record<string, unknown> | null;
  } else {
    const updated = await supabase
      .from(TABLE)
      .update(payload)
      .eq("id", conversationId)
      .select("*")
      .single();
    if (updated.error) return { data: null, error: updated.error.message };
    data = updated.data as Record<string, unknown>;
  }

  if (!data) {
    return { data: null, error: "conversation update failed" };
  }

  if (
    patch.state &&
    previousState &&
    previousCustomerId &&
    previousState !== patch.state
  ) {
    await recordSessionTransition(supabase, {
      customerId: previousCustomerId,
      conversationId,
      fromState: previousState,
      toState: patch.state,
      providerMessageId: patch.last_message_id ?? null,
    });
  }

  return {
    data: normalize(data as Record<string, unknown>),
    error: null,
  };
}

export async function markConversationReady(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  language: CustomerPreferredLanguage,
  messageId: string,
): Promise<{ data: WhatsappConversation | null; error: string | null }> {
  return updateConversation(supabase, conversation.id, {
    state: "service_selection",
    preferred_language: language,
    service_request_id: null,
    booking_id: null,
    context: buildLanguageSelectedContext(
      language,
      (conversation.context as ConversationContext).whatsapp_onboarding_started ?? true,
    ),
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
  });
}

export async function markLanguageSelectionPending(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  messageId: string,
): Promise<{ data: WhatsappConversation | null; error: string | null }> {
  return updateConversation(supabase, conversation.id, {
    state: "language_selection",
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
  });
}

/** Reset booking fields for a new request. Keeps language once it has been confirmed. */
export async function resetConversationForNewBooking(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  messageId: string,
  options?: { languageConfirmed?: boolean },
): Promise<{ data: WhatsappConversation | null; error: string | null }> {
  const ctx = conversation.context as ConversationContext;
  const languageConfirmed =
    options?.languageConfirmed ||
    (typeof ctx.language_confirmed_at === "string" &&
      ctx.language_confirmed_at.trim().length > 0);
  const nextState = languageConfirmed ? "service_selection" : "language_selection";
  const nextContext = languageConfirmed
    ? buildLanguagePreservingRestartContext(
        conversation.preferred_language,
        ctx.language_confirmed_at,
      )
    : freshOnboardingContext({
        language_confirmed_at: ctx.language_confirmed_at,
      });
  await preserveCustomerSession(supabase, {
    customerId: conversation.customer_id,
    conversationId: conversation.id,
    bookingId: conversation.booking_id,
    serviceRequestId: conversation.service_request_id,
    state: conversation.state,
    context: ctx,
    reason: "new_booking",
    nextState,
    nextContext,
  });

  return updateConversation(supabase, conversation.id, {
    state: nextState,
    preferred_language: languageConfirmed ? conversation.preferred_language : undefined,
    service_request_id: null,
    booking_id: null,
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: nextContext,
  });
}

function bookingRefFromId(bookingId: string): string {
  return bookingId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

/** Mark conversation terminal after booking payment completes (UPI/cash). */
export async function finalizeConversationAfterBookingCompleted(
  supabase: SupabaseClient,
  input: {
    customerMobile: string;
    bookingId: string;
    serviceRequestId?: string | null;
    paymentMode: "cash" | "upi";
    finalAmount?: number;
    messageId?: string;
  },
): Promise<{ data: WhatsappConversation | null; error: string | null }> {
  const conv = await getConversationByMobile(supabase, input.customerMobile);
  if (!conv.data) return { data: null, error: null };

  const ctx = (conv.data.context as ConversationContext) ?? {};
  const now = new Date().toISOString();
  const bookingRef = bookingRefFromId(input.bookingId);

  return updateConversation(supabase, conv.data.id, {
    state: "completed",
    booking_id: input.bookingId,
    service_request_id: input.serviceRequestId ?? conv.data.service_request_id,
    last_message_id: input.messageId,
    last_message_at: now,
    context: {
      ...ctx,
      phase: "completed",
      booking_id: input.bookingId,
      payment_mode: input.paymentMode,
      payment_status: "completed",
      payment_completed_at: now,
      booking_ref: bookingRef,
      final_amount: input.finalAmount,
    },
  });
}

type WebhookClaim = {
  claimed: boolean;
  duplicate: boolean;
  busy: boolean;
  pending: boolean;
  token: string | null;
  error: string | null;
};

function claimResult(
  partial: Partial<WebhookClaim> & Pick<WebhookClaim, "claimed" | "duplicate" | "busy" | "pending">,
): WebhookClaim {
  return { error: null, token: null, ...partial };
}

/**
 * A failed row can be claimed again with one conditional UPDATE.
 * A processing row is never taken over by age: the handler that inserted it
 * may still be sending replies. The other request stays busy.
 */
async function reclaimWebhookEvent(
  supabase: SupabaseClient,
  messageId: string,
  now: string,
  nextStatus: "processing" | "processed",
): Promise<WebhookClaim> {
  const failed = await supabase
    .from("whatsapp_processed_events")
    .update({ status: nextStatus, error_message: null, processed_at: now })
    .eq("message_id", messageId)
    .eq("status", "failed")
    .select("message_id")
    .maybeSingle();
  if (failed.error) {
    return claimResult({
      claimed: false,
      duplicate: false,
      busy: false,
      pending: false,
      error: failed.error.message,
    });
  }
  if (failed.data?.message_id) {
    return claimResult({
      claimed: true,
      duplicate: false,
      busy: false,
      pending: nextStatus === "processing",
    });
  }

  const existing = await supabase
    .from("whatsapp_processed_events")
    .select("status")
    .eq("message_id", messageId)
    .maybeSingle();
  if (existing.error) {
    return claimResult({
      claimed: false,
      duplicate: false,
      busy: false,
      pending: false,
      error: existing.error.message,
    });
  }
  if (String(existing.data?.status ?? "") === "processing") {
    return claimResult({ claimed: false, duplicate: false, busy: true, pending: false });
  }
  return claimResult({ claimed: false, duplicate: true, busy: false, pending: false });
}

/** Idempotency ledger for inbound webhook events. */
export async function tryClaimWebhookEvent(
  supabase: SupabaseClient,
  input: {
    messageId: string;
    eventType?: string;
    whatsappMobile?: string;
    payloadHash?: string;
  },
): Promise<WebhookClaim> {
  if (!input.messageId) {
    return { claimed: false, duplicate: false, busy: false, pending: false, token: null, error: "Missing message ID" };
  }

  const fenced = await claimWebhookLease(supabase, input);
  if (fenced.handled) {
    return {
      claimed: fenced.claimed,
      duplicate: fenced.duplicate,
      busy: fenced.busy,
      pending: fenced.pending,
      token: fenced.token,
      error: fenced.error,
    };
  }

  const now = new Date().toISOString();
  const row = {
    message_id: input.messageId,
    event_type: input.eventType ?? "message",
    whatsapp_mobile: input.whatsappMobile ?? null,
    processed_at: now,
    payload_hash: input.payloadHash ?? null,
    error_message: null as string | null,
  };

  const processing = await supabase.from("whatsapp_processed_events").insert({
    ...row,
    status: "processing",
  });
  const checkRejected =
    processing.error?.code === "23514" ||
    /check constraint|status_valid/i.test(processing.error?.message ?? "");

  if (!processing.error) {
    return { claimed: true, duplicate: false, busy: false, pending: true, token: null, error: null };
  }

  if (checkRejected) {
    const legacy = await supabase.from("whatsapp_processed_events").insert({
      ...row,
      status: "processed",
    });
    if (!legacy.error) {
      return { claimed: true, duplicate: false, busy: false, pending: false, token: null, error: null };
    }
    if (legacy.error.code === "23505") {
      return reclaimWebhookEvent(supabase, input.messageId, now, "processed");
    }
    return { claimed: false, duplicate: false, busy: false, pending: false, token: null, error: legacy.error.message };
  }

  if (processing.error.code === "23505") {
    return reclaimWebhookEvent(supabase, input.messageId, now, "processing");
  }

  return { claimed: false, duplicate: false, busy: false, pending: false, token: null, error: processing.error.message };
}

export async function markWebhookEventProcessed(
  supabase: SupabaseClient,
  messageId: string,
  token?: string | null,
): Promise<{ error: string | null }> {
  if (token) return finishWebhookLease(supabase, messageId, token, "processed");
  const { error } = await supabase
    .from("whatsapp_processed_events")
    .update({
      status: "processed",
      error_message: null,
      processed_at: new Date().toISOString(),
    })
    .eq("message_id", messageId);
  return { error: error?.message ?? null };
}

export async function markWebhookEventFailed(
  supabase: SupabaseClient,
  messageId: string,
  errorMessage: string,
  token?: string | null,
): Promise<{ error: string | null }> {
  if (token) return finishWebhookLease(supabase, messageId, token, "failed", errorMessage);
  const { error } = await supabase
    .from("whatsapp_processed_events")
    .update({
      status: "failed",
      error_message: errorMessage.slice(0, 500),
      processed_at: new Date().toISOString(),
    })
    .eq("message_id", messageId);
  return { error: error?.message ?? null };
}
