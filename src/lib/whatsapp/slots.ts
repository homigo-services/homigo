/** India Standard Time — customer-local scheduling for Homigo. */
export const CUSTOMER_TIMEZONE = "Asia/Kolkata";

export interface TimeSlotOption {
  index: number;
  value: string;
  startHour: number;
  endHour: number;
}

export const TIME_SLOTS: TimeSlotOption[] = [
  { index: 1, value: "08:00-10:00", startHour: 8, endHour: 10 },
  { index: 2, value: "10:00-12:00", startHour: 10, endHour: 12 },
  { index: 3, value: "12:00-14:00", startHour: 12, endHour: 14 },
  { index: 4, value: "14:00-16:00", startHour: 14, endHour: 16 },
  { index: 5, value: "16:00-18:00", startHour: 16, endHour: 18 },
  { index: 6, value: "18:00-19:00", startHour: 18, endHour: 19 },
];

/** Palghar pilot working window, taken from the published slot list. */
export const SERVICE_OPEN_HOUR = 8;
export const SERVICE_CLOSE_HOUR = 19;
/** Used when the selected service has no stored duration. */
export const DEFAULT_SERVICE_DURATION_MINUTES = 30;

function partsInTimezone(date: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return { year, month, day };
}

/** YYYY-MM-DD in customer timezone. */
export function formatDateIso(date: Date, timeZone = CUSTOMER_TIMEZONE): string {
  const { year, month, day } = partsInTimezone(date, timeZone);
  return `${year}-${month}-${day}`;
}

export function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  return formatDateIso(utc);
}

export function todayIso(now = new Date()): string {
  return formatDateIso(now);
}

export function tomorrowIso(now = new Date()): string {
  return addDaysIso(todayIso(now), 1);
}

/** True only for real calendar days (rejects 32/09, 31/02, etc.). */
export function isValidCalendarIsoDate(isoDate: string): boolean {
  const match = String(isoDate ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

/** DD-MM-YYYY for customer-facing date labels. */
export function formatIsoAsDdMmYyyy(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  if (!y || !m || !d) return isoDate;
  return `${d}-${m}-${y}`;
}

import { HOMIGO_BOOKING_DATE_WINDOW_DAYS } from "./homigo-services";

/** Latest bookable date (today + window days). */
export function maxBookingDateIso(now = new Date()): string {
  return addDaysIso(todayIso(now), HOMIGO_BOOKING_DATE_WINDOW_DAYS);
}

export function isWithinBookingWindow(isoDate: string, now = new Date()): boolean {
  if (!isValidCalendarIsoDate(isoDate)) return false;
  if (isPastDate(isoDate, now)) return false;
  return isoDate <= maxBookingDateIso(now);
}

export interface BookingDateOption {
  index: number;
  iso: string;
  label: string;
}

/** Primary date menu. Today is omitted when no valid slot remains. */
export function bookingDateOptions(
  now = new Date(),
  lang: "en" | "mr" | "hi" = "en",
  durationMinutes = DEFAULT_SERVICE_DURATION_MINUTES,
): BookingDateOption[] {
  const labels = {
    en: {
      today: "Today",
      tomorrow: "Tomorrow",
      custom: "Another date (DD-MM-YYYY)",
    },
    mr: {
      today: "आज",
      tomorrow: "उद्या",
      custom: "दुसरी तारीख (DD-MM-YYYY)",
    },
    hi: {
      today: "आज",
      tomorrow: "कल",
      custom: "अन्य तारीख (DD-MM-YYYY)",
    },
  };
  const l = labels[lang];
  const options: BookingDateOption[] = [];
  let index = 1;
  const today = todayIso(now);
  if (hasAvailableSlotsForDate(today, now, durationMinutes)) {
    options.push({
      index,
      iso: today,
      label: `${l.today} (${formatIsoAsDdMmYyyy(today)})`,
    });
    index += 1;
  }
  const tomorrow = tomorrowIso(now);
  options.push({
    index,
    iso: tomorrow,
    label: `${l.tomorrow} (${formatIsoAsDdMmYyyy(tomorrow)})`,
  });
  index += 1;
  options.push({ index, iso: "", label: l.custom });
  return options;
}

const CIRCLED_DIGITS: Record<string, string> = {
  "⓪": "0",
  "①": "1",
  "②": "2",
  "③": "3",
  "④": "4",
  "⑤": "5",
  "⑥": "6",
  "⑦": "7",
  "⑧": "8",
  "⑨": "9",
};

/** Turn keycap and circled digits into ASCII digits. The rest of the text stays. */
export function normalizeMenuToken(text: string): string {
  return text
    .trim()
    .normalize("NFKC")
    .replace(/([0-9])\uFE0F?\u20E3/g, "$1")
    .replace(/[⓪①②③④⑤⑥⑦⑧⑨]/g, (ch) => CIRCLED_DIGITS[ch] ?? ch)
    .trim();
}

/** True when customer chose the custom-date row on the current date menu. */
function stripMenuToken(text: string): string {
  return normalizeMenuToken(text)
    .replace(/^(option|choice)\s+/i, "")
    .replace(/[.)\]]+$/g, "")
    .trim();
}

export function isCustomDateMenuChoice(text: string, now = new Date()): boolean {
  const custom = bookingDateOptions(now).find((option) => !option.iso);
  return stripMenuToken(text) === String(custom?.index ?? "");
}

/** Parse date menu selection or DD-MM-YYYY within the booking window. */
export function parseBookingDateSelection(text: string, now = new Date()): string | null {
  const trimmed = stripMenuToken(text);
  const menuChoice = bookingDateOptions(now).find(
    (option) => String(option.index) === trimmed,
  );
  if (menuChoice) {
    if (!menuChoice.iso) return null;
    return isWithinBookingWindow(menuChoice.iso, now) ? menuChoice.iso : null;
  }

  let iso: string | null = null;
  const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) {
    iso = `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
  } else {
    const dmy = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmy) {
      iso = `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    }
  }

  if (!iso || !isValidCalendarIsoDate(iso) || !isWithinBookingWindow(iso, now)) return null;
  return iso;
}

export function isPastDate(isoDate: string, now = new Date()): boolean {
  return isoDate < todayIso(now);
}

/** Parse YYYY-MM-DD or DD-MM-YYYY or DD/MM/YYYY. */
export function parseCustomerDateInput(
  text: string,
  now = new Date(),
): string | null {
  const trimmed = text.trim();

  let match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const iso = `${match[1]}-${match[2]}-${match[3]}`;
    return isValidCalendarIsoDate(iso) ? iso : null;
  }

  match = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (match) {
    const day = match[1].padStart(2, "0");
    const month = match[2].padStart(2, "0");
    const year = match[3];
    const iso = `${year}-${month}-${day}`;
    return isValidCalendarIsoDate(iso) ? iso : null;
  }

  if (/^\d{1,2}$/.test(trimmed)) {
    return parseBookingDateSelection(trimmed, now);
  }

  return null;
}

export function parseSlotSelection(text: string): TimeSlotOption | null {
  const cleaned = stripMenuToken(text);
  if (/^[1-6]$/.test(cleaned)) {
    const n = Number.parseInt(cleaned, 10);
    return TIME_SLOTS.find((s) => s.index === n) ?? null;
  }
  const normalized = cleaned.replace(/–/g, "-").replace(/\s+/g, " ").trim();
  const byValue = findSlotByValue(normalized);
  if (byValue) return byValue;
  const lowered = normalized.toLowerCase();
  for (const slot of TIME_SLOTS) {
    for (const lang of ["en", "mr", "hi"] as const) {
      if (formatSlotDisplayLabel(slot, lang).toLowerCase() === lowered) return slot;
    }
  }
  const range = lowered.match(/(\d{1,2})\s*(?:ते|to|से|-)\s*(\d{1,2})/);
  if (!range) return null;
  const start = Number.parseInt(range[1] ?? "", 10);
  const end = Number.parseInt(range[2] ?? "", 10);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const startHour = start < 8 ? start + 12 : start;
  const endHour = end <= 7 ? end + 12 : end;
  return (
    TIME_SLOTS.find((slot) => slot.startHour === startHour && slot.endHour === endHour) ??
    null
  );
}

/** Strict Indian pincode: exactly 6 digits, first digit 1-9. */
export function isValidIndianPincode(value: string): boolean {
  return /^[1-9]\d{5}$/.test(value.trim());
}

/** Current local time as decimal hours (e.g. 15.5 = 3:30 PM) in customer timezone. */
export function getCurrentDecimalHour(
  now = new Date(),
  timeZone = CUSTOMER_TIMEZONE,
): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const hour = Number.parseInt(parts.find((p) => p.type === "hour")?.value ?? "0", 10);
  const minute = Number.parseInt(parts.find((p) => p.type === "minute")?.value ?? "0", 10);
  return hour + minute / 60;
}

export function findSlotByValue(value: string): TimeSlotOption | null {
  const normalized = value.trim().replace(/–/g, "-");
  return TIME_SLOTS.find((s) => s.value === normalized) ?? null;
}

function durationHours(durationMinutes: number): number {
  const minutes =
    Number.isFinite(durationMinutes) && durationMinutes > 0
      ? durationMinutes
      : DEFAULT_SERVICE_DURATION_MINUTES;
  return minutes / 60;
}

/**
 * A slot is bookable when it has not started, the service fits inside the slot,
 * and the full duration still fits before closing time.
 */
export function isSlotAvailableForDate(
  slot: TimeSlotOption,
  isoDate: string,
  now = new Date(),
  durationMinutes = DEFAULT_SERVICE_DURATION_MINUTES,
): boolean {
  const today = todayIso(now);
  if (isoDate < today) return false;
  const needed = durationHours(durationMinutes);
  if (slot.endHour - slot.startHour + 1e-9 < needed) return false;
  if (slot.endHour > SERVICE_CLOSE_HOUR || slot.startHour < SERVICE_OPEN_HOUR) return false;
  if (isoDate > today) return SERVICE_CLOSE_HOUR - slot.startHour + 1e-9 >= needed;
  const current = getCurrentDecimalHour(now);
  if (current >= slot.startHour) return false;
  if (current >= SERVICE_CLOSE_HOUR) return false;
  return SERVICE_CLOSE_HOUR - Math.max(current, slot.startHour) + 1e-9 >= needed;
}

export function getAvailableSlotsForDate(
  isoDate: string,
  now = new Date(),
  durationMinutes = DEFAULT_SERVICE_DURATION_MINUTES,
): TimeSlotOption[] {
  return TIME_SLOTS.filter((s) =>
    isSlotAvailableForDate(s, isoDate, now, durationMinutes),
  );
}

export function hasAvailableSlotsForDate(
  isoDate: string,
  now = new Date(),
  durationMinutes = DEFAULT_SERVICE_DURATION_MINUTES,
): boolean {
  return getAvailableSlotsForDate(isoDate, now, durationMinutes).length > 0;
}

export type BookingDateTimeValidationReason =
  | "past_date"
  | "invalid_date"
  | "invalid_slot"
  | "expired_slot";

export type BookingScheduleFieldStatus = "VALID" | "EXPIRED" | "NOT_SELECTED";
export type BookingScheduleNextAction = "CONTINUE" | "ASK_DATE" | "ASK_SLOT";

export interface BookingDateSlotValidation {
  dateStatus: BookingScheduleFieldStatus;
  slotStatus: BookingScheduleFieldStatus;
  nextAction: BookingScheduleNextAction;
  /** True when today is selected but no remaining bookable slots. */
  todayHasNoRemainingSlots: boolean;
}

/**
 * Canonical schedule check against current customer-local time.
 * Independent of the 24h conversation inactivity window.
 *
 * Existing slot rule: a slot is available only before it starts
 * (`currentHour < slot.startHour`). A currently running slot is not bookable.
 */
export function validateBookingDateAndSlot(input: {
  selectedDate?: string | null;
  selectedSlot?: string | null;
  now?: Date;
  durationMinutes?: number;
}): BookingDateSlotValidation {
  const now = input.now ?? new Date();
  const durationMinutes = input.durationMinutes ?? DEFAULT_SERVICE_DURATION_MINUTES;
  const selectedDate = input.selectedDate?.trim() ?? "";
  const selectedSlot = input.selectedSlot?.trim() ?? "";
  const today = todayIso(now);
  const todayHasNoRemainingSlots =
    selectedDate === today && !hasAvailableSlotsForDate(selectedDate, now, durationMinutes);

  if (!selectedDate) {
    return {
      dateStatus: "NOT_SELECTED",
      slotStatus: selectedSlot ? "VALID" : "NOT_SELECTED",
      nextAction: "ASK_DATE",
      todayHasNoRemainingSlots: false,
    };
  }

  const dateUnusable =
    isPastDate(selectedDate, now) ||
    !isWithinBookingWindow(selectedDate, now) ||
    todayHasNoRemainingSlots;

  if (dateUnusable) {
    return {
      dateStatus: "EXPIRED",
      slotStatus: selectedSlot ? "EXPIRED" : "NOT_SELECTED",
      nextAction: "ASK_DATE",
      todayHasNoRemainingSlots,
    };
  }

  if (!selectedSlot) {
    return {
      dateStatus: "VALID",
      slotStatus: "NOT_SELECTED",
      nextAction: "ASK_SLOT",
      todayHasNoRemainingSlots: false,
    };
  }

  const slot = findSlotByValue(selectedSlot);
  if (!slot || !isSlotAvailableForDate(slot, selectedDate, now, durationMinutes)) {
    if (!hasAvailableSlotsForDate(selectedDate, now, durationMinutes)) {
      return {
        dateStatus: "EXPIRED",
        slotStatus: "EXPIRED",
        nextAction: "ASK_DATE",
        todayHasNoRemainingSlots: selectedDate === today,
      };
    }
    return {
      dateStatus: "VALID",
      slotStatus: "EXPIRED",
      nextAction: "ASK_SLOT",
      todayHasNoRemainingSlots: false,
    };
  }

  return {
    dateStatus: "VALID",
    slotStatus: "VALID",
    nextAction: "CONTINUE",
    todayHasNoRemainingSlots: false,
  };
}

export function bookingScheduleNeedsRecovery(
  validation: BookingDateSlotValidation,
): boolean {
  return validation.dateStatus === "EXPIRED" || validation.slotStatus === "EXPIRED";
}

export function validateBookingDateTime(
  isoDate: string,
  slotValue: string,
  now = new Date(),
  durationMinutes = DEFAULT_SERVICE_DURATION_MINUTES,
): { valid: true } | { valid: false; reason: BookingDateTimeValidationReason } {
  const result = validateBookingDateAndSlot({
    selectedDate: isoDate,
    selectedSlot: slotValue,
    now,
    durationMinutes,
  });
  if (result.nextAction === "CONTINUE") return { valid: true };
  if (result.dateStatus !== "VALID") {
    return {
      valid: false,
      reason: isPastDate(isoDate, now) ? "past_date" : "invalid_date",
    };
  }
  const slot = findSlotByValue(slotValue);
  return { valid: false, reason: slot ? "expired_slot" : "invalid_slot" };
}

/** Customer-facing time category label (no 24-hour clock). */
export function formatSlotDisplayLabel(
  slot: TimeSlotOption,
  lang: "en" | "mr" | "hi",
): string {
  const labels: Record<number, Record<typeof lang, string>> = {
    1: {
      mr: "सकाळ — 8 ते 10",
      hi: "सुबह — 8 से 10",
      en: "Morning — 8 AM – 10 AM",
    },
    2: {
      mr: "सकाळ — 10 ते 12",
      hi: "सुबह — 10 से 12",
      en: "Morning — 10 AM – 12 PM",
    },
    3: {
      mr: "दुपार — 12 ते 2",
      hi: "दोपहर — 12 से 2",
      en: "Afternoon — 12 PM – 2 PM",
    },
    4: {
      mr: "दुपार — 2 ते 4",
      hi: "दोपहर — 2 से 4",
      en: "Afternoon — 2 PM – 4 PM",
    },
    5: {
      mr: "संध्याकाळ — 4 ते 6",
      hi: "शाम — 4 से 6",
      en: "Evening — 4 PM – 6 PM",
    },
    6: {
      mr: "शेवटची उपलब्ध वेळ — 6 ते 7",
      hi: "अंतिम उपलब्ध समय — 6 से 7",
      en: "Last available slot — 6 PM – 7 PM",
    },
  };
  return labels[slot.index]?.[lang] ?? slot.value;
}

/** Map stored/internal slot value to customer-friendly label (never 24-hour range). */
export function formatCustomerTimeSlotLabel(
  internalSlot: string | null | undefined,
  lang: "en" | "mr" | "hi",
): string {
  if (!internalSlot?.trim()) return "—";
  const normalized = internalSlot.trim().replace(/–/g, "-");

  const direct = TIME_SLOTS.find((s) => s.value === normalized);
  if (direct) return formatSlotDisplayLabel(direct, lang);

  const legacyToIndex: Record<string, number> = {
    "08:00-10:00": 1,
    "10:00-12:00": 2,
    "12:00-14:00": 3,
    "14:00-16:00": 4,
    "16:00-18:00": 5,
    "18:00-19:00": 6,
    "18:00-20:00": 5,
    "20:00-22:00": 6,
    "08:00-12:00": 1,
    "12:00-16:00": 3,
    "16:00-20:00": 5,
  };
  const legacyIndex = legacyToIndex[normalized];
  if (legacyIndex) {
    const slot = TIME_SLOTS.find((s) => s.index === legacyIndex);
    if (slot) return formatSlotDisplayLabel(slot, lang);
  }

  const rangeMatch = normalized.match(/^(\d{1,2}):\d{2}(?::\d{2})?-(\d{1,2}):\d{2}/);
  if (rangeMatch) {
    const startHour = Number.parseInt(rangeMatch[1]!, 10);
    const inferred =
      TIME_SLOTS.find((s) => startHour >= s.startHour && startHour < s.endHour) ??
      TIME_SLOTS.find((s) => s.index === 6);
    if (inferred) return formatSlotDisplayLabel(inferred, lang);
  }

  const timeOnly = normalized.match(/^(\d{1,2}):\d{2}/);
  if (timeOnly) {
    const hour = Number.parseInt(timeOnly[1]!, 10);
    const inferred =
      TIME_SLOTS.find((s) => hour >= s.startHour && hour < s.endHour) ??
      TIME_SLOTS.find((s) => s.index === 6);
    if (inferred) return formatSlotDisplayLabel(inferred, lang);
  }

  return normalized;
}

export function formatDisplayDate(
  isoDate: string,
  lang: "en" | "mr" | "hi",
): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const locale = lang === "mr" ? "mr-IN" : lang === "hi" ? "hi-IN" : "en-IN";
  return date.toLocaleDateString(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: CUSTOMER_TIMEZONE,
  });
}
