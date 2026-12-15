/**
 * Message understanding: normalize → deterministic extract → optional AI hints.
 * AI never writes to the database and never bypasses FSM validation.
 */

import type { ServiceMenuEntry } from "./service-menu";
import {
  defaultAiMinConfidence,
  isWhatsappAiUnderstandingEnabled,
  requestAiUnderstanding,
  type AiUnderstandingInvoker,
} from "./ai-understanding-client";
import type { AiUnderstandingResult } from "./ai-understanding-types";
import {
  classifyCustomerIntent,
  classifyCustomerUtterance,
  looksLikeCancelIntent,
  looksLikeStandaloneNewBookingStart,
  type BookingIntentType,
  type CustomerUtteranceIntent,
} from "./booking-intent";
import {
  extractBookingIntent,
  extractWholeMessageYesNo,
  type ExtractedBookingIntent,
} from "./intent-extract";

export function normalizeInboundMessage(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\bpin\s*code\b/gi, "pincode")
    .replace(/\badress\b/gi, "address")
    .replace(/\s+/g, " ")
    .trim();
}

function shouldSkipAi(text: string): boolean {
  if (!text) return true;
  if (/^\d{1,2}$/.test(text)) return true;
  if (/^\d{6}$/.test(text)) return true;
  if (extractWholeMessageYesNo(text)) return true;
  if (looksLikeCancelIntent(text) && text.split(/\s+/).length <= 8) return true;
  if (looksLikeStandaloneNewBookingStart(text)) return true;
  return false;
}

function messageContains(message: string, value: string | null | undefined): boolean {
  if (!value) return false;
  const hay = message.toLowerCase();
  const needle = value.toLowerCase().trim();
  if (needle.length < 2) return false;
  if (hay.includes(needle)) return true;
  const compact = needle.replace(/[\s,.'-]/g, "");
  return compact.length >= 3 && hay.replace(/[\s,.'-]/g, "").includes(compact);
}

function extractHint(
  hint: string,
  options: Parameters<typeof extractBookingIntent>[1],
): ExtractedBookingIntent {
  return extractBookingIntent(hint, options);
}

function mergeDeterministicWithAi(
  message: string,
  deterministic: ExtractedBookingIntent,
  ai: AiUnderstandingResult | null,
  options: Parameters<typeof extractBookingIntent>[1],
  minConfidence: number,
): ExtractedBookingIntent {
  if (!ai || ai.confidence < minConfidence) return deterministic;
  const merged: ExtractedBookingIntent = { ...deterministic };
  const e = ai.entities;

  if (!merged.serviceName && messageContains(message, e.service)) {
    const hinted = extractHint(e.service ?? "", options);
    if (hinted.serviceName) {
      merged.serviceName = hinted.serviceName;
      merged.serviceIndex = hinted.serviceIndex;
      merged.hasService = true;
    }
  }
  if (!merged.area && messageContains(message, e.area)) {
    const hinted = extractHint(e.area ?? "", options);
    if (hinted.area) {
      merged.area = hinted.area;
      merged.hasLocation = true;
    }
  }
  if (!merged.pincode && !merged.invalidPincode && messageContains(message, e.pincode)) {
    const hinted = extractHint(e.pincode ?? "", options);
    if (hinted.pincode) {
      merged.pincode = hinted.pincode;
      merged.hasLocation = true;
    } else if (hinted.invalidPincode) {
      merged.invalidPincode = hinted.invalidPincode;
    }
  }
  if (!merged.addressLine && messageContains(message, e.full_address)) {
    const hinted = extractHint(e.full_address ?? "", options);
    if (hinted.addressLine) merged.addressLine = hinted.addressLine;
    if (hinted.houseNumber && !merged.houseNumber) merged.houseNumber = hinted.houseNumber;
    if (hinted.buildingName && !merged.buildingName) merged.buildingName = hinted.buildingName;
    if (hinted.area && !merged.area) {
      merged.area = hinted.area;
      merged.hasLocation = true;
    }
    if (hinted.pincode && !merged.pincode) {
      merged.pincode = hinted.pincode;
      merged.hasLocation = true;
    }
  }
  if (!merged.dateIso && (messageContains(message, e.date) || messageContains(message, e.time))) {
    const hinted = extractHint([e.date, e.time].filter(Boolean).join(" "), options);
    if (hinted.dateIso) {
      merged.dateIso = hinted.dateIso;
      merged.hasSchedule = true;
    }
  }
  if (!merged.slot && (messageContains(message, e.slot) || messageContains(message, e.time))) {
    const hinted = extractHint([e.slot, e.time, e.date].filter(Boolean).join(" "), options);
    if (hinted.slot) {
      merged.slot = hinted.slot;
      merged.hasSchedule = true;
    }
  }
  if (!merged.yesNo && e.yes_no) merged.yesNo = e.yes_no;
  if (ai.is_correction) merged.isCorrection = true;
  return merged;
}

function mapAiIntentToBooking(
  ai: AiUnderstandingResult,
  extracted: ExtractedBookingIntent,
): BookingIntentType | null {
  switch (ai.intent) {
    case "CANCEL":
      return "CANCEL_BOOKING";
    case "HELP":
    case "GENERAL_QUERY":
      return "HELP";
    case "FAQ":
      return "FAQ";
    case "RATE_QUERY":
      return "RATE_QUERY";
    case "SERVICE_AREA_QUERY":
      return "SERVICE_AREA_QUERY";
    case "PAYMENT_QUERY":
    case "PAYMENT_CONFIRMATION":
      return "PAYMENT_QUERY";
    case "BOOKING_STATUS":
      return "BOOKING_STATUS";
    case "WORKER_QUERY":
      return "WORKER_QUERY";
    case "RESCHEDULE_BOOKING":
      return extracted.dateIso || extracted.slot ? "CONTINUE_BOOKING" : "RESCHEDULE_BOOKING";
    case "CHANGE_ADDRESS":
    case "CHANGE_LOCATION":
    case "CHANGE_PINCODE":
      return extracted.area || extracted.pincode || extracted.addressLine
        ? extracted.addressLine
          ? "ADDRESS_PROVIDED"
          : "CONTINUE_BOOKING"
        : "CHANGE_ADDRESS";
    case "CHANGE_SERVICE":
    case "CHANGE_DATE":
    case "CHANGE_SLOT":
      return "EDIT_BOOKING";
    case "CONFIRM":
      return "CONFIRM_BOOKING";
    case "SELECT_SERVICE":
    case "BOOK_SERVICE":
      return extracted.serviceName ? "SERVICE_SELECTION" : "NEW_BOOKING";
    case "PROVIDE_ADDRESS":
      return extracted.addressLine ? "ADDRESS_PROVIDED" : "CONTINUE_BOOKING";
    case "PROVIDE_LOCATION":
    case "PROVIDE_PINCODE":
      return "CONTINUE_BOOKING";
    case "BACK":
      return "GO_BACK";
    case "GREETING":
    case "REJECT":
    case "UNKNOWN":
    default:
      return null;
  }
}

function deterministicIntentIsStrong(intent: BookingIntentType): boolean {
  return intent !== "UNKNOWN";
}

export interface UnderstandMessageInput {
  text: string;
  state: string;
  phase?: string;
  menu?: ServiceMenuEntry[];
  knownArea?: string | null;
  knownPincode?: string | null;
  collectingField?: string | null;
  awaitingNewLocation?: boolean;
  hasServiceContext: boolean;
  collected?: {
    service?: string | null;
    area?: string | null;
    pincode?: string | null;
    date?: string | null;
    slot?: string | null;
  };
  aiClient?: AiUnderstandingInvoker | null;
  minConfidence?: number;
}

export interface UnderstandingResult {
  normalizedText: string;
  extracted: ExtractedBookingIntent;
  intent: BookingIntentType;
  utterance: CustomerUtteranceIntent;
  ai: {
    used: boolean;
    intent: AiUnderstandingResult["intent"] | null;
    confidence: number;
    is_correction: boolean;
    is_out_of_order: boolean;
    is_unrelated_to_step: boolean;
    has_multiple_entities: boolean;
    language: AiUnderstandingResult["language"];
  };
}

export async function understandCustomerMessage(
  input: UnderstandMessageInput,
): Promise<UnderstandingResult> {
  const normalizedText = normalizeInboundMessage(input.text);
  const extractOptions = {
    menu: input.menu,
    state: input.state,
    phase: input.phase,
    knownArea: input.knownArea,
    knownPincode: input.knownPincode,
    collectingField: input.collectingField,
    awaitingNewLocation: input.awaitingNewLocation,
  };
  const deterministic = extractBookingIntent(normalizedText, extractOptions);
  let extracted = deterministic;
  let ai: AiUnderstandingResult | null = null;
  let used = false;

  const invoke = input.aiClient === undefined ? requestAiUnderstanding : input.aiClient;
  const canCall =
    Boolean(invoke) &&
    (input.aiClient !== undefined || isWhatsappAiUnderstandingEnabled()) &&
    !shouldSkipAi(normalizedText);

  if (canCall && invoke) {
    try {
      ai = await invoke({
        text: normalizedText,
        state: input.state,
        phase: input.phase,
        collected: input.collected ?? {
          area: input.knownArea,
          pincode: input.knownPincode,
        },
      });
    } catch {
      ai = null;
    }
    if (ai) {
      used = true;
      extracted = mergeDeterministicWithAi(
        normalizedText,
        deterministic,
        ai,
        extractOptions,
        input.minConfidence ?? defaultAiMinConfidence(),
      );
    }
  }

  let intent = classifyCustomerIntent({
    text: normalizedText,
    extracted,
    state: input.state,
    phase: input.phase,
    hasServiceContext: input.hasServiceContext,
  });

  const min = input.minConfidence ?? defaultAiMinConfidence();
  if (
    ai &&
    used &&
    ai.confidence >= min &&
    !deterministicIntentIsStrong(intent)
  ) {
    const mapped = mapAiIntentToBooking(ai, extracted);
    if (mapped) intent = mapped;
  }

  const utterance = classifyCustomerUtterance({
    text: normalizedText,
    extracted,
    state: input.state,
    phase: input.phase,
  });

  return {
    normalizedText,
    extracted,
    intent,
    utterance,
    ai: {
      used,
      intent: ai?.intent ?? null,
      confidence: ai?.confidence ?? 0,
      is_correction: Boolean(ai?.is_correction || extracted.isCorrection),
      is_out_of_order: Boolean(ai?.is_out_of_order),
      is_unrelated_to_step: Boolean(ai?.is_unrelated_to_step),
      has_multiple_entities: Boolean(ai?.has_multiple_entities),
      language: ai?.language ?? null,
    },
  };
}

export function isSideQuestionIntent(intent: BookingIntentType): boolean {
  return (
    intent === "FAQ" ||
    intent === "RATE_QUERY" ||
    intent === "SERVICE_AREA_QUERY" ||
    intent === "PAYMENT_QUERY" ||
    intent === "BOOKING_STATUS" ||
    intent === "WORKER_QUERY"
  );
}
