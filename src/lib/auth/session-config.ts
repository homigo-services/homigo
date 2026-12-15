/**
 * Shared session lifetime configuration for Admin and Worker.
 * Values come from env so they can stay short in development and longer in production.
 *
 * SESSION_IDLE_TIMEOUT_MINUTES — expire after no authenticated activity (default 15)
 * SESSION_ABSOLUTE_TIMEOUT_HOURS — expire even if the user stays active (default 8)
 *
 * Optional millisecond overrides are for automated tests only:
 * SESSION_IDLE_TIMEOUT_MS, SESSION_ABSOLUTE_TIMEOUT_MS
 */

function parsePositiveNumber(raw: string | undefined): number | null {
  if (raw == null || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

export const SESSION_EXPIRED_MESSAGE =
  "Your session has expired. Please log in again.";

export function getSessionIdleTimeoutMs(): number {
  const msOverride = parsePositiveNumber(process.env.SESSION_IDLE_TIMEOUT_MS);
  if (msOverride != null) return msOverride;

  const minutes = parsePositiveNumber(process.env.SESSION_IDLE_TIMEOUT_MINUTES) ?? 15;
  return minutes * 60 * 1000;
}

export function getSessionAbsoluteTimeoutMs(): number {
  const msOverride = parsePositiveNumber(process.env.SESSION_ABSOLUTE_TIMEOUT_MS);
  if (msOverride != null) return msOverride;

  const hours = parsePositiveNumber(process.env.SESSION_ABSOLUTE_TIMEOUT_HOURS) ?? 8;
  return hours * 60 * 60 * 1000;
}

export function getSessionIdleTimeoutMinutes(): number {
  return getSessionIdleTimeoutMs() / 60_000;
}

export function getSessionAbsoluteTimeoutHours(): number {
  return getSessionAbsoluteTimeoutMs() / 3_600_000;
}

export function getSessionCookieMaxAgeSeconds(): number {
  return Math.max(1, Math.floor(getSessionAbsoluteTimeoutMs() / 1000));
}

export function getSessionIdleTimeoutSeconds(): number {
  return Math.max(1, Math.floor(getSessionIdleTimeoutMs() / 1000));
}
