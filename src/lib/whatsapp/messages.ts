import type { CustomerPreferredLanguage } from "@/lib/customers/types";

export const HOMIGO_WELCOME = `Welcome to Homigo! 👋

Your trusted home service partner.`;

export const LANGUAGE_SELECTION_PROMPT = `Please select your preferred language:

1. मराठी
2. हिंदी
3. English`;

/** First onboarding reply: Homigo welcome + language menu. */
export const ONBOARDING_WELCOME_WITH_LANGUAGE = `${HOMIGO_WELCOME}

${LANGUAGE_SELECTION_PROMPT}`;

/** @deprecated Use ONBOARDING_WELCOME_WITH_LANGUAGE for new conversations. */
export const LANGUAGE_PROMPT = ONBOARDING_WELCOME_WITH_LANGUAGE;

export const COMPLETED_BOOKING_NUDGE: Record<CustomerPreferredLanguage, string> = {
  en: "Your booking is complete. Send hi to book a new service.",
  mr: "तुमची बुकिंग पूर्ण झाली आहे. नवीन सेवेसाठी hi पाठवा.",
  hi: "आपकी बुकिंग पूरी हो गई है। नई सेवा के लिए hi भेजें।",
};

export const LANGUAGE_CONFIRMATION: Record<
  CustomerPreferredLanguage,
  string
> = {
  en: "Your language is set to English.",
  mr: "तुमची भाषा मराठी निवडली आहे.",
  hi: "आपकी भाषा हिंदी चुन ली गई है।",
};

export const RETURNING_GREETING: Record<CustomerPreferredLanguage, string> = {
  en: "Welcome Back to Homigo! 👋",
  mr: "Homigo मध्ये पुन्हा स्वागत आहे! 👋",
  hi: "Homigo में वापस स्वागत है! 👋",
};

export const READY_ACKNOWLEDGMENT: Record<CustomerPreferredLanguage, string> = {
  en: "Thank you. Service booking will continue shortly.",
  mr: "धन्यवाद. सेवा बुकिंग लवकरच पुढे सुरू होईल.",
  hi: "धन्यवाद. सेवा बुकिंग जल्द ही आगे बढ़ेगी।",
};

export const UNSUPPORTED_MESSAGE_TYPE =
  "Sorry, I can only read text messages right now. Please type your message.\n\nसध्या फक्त मजकूर संदेश वाचता येतात. कृपया लिहून पाठवा.\n\nअभी केवल लिखा हुआ संदेश पढ़ सकता हूँ। कृपया टाइप करके भेजें।";

export const INVALID_LANGUAGE_SELECTION = `Please select a language:
1 — मराठी
2 — हिंदी
3 — English`;

/** Map user reply to canonical language code, or null if not a language choice. */
export function parseLanguageSelection(
  text: string,
): CustomerPreferredLanguage | null {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/^(option|choice)\s+/i, "")
    .replace(/[.)\]]+$/g, "")
    .trim();

  if (
    normalized === "1" ||
    normalized === "marathi" ||
    normalized === "mr" ||
    normalized === "मराठी"
  ) {
    return "mr";
  }

  if (
    normalized === "2" ||
    normalized === "hindi" ||
    normalized === "hi language" ||
    normalized === "हिंदी"
  ) {
    return "hi";
  }

  if (
    normalized === "3" ||
    normalized === "english" ||
    normalized === "en"
  ) {
    return "en";
  }

  return null;
}

export function isValidPreferredLanguage(
  value: string | null | undefined,
): value is CustomerPreferredLanguage {
  return value === "en" || value === "mr" || value === "hi";
}
