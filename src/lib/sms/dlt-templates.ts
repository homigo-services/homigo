/**
 * DLT Service Implicit copy for Palghar SMS fallback.
 * Register each string on DLT with {#var#} placeholders, then map the same
 * names as ##var## on the MSG91 flow. Do not send these as free-text SMS.
 * Cash amount is fixed at Rs 1000. WhatsApp copy stays language-specific.
 */
export const DLT_SERVICE_IMPLICIT_TEXT = {
  completionOtp:
    "Homigo: service is complete. Your OTP is {#otp#}. Share it only with the Homigo technician.",
  bookingConfirmed:
    "Homigo: booking {#ref#} confirmed. {#service#} on {#date#} {#slot#}. Pay cash Rs 1000. The worker will contact you.",
  bookingCancelled: "Homigo: booking {#ref#} is cancelled. No payment is due.",
  paymentProblem:
    "Homigo: payment {#status#} for booking {#ref#}. Pay cash Rs 1000 to the Homigo technician or contact Homigo support.",
  paymentSuccess:
    "Homigo: cash payment of Rs 1000 received for booking {#ref#}. Thank you for choosing Homigo.",
  workerOffer:
    "Homigo: new request {#service#} at {#area#} on {#date#} {#slot#}. Ref {#ref#}. Reply 1 to accept or 2 to reject.",
} as const;

/** {#status#} must be one of these words, not a full sentence. */
export const DLT_PAYMENT_STATUS = ["failed", "cancelled", "expired", "pending"] as const;
export type DltPaymentStatus = (typeof DLT_PAYMENT_STATUS)[number];

export const SMS_TEMPLATE_ENV = {
  completionOtp: "SMS_MSG91_COMPLETION_OTP_TEMPLATE_ID",
  bookingConfirmed: "SMS_MSG91_BOOKING_TEMPLATE_ID",
  bookingCancelled: "SMS_MSG91_BOOKING_CANCELLED_TEMPLATE_ID",
  paymentProblem: "SMS_MSG91_PAYMENT_TEMPLATE_ID",
  paymentSuccess: "SMS_MSG91_PAYMENT_SUCCESS_TEMPLATE_ID",
  workerOffer: "SMS_MSG91_WORKER_OFFER_TEMPLATE_ID",
} as const;

export type SmsTemplateEnvName = (typeof SMS_TEMPLATE_ENV)[keyof typeof SMS_TEMPLATE_ENV];

export type CustomerSmsTemplate =
  | { kind: "booking_confirmed"; ref: string; service: string; date: string; slot: string }
  | { kind: "booking_cancelled"; ref: string }
  | { kind: "payment"; status: DltPaymentStatus; ref: string }
  | { kind: "payment_success"; ref: string };

export function customerSmsTemplateRequest(template: CustomerSmsTemplate): {
  envName: SmsTemplateEnvName;
  variables: Record<string, string>;
} {
  switch (template.kind) {
    case "booking_confirmed":
      return {
        envName: SMS_TEMPLATE_ENV.bookingConfirmed,
        variables: {
          ref: template.ref,
          service: template.service,
          date: template.date,
          slot: template.slot,
        },
      };
    case "booking_cancelled":
      return {
        envName: SMS_TEMPLATE_ENV.bookingCancelled,
        variables: { ref: template.ref },
      };
    case "payment":
      return {
        envName: SMS_TEMPLATE_ENV.paymentProblem,
        variables: { status: template.status, ref: template.ref },
      };
    case "payment_success":
      return {
        envName: SMS_TEMPLATE_ENV.paymentSuccess,
        variables: { ref: template.ref },
      };
  }
}
