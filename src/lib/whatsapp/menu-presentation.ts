/**
 * Customer option menus share one WhatsApp list shape.
 * The interactive body is the question only. Numbered lines stay in the
 * text fallback so typed numbers and older aliases still work.
 */

import type { WhatsAppListRow } from "./interactive";
import {
  sendWhatsAppList,
  sendWhatsAppText,
  type SendWhatsAppTextResult,
} from "./client";

export type MenuLang = "en" | "mr" | "hi";

export interface PresentedMenu {
  kind: string;
  mode: "list";
  body: string;
  fallback: string;
  button: string;
  section: string;
  rows: WhatsAppListRow[];
}

const CHROME: Record<MenuLang, { button: string; section: string; home: string }> = {
  en: { button: "View options", section: "Options", home: "Main menu" },
  mr: { button: "पर्याय पाहा", section: "पर्याय", home: "मुख्य मेनू" },
  hi: { button: "विकल्प देखें", section: "विकल्प", home: "मुख्य मेनू" },
};

const OPTION_LINE =
  /^(?:(\d{1,2})[.)]|(\d)\uFE0F?\u20E3)\s+(.+)$/;

function menuLang(text: string): MenuLang {
  if (!/[\u0900-\u097F]/.test(text)) return "en";
  const hindi = text.match(/चुनें|भेजें|आपका|आपकी|वापस|करें|जानकारी|संपर्क|मदद|चालू|पुरानी|लिखूँगा|बढ़ें|सही है|मेरी/g)?.length ?? 0;
  const marathi = text.match(/निवडा|आहे|करा|माहिती|मदत|सुरू|जतन|पत्ता|लिहीन|बरोबर|पुढे|तुम/g)?.length ?? 0;
  if (hindi > marathi) return "hi";
  return "mr";
}

function optionLines(text: string): Array<{ n: string; label: string }> {
  const rows: Array<{ n: string; label: string }> = [];
  for (const line of text.split("\n")) {
    const match = OPTION_LINE.exec(line.trim());
    if (!match) continue;
    rows.push({ n: match[1] ?? match[2], label: match[3].trim() });
  }
  return rows;
}

function promptBody(text: string): string {
  const kept = text
    .split("\n")
    .filter((line) => !OPTION_LINE.test(line.trim()));
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function isHomeLabel(label: string): boolean {
  return /main menu|मुख्य मेनू|back to main/i.test(label);
}

function rowCopy(label: string): { title: string; description?: string } {
  const cleaned = label.replace(/\s+/g, " ").trim();
  const dashed = cleaned.split(/\s+[—–]\s+/);
  let title = cleaned;
  let description: string | undefined;
  if (dashed.length >= 2 && dashed[0].trim().length > 0 && dashed[0].trim().length <= 24) {
    title = dashed[0].trim();
    description = dashed.slice(1).join(" — ").trim();
  } else {
    const paren = cleaned.match(/^(.*?)\s+\((.+)\)\s*$/);
    if (paren && paren[1].trim().length > 0 && paren[1].trim().length <= 24) {
      title = paren[1].trim();
      description = paren[2].trim();
    }
  }
  if (title.length > 24) {
    const plain = title.replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, "").trim();
    title = plain.length > 0 && plain.length <= 24 ? plain : title.slice(0, 24).trim();
  }
  if (description && description.length > 72) description = description.slice(0, 72).trim();
  return description ? { title, description } : { title };
}

function homeRow(lang: MenuLang): WhatsAppListRow {
  return { id: "nav:home", title: CHROME[lang].home };
}

type Kind =
  | "main"
  | "lang"
  | "book"
  | "help"
  | "contact"
  | "addrnav"
  | "addr"
  | "saved"
  | "svc"
  | "date"
  | "slot"
  | "problem"
  | "summary"
  | "details"
  | "edit"
  | "clarify"
  | "confirm"
  | "field"
  | "cancel"
  | "svcchange"
  | "active"
  | "pick"
  | "areamenu";

function detectKind(text: string): Kind | null {
  if (/will change from .+ to |वरून .+ होईल|हो जाएगी/.test(text)) return "svcchange";
  if (/Building \/ Society/.test(text) && /Live Location|WhatsApp location|पूर्ण Address|पूरा पता|full address/i.test(text)) return "clarify";
  if (/What kind of help do you need|कोणत्या प्रकारच्या कामासाठी|किस तरह के काम/.test(text)) return "problem";
  if (/What do you want to change|काय बदलायचे आहे|क्या बदलना है/.test(text)) return "details";
  if (/What would you like to change|तुम्हाला काय बदलायचे आहे|आप क्या बदलना चाहते हैं/.test(text)) return "edit";
  if (/Choose a convenient date|सोयीची तारीख|सुविधाजनक तारीख/.test(text)) return "date";
  if (/Choose an available time|उपलब्ध वेळ|उपलब्ध समय/.test(text)) return "slot";
  if (/How can we help you today|आज आम्ही तुमची कशी मदत|आज हम आपकी कैसे मदद/.test(text)) return "main";
  if (/^Contact Homigo$|^Homigo शी संपर्क$|^Homigo से संपर्क$|No verified Homigo contact|पडताळलेला Homigo संपर्क|सत्यापित Homigo संपर्क/m.test(text)) return "contact";
  if (/You have an active booking|तुमची बुकिंग सुरू आहे|आपकी बुकिंग चालू है/.test(text)) return "active";
  if (/Select a booking|बुकिंग निवडा|बुकिंग चुनें/.test(text)) return "pick";
  if (/1\. मराठी/.test(text) && /2\. हिंदी/.test(text) && /3\. English/.test(text)) return "lang";
  if (/View Active Booking|सुरू असलेली बुकिंग|चालू बुकिंग/.test(text)) return "book";
  if (/Booking Help|बुकिंग मदत|बुकिंग मदद/.test(text)) return "help";
  if (/Choose the service address|तुमचा सेवा पत्ता|अपना सेवा पता/.test(text)) return "addr";
  if (/Use this address|हा पत्ता वापरा|यह पता उपयोग करें/.test(text)) return "addrnav";
  if (/Choose an address option|पत्त्याचा पर्याय|पते का विकल्प/.test(text)) return "saved";
  if (/Confirm Booking|बुकिंग मान्य करा|बुकिंग पक्की करें/.test(text)) return "summary";
  if (/Yes, this is correct|हो, बरोबर आहे|हाँ, यह सही है|Previous address|मागील पत्ता|पिछला पता/.test(text)) {
    return "confirm";
  }
  if (/Yes, continue|हो, पुढे जा|हाँ, आगे बढ़ें/.test(text)) return "field";
  if (/Yes, cancel|हो, रद्द करा|हाँ, रद्द करें|number to cancel|रद्द करण्यासाठी क्रमांक|रद्द करने के लिए नंबर/.test(text)) {
    return "cancel";
  }
  if (/Which service do you need|कोणती सेवा हवी आहे|कौन सी सेवा चाहिए/.test(text)) return "svc";
  if (/Select your main area|तुमचा मुख्य परिसर|अपना मुख्य इलाका/.test(text)) return "areamenu";
  if (/Select a sub-area|उप-परिसर|उप-इलाका/.test(text)) return "areamenu";
  return null;
}

const CLARIFY_IDS = ["addr:building", "addr:landmark", "addr:location", "addr:full"];
const SUMMARY_IDS = ["rate:yes", "rate:change", "rate:no"];
const CONFIRM_IDS = ["address:yes", "address:no"];

const SHORT_TITLES: Partial<Record<Kind, Record<MenuLang, string[]>>> = {
  clarify: {
    en: ["Building", "Landmark", "Live location", "Type address"],
    mr: ["इमारत", "लँडमार्क", "लोकेशन", "पूर्ण पत्ता"],
    hi: ["इमारत", "लैंडमार्क", "लोकेशन", "पूरा पता"],
  },
  saved: {
    en: ["Saved address", "Change address", "New address"],
    mr: ["जतन केलेला", "पत्ता बदला", "नवीन पत्ता"],
    hi: ["सेव पता", "पता बदलें", "नया पता"],
  },
  summary: {
    en: ["Confirm", "Change", "Cancel"],
    mr: ["पुष्टी", "बदला", "रद्द"],
    hi: ["पुष्टि", "बदलें", "रद्द"],
  },
  confirm: {
    en: ["Yes", "No"],
    mr: ["हो", "नाही"],
    hi: ["हाँ", "नहीं"],
  },
  field: {
    en: ["Yes", "Change"],
    mr: ["हो", "बदला"],
    hi: ["हाँ", "बदलें"],
  },
  main: {
    en: ["Book a service", "My bookings", "Help", "Language"],
    mr: ["सेवा बुक करा", "माझी बुकिंग", "मदत", "भाषा"],
    hi: ["सेवा बुक करें", "मेरी बुकिंग", "मदद", "भाषा"],
  },
  active: {
    en: [
      "My booking",
      "Worker not arrived",
      "Contact Homigo",
      "Book another",
      "Continue draft",
    ],
    mr: [
      "माझी बुकिंग",
      "कामगार आला नाही",
      "Homigo संपर्क",
      "दुसरी सेवा",
      "ड्राफ्ट सुरू",
    ],
    hi: [
      "मेरी बुकिंग",
      "कर्मचारी नहीं आया",
      "Homigo संपर्क",
      "दूसरी सेवा",
      "ड्राफ्ट जारी",
    ],
  },
  book: {
    en: ["Active booking", "History", "Cancel booking"],
    mr: ["सुरू बुकिंग", "जुनी बुकिंग", "रद्द करा"],
    hi: ["चालू बुकिंग", "पुरानी बुकिंग", "रद्द करें"],
  },
  help: {
    en: ["Booking help", "Service info", "Contact Homigo"],
    mr: ["बुकिंग मदत", "सेवा माहिती", "Homigo संपर्क"],
    hi: ["बुकिंग मदद", "सेवा जानकारी", "Homigo संपर्क"],
  },
  addr: {
    en: ["Saved address", "Change address", "New address"],
    mr: ["सेव्ह पत्ता", "पत्ता बदला", "नवीन पत्ता"],
    hi: ["सेव पता", "पता बदलें", "नया पता"],
  },
  addrnav: {
    en: ["Use this", "Change address", "New address"],
    mr: ["हा पत्ता", "पत्ता बदला", "नवीन पत्ता"],
    hi: ["यह पता", "पता बदलें", "नया पता"],
  },
  details: {
    en: ["Service", "Address", "Date and time", "Back"],
    mr: ["सेवा", "पत्ता", "तारीख आणि वेळ", "मागे"],
    hi: ["सेवा", "पता", "तारीख और समय", "वापस"],
  },
  edit: {
    en: ["Service", "Date", "Time", "Address"],
    mr: ["सेवा", "तारीख", "वेळ", "पत्ता"],
    hi: ["सेवा", "तारीख", "समय", "पता"],
  },
  lang: {
    en: ["मराठी", "हिंदी", "English"],
    mr: ["मराठी", "हिंदी", "English"],
    hi: ["मराठी", "हिंदी", "English"],
  },
  svcchange: {
    en: ["Confirm", "Keep current"],
    mr: ["निश्चित करा", "आताची सेवा"],
    hi: ["पुष्टि करें", "यही रखें"],
  },
};

const ADD_HOME = new Set<Kind>(["svc", "date", "slot", "problem", "summary", "addr", "edit", "cancel"]);

function rowsFor(kind: Kind, text: string, lang: MenuLang): WhatsAppListRow[] {
  const parsed = optionLines(text).slice(0, 10);
  if (parsed.length === 0) return [];
  const rows: WhatsAppListRow[] = [];
  for (const line of parsed) {
    if (isHomeLabel(line.label)) {
      rows.push(homeRow(lang));
      continue;
    }
    const copy = rowCopy(line.label);
    const index = Number(line.n);
    let id = `${kind}:${line.n}`;
    if (kind === "clarify") id = CLARIFY_IDS[index - 1] ?? id;
    if (kind === "summary") id = SUMMARY_IDS[index - 1] ?? id;
    if (kind === "confirm") id = CONFIRM_IDS[index - 1] ?? id;
    if (kind === "svc") id = `svc:${line.n}`;
    if (kind === "areamenu") id = `field:${line.n}`;
    if (kind === "details" && line.n === "0") id = "details:0";
    const short = SHORT_TITLES[kind]?.[lang]?.[line.n === "0" ? 3 : index - 1];
    const keepParsed =
      kind === "confirm" &&
      /previous|मागील|पिछला|new address|नवीन|नया/i.test(line.label);
    const title = !keepParsed && short && short.length <= 24 ? short : copy.title;
    const description = short ? line.label : copy.description;
    rows.push({
      id,
      title,
      description: description && description !== title ? description.slice(0, 72) : undefined,
    });
  }
  const hasHome = rows.some((row) => row.id === "nav:home");
  if (ADD_HOME.has(kind) && !hasHome && rows.length < 10) rows.push(homeRow(lang));
  return rows;
}

function chooseMode(rows: WhatsAppListRow[]): "list" | "text" {
  if (rows.length < 2 || rows.length > 10) return "text";
  return "list";
}

export function presentKnownMenu(fallback: string): PresentedMenu | null {
  const kind = detectKind(fallback);
  if (!kind) return null;
  const lang = menuLang(fallback);
  const rows = rowsFor(kind, fallback, lang);
  const mode = chooseMode(rows);
  if (mode === "text") return null;
  const chrome = CHROME[lang];
  const body = promptBody(fallback);
  if (!body) return null;
  return {
    kind,
    mode,
    body,
    fallback,
    button: chrome.button,
    section: chrome.section,
    rows,
  };
}

export async function deliverPresentedMenu(
  to: string,
  menu: PresentedMenu,
): Promise<SendWhatsAppTextResult> {
  return sendWhatsAppList(to, menu.body, menu.button, menu.rows, menu.section, menu.fallback);
}

export async function sendCustomerText(
  to: string,
  body: string,
): Promise<SendWhatsAppTextResult> {
  const presented = presentKnownMenu(body);
  if (!presented) return sendWhatsAppText(to, body);
  return deliverPresentedMenu(to, presented);
}
