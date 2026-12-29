export function money(value: unknown): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function bookingRef(id: string | null | undefined): string | null {
  if (!id) return null;
  return id.replace(/-/g, "").slice(0, 8).toUpperCase();
}

export function maskMobile(value: string | null | undefined): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length < 4) return "****";
  return `****${digits.slice(-4)}`;
}
