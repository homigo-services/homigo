import { isGreeting } from "./parser";
import { classifyCustomerUtterance, looksLikeHelpIntent } from "./booking-intent";
import type { ExtractedBookingIntent } from "./intent-extract";
import { hasUsableExtractedFields, looksLikeNonBookingChatter } from "./intent-extract";

export type InboundKind =
  | "greeting"
  | "smalltalk"
  | "help"
  | "question"
  | "service_change"
  | "useful"
  | "current_answer"
  | "irrelevant";

const SMALLTALK_RE =
  /^(thanks|thank you|thx|thanx|ok|okay|k|kk|great|cool|nice|awesome|perfect|done|good morning|good afternoon|good evening|hello how are you|hi how are you|hey how are you|how are you|how r u|👍|🙏|😊|🙂|😄|ok\.|okay\.|thanks!|thank you!)$/i;

const QUESTION_RE =
  /^(what|what's|whats|how|why|when|where|which|who|can you|could you|please tell|explain|what is this|what's this|whats this)\b|[?？]$/i;

const EMOJI_ONLY_RE = /^(?:[\p{Extended_Pictographic}\uFE0F\u200D\s]+)$/u;

export function isSmallTalk(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (SMALLTALK_RE.test(trimmed)) return true;
  return EMOJI_ONLY_RE.test(trimmed) && !/\d/.test(trimmed) && trimmed.length <= 12;
}

export function isClarificationQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (looksLikeHelpIntent(trimmed)) return false;
  return QUESTION_RE.test(trimmed);
}

export function isEmojiOnly(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && EMOJI_ONLY_RE.test(trimmed) && !/[a-zA-Z0-9]/.test(trimmed);
}

function normalizeServiceName(value: string | null | undefined): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function isDifferentServiceChange(input: {
  extractedService?: string | null;
  currentService?: string | null;
  hasCurrentServiceId: boolean;
}): boolean {
  if (!input.hasCurrentServiceId) return false;
  const next = normalizeServiceName(input.extractedService);
  const current = normalizeServiceName(input.currentService);
  if (!next || !current) return false;
  return next !== current;
}

const CONFIRM_STATES = new Set([
  "rate_card_confirmation",
  "confirm_saved_address",
  "confirm_address_consistency",
  "confirm_captured_address",
  "confirm_service_change",
]);

export function classifyInboundMessage(input: {
  text: string;
  state: string;
  phase?: string;
  extracted: ExtractedBookingIntent;
  currentServiceName?: string | null;
  hasCurrentServiceId: boolean;
  isValidCurrentMenuChoice?: boolean;
}): InboundKind {
  const text = input.text.trim();
  if (!text) return "irrelevant";

  const phase = input.phase ?? "";
  const utterance = classifyCustomerUtterance({
    text,
    extracted: input.extracted,
    state: input.state,
    phase,
  });

  if (isGreeting(text) || utterance === "greeting") return "greeting";
  if (looksLikeHelpIntent(text) || utterance === "help") return "help";
  if (isSmallTalk(text) || isEmojiOnly(text)) return "smalltalk";
  if (isClarificationQuestion(text)) {
    const strong =
      input.extracted.pincode ||
      input.extracted.dateIso ||
      input.extracted.slot ||
      input.extracted.hasService ||
      input.extracted.addressLine ||
      input.extracted.houseNumber;
    if (!strong) return "question";
  }
  if (looksLikeNonBookingChatter(text) && !hasUsableExtractedFields(input.extracted)) {
    return "irrelevant";
  }

  if (
    isDifferentServiceChange({
      extractedService: input.extracted.serviceName,
      currentService: input.currentServiceName,
      hasCurrentServiceId: input.hasCurrentServiceId,
    })
  ) {
    return "service_change";
  }

  if (input.isValidCurrentMenuChoice) return "current_answer";

  const confirmPhase = CONFIRM_STATES.has(input.state) || CONFIRM_STATES.has(phase);
  if (confirmPhase && (input.extracted.yesNo || text === "1" || text === "2")) {
    return "current_answer";
  }

  if (hasUsableExtractedFields(input.extracted) && input.extracted.yesNo == null) {
    return "useful";
  }

  if (input.extracted.yesNo && confirmPhase) return "current_answer";
  if (isClarificationQuestion(text)) return "question";
  return "irrelevant";
}

export function shouldKeepStateWithoutAdvance(kind: InboundKind): boolean {
  return (
    kind === "greeting" ||
    kind === "smalltalk" ||
    kind === "help" ||
    kind === "question" ||
    kind === "irrelevant"
  );
}
