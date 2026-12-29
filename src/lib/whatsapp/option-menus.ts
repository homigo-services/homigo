/**
 * Numbered customer menus. Greeting text and the service list stay in their
 * existing modules. This file only decides which number was pressed.
 */

import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import {
  availableContactChannels,
  contactActionHref,
  loadHomigoContactConfig,
  type HomigoContactChannel,
} from "./contact-config";
import { findingPartnerStatusLabel } from "./customer-status";
import { HOMIGO_WHATSAPP_MENU_DISPLAY_NAMES } from "./service-catalog-map";
import { normalizeMenuToken } from "./slots";

export type MenuLang = CustomerPreferredLanguage;

export function languageFromGreeting(text: string): MenuLang | null {
  const trimmed = text.trim().replace(/[!?.]+$/g, "");
  if (/^(नमस्कार|namaskar)$/i.test(trimmed)) return "mr";
  if (/^(नमस्ते|namaste)$/i.test(trimmed)) return "hi";
  if (/^(hi+|hello|hey|हाय)$/i.test(trimmed)) return "en";
  return null;
}

export function greetingWelcomeWithMenu(
  lang: MenuLang,
  menuBody: string,
): string {
  return `${welcomeMessage(lang)}\n\n${menuBody}`;
}

export function welcomeMessage(lang: MenuLang): string {
  if (lang === "mr") {
    return "Homigo मध्ये पुन्हा स्वागत आहे! 👋";
  }
  if (lang === "hi") {
    return "Homigo में वापस स्वागत है! 👋";
  }
  return "Welcome Back to Homigo! 👋";
}

export function languageContinuePrompt(lang: MenuLang): string {
  if (lang === "mr") {
    return "तुमची जतन केलेली भाषा मराठी आहे.\n\n1. मराठीत पुढे जा\n2. भाषा बदला";
  }
  if (lang === "hi") {
    return "आपकी सेव की हुई भाषा हिंदी है।\n\n1. हिंदी में आगे बढ़ें\n2. भाषा बदलें";
  }
  return "Your saved language is English.\n\n1. Continue in English\n2. Change language";
}

export function languageContinueChoice(
  text: string,
): "continue" | "change" | null {
  const choice = parseMenuNumber(text, 2);
  if (choice === 1) return "continue";
  if (choice === 2) return "change";
  const trimmed = normalizeMenuToken(text);
  if (/^(continue|पुढे जा|आगे बढ़ें|मराठीत पुढे जा|हिंदी में आगे बढ़ें)$/i.test(trimmed)) {
    return "continue";
  }
  if (/^(change|change language|भाषा बदला|भाषा बदलें)$/i.test(trimmed)) {
    return "change";
  }
  return null;
}

export function isExactMainMenuKey(text: string): boolean {
  const token = normalizeMenuToken(text);
  return /^(0|menu|main menu|मुख्य मेनू)$/i.test(token);
}

export function parseMenuNumber(text: string, max: number): number | null {
  const token = normalizeMenuToken(text)
    .replace(/^(option|choice)\s+/i, "")
    .trim();
  const match = token.match(/^([1-9]\d?)(?:\s*[.)])?(?:\s|$)/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isInteger(value) || value < 1 || value > max) return null;
  return value;
}

/** Booking-summary reply. 1 and Marathi/Hindi confirm words accept the booking. */
export function summaryMenuChoice(text: string): 1 | 2 | 3 | null {
  const number = parseMenuNumber(text, 3);
  if (number === 1 || number === 2 || number === 3) return number;
  const trimmed = normalizeMenuToken(text);
  if (
    /^(confirm|yes|y|ho|haan|ha|पुष्टी|पुष्टि|मान्य|हो|होय|हाँ)(?:\s+(करा|करें|करो))?$/i.test(
      trimmed,
    )
  ) {
    return 1;
  }
  if (/^(change|badla|बदला|बदलें)$/i.test(trimmed)) return 2;
  if (/^(cancel|रद्द)$/i.test(trimmed)) return 3;
  return null;
}

export const INVALID_MENU_OPTION: Record<MenuLang, string> = {
  en: "Please reply with one of the numbers below.",
  mr: "कृपया खालील क्रमांकांपैकी एक पाठवा.",
  hi: "कृपया नीचे दिए क्रमांक में से एक भेजें।",
};

export function mainMenuBody(lang: MenuLang): string {
  const heading = {
    en: "🌟 How can we help you today?",
    mr: "🌟 आज आम्ही तुमची कशी मदत करू शकतो?",
    hi: "🌟 आज हम आपकी कैसे मदद कर सकते हैं?",
  };
  const lines = {
    en: [
      "1️⃣ 🛠️ Book a Service",
      "2️⃣ 📋 My Bookings",
      "3️⃣ 💬 Help",
      "4️⃣ 🌐 Change Language",
    ],
    mr: [
      "1️⃣ 🛠️ सेवा बुक करा",
      "2️⃣ 📋 माझी बुकिंग",
      "3️⃣ 💬 मदत",
      "4️⃣ 🌐 भाषा बदला",
    ],
    hi: ["1️⃣ 🛠️ सेवा बुक करें", "2️⃣ 📋 मेरी बुकिंग", "3️⃣ 💬 मदद", "4️⃣ 🌐 भाषा बदलें"],
  };
  return `${heading[lang]}\n\n${lines[lang].join("\n")}`;
}

export function languageMenuBody(lang: MenuLang): string {
  const title = {
    en: "Select Your Preferred Language:",
    mr: "तुमची पसंतीची भाषा निवडा:",
    hi: "अपनी पसंदीदा भाषा चुनें:",
  };
  const back = {
    en: "4. Back to Main Menu",
    mr: "4. मुख्य मेनूवर परत",
    hi: "4. मुख्य मेनू पर वापस",
  };
  return [
    title[lang],
    "",
    "1. मराठी",
    "2. हिंदी",
    "3. English",
    back[lang],
  ].join("\n");
}

export function languageFromMenuChoice(text: string): MenuLang | null {
  const choice = parseMenuNumber(text, 3);
  if (choice === 1) return "mr";
  if (choice === 2) return "hi";
  if (choice === 3) return "en";
  return null;
}

export type GreetingReplay =
  | "welcome"
  | "service"
  | "address_menu"
  | "address_field"
  | "problem"
  | "problem_text"
  | "date"
  | "slot"
  | "summary"
  | "help"
  | "contact"
  | "bookings"
  | "language"
  | "details";

/** Which menu a pure greeting should repeat. It does not depend on the service. */
export function greetingReplayTarget(input: {
  state: string;
  phase?: string;
  navScreen?: string;
}): GreetingReplay {
  const phase = input.phase ?? "";
  const screen = input.navScreen ?? "main";
  if (input.state === "completed" || input.state === "cancelled")
    return "welcome";
  if (phase === "nav_menu") {
    if (screen === "help") return "help";
    if (screen === "contact") return "contact";
    if (screen === "bookings") return "bookings";
    if (screen === "language") return "language";
    return "welcome";
  }
  if (phase === "address_fields") return "address_field";
  if (phase === "problem_category") return "problem";
  if (phase === "problem_description") return "problem_text";
  if (phase === "change_booking_details") return "details";
  if (
    phase === "address_menu" ||
    phase === "confirm_saved_address" ||
    phase === "confirm_captured_address"
  ) {
    return "address_menu";
  }
  if (input.state === "date_selection") return "date";
  if (input.state === "slot_selection") return "slot";
  if (input.state === "rate_card_confirmation") return "summary";
  if (
    input.state === "address_collection" ||
    input.state === "pincode_collection"
  ) {
    return "address_field";
  }
  if (input.state === "service_selection") return "service";
  return "welcome";
}

export function myAddressesMenuBody(lang: MenuLang, saved: string): string {
  const title = {
    en: saved ? `Saved address:\n${saved}` : "No saved address yet.",
    mr: saved ? `जतन केलेला पत्ता:\n${saved}` : "अजून पत्ता जतन केलेला नाही.",
    hi: saved ? `सेव किया पता:\n${saved}` : "अभी कोई पता सेव नहीं है।",
  };
  const lines = {
    en: [
      "1. Use this address",
      "2. Change address",
      "3. Add a new address",
      "4. Main menu",
    ],
    mr: ["1. हा पत्ता वापरा", "2. पत्ता बदला", "3. नवीन पत्ता जोडा", "4. मुख्य मेनू"],
    hi: ["1. यह पता उपयोग करें", "2. पता बदलें", "3. नया पता जोड़ें", "4. मुख्य मेनू"],
  };
  return `${title[lang]}\n\n${lines[lang].join("\n")}`;
}

export function myBookingsMenuBody(lang: MenuLang): string {
  const lines = {
    en: [
      "My Bookings",
      "",
      "1. View Active Booking",
      "2. Booking History",
      "3. Cancel Booking",
      "4. Back to Main Menu",
    ],
    mr: [
      "माझी बुकिंग",
      "",
      "1. सुरू असलेली बुकिंग",
      "2. जुनी बुकिंग",
      "3. बुकिंग रद्द करा",
      "4. मुख्य मेनू",
    ],
    hi: [
      "मेरी बुकिंग",
      "",
      "1. चालू बुकिंग",
      "2. पुरानी बुकिंग",
      "3. बुकिंग रद्द करें",
      "4. मुख्य मेनू",
    ],
  };
  return lines[lang].join("\n");
}

export function helpMenuBody(lang: MenuLang): string {
  const lines = {
    en: [
      "Help",
      "",
      "1. Booking Help",
      "2. Service Information",
      "3. Contact Homigo",
      "4. Main Menu",
    ],
    mr: [
      "मदत",
      "",
      "1. बुकिंग मदत",
      "2. सेवा माहिती",
      "3. Homigo शी संपर्क",
      "4. मुख्य मेनू",
    ],
    hi: [
      "मदद",
      "",
      "1. बुकिंग मदद",
      "2. सेवा जानकारी",
      "3. Homigo से संपर्क",
      "4. मुख्य मेनू",
    ],
  };
  return lines[lang].join("\n");
}

const CONTACT_LABELS: Record<MenuLang, Record<HomigoContactChannel | "back", string>> = {
  en: {
    email: "Email Homigo",
    call: "Call Homigo",
    whatsapp: "WhatsApp Homigo",
    back: "Back to Help",
  },
  mr: {
    email: "Homigo ला ईमेल",
    call: "Homigo ला कॉल",
    whatsapp: "Homigo WhatsApp",
    back: "मदतीकडे परत",
  },
  hi: {
    email: "Homigo को ईमेल",
    call: "Homigo को कॉल",
    whatsapp: "Homigo WhatsApp",
    back: "मदद पर वापस",
  },
};

export function contactMenuChoices(
  channels: HomigoContactChannel[] = availableContactChannels(),
): Array<HomigoContactChannel | "back"> {
  return [...channels, "back"];
}

export function contactMenuBody(
  lang: MenuLang,
  channels: HomigoContactChannel[] = availableContactChannels(),
): string {
  const title = {
    en: "Contact Homigo",
    mr: "Homigo शी संपर्क",
    hi: "Homigo से संपर्क",
  };
  const unavailable = {
    en: "No verified Homigo contact channel is available yet.",
    mr: "अजून कोणताही पडताळलेला Homigo संपर्क उपलब्ध नाही.",
    hi: "अभी कोई सत्यापित Homigo संपर्क उपलब्ध नहीं है।",
  };
  const choices = contactMenuChoices(channels);
  const lines = choices.map(
    (choice, index) => `${index + 1}. ${CONTACT_LABELS[lang][choice]}`,
  );
  const intro = channels.length === 0 ? `${title[lang]}\n\n${unavailable[lang]}` : title[lang];
  return `${intro}\n\n${lines.join("\n")}`;
}

export function contactChoiceFromMenu(
  text: string,
  channels: HomigoContactChannel[] = availableContactChannels(),
): HomigoContactChannel | "back" | null {
  const choices = contactMenuChoices(channels);
  const number = parseMenuNumber(text, choices.length);
  if (!number) return null;
  return choices[number - 1] ?? null;
}

export function contactActionReply(
  lang: MenuLang,
  channel: HomigoContactChannel,
): string {
  const href = contactActionHref(channel);
  const config = loadHomigoContactConfig();
  if (!href) {
    const missing = {
      en: "This Homigo contact option is not available yet.",
      mr: "हा Homigo संपर्क पर्याय अजून उपलब्ध नाही.",
      hi: "यह Homigo संपर्क विकल्प अभी उपलब्ध नहीं है।",
    };
    return missing[lang];
  }
  if (channel === "email") {
    const text = {
      en: `Email Homigo at ${config.email}\n${href}`,
      mr: `Homigo ला ईमेल करा: ${config.email}\n${href}`,
      hi: `Homigo को ईमेल करें: ${config.email}\n${href}`,
    };
    return text[lang];
  }
  if (channel === "call") {
    const text = {
      en: `Call Homigo at ${config.phone}\n${href}`,
      mr: `Homigo ला कॉल करा: ${config.phone}\n${href}`,
      hi: `Homigo को कॉल करें: ${config.phone}\n${href}`,
    };
    return text[lang];
  }
  const text = {
    en: `WhatsApp Homigo at ${config.whatsapp}\n${href}`,
    mr: `Homigo WhatsApp: ${config.whatsapp}\n${href}`,
    hi: `Homigo WhatsApp: ${config.whatsapp}\n${href}`,
  };
  return text[lang];
}

export function savedAddressMenuBody(lang: MenuLang): string {
  const lines = {
    en: [
      "Choose the service address.",
      "",
      "1️⃣ ✅ Use saved address",
      "2️⃣ ✏️ Change address",
      "3️⃣ ➕ Add a new address",
    ],
    mr: [
      "तुमचा सेवा पत्ता निवडा.",
      "",
      "1️⃣ ✅ सेव्ह केलेला पत्ता वापरा",
      "2️⃣ ✏️ पत्ता बदला",
      "3️⃣ ➕ नवीन पत्ता जोडा",
    ],
    hi: [
      "अपना सेवा पता चुनें।",
      "",
      "1️⃣ ✅ सेव किया पता इस्तेमाल करें",
      "2️⃣ ✏️ पता बदलें",
      "3️⃣ ➕ नया पता जोड़ें",
    ],
  };
  return lines[lang].join("\n");
}

export function addressSelectionMenu(lang: MenuLang, saved: string): string {
  const line = saved.trim();
  const title = line
    ? {
        en: `📍 Saved address:\n\n${line}`,
        mr: `📍 जतन केलेला पत्ता:\n\n${line}`,
        hi: `📍 सेव किया पता:\n\n${line}`,
      }
    : {
        en: "No saved address yet.",
        mr: "अजून पत्ता जतन केलेला नाही.",
        hi: "अभी कोई पता सेव नहीं है।",
      };
  return `${title[lang]}\n\n${savedAddressMenuBody(lang)}`;
}

export type SavedAddressChoice = "confirm" | "change" | "add";

export function savedAddressChoice(text: string): SavedAddressChoice | null {
  const trimmed = normalizeMenuToken(text);
  if (!trimmed || trimmed.length > 24 || /\d{6}/.test(trimmed)) return null;
  const number = parseMenuNumber(trimmed, 3);
  if (number === 1) return "confirm";
  if (number === 2) return "change";
  if (number === 3) return "add";
  if (/^(yes|y|ok|ho|ha|haan|हा|हाँ|हो|होय)$/i.test(trimmed)) return "confirm";
  if (/^(no|n|nahi|नाही|नहीं|ना)$/i.test(trimmed)) return "change";
  if (/^(new|navin|nava|नवा|नवीन)$/i.test(trimmed)) return "add";
  return null;
}

export type AddressFieldStep =
  | "pincode"
  | "city"
  | "area"
  | "subarea"
  | "other_area"
  | "flat"
  | "building"
  | "landmark"
  | "confirm";

export function addressFieldPrompt(
  lang: MenuLang,
  step: AddressFieldStep,
): string {
  const copy = {
    pincode: {
      en: "📮 Please send the 6-digit PIN code.",
      mr: "📮 कृपया ६ अंकी पिन कोड पाठवा.",
      hi: "📮 कृपया 6 अंकों का पिन कोड भेजें।",
    },
    city: {
      en: "🏙️ Please send your city.",
      mr: "🏙️ कृपया तुमचे शहर पाठवा.",
      hi: "🏙️ कृपया अपना शहर भेजें।",
    },
    area: {
      en: "📍 Please send your area.",
      mr: "📍 कृपया तुमचा परिसर पाठवा.",
      hi: "📍 कृपया अपना इलाका भेजें।",
    },
    subarea: {
      en: "📍 Please select a sub-area, or skip.",
      mr: "📍 कृपया उप-परिसर निवडा, किंवा वगळा.",
      hi: "📍 कृपया उप-इलाका चुनें, या छोड़ें।",
    },
    other_area: {
      en: "Please type the area, colony, or society name.",
      mr: "कृपया परिसर, कॉलनी किंवा सोसायटीचे नाव लिहा.",
      hi: "कृपया इलाका, कॉलोनी या सोसाइटी का नाम लिखें।",
    },
    flat: {
      en: "🏠 Please send the flat or house number.",
      mr: "🏠 कृपया फ्लॅट किंवा घर क्रमांक पाठवा.",
      hi: "🏠 कृपया फ्लैट या मकान नंबर भेजें।",
    },
    building: {
      en: "🏢 Please send the building or residency name.",
      mr: "🏢 कृपया इमारत किंवा रेसिडेन्सीचे नाव पाठवा.",
      hi: "🏢 कृपया इमारत या रेसिडेन्सी का नाम भेजें।",
    },
    landmark: {
      en: "Please send a nearby landmark.",
      mr: "कृपया जवळची खूण पाठवा.",
      hi: "कृपया पास का लैंडमार्क भेजें।",
    },
    confirm: {
      en: "📍 Is this address correct?\n\n1️⃣ ✅ Yes, continue\n2️⃣ ✏️ Change address",
      mr: "📍 हा पत्ता बरोबर आहे का?\n\n1️⃣ ✅ हो, पुढे जा\n2️⃣ ✏️ पत्ता बदला",
      hi: "📍 क्या यह पता सही है?\n\n1️⃣ ✅ हाँ, आगे बढ़ें\n2️⃣ ✏️ पता बदलें",
    },
  };
  return copy[step][lang];
}

export function formatCollectedAddress(
  parts: {
    flat?: string;
    building?: string;
    area?: string;
    city?: string;
    pin?: string;
    landmark?: string;
  },
  _lang: MenuLang = "en",
): string {
  const labels = ["Flat", "Building", "Area", "City", "PIN"];
  const values = [
    parts.flat,
    parts.building,
    parts.area,
    parts.city,
    parts.pin,
  ];
  const lines = labels.map(
    (label, index) => `${label}: ${values[index] ?? ""}`,
  );
  if (parts.landmark?.trim()) lines.push(`Landmark: ${parts.landmark.trim()}`);
  return lines.join("\n\n");
}

export function firstMissingAddressField(parts: {
  pin?: string;
  city?: string;
  area?: string;
  flat?: string;
  building?: string;
}): AddressFieldStep | null {
  const pin = String(parts.pin ?? "").trim();
  if (!/^[1-9]\d{5}$/.test(pin)) return "pincode";
  if (String(parts.city ?? "").trim().length < 2) return "city";
  if (String(parts.area ?? "").trim().length < 2) return "area";
  if (!/\d/.test(String(parts.flat ?? ""))) return "flat";
  if (String(parts.building ?? "").trim().length < 2) return "building";
  return null;
}

export function nextAddressStep(
  step: AddressFieldStep,
): AddressFieldStep | null {
  const order: AddressFieldStep[] = [
    "pincode",
    "city",
    "area",
    "flat",
    "building",
    "landmark",
    "confirm",
  ];
  if (step === "subarea" || step === "other_area") return "flat";
  const index = order.indexOf(step);
  if (index < 0 || index === order.length - 1) return null;
  return order[index + 1];
}

export function bookingSummaryChoices(lang: MenuLang): string {
  const lines = {
    en: ["1️⃣ ✅ Confirm Booking", "2️⃣ ✏️ Change Details", "3️⃣ ❌ Cancel Booking"],
    mr: ["1️⃣ ✅ बुकिंग मान्य करा", "2️⃣ ✏️ तपशील बदला", "3️⃣ ❌ बुकिंग रद्द करा"],
    hi: ["1️⃣ ✅ बुकिंग पक्की करें", "2️⃣ ✏️ विवरण बदलें", "3️⃣ ❌ बुकिंग रद्द करें"],
  };
  return lines[lang].join("\n");
}

export function changeDetailsMenu(lang: MenuLang): string {
  const lines = {
    en: [
      "What do you want to change?",
      "",
      "1. Service",
      "2. Address",
      "3. Date and time",
      "0. Back to summary",
    ],
    mr: [
      "काय बदलायचे आहे?",
      "",
      "1. सेवा",
      "2. पत्ता",
      "3. तारीख आणि वेळ",
      "0. सारांशाकडे परत",
    ],
    hi: [
      "क्या बदलना है?",
      "",
      "1. सेवा",
      "2. पता",
      "3. तारीख और समय",
      "0. सारांश पर वापस",
    ],
  };
  return lines[lang].join("\n");
}

export function bookingClosedNotice(
  lang: MenuLang,
  parts: {
    reference: string;
    service: string;
    address: string;
    when: string;
    dateLabel?: string;
    timeLabel?: string;
    referenceKind?: "request" | "booking";
    statusLabel?: string;
  },
): string {
  const kind = parts.referenceKind ?? "request";
  const idLabel = {
    en: kind === "booking" ? "Booking ID" : "Request ID",
    mr: kind === "booking" ? "बुकिंग क्रमांक" : "विनंती क्रमांक",
    hi: kind === "booking" ? "बुकिंग नंबर" : "अनुरोध नंबर",
  }[lang];
  const status = parts.statusLabel ?? findingPartnerStatusLabel(lang);
  const dateLabel = parts.dateLabel ?? parts.when;
  const timeLabel = parts.timeLabel ?? "";
  if (lang === "mr") {
    return [
      "🎉 तुमची बुकिंग विनंती मिळाली आहे!",
      "",
      "Homigo निवडल्याबद्दल धन्यवाद. 😊",
      "",
      "बुकिंग तपशील:",
      "",
      `🆔 ${idLabel}: ${parts.reference}`,
      `🛠️ सेवा: ${parts.service}`,
      `📍 पत्ता: ${parts.address}`,
      `📅 तारीख: ${dateLabel}`,
      `⏰ वेळ: ${timeLabel || "—"}`,
      "",
      `📌 स्थिती: ${status}`,
      "",
      "आम्ही तुमच्या बुकिंगसाठी उपलब्ध सेवा भागीदार शोधत आहोत.",
      "",
      "सेवा भागीदाराने विनंती स्वीकारल्यावर तुम्हाला अपडेट मिळेल.",
      "",
      "माझी बुकिंग वापरून तुम्ही कधीही बुकिंग तपासू शकता.",
      "",
      "Homigo निवडल्याबद्दल धन्यवाद! ❤️",
    ].join("\n");
  }
  if (lang === "hi") {
    return [
      "🎉 आपका बुकिंग अनुरोध मिल गया है!",
      "",
      "Homigo चुनने के लिए धन्यवाद। 😊",
      "",
      "बुकिंग विवरण:",
      "",
      `🆔 ${idLabel}: ${parts.reference}`,
      `🛠️ सेवा: ${parts.service}`,
      `📍 पता: ${parts.address}`,
      `📅 तारीख: ${dateLabel}`,
      `⏰ समय: ${timeLabel || "—"}`,
      "",
      `📌 स्थिति: ${status}`,
      "",
      "हम आपकी बुकिंग के लिए उपलब्ध सेवा साथी ढूँढ रहे हैं।",
      "",
      "सेवा साथी के अनुरोध स्वीकार करने पर आपको अपडेट मिलेगा।",
      "",
      "मेरी बुकिंग से आप कभी भी बुकिंग देख सकते हैं।",
      "",
      "Homigo चुनने के लिए धन्यवाद! ❤️",
    ].join("\n");
  }
  return [
    "🎉 Your booking request has been received!",
    "",
    "Thank you for choosing Homigo. 😊",
    "",
    "Booking Details:",
    "",
    `🆔 ${idLabel}: ${parts.reference}`,
    `🛠️ Service: ${parts.service}`,
    `📍 Address: ${parts.address}`,
    `📅 Date: ${dateLabel}`,
    `⏰ Time: ${timeLabel || "—"}`,
    "",
    `📌 Status: ${status}`,
    "",
    "We are looking for an available service partner for your booking.",
    "",
    "You will receive an update once a service partner accepts your request.",
    "",
    "You can check your booking anytime using My Bookings.",
    "",
    "Thank you for choosing Homigo! ❤️",
  ].join("\n");
}

export function serviceProblemMenu(
  lang: MenuLang,
  serviceName: string,
): string {
  const key = serviceName.toLowerCase();
  const options = key.includes("plumb")
    ? {
        en: ["💧 Tap or pipe leak", "🚿 Blocked drain", "🚽 Toilet repair"],
        mr: ["💧 नळ किंवा पाईप गळती", "🚿 ड्रेन बंद", "🚽 टॉयलेट दुरुस्ती"],
        hi: ["💧 नल या पाइप लीक", "🚿 नाली बंद", "🚽 टॉयलेट मरम्मत"],
      }
    : key.includes("electric")
      ? {
          en: ["💡 No power", "🔌 Switch or socket", "🌀 Fan or light"],
          mr: ["💡 वीज नाही", "🔌 स्विच किंवा सॉकेट", "🌀 पंखा किंवा दिवा"],
          hi: ["💡 बिजली नहीं", "🔌 स्विच या सॉकेट", "🌀 पंखा या लाइट"],
        }
      : key.includes("ac")
        ? {
            en: ["❄️ Not cooling", "💧 Water leaking", "🔧 Gas or service"],
            mr: ["❄️ थंड होत नाही", "💧 पाणी गळते", "🔧 गॅस किंवा सर्व्हिस"],
            hi: ["❄️ ठंडक नहीं", "💧 पानी लीक", "🔧 गैस या सर्विस"],
          }
        : key.includes("carpent")
          ? {
              en: [
                "🚪 Door or window",
                "🪑 Furniture repair",
                "🔨 New fitting",
              ],
              mr: ["🚪 दरवाजा किंवा खिडकी", "🪑 फर्निचर दुरुस्ती", "🔨 नवीन फिटिंग"],
              hi: ["🚪 दरवाजा या खिड़की", "🪑 फर्नीचर मरम्मत", "🔨 नई फिटिंग"],
            }
          : key.includes("geyser")
            ? {
                en: ["🔥 Not heating", "💧 Water leaking", "🔧 Installation"],
                mr: ["🔥 गरम होत नाही", "💧 पाणी गळते", "🔧 बसवणे"],
                hi: ["🔥 गरम नहीं हो रहा", "💧 पानी लीक", "🔧 इंस्टॉलेशन"],
              }
            : key.includes("motor")
              ? {
                  en: [
                    "⚙️ Motor not starting",
                    "💦 Low water pressure",
                    "🔩 Installation",
                  ],
                  mr: ["⚙️ मोटर सुरू होत नाही", "💦 पाण्याचा दाब कमी", "🔩 बसवणे"],
                  hi: ["⚙️ मोटर स्टार्ट नहीं", "💦 पानी का प्रेशर कम", "🔩 इंस्टॉलेशन"],
                }
              : {
                  en: ["Not working", "Leak or repair", "Installation"],
                  mr: ["चालत नाही", "गळती किंवा दुरुस्ती", "बसवणे"],
                  hi: ["काम नहीं कर रहा", "लीकेज या मरम्मत", "इंस्टॉलेशन"],
                };
  const other = {
    en: "✍️ I will type the problem",
    mr: "✍️ मी समस्या लिहीन",
    hi: "✍️ मैं समस्या लिखूँगा",
  };
  const title = {
    en: "🔍 What kind of help do you need?",
    mr: "🔍 कोणत्या प्रकारच्या कामासाठी मदत हवी आहे?",
    hi: "🔍 किस तरह के काम के लिए मदद चाहिए?",
  };
  const marks = ["1️⃣", "2️⃣", "3️⃣"];
  const lines = options[lang].map((label, index) => `${marks[index]} ${label}`);
  return [title[lang], "", ...lines, `4️⃣ ${other[lang]}`].join("\n");
}

export function serviceProblemLabel(
  lang: MenuLang,
  serviceName: string,
  choice: 1 | 2 | 3,
): string {
  const marks = ["1️⃣", "2️⃣", "3️⃣"];
  const mark = marks[choice - 1];
  const body = serviceProblemMenu(lang, serviceName);
  const line = body.split("\n").find((row) => row.startsWith(`${mark} `));
  return line
    ? line.slice(mark.length + 1)
    : problemCategoryLabel(lang, choice);
}

export function problemCategoryLabel(
  lang: MenuLang,
  choice: 1 | 2 | 3,
): string {
  const table = {
    en: ["Not working", "Leak or repair", "Installation"],
    mr: ["चालत नाही", "गळती किंवा दुरुस्ती", "बसवणे"],
    hi: ["काम नहीं कर रहा", "लीकेज या मरम्मत", "इंस्टॉलेशन"],
  };
  return table[lang][choice - 1];
}

export function helpReply(lang: MenuLang, choice: 1 | 2 | 3): string {
  if (choice === 1) {
    const text = {
      en: "Booking steps: choose a service number, confirm the address, describe the problem, then choose a date and time.",
      mr: "बुकिंग: सेवा क्रमांक निवडा, पत्ता मान्य करा, समस्या सांगा, नंतर तारीख आणि वेळ निवडा.",
      hi: "बुकिंग: सेवा क्रमांक चुनें, पता पुष्टि करें, समस्या बताएं, फिर तारीख और समय चुनें।",
    };
    return text[lang];
  }
  if (choice === 2) {
    const names = HOMIGO_WHATSAPP_MENU_DISPLAY_NAMES.join(", ");
    const text = {
      en: `Services: ${names}. Service PIN: 401404.`,
      mr: `सेवा: ${names}. सेवा पिन: 401404.`,
      hi: `सेवाएँ: ${names}. सेवा पिन: 401404.`,
    };
    return text[lang];
  }
  return contactMenuBody(lang);
}

export function strictServiceSelection<
  T extends { index: number; name: string },
>(text: string, menu: T[]): T | null {
  const trimmed = text.trim();
  const number = parseMenuNumber(trimmed, menu.length);
  if (number) return menu.find((entry) => entry.index === number) ?? null;
  const exact = menu.find(
    (entry) => entry.name.toLowerCase() === trimmed.toLowerCase(),
  );
  return exact ?? null;
}

export function serviceStays(
  before: { service_id?: string },
  after: { service_id?: string },
): boolean {
  if (!before.service_id) return true;
  return after.service_id === before.service_id;
}
