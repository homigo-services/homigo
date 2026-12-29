import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import { isCashOnlyPilotEnabled } from "@/lib/env/runtime";
import {
  HOMIGO_CASH_PAYMENT_AMOUNT,
  HOMIGO_UPI_DISCOUNT,
  HOMIGO_UPI_PAYMENT_AMOUNT,
} from "./homigo-services";

export function completionOtpCustomerMessage(
  lang: CustomerPreferredLanguage,
  otp: string,
): string {
  const templates = {
    en: `Your service is complete. Your verification OTP is ${otp}.

Please share this OTP with the Homigo technician. The technician will enter it to confirm completion.`,
    mr: `तुमची सेवा पूर्ण झाली आहे. तुमचा सत्यापन OTP ${otp} आहे.

कृपया हा OTP Homigo तंत्रज्ञाला सांगा. तंत्रज्ञ सेवा पूर्ण झाल्याची पुष्टी करण्यासाठी OTP प्रविष्ट करेल.`,
    hi: `आपकी सेवा पूरी हो गई है। आपका सत्यापन OTP ${otp} है।

कृपया यह OTP Homigo Technician को बताएं। Technician सेवा पूरी होने की पुष्टि करने के लिए OTP दर्ज करेगा।`,
  };
  return templates[lang];
}

/** Customer must NOT enter OTP — share with worker instead. */
export function customerAwaitingWorkerOtpMessage(lang: CustomerPreferredLanguage): string {
  const templates = {
    en: "Please share the OTP you received with the Homigo technician. They will enter it to confirm service completion. You do not need to type the OTP here.",
    mr: "कृपया तुम्हाला मिळालेला OTP Homigo तंत्रज्ञाला सांगा. ते सेवा पूर्ण झाल्याची पुष्टी करण्यासाठी OTP प्रविष्ट करतील. तुम्हाला येथे OTP टाइप करण्याची गरज नाही.",
    hi: "कृपया आपको मिला OTP Homigo तकनीशियन को बताएं। वे सेवा पूर्ण होने की पुष्टि करने के लिए OTP दर्ज करेंगे। आपको यहाँ OTP टाइप करने की ज़रूरत नहीं है।",
  };
  return templates[lang];
}

export function wrongOtpMessage(
  lang: CustomerPreferredLanguage,
  attemptsRemaining: number,
): string {
  const templates = {
    en: `Incorrect OTP. ${attemptsRemaining} attempt(s) remaining. Please try again.`,
    mr: `चुकीचा OTP. ${attemptsRemaining} प्रयत्न शिल्लक.`,
    hi: `गलत OTP. ${attemptsRemaining} प्रयास शेष हैं।`,
  };
  return templates[lang];
}

export function expiredOtpMessage(lang: CustomerPreferredLanguage): string {
  const templates = {
    en: "This OTP has expired. Please ask the technician to request a new completion OTP.",
    mr: "हा OTP कालबाह्य झाला आहे. Technician कडून नवीन OTP मागवा.",
    hi: "यह OTP समाप्त हो गया है। Technician से नया OTP मांगें।",
  };
  return templates[lang];
}

export function tooManyOtpAttemptsMessage(lang: CustomerPreferredLanguage): string {
  const templates = {
    en: "Too many incorrect attempts. Please ask the technician to request a new completion OTP.",
    mr: "खूप चुकीचे प्रयत्न. Technician कडून नवीन OTP मागवा.",
    hi: "बहुत गलत प्रयास। Technician से नया OTP मांगें।",
  };
  return templates[lang];
}

export function completionVerifiedMessage(lang: CustomerPreferredLanguage): string {
  const templates = {
    en: "✅ Service completion verified.",
    mr: "✅ सेवा पूर्ण झाल्याची पुष्टी झाली.",
    hi: "✅ सेवा पूर्ण होने की पुष्टि हो गई।",
  };
  return templates[lang];
}

export function bookingConfirmedAwaitOtpMessage(lang: CustomerPreferredLanguage): string {
  const templates = {
    en: "Your booking is confirmed. You will receive an OTP on WhatsApp when the technician completes the service.",
    mr: "तुमची बुकिंग निश्चित झाली आहे. तंत्रज्ञ सेवा पूर्ण करताच तुम्हाला WhatsApp वर OTP मिळेल.",
    hi: "आपकी बुकिंग की पुष्टि हो गई है। तकनीशियन सेवा पूर्ण करते ही आपको WhatsApp पर OTP मिलेगा।",
  };
  return templates[lang];
}

export function paymentModeMenu(
  lang: CustomerPreferredLanguage,
  amount = HOMIGO_CASH_PAYMENT_AMOUNT,
): string {
  const cash = amount;
  const upi = amount;
  const discount = HOMIGO_UPI_DISCOUNT;

  if (isCashOnlyPilotEnabled()) {
    const cashOnly = {
      en: `Please select payment method:

1. Cash — ₹${cash}

Reply with 1.`,
      mr: `भुगतानाची पद्धत निवडा:

1. Cash — ₹${cash}

1 पाठवा.`,
      hi: `भुगतान का तरीका चुनें:

1. Cash — ₹${cash}

1 भेजें।`,
    };
    return cashOnly[lang];
  }

  const templates = {
    en: `Please select payment method:

1. Online — ₹${upi}
2. Cash — ₹${cash}

Reply with 1 or 2.`,
    mr: `भुगतानाची पद्धत निवडा:

1. Online — ₹${upi}
2. Cash — ₹${cash}

1 किंवा 2 पाठवा.`,
    hi: `भुगतान का तरीका चुनें:

1. Online — ₹${upi}
2. Cash — ₹${cash}

1 या 2 भेजें।`,
  };
  return templates[lang];
}

export function paymentModePromptBody(lang: CustomerPreferredLanguage): string {
  return {
    en: "Please select payment method:",
    mr: "भुगतानाची पद्धत निवडा:",
    hi: "भुगतान का तरीका चुनें:",
  }[lang];
}

export function paymentModeButtons(
  amount = HOMIGO_CASH_PAYMENT_AMOUNT,
): Array<{ id: string; title: string }> {
  if (!isCashOnlyPilotEnabled()) {
    return [
      { id: "payment:upi", title: `Online — ₹${amount}` },
      { id: "payment:cash", title: `Cash — ₹${amount}` },
    ];
  }
  return [{ id: "payment:cash", title: `Cash — ₹${amount}` }];
}

export function invalidPaymentModeReply(lang: CustomerPreferredLanguage): string {
  const templates = isCashOnlyPilotEnabled()
    ? {
        en: "Invalid choice. Reply with 1 for Cash.",
        mr: "चुकीची निवड. Cash साठी 1 पाठवा.",
        hi: "गलत चयन। Cash के लिए 1 भेजें।",
      }
    : {
        en: "Invalid choice. Reply with 1 for Online or 2 for Cash.",
        mr: "चुकीची निवड. Online साठी 1 किंवा Cash साठी 2 पाठवा.",
        hi: "गलत चयन। Online के लिए 1 या Cash के लिए 2 भेजें।",
      };
  return `${templates[lang]}\n\n${paymentModeMenu(lang)}`;
}

function paymentModeLabel(mode: "cash" | "upi", lang: CustomerPreferredLanguage): string {
  if (mode === "cash") {
    return { en: "Cash", mr: "Cash", hi: "Cash" }[lang];
  }
  return { en: "UPI", mr: "UPI", hi: "UPI" }[lang];
}

export function paymentModeSavedMessage(
  lang: CustomerPreferredLanguage,
  input: { bookingRef: string; mode: "cash" | "upi"; amount: number },
): string {
  const label = paymentModeLabel(input.mode, lang);
  const amount = Math.round(input.amount);
  const templates = {
    en: `✅ Payment method saved: ${label}

📋 Ref: ${input.bookingRef}
💰 Amount: ₹${amount}
Payment status: Pending

We will update you when payment is processed.`,
    mr: `✅ भुगतान पद्धत जतन केली: ${label}

📋 Ref: ${input.bookingRef}
💰 रक्कम: ₹${amount}
भुगतान स्थिती: प्रलंबित`,
    hi: `✅ भुगतान का तरीका सहेज लिया गया: ${label}

📋 Ref: ${input.bookingRef}
💰 राशि: ₹${amount}
भुगतान स्थिति: लंबित`,
  };
  return templates[lang];
}

export function paymentModeAlreadySelectedMessage(
  lang: CustomerPreferredLanguage,
  input: { bookingRef: string; mode: "cash" | "upi"; amount: number },
): string {
  const label = paymentModeLabel(input.mode, lang);
  const amount = Math.round(input.amount);
  const templates = {
    en: `Payment method is already set to ${label} for booking ${input.bookingRef}.

💰 Amount: ₹${amount}
Payment status: Pending`,
    mr: `बुकिंग ${input.bookingRef} साठी भुगतान पद्धत आधीच ${label} आहे.

💰 रक्कम: ₹${amount}
भुगतान स्थिती: प्रलंबित`,
    hi: `बुकिंग ${input.bookingRef} के लिए भुगतान का तरीका पहले से ${label} है।

💰 राशि: ₹${amount}
भुगतान स्थिति: लंबित`,
  };
  return templates[lang];
}

export function upiPaymentPendingMessage(
  lang: CustomerPreferredLanguage,
  bookingRef: string,
  amount: number,
): string {
  const value = Math.round(amount);
  const templates = {
    en: `UPI payment of ₹${value} for booking ${bookingRef} is pending. We will notify you when payment processing is available.`,
    mr: `बुकिंग ${bookingRef} साठी ₹${value} UPI भुगतान प्रलंबित आहे.`,
    hi: `बुकिंग ${bookingRef} के लिए ₹${value} का UPI भुगतान लंबित है।`,
  };
  return templates[lang];
}

export function upiPaymentLinkMessage(
  lang: CustomerPreferredLanguage,
  input: { bookingRef: string; amount: number; url: string },
): string {
  const value = Math.round(input.amount);
  const templates = {
    en: `✅ UPI payment selected for booking ${input.bookingRef}

💰 Amount: ₹${value}

Pay securely here:
${input.url}

We will confirm once payment is received.`,
    mr: `✅ Booking ${input.bookingRef} — UPI payment

💰 रक्कम: ₹${value}

येथे pay करा:
${input.url}

Payment मिळाल्यावर confirm करू.`,
    hi: `✅ Booking ${input.bookingRef} — UPI भुगतान

💰 राशि: ₹${value}

यहाँ भुगतान करें:
${input.url}

भुगतान प्राप्त होने पर हम इसकी पुष्टि करेंगे।`,
  };
  return templates[lang];
}

export function upiPaymentCompletedMessage(
  lang: CustomerPreferredLanguage,
  bookingRef: string,
  amount: number,
): string {
  const value = Math.round(amount);
  const templates = {
    en: `✅ UPI payment of ₹${value} received for booking ${bookingRef}. Thank you for choosing Homigo!`,
    mr: `✅ Booking ${bookingRef} साठी ₹${value} UPI payment मिळाले. Homigo निवडल्याबद्दल धन्यवाद!`,
    hi: `Booking ${bookingRef} के लिए ₹${value} का UPI भुगतान प्राप्त हो गया है। Homigo चुनने के लिए धन्यवाद!`,
  };
  return templates[lang];
}

export function cashPaymentPendingMessage(
  lang: CustomerPreferredLanguage,
  bookingRef: string,
  amount: number,
): string {
  const value = Math.round(amount);
  const templates = {
    en: `Cash payment of ₹${value} for booking ${bookingRef} is pending confirmation.`,
    mr: `बुकिंग ${bookingRef} साठी ₹${value} रोख भुगतानाची पुष्टी होण्याची वाट पाहत आहे.`,
    hi: `बुकिंग ${bookingRef} के लिए ₹${value} नकद भुगतान की पुष्टि का इंतज़ार है।`,
  };
  return templates[lang];
}

export function noOtpPendingMessage(lang: CustomerPreferredLanguage): string {
  const templates = {
    en: "No OTP is pending. Please wait for the technician to complete the service.",
    mr: "कोणताही OTP प्रलंबित नाही. तंत्रज्ञ सेवा पूर्ण होईपर्यंत थांबा.",
    hi: "कोई OTP लंबित नहीं है। तकनीशियन सेवा पूर्ण होने तक प्रतीक्षा करें।",
  };
  return templates[lang];
}

export function alreadyVerifiedOtpMessage(lang: CustomerPreferredLanguage): string {
  const templates = {
    en: "Service completion is already verified.",
    mr: "सेवा पूर्ण झाल्याची पुष्टी आधीच झाली आहे.",
    hi: "सेवा पूर्ण होने की पुष्टि पहले ही हो चुकी है।",
  };
  return templates[lang];
}

export function cashPaymentCompletedMessage(
  lang: CustomerPreferredLanguage,
  input: {
    bookingRef: string;
    serviceType: string;
    finalAmount: number;
    workerName: string;
  },
): string {
  const amount = Math.round(Number(input.finalAmount) || 0);
  const templates = {
    en: `✅ Your service has been completed and cash payment of ₹${amount} has been received.

📋 Ref: ${input.bookingRef}
🔧 ${input.serviceType}
👷 ${input.workerName}
💳 Payment: Cash — Completed

Thank you for choosing Homigo!`,
    mr: `✅ तुमची सेवा पूर्ण झाली आणि ₹${amount} रोख भुगतान प्राप्त झाले.

📋 Ref: ${input.bookingRef}
🔧 ${input.serviceType}
👷 ${input.workerName}
💳 भुगतान: रोख — पूर्ण

Homigo निवडल्याबद्दल धन्यवाद!`,
    hi: `✅ आपकी सेवा पूर्ण हो गई और ₹${amount} नकद भुगतान प्राप्त हो गया।

📋 Ref: ${input.bookingRef}
🔧 ${input.serviceType}
👷 ${input.workerName}
💳 भुगतान: नकद — पूर्ण

Homigo चुनने के लिए धन्यवाद!`,
  };
  return templates[lang];
}

/** @deprecated use upiPaymentPendingMessage */
export const cardPaymentPendingMessage = upiPaymentPendingMessage;
