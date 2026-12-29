import type { SupabaseClient } from "@supabase/supabase-js";
import type { WhatsappConversation } from "./types";
import { conversationProtectedFromInactivity } from "./active-booking-support";
import {
  freshOnboardingContext,
  getConversationByMobile,
  updateConversation,
  type ConversationContext,
} from "./conversation";
import { buildLanguagePreservingRestartContext } from "./context-builders";
import { isValidPreferredLanguage } from "./messages";
import { preserveCustomerSession } from "./session-store";

/** Homigo internal booking-chat inactivity window. Separate from Meta's 24-hour messaging window. */
export const CONVERSATION_INACTIVITY_MS = 30 * 60 * 1000;

/** Meta WhatsApp customer-service window for free-form replies. */
export const WHATSAPP_CUSTOMER_CARE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A webhook can arrive long after the customer sent it. If that send time is
 * more than this far behind the open booking's last activity, it must not
 * edit address, PIN, or state.
 */
export const DELAYED_INBOUND_GRACE_MS = 15 * 60 * 1000;

/** One late-message notice per conversation, so a Meta replay burst does not spam the phone. */
export const DELAYED_NOTICE_COOLDOWN_MS = 10 * 60 * 1000;

export function shouldSendDelayedNotice(
  lastNoticeAt: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!lastNoticeAt?.trim()) return true;
  const parsed = Date.parse(lastNoticeAt);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed >= DELAYED_NOTICE_COOLDOWN_MS;
}

export function isDelayedInboundText(
  messageTimestampSec: string | number | null | undefined,
  lastActivityAt: Date | null,
): boolean {
  if (!lastActivityAt || Number.isNaN(lastActivityAt.getTime()) || lastActivityAt.getTime() <= 0) {
    return false;
  }
  const raw = Number(messageTimestampSec);
  if (!Number.isFinite(raw) || raw <= 0) return false;
  const sentAtMs = raw > 10_000_000_000 ? raw : raw * 1000;
  return lastActivityAt.getTime() - sentAtMs > DELAYED_INBOUND_GRACE_MS;
}

function ctxOf(conversation: WhatsappConversation): ConversationContext {
  return (conversation.context ?? {}) as ConversationContext;
}

function parseTimestamp(value: string | null | undefined): Date | null {
  if (!value?.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function redactCustomer(mobile: string | undefined): string {
  const digits = (mobile ?? "").replace(/\D/g, "");
  if (digits.length <= 4) return "****";
  return `****${digits.slice(-4)}`;
}

function isUnknownConversationColumnError(message: string): boolean {
  return (
    /could not find the '[a-z_]+' column/i.test(message) ||
    /schema cache/i.test(message) ||
    (/column/i.test(message) && /last_activity_at|expires_at/i.test(message))
  );
}

export function computeExpiresAt(lastActivityAt: Date): Date {
  return new Date(lastActivityAt.getTime() + CONVERSATION_INACTIVITY_MS);
}

/**
 * Authoritative last customer activity.
 * Prefers last_activity_at (column or context). last_message_at is legacy fallback only —
 * outbound bot patches must not be treated as customer activity once last_activity_at exists.
 */
export function getLastCustomerActivityAt(conversation: WhatsappConversation): Date {
  const ctx = ctxOf(conversation);
  const fromColumn = parseTimestamp(conversation.last_activity_at);
  if (fromColumn) return fromColumn;
  const fromContext = parseTimestamp(
    typeof ctx.customer_last_activity_at === "string" ? ctx.customer_last_activity_at : null,
  );
  if (fromContext) return fromContext;
  return (
    parseTimestamp(conversation.last_message_at) ??
    parseTimestamp(conversation.created_at) ??
    parseTimestamp(conversation.updated_at) ??
    new Date(0)
  );
}

export function getConversationExpiresAt(conversation: WhatsappConversation): Date {
  const ctx = ctxOf(conversation);
  const fromColumn = parseTimestamp(conversation.expires_at);
  if (fromColumn) return fromColumn;
  const fromContext = parseTimestamp(
    typeof ctx.customer_expires_at === "string" ? ctx.customer_expires_at : null,
  );
  if (fromContext) return fromContext;
  return computeExpiresAt(getLastCustomerActivityAt(conversation));
}

/**
 * Boundary: less than 30 minutes continues; 30 minutes or more expires.
 * Decision uses last customer activity, not a previously stored 24-hour expires_at.
 */
export function isConversationInactiveExpired(
  lastActivityAt: Date,
  nowMs: number = Date.now(),
): boolean {
  const elapsed = nowMs - lastActivityAt.getTime();
  return elapsed >= CONVERSATION_INACTIVITY_MS;
}

export function isConversationExpired(
  conversation: WhatsappConversation,
  nowMs: number = Date.now(),
): boolean {
  if (conversationProtectedFromInactivity(conversation)) return false;
  return isConversationInactiveExpired(getLastCustomerActivityAt(conversation), nowMs);
}

export function isWithinWhatsAppCustomerCareWindow(
  lastActivityAt: Date,
  nowMs: number = Date.now(),
): boolean {
  if (Number.isNaN(lastActivityAt.getTime()) || lastActivityAt.getTime() <= 0) {
    return false;
  }
  return nowMs - lastActivityAt.getTime() < WHATSAPP_CUSTOMER_CARE_WINDOW_MS;
}

export function expiredConversationAction(
  greeting: boolean,
): "show_main_menu" | "guide_to_main_menu" {
  return greeting ? "show_main_menu" : "guide_to_main_menu";
}

/**
 * Free-form WhatsApp is allowed only inside Meta's 24-hour customer-service window.
 * This is independent of Homigo's 30-minute booking-chat timeout.
 */
export async function customerCareWindowAllowsFreeForm(
  supabase: SupabaseClient,
  mobile: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const conversation = await getConversationByMobile(supabase, mobile);
  if (!conversation.data) return false;
  return isWithinWhatsAppCustomerCareWindow(
    getLastCustomerActivityAt(conversation.data),
    nowMs,
  );
}

export function conversationHasStaleBookingContext(ctx: ConversationContext): boolean {
  return Boolean(
    ctx.service_id ||
      ctx.service_name ||
      ctx.service_date ||
      ctx.preferred_time_slot ||
      ctx.rate_card_id ||
      ctx.booking_id ||
      ctx.service_request_id ||
      ctx.collecting_field ||
      ctx.saved_area ||
      ctx.saved_pincode ||
      ctx.saved_address_line ||
      ctx.payment_mode ||
      ctx.otp_verified_at,
  );
}

function logConversationDecision(input: {
  mobile?: string;
  lastActivity: Date;
  expiresAt: Date;
  now: Date;
  expired: boolean;
  action: "continue" | "reset";
}): void {
  console.log(
    [
      "[CONVERSATION]",
      `customer=${redactCustomer(input.mobile)}`,
      `last_activity=${input.lastActivity.toISOString()}`,
      `now=${input.now.toISOString()}`,
      `expires_at=${input.expiresAt.toISOString()}`,
      `expired=${input.expired}`,
      `action=${input.action}`,
    ].join(" "),
  );
}

function logConversationReset(previousState: string, newState: string): void {
  console.log(
    [
      "[CONVERSATION_RESET]",
      "reason=inactivity",
      `previous_state=${previousState}`,
      `new_state=${newState}`,
    ].join(" "),
  );
}

async function persistActivityFields(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  patch: {
    last_activity_at: string;
    expires_at: string;
    last_message_id?: string;
    last_message_at?: string;
    context?: ConversationContext;
    state?: WhatsappConversation["state"];
    service_request_id?: string | null;
    booking_id?: string | null;
    preferred_language?: WhatsappConversation["preferred_language"];
  },
): Promise<{ data: WhatsappConversation | null; error: string | null }> {
  const withColumns = await updateConversation(supabase, conversation.id, patch);
  if (!withColumns.error) return withColumns;
  if (!isUnknownConversationColumnError(withColumns.error) && !/column/i.test(withColumns.error)) {
    return withColumns;
  }

  console.warn(
    "[whatsapp] conversation activity columns unavailable; storing expiry on context:",
    withColumns.error,
  );
  const { last_activity_at, expires_at, ...rest } = patch;
  const ctx: ConversationContext = {
    ...(rest.context ?? ctxOf(conversation)),
    customer_last_activity_at: last_activity_at,
    customer_expires_at: expires_at,
  };
  return updateConversation(supabase, conversation.id, { ...rest, context: ctx });
}

/**
 * Sliding window: each genuine inbound customer message moves expires_at to now+30m.
 * Idempotent per Meta message id. Does not run for webhook duplicates (claimed earlier).
 */
export async function refreshConversationActivity(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  messageId: string,
  now: Date = new Date(),
): Promise<{ data: WhatsappConversation | null; error: string | null; refreshed: boolean }> {
  const ctx = ctxOf(conversation);
  if (ctx.activity_refresh_message_id === messageId) {
    return { data: conversation, error: null, refreshed: false };
  }

  const nowIso = now.toISOString();
  const expiresIso = computeExpiresAt(now).toISOString();
  const nextContext: ConversationContext = {
    ...ctx,
    activity_refresh_message_id: messageId,
    customer_last_activity_at: nowIso,
    customer_expires_at: expiresIso,
  };

  const result = await persistActivityFields(supabase, conversation, {
    last_activity_at: nowIso,
    expires_at: expiresIso,
    last_message_id: messageId,
    last_message_at: nowIso,
    context: nextContext,
  });

  return { data: result.data, error: result.error, refreshed: !result.error };
}

/**
 * Reset conversational FSM after inactivity. Does not modify booking/service-request rows.
 * Idempotent per inbound message via `inactivity_reset_message_id`.
 * Preserves confirmed language and does not roll back to language_selection when known.
 */
export async function resetExpiredConversation(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  messageId: string,
  options?: { languageConfirmed?: boolean; now?: Date },
): Promise<{ data: WhatsappConversation | null; didReset: boolean; error: string | null }> {
  const ctx = ctxOf(conversation);

  if (ctx.inactivity_reset_message_id === messageId) {
    return { data: conversation, didReset: false, error: null };
  }

  const preservedLanguage = isValidPreferredLanguage(conversation.preferred_language)
    ? conversation.preferred_language
    : "mr";
  const languageConfirmed =
    options?.languageConfirmed ||
    (typeof ctx.language_confirmed_at === "string" &&
      ctx.language_confirmed_at.trim().length > 0);
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const expiresIso = computeExpiresAt(now).toISOString();
  const previousState = conversation.state;
  const nextState = languageConfirmed ? "service_selection" : "language_selection";

  const nextContext = languageConfirmed
    ? buildLanguagePreservingRestartContext(preservedLanguage, ctx.language_confirmed_at, {
        inactivity_reset_at: nowIso,
        inactivity_reset_message_id: messageId,
        activity_refresh_message_id: messageId,
        customer_last_activity_at: nowIso,
        customer_expires_at: expiresIso,
      })
    : freshOnboardingContext({
        whatsapp_onboarding_started: false,
        language_confirmed_at: ctx.language_confirmed_at,
        inactivity_reset_at: nowIso,
        inactivity_reset_message_id: messageId,
        activity_refresh_message_id: messageId,
        customer_last_activity_at: nowIso,
        customer_expires_at: expiresIso,
      });

  await preserveCustomerSession(supabase, {
    customerId: conversation.customer_id,
    conversationId: conversation.id,
    bookingId: conversation.booking_id,
    serviceRequestId: conversation.service_request_id,
    state: previousState,
    context: ctx,
    reason: "inactivity",
    nextState,
    nextContext,
  });

  const result = await persistActivityFields(supabase, conversation, {
    state: nextState,
    service_request_id: null,
    booking_id: null,
    preferred_language: preservedLanguage,
    last_message_id: messageId,
    last_message_at: nowIso,
    last_activity_at: nowIso,
    expires_at: expiresIso,
    context: nextContext,
  });

  if (!result.error) {
    logConversationReset(previousState, result.data?.state ?? nextState);
  }

  return {
    data: result.data,
    didReset: true,
    error: result.error,
  };
}

/** @deprecated use resetExpiredConversation */
export const resetConversationForInactivity = resetExpiredConversation;

export interface ApplyInactivityResult {
  conversation: WhatsappConversation;
  didReset: boolean;
  expired: boolean;
}

/**
 * Apply 30-minute inactivity reset before customer FSM routing.
 * Worker OTP/offer handling must run before this so dual-role numbers are not stolen.
 */
export async function applyConversationInactivityIfNeeded(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  mobile: string,
  messageId: string,
  options?: { languageConfirmed?: boolean; now?: Date },
): Promise<ApplyInactivityResult> {
  const ctx = ctxOf(conversation);
  if (ctx.inactivity_reset_message_id === messageId) {
    return { conversation, didReset: false, expired: false };
  }

  const now = options?.now ?? new Date();
  const lastActivity = getLastCustomerActivityAt(conversation);
  const expiresAt = computeExpiresAt(lastActivity);
  const protectedActive = conversationProtectedFromInactivity(conversation);
  const expired = !protectedActive && isConversationExpired(conversation, now.getTime());

  logConversationDecision({
    mobile,
    lastActivity,
    expiresAt,
    now,
    expired,
    action: expired ? "reset" : "continue",
  });

  if (protectedActive) {
    return { conversation, didReset: false, expired: false };
  }

  if (!expired) {
    return { conversation, didReset: false, expired: false };
  }

  const reset = await resetExpiredConversation(
    supabase,
    conversation,
    messageId,
    { ...options, now },
  );
  if (reset.error) {
    console.error("[whatsapp] inactivity reset failed:", reset.error);
    return { conversation, didReset: false, expired: true };
  }

  return {
    conversation: reset.data ?? conversation,
    didReset: reset.didReset,
    expired: true,
  };
}
