import type { WhatsappConversation, WhatsappConversationState } from "./types";
import type { ConversationContext } from "./conversation";
import { parseLanguageSelection } from "./messages";

function looksLikeCompletionOtp(text: string): boolean {
  return text.replace(/\D/g, "").length === 6;
}

/** States where inbound "1"/"2"/"3" are menu choices — not language selection or worker offers. */
const NUMERIC_MENU_STATES: WhatsappConversationState[] = [
  "service_selection",
  "address_collection",
  "pincode_collection",
  "date_selection",
  "slot_selection",
  "rate_card_confirmation",
  "service_completion",
  "payment_pending",
];

export function customerStateUsesNumericMenu(
  state: WhatsappConversationState,
  ctx: ConversationContext,
): boolean {
  if (NUMERIC_MENU_STATES.includes(state)) return true;
  if (state === "booking_confirmed" && ctx.phase === "payment_selection") {
    return true;
  }
  return false;
}

/** Customer menu/language numbers must never be sent to the worker handler. */
export function customerNumericChoiceTakesPrecedence(
  state: WhatsappConversationState,
  ctx: ConversationContext,
  text: string,
): boolean {
  const trimmed = text.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return false;
  if (customerStateUsesNumericMenu(state, ctx)) return true;
  if (state === "language_selection" && !ctx.language_confirmed_at) {
    return Boolean(parseLanguageSelection(trimmed));
  }
  return false;
}

/**
 * When to try the worker WhatsApp handler without stealing customer menus or pincodes.
 * OTP (6 digits) is offered only when the customer is not collecting a pincode/area.
 */
export function shouldAttemptWorkerWhatsApp(
  state: WhatsappConversationState,
  ctx: ConversationContext,
  text: string,
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (customerNumericChoiceTakesPrecedence(state, ctx, trimmed)) return false;

  if (trimmed === "1" || trimmed === "2") {
    return !customerStateUsesNumericMenu(state, ctx);
  }

  if (!looksLikeCompletionOtp(trimmed)) return false;

  const collectingPin =
    state === "pincode_collection" ||
    ctx.collecting_field === "pincode" ||
    state === "address_collection" ||
    Boolean(ctx.collecting_field);
  if (collectingPin) return false;

  if (
    state === "service_selection" ||
    state === "date_selection" ||
    state === "slot_selection" ||
    state === "rate_card_confirmation"
  ) {
    return false;
  }

  return true;
}

/**
 * Returning customers may have phase=ready while state=language_selection (stale row).
 * Numeric replies must still be parsed as language during fresh onboarding
 * (when language has not been confirmed yet).
 */
export function shouldSkipLanguageForReturningCustomer(
  conversation: WhatsappConversation,
  ctx: ConversationContext,
  text: string,
  parseLanguage: (value: string) => "en" | "mr" | "hi" | null,
): boolean {
  if (conversation.state !== "language_selection") return false;
  if (parseLanguage(text) && !ctx.language_confirmed_at) return false;
  if (ctx.language_confirmed_at) return true;
  if (ctx.phase !== "ready") return false;
  if (ctx.whatsapp_onboarding_started) return false;
  return true;
}
