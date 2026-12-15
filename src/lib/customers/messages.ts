import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import { isCashOnlyPilotEnabled } from "@/lib/env/runtime";

export function customerBookingConfirmedSms(
  lang: CustomerPreferredLanguage,
  input: { bookingRef: string; serviceType: string; serviceDate: string; timeSlot: string; amountLabel: string },
): string {
  const templates = {
    en: `Homigo: booking ${input.bookingRef} confirmed. ${input.serviceType}, ${input.serviceDate} ${input.timeSlot}. ${input.amountLabel}. Worker will contact you.`,
    mr: `Homigo: booking ${input.bookingRef} confirm. ${input.serviceType}, ${input.serviceDate} ${input.timeSlot}. ${input.amountLabel}. Worker संपर्क करेल.`,
    hi: `Homigo: booking ${input.bookingRef} confirm. ${input.serviceType}, ${input.serviceDate} ${input.timeSlot}. ${input.amountLabel}. Worker संपर्क करेगा.`,
  };
  return templates[lang];
}

export function customerPaymentFailedMessage(
  lang: CustomerPreferredLanguage,
  input: { bookingRef: string; amount: number },
): string {
  const amount = Math.round(input.amount);
  const templates = isCashOnlyPilotEnabled()
    ? {
        en: `Payment of ₹${amount} for booking ${input.bookingRef} failed. Pay cash to the Homigo technician, or contact Homigo support.`,
        mr: `Booking ${input.bookingRef} साठी ₹${amount} payment fail झाले. तंत्रज्ञाला Cash द्या किंवा Homigo support शी संपर्क साधा.`,
        hi: `बुकिंग ${input.bookingRef} के लिए ₹${amount} भुगतान असफल रहा. तकनीशियन को Cash दें या Homigo support से संपर्क करें.`,
      }
    : {
        en: `Payment of ₹${amount} for booking ${input.bookingRef} failed. Reply 2 to retry UPI, or contact Homigo support.`,
        mr: `Booking ${input.bookingRef} साठी ₹${amount} payment fail झाले. UPI retry साठी 2 पाठवा.`,
        hi: `बुकिंग ${input.bookingRef} के लिए ₹${amount} भुगतान असफल रहा. UPI retry के लिए 2 भेजें.`,
      };
  return templates[lang];
}

export function customerPaymentCancelledMessage(
  lang: CustomerPreferredLanguage,
  input: { bookingRef: string; amount: number },
): string {
  const amount = Math.round(input.amount);
  const templates = isCashOnlyPilotEnabled()
    ? {
        en: `Payment of ₹${amount} for booking ${input.bookingRef} was cancelled. Pay cash to the Homigo technician, or contact Homigo support.`,
        mr: `Booking ${input.bookingRef} साठी ₹${amount} payment cancel झाले. तंत्रज्ञाला Cash द्या किंवा Homigo support शी संपर्क साधा.`,
        hi: `बुकिंग ${input.bookingRef} के लिए ₹${amount} भुगतान रद्द हो गया. तकनीशियन को Cash दें या Homigo support से संपर्क करें.`,
      }
    : {
        en: `Payment of ₹${amount} for booking ${input.bookingRef} was cancelled. Reply 2 to start a new UPI payment.`,
        mr: `Booking ${input.bookingRef} साठी ₹${amount} payment cancel झाले. नवीन UPI साठी 2 पाठवा.`,
        hi: `बुकिंग ${input.bookingRef} के लिए ₹${amount} भुगतान रद्द हो गया. नए UPI के लिए 2 भेजें.`,
      };
  return templates[lang];
}

export function customerPaymentExpiredMessage(
  lang: CustomerPreferredLanguage,
  input: { bookingRef: string; amount: number },
): string {
  const amount = Math.round(input.amount);
  const templates = isCashOnlyPilotEnabled()
    ? {
        en: `The payment window for booking ${input.bookingRef} (₹${amount}) has expired. Pay cash to the Homigo technician, or contact Homigo support.`,
        mr: `Booking ${input.bookingRef} साठी payment window (₹${amount}) expire झाली. तंत्रज्ञाला Cash द्या किंवा Homigo support शी संपर्क साधा.`,
        hi: `बुकिंग ${input.bookingRef} की payment window (₹${amount}) समाप्त हो गई. तकनीशियन को Cash दें या Homigo support से संपर्क करें.`,
      }
    : {
        en: `The UPI payment link for booking ${input.bookingRef} (₹${amount}) has expired. Reply 2 to get a new link.`,
        mr: `Booking ${input.bookingRef} साठी UPI link (₹${amount}) expire झाली. नवीन link साठी 2 पाठवा.`,
        hi: `बुकिंग ${input.bookingRef} का UPI लिंक (₹${amount}) समाप्त हो गया. नए लिंक के लिए 2 भेजें.`,
      };
  return templates[lang];
}

export function customerBookingCancelledMessage(
  lang: CustomerPreferredLanguage,
  input: { bookingRef: string },
): string {
  const templates = {
    en: `Booking ${input.bookingRef} has been cancelled. No payment is due.`,
    mr: `Booking ${input.bookingRef} cancel झाली आहे. Payment लागणार नाही.`,
    hi: `बुकिंग ${input.bookingRef} रद्द हो गई है. भुगतान देय नहीं है.`,
  };
  return templates[lang];
}
