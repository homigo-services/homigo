export type FinanceRangePreset =
  | "today"
  | "yesterday"
  | "last_7_days"
  | "last_30_days"
  | "custom"
  | "all";

export interface FinanceFilters {
  range: FinanceRangePreset;
  from: string | null;
  to: string | null;
  paymentMode: string | null;
  workerId: string | null;
  serviceId: string | null;
  bookingStatus: string | null;
  paymentStatus: string | null;
  query: string | null;
}

function kolkataDate(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function shiftKolkataDate(days: number): string {
  const now = new Date();
  const shifted = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  return kolkataDate(shifted);
}

export function parseFinanceFilters(url: URL): FinanceFilters {
  const range = (url.searchParams.get("range") ?? "all") as FinanceRangePreset;
  const customFrom = url.searchParams.get("from");
  const customTo = url.searchParams.get("to");
  let from: string | null = null;
  let to: string | null = null;
  const today = kolkataDate();

  if (range === "today") {
    from = today;
    to = today;
  } else if (range === "yesterday") {
    from = shiftKolkataDate(-1);
    to = from;
  } else if (range === "last_7_days") {
    from = shiftKolkataDate(-6);
    to = today;
  } else if (range === "last_30_days") {
    from = shiftKolkataDate(-29);
    to = today;
  } else if (range === "custom") {
    from = customFrom;
    to = customTo;
  }

  return {
    range: ["today", "yesterday", "last_7_days", "last_30_days", "custom", "all"].includes(range)
      ? range
      : "all",
    from,
    to,
    paymentMode: url.searchParams.get("payment_mode"),
    workerId: url.searchParams.get("worker_id"),
    serviceId: url.searchParams.get("service_id"),
    bookingStatus: url.searchParams.get("booking_status"),
    paymentStatus: url.searchParams.get("payment_status"),
    query: url.searchParams.get("q"),
  };
}

export function kolkataDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return kolkataDate(date);
}

export function inDateRange(iso: string | null | undefined, from: string | null, to: string | null): boolean {
  if (!from && !to) return true;
  const day = kolkataDay(iso);
  if (!day) return false;
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}
