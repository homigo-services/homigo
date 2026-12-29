import {
  isProductionRuntime,
  isRazorpayMockModeEnabled,
  isSmsMockSendEnabled,
  isWhatsappMockSendEnabled,
} from "@/lib/env/runtime";

const MOCK_STARTUP_ERROR =
  "Local development blocked: WhatsApp, SMS, and Razorpay mocks must all be enabled. Use npm run dev.";

const LIVE_WHATSAPP_TEST_ERROR =
  "Local live WhatsApp test blocked. Use npm run dev:live-test so only WhatsApp calls Meta, with SMS and Razorpay still mocked.";

const REMOTE_SUPABASE_ERROR =
  "Local development blocked: remote Supabase is not allowed. Use localhost, 127.0.0.1, or ::1, or set ALLOW_REMOTE_SUPABASE=true for an approved non-production project.";

const INVALID_SUPABASE_URL_ERROR =
  "Local development blocked: NEXT_PUBLIC_SUPABASE_URL is missing or not a valid http(s) URL.";

function isRemoteSupabaseOverrideEnabled(): boolean {
  return process.env.ALLOW_REMOTE_SUPABASE === "true";
}

function isAllowedLocalHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function hostnameFromSupabaseUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.trim();
    return host || null;
  } catch {
    return null;
  }
}

function isLiveWhatsappTestRequested(): boolean {
  return process.env.HOMIGO_LIVE_WHATSAPP_TEST === "true";
}

/** Live WhatsApp testing must not open SMS, MSG91, Twilio, or Razorpay. */
function isLiveWhatsappTestSafe(): boolean {
  const provider = (process.env.SMS_PROVIDER ?? "none").trim().toLowerCase();
  const smsProviderDisabled =
    provider === "" || provider === "none" || provider === "mock";
  return (
    !isWhatsappMockSendEnabled() &&
    isSmsMockSendEnabled() &&
    isRazorpayMockModeEnabled() &&
    process.env.HOMIGO_SMS_FALLBACK !== "true" &&
    smsProviderDisabled
  );
}

/**
 * Non-production server start must have all three mocks, unless the explicit
 * live WhatsApp test flag is set and SMS plus Razorpay stay mocked.
 * Does not enable mocks. Production is never blocked.
 */
export function assertNonProductionMocksEnabled(): void {
  if (isProductionRuntime()) return;

  if (isLiveWhatsappTestRequested()) {
    if (isLiveWhatsappTestSafe()) return;
    throw new Error(LIVE_WHATSAPP_TEST_ERROR);
  }

  if (
    isWhatsappMockSendEnabled() &&
    isSmsMockSendEnabled() &&
    isRazorpayMockModeEnabled()
  ) {
    return;
  }

  throw new Error(MOCK_STARTUP_ERROR);
}

/**
 * Non-production must not use hosted/remote Supabase unless explicitly overridden.
 * Reads hostname only; never logs the URL. Production is never blocked.
 */
export function assertNonProductionSupabaseUrlSafe(
  url: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): void {
  if (isProductionRuntime()) return;
  if (isRemoteSupabaseOverrideEnabled()) return;

  const raw = url?.trim() ?? "";
  if (!raw) {
    throw new Error(INVALID_SUPABASE_URL_ERROR);
  }

  const hostname = hostnameFromSupabaseUrl(raw);
  if (!hostname) {
    throw new Error(INVALID_SUPABASE_URL_ERROR);
  }

  if (isAllowedLocalHostname(hostname)) return;

  throw new Error(REMOTE_SUPABASE_ERROR);
}

/** Boot-time checks for next dev / local Node. Production no-ops. */
export function assertLocalDevSafety(): void {
  assertNonProductionMocksEnabled();
  assertNonProductionSupabaseUrlSafe();
}
