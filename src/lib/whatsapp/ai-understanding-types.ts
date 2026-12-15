/**
 * Structured AI understanding output.
 * AI answers only "what does the user mean?" — never booking decisions.
 */

export const AI_UNDERSTANDING_INTENTS = [
  "GREETING",
  "BOOK_SERVICE",
  "SELECT_SERVICE",
  "PROVIDE_LOCATION",
  "PROVIDE_PINCODE",
  "PROVIDE_ADDRESS",
  "CHANGE_ADDRESS",
  "CHANGE_LOCATION",
  "CHANGE_PINCODE",
  "CHANGE_SERVICE",
  "CHANGE_DATE",
  "CHANGE_SLOT",
  "CONFIRM",
  "REJECT",
  "CANCEL",
  "BACK",
  "HELP",
  "FAQ",
  "BOOKING_STATUS",
  "PAYMENT_QUERY",
  "PAYMENT_CONFIRMATION",
  "RATE_QUERY",
  "SERVICE_AREA_QUERY",
  "WORKER_QUERY",
  "RESCHEDULE_BOOKING",
  "GENERAL_QUERY",
  "UNKNOWN",
] as const;

export type AiUnderstandingIntent = (typeof AI_UNDERSTANDING_INTENTS)[number];

export type AiDetectedLanguage = "en" | "hi" | "mr" | "mixed";

export interface AiUnderstandingEntities {
  service: string | null;
  area: string | null;
  pincode: string | null;
  full_address: string | null;
  date: string | null;
  time: string | null;
  slot: string | null;
  language: AiDetectedLanguage | null;
  yes_no: "yes" | "no" | null;
  booking_reference: string | null;
  phone_number: string | null;
  question: string | null;
}

export interface AiUnderstandingResult {
  intent: AiUnderstandingIntent;
  entities: AiUnderstandingEntities;
  confidence: number;
  is_correction: boolean;
  is_out_of_order: boolean;
  is_unrelated_to_step: boolean;
  has_multiple_entities: boolean;
  language: AiDetectedLanguage | null;
}

export const EMPTY_AI_ENTITIES: AiUnderstandingEntities = {
  service: null,
  area: null,
  pincode: null,
  full_address: null,
  date: null,
  time: null,
  slot: null,
  language: null,
  yes_no: null,
  booking_reference: null,
  phone_number: null,
  question: null,
};

const INTENT_SET = new Set<string>(AI_UNDERSTANDING_INTENTS);
const LANG_SET = new Set(["en", "hi", "mr", "mixed"]);

function asNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function clampConfidence(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

/**
 * Parse model JSON into a typed result. Invalid or empty payloads become null
 * so the deterministic FSM path is used unchanged.
 */
export function parseAiUnderstandingJson(raw: unknown): AiUnderstandingResult | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const intentRaw = String(row.intent ?? "").trim().toUpperCase();
  if (!INTENT_SET.has(intentRaw)) return null;

  const entitiesRaw =
    row.entities && typeof row.entities === "object"
      ? (row.entities as Record<string, unknown>)
      : {};
  const languageRaw = asNullableString(row.language ?? entitiesRaw.language);
  const language =
    languageRaw && LANG_SET.has(languageRaw) ? (languageRaw as AiDetectedLanguage) : null;
  const yesNo = asNullableString(entitiesRaw.yes_no)?.toLowerCase();

  const entities: AiUnderstandingEntities = {
    service: asNullableString(entitiesRaw.service),
    area: asNullableString(entitiesRaw.area),
    pincode: asNullableString(entitiesRaw.pincode)?.replace(/\D/g, "").slice(0, 6) || null,
    full_address: asNullableString(entitiesRaw.full_address),
    date: asNullableString(entitiesRaw.date),
    time: asNullableString(entitiesRaw.time),
    slot: asNullableString(entitiesRaw.slot),
    language,
    yes_no: yesNo === "yes" || yesNo === "no" ? yesNo : null,
    booking_reference: asNullableString(entitiesRaw.booking_reference),
    phone_number: asNullableString(entitiesRaw.phone_number),
    question: asNullableString(entitiesRaw.question),
  };

  if (entities.pincode && !/^\d{6}$/.test(entities.pincode)) {
    entities.pincode = null;
  }

  const present = [
    entities.service,
    entities.area,
    entities.pincode,
    entities.full_address,
    entities.date,
    entities.time,
    entities.slot,
  ].filter(Boolean).length;

  return {
    intent: intentRaw as AiUnderstandingIntent,
    entities,
    confidence: clampConfidence(row.confidence),
    is_correction: row.is_correction === true,
    is_out_of_order: row.is_out_of_order === true,
    is_unrelated_to_step: row.is_unrelated_to_step === true,
    has_multiple_entities:
      row.has_multiple_entities === true || present >= 2,
    language,
  };
}

export function emptyAiUnderstanding(
  intent: AiUnderstandingIntent = "UNKNOWN",
): AiUnderstandingResult {
  return {
    intent,
    entities: { ...EMPTY_AI_ENTITIES },
    confidence: 0,
    is_correction: false,
    is_out_of_order: false,
    is_unrelated_to_step: false,
    has_multiple_entities: false,
    language: null,
  };
}
