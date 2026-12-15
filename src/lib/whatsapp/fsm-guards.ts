import type { WhatsappConversationState } from "./types";
import type { ConversationContext } from "./conversation-context";
import { hasValidBookingServiceContext } from "./context-builders";

function isPreferredLanguage(
  value: string | null | undefined,
): value is "en" | "mr" | "hi" {
  return value === "en" || value === "mr" || value === "hi";
}

/** Incomplete booking steps where a standalone greeting starts a clean booking. */
export const GREETING_RESET_BOOKING_STATES: WhatsappConversationState[] = [
  "service_selection",
  "address_collection",
  "pincode_collection",
  "date_selection",
  "slot_selection",
  "rate_card_confirmation",
];

const LANGUAGE_CONFIRMED_BY_STATE: WhatsappConversationState[] = [
  "service_selection",
  "address_collection",
  "pincode_collection",
  "date_selection",
  "slot_selection",
  "rate_card_confirmation",
  "worker_assignment",
  "booking_confirmed",
  "service_in_progress",
  "service_completion",
  "payment_pending",
  "completed",
];

/** DB states with no dedicated handler — recover without asking language again. */
export const ORPHAN_CONVERSATION_STATES: WhatsappConversationState[] = [
  "alternate_mobile_confirmation",
  "booking_confirmation",
  "cancelled",
  "reschedule",
];

export function shouldResetOnboardingGreeting(
  state: WhatsappConversationState,
): boolean {
  return GREETING_RESET_BOOKING_STATES.includes(state);
}

export function isOrphanConversationState(state: WhatsappConversationState): boolean {
  return ORPHAN_CONVERSATION_STATES.includes(state);
}

function isPendingValue(value: string | null | undefined): boolean {
  return !value?.trim() || value.trim() === "pending";
}

/** WhatsApp customer who has not yet saved a real area/pincode/address. */
export function isIncompleteWhatsAppProfile(customer: {
  source?: string | null;
  area?: string | null;
  pincode?: string | null;
  address_line?: string | null;
}): boolean {
  return (
    customer.source === "whatsapp" &&
    isPendingValue(customer.area) &&
    isPendingValue(customer.pincode) &&
    isPendingValue(customer.address_line)
  );
}

/**
 * Language is known only after an explicit selection (language_confirmed_at)
 * or for a returning customer who already has a real saved profile.
 *
 * New WhatsApp rows default preferred_language to "en" — that is NOT confirmation.
 */
export function hasConfirmedLanguage(
  customer: {
    preferred_language?: string | null;
    source?: string | null;
    area?: string | null;
    pincode?: string | null;
    address_line?: string | null;
  },
  conversation: {
    state?: WhatsappConversationState | string;
    preferred_language?: string | null;
    context?: ConversationContext | Record<string, unknown> | null;
  },
): boolean {
  const ctx = (conversation.context ?? {}) as ConversationContext;
  if (
    typeof ctx.language_confirmed_at === "string" &&
    ctx.language_confirmed_at.trim().length > 0
  ) {
    return true;
  }

  const state = conversation.state as WhatsappConversationState | undefined;
  if (
    state &&
    LANGUAGE_CONFIRMED_BY_STATE.includes(state) &&
    (isPreferredLanguage(customer.preferred_language) ||
      isPreferredLanguage(conversation.preferred_language))
  ) {
    return true;
  }

  if (isIncompleteWhatsAppProfile(customer)) {
    return false;
  }

  return (
    isPreferredLanguage(customer.preferred_language) ||
    isPreferredLanguage(conversation.preferred_language)
  );
}

/** Detect corrupted booking step — e.g. date_selection without service_id. */
export function conversationNeedsBookingHeal(
  state: WhatsappConversationState,
  ctx: ConversationContext,
): boolean {
  if (state === "rate_card_confirmation" || state === "worker_assignment") {
    return false;
  }
  if (state === "date_selection" || state === "slot_selection") {
    return !hasValidBookingServiceContext(ctx) || (state === "slot_selection" && !ctx.service_date);
  }
  if (state === "language_selection") {
    return Boolean(
      ctx.service_id ||
        ctx.service_date ||
        ctx.service_request_id ||
        ctx.collecting_field ||
        ctx.rate_card_id,
    );
  }
  return false;
}
