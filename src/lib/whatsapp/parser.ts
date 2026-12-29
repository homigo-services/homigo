import { parseSharedLocation } from "./address-clarification";

/** Parsed inbound WhatsApp message from Meta webhook payload. */
export interface ParsedWhatsAppMessage {
  messageId: string;
  from: string;
  timestamp: string;
  type: string;
  textBody: string | null;
  /** text is typed. button and list keep their own ids and are not treated as typed text. */
  inputKind: "text" | "button" | "list";
  choiceId: string | null;
  /** One WhatsApp location pin. Not continuous live tracking. */
  location: {
    latitude: number;
    longitude: number;
    name: string | null;
    address: string | null;
  } | null;
}

export interface ParsedWhatsAppWebhook {
  messages: ParsedWhatsAppMessage[];
  /** Status/delivery events — ignored in Phase 3A. */
  statuses: unknown[];
}

/** Strip "Option 1." / "1)" decorations so only the bare menu token remains. */
export function stripMenuDecoration(text: string): string {
  return text
    .trim()
    .replace(/^(option|choice)\s+/i, "")
    .replace(/[.)\]]+$/g, "")
    .trim();
}

export function normalizeWhatsAppMobile(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) {
    return `91${digits}`;
  }
  return digits;
}

const GREETING_ONLY_RE =
  /^(hi+|hello|hey|namaste|hii|namaskar|नमस्कार|नमस्ते|हाय)[!.?]*$/i;
const GREETING_PREFIX_RE =
  /^(hi+|hello|hey|namaste|hii|namaskar|नमस्कार|नमस्ते|हाय)[!.?]*(?:\s+|$)/i;
const STANDALONE_NEW_BOOKING_RE =
  /^(start|new booking|book|booking|i want to book|book now|नवीन बुकिंग)[!.?]*$/i;

/** True only when the entire message is a greeting, with no extra booking info. */
export function isGreeting(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return GREETING_ONLY_RE.test(trimmed);
}

/** Greeting or bare start/new-booking with no other booking entities. */
export function looksLikeStandaloneNewBookingStart(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (isGreeting(trimmed)) return true;
  return STANDALONE_NEW_BOOKING_RE.test(trimmed);
}

/** Strip a leading hi/hello so "hi plumber pahije" can still be extracted. */
export function stripLeadingGreeting(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return trimmed;
  if (isGreeting(trimmed)) return trimmed;
  const stripped = trimmed.replace(GREETING_PREFIX_RE, "").trim();
  return stripped || trimmed;
}

function interactiveReply(message: Record<string, unknown>): {
  kind: "button" | "list";
  id: string | null;
  title: string | null;
} | null {
  const interactive = message.interactive;
  if (!interactive || typeof interactive !== "object") return null;
  const block = interactive as Record<string, unknown>;
  const button = block.button_reply as Record<string, unknown> | undefined;
  const list = block.list_reply as Record<string, unknown> | undefined;
  const source = button ?? list;
  if (!source) return null;
  const id = typeof source.id === "string" ? source.id.trim() : "";
  const title = typeof source.title === "string" ? source.title.trim() : "";
  return {
    kind: button ? "button" : "list",
    id: id || null,
    title: title || null,
  };
}

export function parseWhatsAppWebhook(body: unknown): ParsedWhatsAppWebhook {
  const messages: ParsedWhatsAppMessage[] = [];
  const statuses: unknown[] = [];

  if (!body || typeof body !== "object") {
    return { messages, statuses };
  }

  const root = body as Record<string, unknown>;
  if (root.object !== "whatsapp_business_account") {
    return { messages, statuses };
  }

  const entries = Array.isArray(root.entry) ? root.entry : [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const changes = Array.isArray((entry as Record<string, unknown>).changes)
      ? ((entry as Record<string, unknown>).changes as unknown[])
      : [];

    for (const change of changes) {
      if (!change || typeof change !== "object") continue;
      const value = (change as Record<string, unknown>).value;
      if (!value || typeof value !== "object") continue;

      const val = value as Record<string, unknown>;

      if (Array.isArray(val.messages)) {
        for (const msg of val.messages) {
          if (!msg || typeof msg !== "object") continue;
          const m = msg as Record<string, unknown>;
          const type = String(m.type ?? "unknown");
          const textObj = m.text as Record<string, unknown> | undefined;
          const reply = type === "interactive" ? interactiveReply(m) : null;
          const location = type === "location" ? parseSharedLocation(m.location) : null;

          messages.push({
            messageId: String(m.id ?? ""),
            from: String(m.from ?? ""),
            timestamp: String(m.timestamp ?? ""),
            type,
            inputKind: reply?.kind ?? "text",
            choiceId: reply?.id ?? null,
            location,
            textBody:
              type === "text" && textObj?.body
                ? String(textObj.body)
                : (reply?.title ?? reply?.id ?? null),
          });
        }
      }

      if (Array.isArray(val.statuses)) {
        statuses.push(...val.statuses);
      }
    }
  }

  return { messages, statuses };
}
