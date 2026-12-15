/**
 * Optional OpenAI-compatible client for WhatsApp understanding.
 * Disabled unless WHATSAPP_AI_UNDERSTANDING=true and an API key is set.
 * Never executes booking actions.
 */

import {
  emptyAiUnderstanding,
  parseAiUnderstandingJson,
  type AiUnderstandingResult,
} from "./ai-understanding-types";

export interface AiUnderstandingRequest {
  text: string;
  state: string;
  phase?: string;
  collected: {
    service?: string | null;
    area?: string | null;
    pincode?: string | null;
    date?: string | null;
    slot?: string | null;
  };
}

export type AiUnderstandingInvoker = (
  input: AiUnderstandingRequest,
) => Promise<AiUnderstandingResult | null>;

const SYSTEM_PROMPT = `You understand Homigo WhatsApp booking messages (English, Hindi, Marathi, Hinglish, Roman Marathi).
Return JSON only. You do NOT decide availability, PIN validity, Palghar service area, slots, prices, payment, workers, or database updates.
Extract only entities actually present in the latest user message. Never invent a pincode, area, date, or service.
If unsure, intent=UNKNOWN and confidence below 0.6.
Intents: GREETING, BOOK_SERVICE, SELECT_SERVICE, PROVIDE_LOCATION, PROVIDE_PINCODE, PROVIDE_ADDRESS, CHANGE_ADDRESS, CHANGE_LOCATION, CHANGE_PINCODE, CHANGE_SERVICE, CHANGE_DATE, CHANGE_SLOT, CONFIRM, REJECT, CANCEL, BACK, HELP, FAQ, BOOKING_STATUS, PAYMENT_QUERY, PAYMENT_CONFIRMATION, RATE_QUERY, SERVICE_AREA_QUERY, WORKER_QUERY, RESCHEDULE_BOOKING, GENERAL_QUERY, UNKNOWN.
JSON shape:
{"intent":"UNKNOWN","entities":{"service":null,"area":null,"pincode":null,"full_address":null,"date":null,"time":null,"slot":null,"language":null,"yes_no":null,"booking_reference":null,"phone_number":null,"question":null},"confidence":0,"is_correction":false,"is_out_of_order":false,"is_unrelated_to_step":false,"has_multiple_entities":false,"language":null}`;

export function isWhatsappAiUnderstandingEnabled(): boolean {
  if (process.env.WHATSAPP_AI_UNDERSTANDING !== "true") return false;
  return Boolean(resolveApiKey());
}

function resolveApiKey(): string | undefined {
  return (
    process.env.WHATSAPP_AI_API_KEY?.trim() ||
    process.env.OPENAI_API_KEY?.trim() ||
    undefined
  );
}

function resolveEndpoint(): string {
  const base = (
    process.env.WHATSAPP_AI_BASE_URL?.trim() || "https://api.openai.com/v1"
  ).replace(/\/+$/, "");
  return `${base}/chat/completions`;
}

function resolveModel(): string {
  return process.env.WHATSAPP_AI_MODEL?.trim() || "gpt-4o-mini";
}

function resolveTimeoutMs(): number {
  const raw = Number(process.env.WHATSAPP_AI_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw >= 400 && raw <= 8000) return raw;
  return 2500;
}

export function defaultAiMinConfidence(): number {
  const raw = Number(process.env.WHATSAPP_AI_MIN_CONFIDENCE);
  if (Number.isFinite(raw) && raw > 0 && raw < 1) return raw;
  return 0.7;
}

export async function requestAiUnderstanding(
  input: AiUnderstandingRequest,
): Promise<AiUnderstandingResult | null> {
  if (!isWhatsappAiUnderstandingEnabled()) return null;
  const key = resolveApiKey();
  if (!key) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), resolveTimeoutMs());
  try {
    const response = await fetch(resolveEndpoint(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: resolveModel(),
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify({
              current_state: input.state,
              current_phase: input.phase ?? null,
              already_collected: input.collected,
              latest_user_message: input.text,
            }),
          },
        ],
      }),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) return emptyAiUnderstanding();
    return parseAiUnderstandingJson(JSON.parse(content));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
