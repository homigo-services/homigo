/** Normalize Indian worker mobiles to 10 digits. */
export function normalizeIndianMobile(
  value: string | null | undefined,
): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  return digits;
}

/** Stored values that should match one normalized Indian mobile. */
export function indianMobileLookupValues(
  value: string | null | undefined,
): string[] {
  const normalized = normalizeIndianMobile(value);
  if (!normalized) return [];
  const values = new Set<string>([normalized, String(value ?? "").trim()]);
  if (normalized.length === 10) {
    values.add(`91${normalized}`);
    values.add(`+91${normalized}`);
  }
  return [...values].filter(Boolean);
}

export function isDuplicateMobileWrite(
  message: string | null | undefined,
): boolean {
  const lower = (message ?? "").toLowerCase();
  return (
    lower.includes("duplicate mobile") ||
    lower.includes("mobile number already") ||
    lower.includes("idx_workers_live_mobile_number") ||
    lower.includes("idx_workers_live_normalized_mobile") ||
    (lower.includes("duplicate") && lower.includes("mobile")) ||
    lower.includes("23505")
  );
}
