/**
 * Runtime environment helpers — mock/dev integrations are NEVER enabled in production,
 * regardless of WHATSAPP_MOCK_SEND / SMS_MOCK_SEND / RAZORPAY_MOCK_MODE values.
 */

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === "production";
}

export function isNonProductionRuntime(): boolean {
  return !isProductionRuntime();
}

export function isWhatsappMockSendEnabled(): boolean {
  return isNonProductionRuntime() && process.env.WHATSAPP_MOCK_SEND === "true";
}

export function isSmsMockSendEnabled(): boolean {
  return isNonProductionRuntime() && process.env.SMS_MOCK_SEND === "true";
}

export function isRazorpayMockModeEnabled(): boolean {
  return isNonProductionRuntime() && process.env.RAZORPAY_MOCK_MODE === "true";
}

/**
 * Palghar pilot is cash-only at ₹1,000 in production and in staging/local.
 * HOMIGO_CASH_ONLY_PILOT=false is the only non-production opt-out (tests).
 * Production ignores that opt-out. UPI and Razorpay stay off for the pilot.
 */
export function isCashOnlyPilotEnabled(): boolean {
  if (isProductionRuntime()) return true;
  return process.env.HOMIGO_CASH_ONLY_PILOT !== "false";
}

/**
 * Palghar pilot is WhatsApp-only. MSG91 stays in the codebase but does not send
 * unless HOMIGO_SMS_FALLBACK=true. Production validation rejects that flag.
 */
export function isSmsFallbackEnabled(): boolean {
  return process.env.HOMIGO_SMS_FALLBACK === "true";
}

/** Marker stored on notification_records.error_message for mock sends — not live delivery. */
export const MOCK_NOTIFICATION_MARKER = "mocked";
export const MOCK_WHATSAPP_PROVIDER_MESSAGE_ID = "mock_whatsapp";
export const MOCK_SMS_PROVIDER_MESSAGE_ID = "mock_sms";

export function isMockProviderMessageId(id?: string | null): boolean {
  if (!id) return false;
  return (
    id === MOCK_WHATSAPP_PROVIDER_MESSAGE_ID ||
    id === MOCK_SMS_PROVIDER_MESSAGE_ID ||
    id.startsWith("mock_") ||
    id.startsWith("sms_mock_")
  );
}

/**
 * Local offer-expiry ticker may run only when both WhatsApp and SMS are mocked.
 * Production never runs the ticker (see instrumentation.ts).
 */
export function shouldRunLocalOfferExpiryTicker(): boolean {
  if (!isNonProductionRuntime()) return false;
  return isWhatsappMockSendEnabled() && isSmsMockSendEnabled();
}

/** Optional WhatsApp AI understanding. Never required for booking decisions. */
export function isWhatsappAiUnderstandingConfigured(): boolean {
  if (process.env.WHATSAPP_AI_UNDERSTANDING !== "true") return false;
  return Boolean(
    process.env.WHATSAPP_AI_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim(),
  );
}

/** Dev OTP values must never appear in production API responses. */
export function canExposeDevOtpInApi(): boolean {
  return isNonProductionRuntime();
}

/** Detect dangerous mock flags set alongside production NODE_ENV. */
export function getProductionMockMisconfigWarnings(): string[] {
  if (!isProductionRuntime()) return [];

  const warnings: string[] = [];
  if (process.env.WHATSAPP_MOCK_SEND === "true") {
    warnings.push("WHATSAPP_MOCK_SEND=true is set in production (ignored)");
  }
  if (process.env.SMS_MOCK_SEND === "true") {
    warnings.push("SMS_MOCK_SEND=true is set in production (ignored)");
  }
  if (process.env.RAZORPAY_MOCK_MODE === "true") {
    warnings.push("RAZORPAY_MOCK_MODE=true is set in production (ignored)");
  }
  return warnings;
}

export {
  getSessionAbsoluteTimeoutHours,
  getSessionIdleTimeoutMinutes,
} from "@/lib/auth/session-config";
