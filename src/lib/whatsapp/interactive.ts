/**
 * Meta WhatsApp Cloud API interactive payloads.
 * Buttons and lists are optional. The text body is always the fallback.
 * Limits: 3 reply buttons, 20-character titles, 10 list rows, 24-character row titles.
 */

import { isCashOnlyPilotEnabled } from "@/lib/env/runtime";

export interface WhatsAppReplyButton {
  id: string;
  title: string;
}

export interface WhatsAppListRow {
  id: string;
  title: string;
  description?: string;
}

const BUTTON_TITLE_LIMIT = 20;
const LIST_TITLE_LIMIT = 24;
const LIST_BUTTON_LIMIT = 20;
const BODY_LIMIT = 1024;
const MAX_BUTTONS = 3;
const MAX_ROWS = 10;

function clip(value: string, limit: number): string {
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed.length <= limit ? trimmed : trimmed.slice(0, limit).trim();
}

/** Keep WhatsApp body line breaks. Titles and IDs still use clip(). */
function clipBody(value: string, limit: number): string {
  const normalized = value
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return normalized.length <= limit
    ? normalized
    : normalized.slice(0, limit).trim();
}

export function resolveInteractiveChoice(input: {
  inputKind: "text" | "button" | "list";
  choiceId?: string | null;
  textBody?: string | null;
  state: string;
  phase?: string | null;
  navScreen?: string | null;
  awaitingPaymentSelection?: boolean;
}): { text: string; mismatch: boolean } {
  if (input.inputKind === "text") {
    return { text: input.textBody?.trim() ?? "", mismatch: false };
  }
  const id = input.choiceId?.trim() ?? "";
  const phase = input.phase ?? "";
  const nav = input.navScreen ?? "";
  const addressPending =
    phase === "confirm_captured_address" ||
    phase === "confirm_address_consistency";
  const savedPending = phase === "confirm_saved_address";
  const ratePending =
    input.state === "rate_card_confirmation" ||
    phase === "awaiting_rate_confirmation";
  const paymentPending =
    input.awaitingPaymentSelection === true ||
    phase === "payment_selection" ||
    phase === "cash_payment_pending" ||
    phase === "upi_payment_pending" ||
    input.state === "service_completion" ||
    input.state === "payment_pending";

  if (phase === "address_clarification") {
    if (id === "addr:building") return { text: "1", mismatch: false };
    if (id === "addr:landmark") return { text: "2", mismatch: false };
    if (id === "addr:location") return { text: "3", mismatch: false };
    if (id === "addr:full") return { text: "4", mismatch: false };
    return { text: "", mismatch: true };
  }

  if (addressPending && (id === "address:yes" || id === "address:no")) {
    return { text: id.endsWith("yes") ? "1" : "2", mismatch: false };
  }
  if (savedPending && (id === "saved:yes" || id === "saved:no")) {
    return { text: id.endsWith("yes") ? "1" : "2", mismatch: false };
  }
  if (id === "visit:confirm") return { text: "1", mismatch: false };
  if (id === "visit:service") return { text: "2", mismatch: false };
  if (paymentPending && isUpiPaymentChoice(id, input.textBody)) {
    return { text: "1", mismatch: false };
  }
  if (paymentPending && isCashPaymentChoice(id, input.textBody)) {
    return { text: isCashOnlyPilotEnabled() ? "1" : "2", mismatch: false };
  }
  if (ratePending && id === "rate:yes") return { text: "1", mismatch: false };
  if (ratePending && id === "rate:change") return { text: "2", mismatch: false };
  if (ratePending && id === "rate:no") return { text: "3", mismatch: false };
  if (ratePending) {
    // Some WhatsApp clients or older delivered menus return the visible label
    // instead of the reply id. Keep those replies scoped to the booking summary.
    const label = normalizeChoiceLabel(input.textBody || id);
    if (["confirm", "confirmbooking", "बुकिंगमान्यकरा", "पुष्टी", "पुष्टि", "बुकिंगपक्काकरें"].includes(label)) {
      return { text: "1", mismatch: false };
    }
    if (["change", "changedetails", "तपशीलबदला", "बदला", "विवरणबदलें", "बदलें"].includes(label)) {
      return { text: "2", mismatch: false };
    }
    if (["cancel", "cancelbooking", "बुकिंगरद्दकरा", "रद्द", "रद्दकरें"].includes(label)) {
      return { text: "3", mismatch: false };
    }
  }

  const mapped = menuRowText(id, input.state, phase, nav);
  if (mapped) return { text: mapped, mismatch: false };
  return { text: "", mismatch: true };
}

function normalizeChoiceLabel(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "").replace(/^[0-9]+/, "");
}

function isCashPaymentChoice(id: string, textBody?: string | null): boolean {
  if (id === "payment:cash") return true;
  const title = String(textBody ?? id).trim();
  return /^(cash)(\b|[\s—–-])/i.test(title);
}

function isUpiPaymentChoice(id: string, textBody?: string | null): boolean {
  if (id === "payment:upi") return true;
  const title = String(textBody ?? id).trim();
  return /^(upi|online)(\b|[\s—–-])/i.test(title);
}

function menuRowText(id: string, state: string, phase: string, nav: string): string | null {
  if (id === "nav:home") {
    if (phase === "address_fields" || phase === "address_clarification" || phase === "change_booking_details") {
      return null;
    }
    if (
      (state === "address_collection" || state === "pincode_collection") &&
      phase !== "address_menu" &&
      phase !== "nav_menu"
    ) {
      return null;
    }
    return "0";
  }
  const prefixed = /^(main|lang|book|help|contact|addrnav|addr|saved|svc|date|slot|problem|edit|details|cancel|field|svcchange|active|pick):(\d{1,2})$/.exec(id);
  if (!prefixed) return null;
  const kind = prefixed[1];
  const n = prefixed[2];
  const navMenu = phase === "nav_menu";
  if (kind === "main" && navMenu && (nav === "main" || nav === "")) return n;
  if (kind === "active" && navMenu && nav === "active_booking") return n;
  if (kind === "pick" && navMenu && nav === "active_booking_select") return n;
  if (kind === "book" && navMenu && nav === "bookings") return n;
  if (kind === "help" && navMenu && nav === "help") return n;
  if (kind === "contact" && navMenu && nav === "contact") return n;
  if (kind === "addrnav" && navMenu && nav === "addresses") return n;
  if (kind === "lang" && (state === "language_selection" || (navMenu && nav === "language"))) return n;
  if (kind === "cancel" && navMenu && (nav === "cancel_select" || nav === "cancel_confirm")) return n;
  if (kind === "svc" && state === "service_selection") return n;
  if (kind === "date" && state === "date_selection") return n;
  if (kind === "slot" && state === "slot_selection") return n;
  if (kind === "problem" && phase === "problem_category") return n;
  if (kind === "edit" && phase === "edit_booking_field") return n;
  if (kind === "details" && phase === "change_booking_details") return n;
  if (kind === "addr" && phase === "address_menu") return n;
  if (kind === "saved" && phase === "confirm_saved_address") return n;
  if (kind === "field" && (phase === "address_fields" || state === "address_collection" || state === "pincode_collection")) {
    return n;
  }
  if (kind === "svcchange" && phase === "confirm_service_change") return n;
  return null;
}

export function unmatchedChoiceReply(lang: "en" | "mr" | "hi"): string {
  if (lang === "mr") {
    return "हा पर्याय आत्ताच्या प्रश्नाशी जुळत नाही. कृपया शेवटच्या संदेशाला उत्तर द्या.";
  }
  if (lang === "hi") {
    return "यह विकल्प अभी पूछे गए सवाल से मेल नहीं खाता। कृपया आखिरी संदेश का जवाब दें।";
  }
  return "That choice does not match the question I just asked. Please reply to the latest message.";
}

export function buildWhatsAppButtonPayload(
  body: string,
  buttons: WhatsAppReplyButton[],
): Record<string, unknown> | null {
  const text = clipBody(body, BODY_LIMIT);
  const replies = buttons
    .map((button) => ({
      id: clip(button.id, 256),
      title: clip(button.title, BUTTON_TITLE_LIMIT),
    }))
    .filter((button) => button.id && button.title)
    .slice(0, MAX_BUTTONS);
  if (!text || replies.length === 0) return null;
  return {
    messaging_product: "whatsapp",
    type: "interactive",
    interactive: {
      type: "button",
      body: { text },
      action: {
        buttons: replies.map((button) => ({
          type: "reply",
          reply: { id: button.id, title: button.title },
        })),
      },
    },
  };
}

export function buildWhatsAppListPayload(
  body: string,
  buttonLabel: string,
  rows: WhatsAppListRow[],
  sectionTitle = "Services",
): Record<string, unknown> | null {
  const text = clipBody(body, BODY_LIMIT);
  const button = clip(buttonLabel, LIST_BUTTON_LIMIT);
  const listRows = rows
    .map((row) => ({
      id: clip(row.id, 200),
      title: clip(row.title, LIST_TITLE_LIMIT),
      description: row.description ? clip(row.description, 72) : undefined,
    }))
    .filter((row) => row.id && row.title)
    .slice(0, MAX_ROWS);
  if (!text || !button || listRows.length === 0) return null;
  return {
    messaging_product: "whatsapp",
    type: "interactive",
    interactive: {
      type: "list",
      body: { text },
      action: {
        button,
        sections: [
          {
            title: clip(sectionTitle, LIST_TITLE_LIMIT),
            rows: listRows.map((row) => ({
              id: row.id,
              title: row.title,
              ...(row.description ? { description: row.description } : {}),
            })),
          },
        ],
      },
    },
  };
}
