import {
  isProductionRuntime,
  isRazorpayMockModeEnabled,
  isSmsMockSendEnabled,
  isWhatsappMockSendEnabled,
} from "@/lib/env/runtime";

const MOCK_STARTUP_ERROR =
  "Local development blocked: WhatsApp, SMS, and Razorpay mocks must all be enabled. Use npm run dev.";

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

/**
 * Non-production server start must have all three mocks. Does not enable them.
 * Production is never blocked.
 */
export function assertNonProductionMocksEnabled(): void {
  if (isProductionRuntime()) return;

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
