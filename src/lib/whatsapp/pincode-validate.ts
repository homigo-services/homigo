/**
 * Maharashtra pincode validation.
 *
 * Layer 1 — format: exactly 6 numeric digits, no leading zero
 *   (`isValidIndianPincode`). Letters, symbols, and wrong length fail here.
 *
 * Layer 2 — state prefix: the first 3 digits (PIN3) must fall in an India Post
 *   Maharashtra sorting-district range. This is a basic range/prefix check.
 *   A match does NOT prove the 6-digit PIN is assigned or currently active.
 *
 * Layer 3 — Palghar CITY service area: complete PIN6 must appear in
 *   `data/palghar-service-pincodes.json` (Palghar Municipal Council /
 *   Head Post Office PIN from palghar.gov.in). This is not the Palghar
 *   district list and not a 401xxx prefix rule. Maharashtra PIN3 is
 *   not enough to book.
 *
 * Zone 4 also covers Goa (403) and MP/CG (45x–49x); those ranges are excluded.
 * Trivial sequences (111111, 123456, 654321) are rejected as invalid_format.
 */

import { findApprovedArea, isPendingAreaName } from "@/lib/locations/catalog";
import { workerEligibleForBookingArea } from "@/lib/locations/matching";
import palgharServiceAreaFile from "../../../data/palghar-service-pincodes.json" with {
  type: "json",
};
import { isValidIndianPincode } from "./slots";

export type MaharashtraPincodeReason =
  | "ok"
  | "missing"
  | "invalid_format"
  | "not_maharashtra"
  | "area_mismatch";

export interface MaharashtraPincodeResult {
  valid: boolean;
  normalizedPincode: string | null;
  state: "Maharashtra" | null;
  areaMatched: boolean;
  reason: MaharashtraPincodeReason;
  pin3: string | null;
}

/**
 * Inclusive India Post PIN3 sorting-district ranges in Maharashtra.
 * Used as the state-prefix layer only — not a PIN6 allowlist.
 */
export const MAHARASHTRA_PIN3_RANGES = [
  [400, 402],
  [410, 416],
  [421, 425],
  [431, 436],
  [440, 445],
] as const;

function pin3CodesFromRanges(
  ranges: readonly (readonly [number, number])[],
): string[] {
  const codes: string[] = [];
  for (const [from, to] of ranges) {
    for (let n = from; n <= to; n += 1) {
      codes.push(String(n));
    }
  }
  return codes;
}

/** Flattened PIN3 prefixes derived from `MAHARASHTRA_PIN3_RANGES`. */
export const MAHARASHTRA_PIN3_DISTRICTS = pin3CodesFromRanges(
  MAHARASHTRA_PIN3_RANGES,
) as readonly string[];

/**
 * Optional authoritative directory row. Palghar PIN6s are loaded from
 * `data/palghar-service-pincodes.json` (Department of Posts / data.gov.in).
 */
export interface PincodeDirectoryRecord {
  pincode: string;
  state: string;
  locality?: string | null;
  district?: string | null;
}

interface PalgharServiceAreaFile {
  city?: string;
  district: string;
  state: string;
  scope?: string;
  source: {
    publisher: string;
    catalog?: string;
    resource_title: string;
    resource_id?: string;
    url?: string;
    updated_at?: string;
    imported_at: string;
    record_count: number;
  };
  pincodes: string[];
}

let palgharServiceArea: PalgharServiceAreaFile | null = null;
let palgharPin6: Set<string> | null = null;

function loadPalgharServiceArea(): PalgharServiceAreaFile {
  if (palgharServiceArea) return palgharServiceArea;
  const parsed = palgharServiceAreaFile as PalgharServiceAreaFile;
  if (!Array.isArray(parsed.pincodes) || parsed.pincodes.length === 0) {
    throw new Error("Palghar city service-area PIN6 list is empty");
  }
  palgharServiceArea = parsed;
  palgharPin6 = new Set(parsed.pincodes.map((pin) => String(pin).trim()));
  return parsed;
}

function palgharPinSet(): Set<string> {
  loadPalgharServiceArea();
  return palgharPin6 ?? new Set();
}

export function getPalgharServiceAreaMeta(): PalgharServiceAreaFile["source"] & {
  district: string;
  city: string;
  pinCount: number;
} {
  const file = loadPalgharServiceArea();
  return {
    ...file.source,
    district: file.district,
    city: String(file.city ?? file.district).trim(),
    pinCount: palgharPinSet().size,
  };
}

/** Configured Homigo city name (currently Palghar city). */
export function getHomigoServiceAreaCity(): string {
  return getPalgharServiceAreaMeta().city;
}

/**
 * Controlled Palghar spelling aliases only — never invent a PIN from these names
 * and never fuzzy-match unrelated words.
 */
const PALGHAR_AREA_ALIASES = new Set([
  "palghar",
  "palgar",
  "palghr",
  "palgharh",
  "palgharr",
  "पालघर",
]);

function compactAreaKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s.'-]/g, "");
}

/** Canonical Palghar city name, or null when the token is not a Palghar alias. */
export function normalizePalgharArea(
  value: string | null | undefined,
): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (
    PALGHAR_AREA_ALIASES.has(compactAreaKey(raw)) ||
    PALGHAR_AREA_ALIASES.has(raw)
  ) {
    return getHomigoServiceAreaCity();
  }
  return null;
}

export function isHomigoServiceAreaName(
  value: string | null | undefined,
): boolean {
  return Boolean(normalizePalgharArea(value));
}

const OUTSIDE_HOMIGO_LOCALITY = new Set([
  "vasai",
  "virar",
  "nallasopara",
  "nalasopara",
  "boisar",
  "dahanu",
  "jawhar",
  "mokhada",
  "vikramgad",
  "talasari",
  "wada",
  "panvel",
  "mumbai",
  "navimumbai",
  "thane",
  "pune",
  "kharghar",
  "nerul",
  "vashi",
]);

/** A named town outside Palghar city. A Palghar locality such as Tembhode is not in this set. */
export function isOutsideHomigoLocality(
  value: string | null | undefined,
): boolean {
  return OUTSIDE_HOMIGO_LOCALITY.has(compactAreaKey(String(value ?? "")));
}

/** True only when the complete PIN6 is a configured Palghar-city service PIN. */
export function isHomigoServiceAreaPincode(
  pincode: string | null | undefined,
): boolean {
  const pin = String(pincode ?? "").trim();
  if (!/^\d{6}$/.test(pin)) return false;
  return palgharPinSet().has(pin);
}

/**
 * Worker assignment requires the same PIN. Area must match exactly, unless
 * the worker is registered to the PIN city and the customer area is an
 * approved locality of that city. PIN alone is never enough. Pending areas
 * never match.
 */
export function workerMatchesCustomerServiceArea(
  worker: { id?: string; area?: string | null; pincode?: string | null },
  customer: { area: string; pincode: string },
): boolean {
  return workerEligibleForBookingArea(worker, customer);
}

/**
 * Palghar-city PIN6 lookup. Returns null when the PIN is outside Palghar city.
 */
export function lookupPincodeDirectory(
  pincode: string,
): PincodeDirectoryRecord | null {
  const pin = String(pincode ?? "").trim();
  if (!isHomigoServiceAreaPincode(pin)) return null;
  const file = loadPalgharServiceArea();
  return {
    pincode: pin,
    state: file.state,
    locality: null,
    district: file.district,
  };
}

function isTrivialSixDigit(pincode: string): boolean {
  if (/^(\d)\1{5}$/.test(pincode)) return true;
  return pincode === "123456" || pincode === "654321";
}

/**
 * Known Homigo localities → allowed PIN3 prefixes.
 * Area-level consistency only (existing business rule). This is not a PIN6
 * allowlist and does not hard-code individual codes such as 410221.
 */
const LOCALITY_PIN3: Record<string, readonly string[]> = {
  panvel: ["410"],
  "new panvel": ["410"],
  kharghar: ["410"],
  kamothe: ["410"],
  kalamboli: ["410"],
  taloja: ["410"],
  ulwe: ["410"],
  uran: ["410"],
  pen: ["410"],
  karjat: ["410"],
  rasayani: ["410"],
  khandeshwar: ["410"],
  kothrud: ["411"],
  shivajinagar: ["411"],
  hadapsar: ["411"],
  kharadi: ["411"],
  baner: ["411"],
  wakad: ["411"],
  hinjewadi: ["411"],
  aundh: ["411"],
  pimple: ["411"],
  "viman nagar": ["411"],
  vashi: ["400"],
  nerul: ["400"],
  belapur: ["400"],
  "cbd belapur": ["400"],
  sanpada: ["400"],
  seawoods: ["400"],
  "kopar khairane": ["400"],
  ghansoli: ["400"],
  airoli: ["400"],
  turbhe: ["400"],
  thane: ["400", "421"],
  kalyan: ["421"],
  dombivli: ["421"],
  ulhasnagar: ["421"],
  ambernath: ["421"],
  badlapur: ["421"],
};

function pin3Of(pincode: string): string {
  return pincode.trim().slice(0, 3);
}

function localityKey(area: string): string {
  return area.trim().toLowerCase().replace(/\s+/g, " ");
}

export function isMaharashtraPin3(pin3: string): boolean {
  const normalized = pin3.trim();
  if (!/^\d{3}$/.test(normalized)) return false;
  const n = Number.parseInt(normalized, 10);
  return MAHARASHTRA_PIN3_RANGES.some(([from, to]) => n >= from && n <= to);
}

export function validateMaharashtraPincode(
  pincode: string | null | undefined,
): MaharashtraPincodeResult {
  const raw = String(pincode ?? "").trim();
  if (!raw) {
    return {
      valid: false,
      normalizedPincode: null,
      state: null,
      areaMatched: false,
      reason: "missing",
      pin3: null,
    };
  }
  if (!isValidIndianPincode(raw) || isTrivialSixDigit(raw)) {
    return {
      valid: false,
      normalizedPincode: null,
      state: null,
      areaMatched: false,
      reason: "invalid_format",
      pin3: null,
    };
  }
  const directory = lookupPincodeDirectory(raw);
  if (directory) {
    const pin3 = pin3Of(raw);
    if (directory.state.trim().toLowerCase() !== "maharashtra") {
      return {
        valid: false,
        normalizedPincode: raw,
        state: null,
        areaMatched: false,
        reason: "not_maharashtra",
        pin3,
      };
    }
    return {
      valid: true,
      normalizedPincode: raw,
      state: "Maharashtra",
      areaMatched: true,
      reason: "ok",
      pin3,
    };
  }
  const pin3 = pin3Of(raw);
  if (!isMaharashtraPin3(pin3)) {
    return {
      valid: false,
      normalizedPincode: raw,
      state: null,
      areaMatched: false,
      reason: "not_maharashtra",
      pin3,
    };
  }
  return {
    valid: true,
    normalizedPincode: raw,
    state: "Maharashtra",
    areaMatched: true,
    reason: "ok",
    pin3,
  };
}

export function validateAreaAndPincode(input: {
  area?: string | null;
  pincode?: string | null;
}): MaharashtraPincodeResult {
  const pin = validateMaharashtraPincode(input.pincode);
  if (!pin.valid) return { ...pin, areaMatched: false };

  const area = String(input.area ?? "").trim();
  if (!area) {
    return { ...pin, areaMatched: true };
  }

  if (
    isHomigoServiceAreaPincode(pin.normalizedPincode) &&
    !isHomigoServiceAreaName(area)
  ) {
    const pinValue = pin.normalizedPincode ?? "";
    const allowedLocality =
      !isOutsideHomigoLocality(area) &&
      (Boolean(findApprovedArea(pinValue, area)) ||
        isPendingAreaName(pinValue, area) ||
        area.trim().length >= 2);
    if (!allowedLocality) {
      return {
        ...pin,
        valid: false,
        areaMatched: false,
        reason: "area_mismatch",
      };
    }
  }

  const directory = lookupPincodeDirectory(pin.normalizedPincode ?? "");
  if (directory?.locality) {
    const directoryKey = localityKey(directory.locality);
    const areaKey = localityKey(area);
    if (directoryKey && areaKey && directoryKey !== areaKey) {
      return {
        ...pin,
        valid: false,
        areaMatched: false,
        reason: "area_mismatch",
      };
    }
  }

  const key = localityKey(area);
  const allowed = LOCALITY_PIN3[key];
  if (!allowed) {
    return { ...pin, areaMatched: true };
  }
  if (allowed.includes(pin.pin3 ?? "")) {
    return { ...pin, areaMatched: true };
  }
  return {
    ...pin,
    valid: false,
    areaMatched: false,
    reason: "area_mismatch",
  };
}
