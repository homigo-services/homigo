import { isValidIndianPincode } from "./slots";
import {
  getHomigoServiceAreaCity,
  isHomigoServiceAreaPincode,
  isOutsideHomigoLocality,
  normalizePalgharArea,
  validateAreaAndPincode,
  validateMaharashtraPincode,
} from "./pincode-validate";

export type AddressGap =
  | "missing_area"
  | "broad_area"
  | "missing_pincode"
  | "invalid_pincode"
  | "not_maharashtra_pincode"
  | "pincode_area_mismatch"
  | "outside_service_area"
  | "missing_full_address"
  | "missing_flat"
  | "missing_building"
  | "invalid_input"
  | "numbers_only"
  | "too_short"
  | "malformed_component";

export type FieldStatus = "MISSING" | "INVALID" | "PARTIAL" | "VALID" | "CONFIRMED";

export type AddressStatus = "VALID" | "INCOMPLETE" | "INVALID";

export interface AddressComponents {
  fullAddress: string | null;
  flatNumber: string | null;
  buildingName: string | null;
  area: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  landmark: string | null;
}

export interface LocationValidation {
  status: AddressStatus;
  area: string | null;
  pincode: string | null;
  addressLine: string | null;
  specificArea: boolean;
  validPincode: boolean;
  hasVisitAddress: boolean;
  hasPropertyIdentifier: boolean;
  hasBuildingName: boolean;
  components: AddressComponents;
  gaps: AddressGap[];
}

export interface SavedAddressSnapshot {
  area: string | null;
  pincode: string | null;
  addressLine: string;
}

/** Broad city/region names that are not precise enough for nearby worker matching. */
export const BROAD_LOCATION_NAMES = [
  "navi mumbai",
  "mumbai",
  "pune",
  "thane",
  "hyderabad",
  "maharashtra",
  "india",
  "delhi",
  "new delhi",
  "bengaluru",
  "bangalore",
  "chennai",
  "kolkata",
  "ahmedabad",
  "raigad",
  "raigarh",
] as const;

const BROAD_SORTED = [...BROAD_LOCATION_NAMES].sort((a, b) => b.length - a.length);

const BUILDING_HEAD =
  /^(flat|house|apartment|apt|plot|plat|shop|office|room|floor|wing|bldg)\b/i;
const BUILDING_TAIL_BODY =
  "heights|society|residency|building|tower|complex|apartments|chs|co-?op|villa|enclave|homes|सोसायटी|इमारत";
const BUILDING_TAIL = new RegExp(`\\b(?:${BUILDING_TAIL_BODY})\\b`, "i");
const LOCALITY_HINT =
  /\b(sector|sec|nagar|gaon|wadi|pada|colony|phase|node|west|east)\b/i;
const VISIT_HINT =
  /\b(flat|plat|house|apartment|apt|building|society|sector|plot|wing|floor|room|residency|heights|nagar|road|street|landmark|shop|office|सोसायटी|फ्लॅट|इमारत|सेक्टर)\b/i;
const PROPERTY_LABEL =
  /\b(?:flat|plat|house|door|plot|shop|office|room|apt|apartment|unit|ghar|villa|घर|फ्लॅट|फ्लैट)\b/i;
const PROPERTY_NUMBER_RE =
  /\b(?:flat|plat|plot|house|door|shop|office|room|apt|apartment|unit|villa|ghar|घर|फ्लॅट|फ्लैट)\s*(?:no\.?|number|num|#|is|aah[e]?)?\s*[:\-]?\s*\d+[A-Za-z]?\b/giu;
const BUILDING_NUMBER_LABEL_RE =
  /\b(?:building|bldg|wing)\s*(?:no\.?|number|num|#)\s*[:\-]?\s*\d+[A-Za-z]?\b/gi;
const ADDRESS_FILLER_RE =
  /\b(gone|gonna|goin|going|pin|pincode|number|num|no|near|in|at|from)\b/gi;
const STATE_NAMES = ["maharashtra", "karnataka", "gujarat", "goa", "delhi", "telangana", "tamil nadu"];

const SERVICE_NOISE =
  /\b(tomorrow|tommorow|tomorow|today|morning|afternoon|evening|electrician|plumber|carpenter|technician|electric|plumbing|motor|\bac\b|udya|udyaa|sakali|sakal|pahije|chahiye|hava|havi|mala|mujhe|उद्या|आज|सकाळ|कल|दुपार|संध्याकाळ|इलेक्ट्रीशियन|इलिक्टिशन|प्लंबर|सुतार|एसी|मोटर|i need|i want|book|booking)\b/gi;

const SERVICE_LOCATION_RE =
  /\b(electrician|electric|wiring|plumber|plumbing|carpenter|carpentry|technician|cleaning|maid|housemaid|motor|\bac\b)\b|इलेक्ट्रीशियन|इलिक्टिशन|प्लंबर|सुतार|कारपेंटर|एसी|मोटर|झाडू|सफाई|कामवाली/i;

const DUMMY_WORDS = new Set([
  "test",
  "hello",
  "hi",
  "hey",
  "xyz",
  "abc",
  "abcd",
  "qbcd",
  "qwerty",
  "asdf",
  "asdfg",
  "asdfgh",
  "zxcv",
  "zxcvbn",
  "foo",
  "bar",
  "baz",
  "dummy",
  "sample",
  "demo",
  "lorem",
  "ipsum",
  "na",
  "none",
  "nil",
  "null",
  "blank",
  "aaa",
  "aaaa",
  "xxx",
  "yyy",
  "zzz",
  "blah",
  "qwe",
  "asd",
  "password",
  "admin",
  "user",
  "address",
  "pincode",
  "pin",
  "location",
  "here",
  "there",
  "ok",
  "okay",
  "hmm",
  "haha",
  "lol",
]);

function escapeReg(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeLocation(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function isPendingLocationValue(value: string | null | undefined): boolean {
  return !value?.trim() || value.trim().toLowerCase() === "pending";
}

function broadPattern(): RegExp {
  const body = BROAD_SORTED.map((name) => escapeReg(name).replace(/ /g, "\\s+")).join("|");
  return new RegExp(`\\b(?:${body})\\b`, "gi");
}

export function containsBroadLocation(text: string): boolean {
  return broadPattern().test(text);
}

export function isBroadLocation(value: string | null | undefined): boolean {
  if (isPendingLocationValue(value)) return false;
  const stripped = stripBroadTokens(value as string).trim();
  return stripped.length === 0;
}

function latinLetters(value: string): string {
  return value.toLowerCase().replace(/[^a-z]/g, "");
}

function isRepeatedCharNoise(value: string): boolean {
  const compact = value.replace(/\s/g, "");
  return compact.length >= 3 && /^(.)\1+$/i.test(compact);
}

function isKeyboardSmash(value: string): boolean {
  const letters = latinLetters(value);
  if (letters.length < 4) return false;
  return /qwer|werty|asdf|sdfg|zxcv|xcvb|qazwsx/.test(letters);
}

function isSequentialAlphabet(value: string): boolean {
  const letters = latinLetters(value);
  if (letters.length < 4) return false;
  const alphabet = "abcdefghijklmnopqrstuvwxyz";
  return alphabet.includes(letters) || [...alphabet].reverse().join("").includes(letters);
}

function isSequentialDigits(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 4) return false;
  let up = true;
  let down = true;
  for (let i = 1; i < digits.length; i += 1) {
    if (digits.charCodeAt(i) !== digits.charCodeAt(i - 1) + 1) up = false;
    if (digits.charCodeAt(i) !== digits.charCodeAt(i - 1) - 1) down = false;
  }
  return up || down;
}

export function isGibberishToken(value: string | null | undefined): boolean {
  if (isPendingLocationValue(value)) return true;
  const normalized = normalizeLocation(value as string);
  if (/[\u0900-\u097F]/.test(normalized)) return false;
  const letters = latinLetters(normalized);
  if (DUMMY_WORDS.has(normalized) || DUMMY_WORDS.has(letters)) return true;
  if (
    isRepeatedCharNoise(normalized) ||
    isKeyboardSmash(normalized) ||
    isSequentialAlphabet(normalized) ||
    isSequentialDigits(normalized)
  ) {
    return true;
  }
  if (
    letters.length >= 3 &&
    letters.length <= 8 &&
    !/[aeiou]/i.test(letters) &&
    !LOCALITY_HINT.test(normalized)
  ) {
    return true;
  }
  return false;
}

export function isDigitsOnlyInput(text: string): boolean {
  return /^\d+$/.test(text.trim());
}

export function isTooShortAddressInput(text: string): boolean {
  const compact = text.trim().replace(/[^\p{L}\p{N}]+/gu, "");
  return compact.length > 0 && compact.length < 3;
}

/** Single tokens that are chat replies, not Maharashtra localities or buildings. */
const CONVERSATIONAL_LOCATION_TOKEN_RE =
  /^(yes|yeah|yep|yup|no|nope|nah|ok|okay|fine|sure|home|hello|hey|thanks|thank|please|wait|good|nice|cool|great|hmm|well|sorry|right|wrong|edit|continue|confirm|accept|correct|previous|actually|random|house|today|tomorrow|morning|anytime|what|why|when|where|which|who|how|welcome|bye|goodbye|namaste|namaskar|haan|ho|kara|nahi|nahin|nahiye|ajun|dilach|dila|karaycha|karayche|karaychi|karaych|change|update|address|adress|location|maza|maze|majha|maja|available|online|payment|cash|upi|gpay|service|services|pay|paid|razorpay|google|phonepe|paytm|bhim|business|interested|learning|learn|company|information|details|product|offer|offers|click|website|whatsapp|message|messages|व्यवसाय)$/i;

const NON_LOCALITY_WORDS = new Set([
  "business",
  "व्यवसाय",
  "interested",
  "learning",
  "learn",
  "company",
  "information",
  "details",
  "product",
  "offer",
  "offers",
  "click",
  "website",
  "whatsapp",
  "message",
  "messages",
  "more",
  "about",
  "your",
  "बद्दल",
  "जाणून",
  "घ्यायचे",
  "घ्यायचं",
  "अधिक",
  "तुमच्या",
  "तुमचा",
  "नमस्कार",
  "माहिती",
  "baare",
  "baddal",
  "jaanna",
  "janun",
]);

/** English or Marathi words that must never be stored as a locality. */
export function isNonLocalityWord(value: string | null | undefined): boolean {
  const token = String(value ?? "").trim().toLowerCase();
  if (!token) return false;
  const words = token.split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  return words.every((word) => NON_LOCALITY_WORDS.has(word) || word.length < 3);
}

export function isConversationalLocationToken(value: string | null | undefined): boolean {
  const token = String(value ?? "").trim();
  if (!token) return false;
  return CONVERSATIONAL_LOCATION_TOKEN_RE.test(token);
}

export function isMeaninglessAddressInput(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (isTooShortAddressInput(trimmed)) return true;
  if (isDigitsOnlyInput(trimmed)) return true;
  const stripped = trimmed.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (!stripped) return true;
  if (isGibberishToken(stripped)) return true;
  const words = stripped.split(" ").filter(Boolean);
  if (words.length === 1 && isConversationalLocationToken(words[0])) return true;
  return words.length === 1 && isGibberishToken(words[0]);
}

export function isSuspiciousAddressToken(value: string | null | undefined): boolean {
  if (!value?.trim()) return true;
  const token = value.trim();
  if (/^[a-z]{1,2}$/i.test(token)) return true;
  if (/^\d+[a-z]+\d+[a-z0-9]*$/i.test(token)) return true;
  if (/^[a-z]+\d+[a-z0-9]*$/i.test(token) && token.length <= 5) return true;
  return false;
}

/** Service names must never be treated as area, building, or address text. */
export function isServiceLikeLocationToken(value: string | null | undefined): boolean {
  const token = String(value ?? "").trim();
  if (!token) return false;
  if (SERVICE_LOCATION_RE.test(token)) return true;
  const compact = token.toLowerCase().replace(/[\s.'-]/g, "");
  return [
    "electrician",
    "plumber",
    "carpenter",
    "actechnician",
    "motortechnician",
    "maid",
    "cleaner",
    "acservice",
  ].includes(compact);
}

export function looksLikeAddressPayload(text: string): boolean {
  const value = String(text ?? "").trim();
  if (!value) return false;
  const hasPin = /\b[1-9]\d{5}\b/.test(value);
  const hasVisitLabel = VISIT_HINT.test(value) || PROPERTY_LABEL.test(value);
  return hasPin && hasVisitLabel;
}

export function isSpecificArea(value: string | null | undefined): boolean {
  if (isPendingLocationValue(value)) return false;
  if (isNonLocalityWord(value)) return false;
  const remaining = stripBroadTokens(value as string)
    .replace(/[.,\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (remaining.length < 3) return false;
  if (/^\d+$/.test(remaining)) return false;
  if (/\d/.test(remaining) && !LOCALITY_HINT.test(remaining)) return false;
  if (isGibberishToken(remaining) || isSuspiciousAddressToken(remaining)) return false;
  if (remaining.split(" ").some((word) => isSuspiciousAddressToken(word))) return false;
  if (
    /^(new|old|east|west|north|south|city|town|area|locality|near|sector|sec|pin|pincode)$/i.test(
      remaining,
    )
  ) {
    return false;
  }
  if (isConversationalLocationToken(remaining) || isNonLocalityWord(remaining)) return false;
  if (/[?]/.test(remaining)) return false;
  if (
    /^(how|what|why|when|where|which|who|are you|i actually|random chatter|please tell)\b/i.test(
      remaining,
    )
  ) {
    return false;
  }
  return true;
}

export function isBuildingLike(segment: string): boolean {
  const s = segment.trim();
  if (!s) return false;
  if (LOCALITY_HINT.test(s)) return false;
  if (BUILDING_HEAD.test(s)) return true;
  return BUILDING_TAIL.test(s);
}

export function extractCity(text: string): string | null {
  const match = text.match(broadPattern());
  return match?.[0] ? prettyArea(match[0]) : null;
}

export function extractState(text: string): string | null {
  const lower = text.toLowerCase();
  for (const name of STATE_NAMES) {
    if (new RegExp(`\\b${escapeReg(name)}\\b`, "i").test(lower)) {
      return prettyArea(name);
    }
  }
  return null;
}

function stripSectorNumbers(text: string): string {
  return text.replace(/\b(?:sector|sec|phase|node|plot)\s+\d+[A-Za-z]?\b/gi, " ");
}

export function extractBuildingNumber(text: string): string | null {
  if (isPendingLocationValue(text)) return null;
  const match = String(text).match(
    /\b(?:building|bldg|wing)\s*(?:no\.?|number|num|#)\s*[:\-]?\s*(\d+[A-Za-z]?)\b/i,
  );
  return match?.[1] ?? null;
}

export function extractFlatNumber(text: string): string | null {
  if (isPendingLocationValue(text)) return null;
  const value = stripSectorNumbers(stripPins(text)).replace(BUILDING_NUMBER_LABEL_RE, " ");
  const labeled = value.match(
    /\b(?:flat|plat|house|door|plot|shop|office|room|apt|apartment|unit|ghar|villa|घर|फ्लॅट|फ्लैट)\s*(?:no\.?|number|num|#|is|aah[e]?)?\s*[:\-]?\s*(\d+[A-Za-z]?)\b/iu,
  );
  if (labeled?.[1]) return labeled[1];

  const beforeBuilding = value.match(
    new RegExp(
      `\\b(\\d+[A-Za-z]?)\\s+[\\p{L}'.]+(?:\\s+[\\p{L}'.]+){0,3}\\s+(?:${BUILDING_TAIL_BODY})\\b`,
      "iu",
    ),
  );
  if (beforeBuilding?.[1] && !isValidIndianPincode(beforeBuilding[1])) {
    return beforeBuilding[1];
  }

  const afterBuilding = value.match(
    new RegExp(
      `\\b(?:${BUILDING_TAIL_BODY})\\b[^\\d]{0,8}(\\d{1,4}[A-Za-z]?)\\b`,
      "iu",
    ),
  );
  if (afterBuilding?.[1] && !isValidIndianPincode(afterBuilding[1])) {
    return afterBuilding[1];
  }

  if (PROPERTY_LABEL.test(value)) {
    const loose = value.match(/\b(\d+[A-Za-z]?)\b/);
    if (loose?.[1] && !isValidIndianPincode(loose[1])) return loose[1];
  }
  return null;
}

function withBuildingNumber(name: string, text: string): string {
  const number = extractBuildingNumber(text);
  if (!number || new RegExp(`\\b${escapeReg(number)}\\b`).test(name)) return name;
  return `${name}, Building ${number}`;
}

export function extractBuildingName(text: string): string | null {
  if (isPendingLocationValue(text)) return null;
  const value = stripPins(text).replace(BUILDING_NUMBER_LABEL_RE, " ").replace(/\s+/g, " ").trim();
  const withTail = value.match(
    new RegExp(
      `\\b([\\p{L}'.]+(?:\\s+[\\p{L}'.]+){0,3}\\s+(?:${BUILDING_TAIL_BODY}))\\b`,
      "iu",
    ),
  );
  if (withTail?.[1] && !PROPERTY_LABEL.test(withTail[1].split(" ")[0] ?? "")) {
    const name = prettyArea(withTail[1]);
    if (!isSuspiciousAddressToken(name) && !isServiceLikeLocationToken(name)) {
      return withBuildingNumber(name, text);
    }
  }
  if (withTail?.[1]) {
    const words = withTail[1].split(" ").filter(Boolean);
    if (words.length >= 2) return withBuildingNumber(prettyArea(withTail[1]), text);
  }
  const labeled = value.match(
    /\b(?:society|soc(?:iety)?|residency|tower|complex)\s+(?:name\s+)?(?:is|hai|आहे|है|:)\s*[:\-]?\s*([A-Za-z\u0900-\u097F][\p{L}\d'.]{1,40})/iu,
  );
  if (labeled?.[1]) {
    const candidate = prettyArea(
      labeled[1]
        .replace(/[,.].*$/, "")
        .replace(/\b(near|landmark|जवळ)\b.*$/i, "")
        .trim(),
    );
    if (
      candidate.length >= 3 &&
      !isGibberishToken(candidate) &&
      !isSuspiciousAddressToken(candidate) &&
      !isServiceLikeLocationToken(candidate)
    ) {
      return withBuildingNumber(candidate, text);
    }
  }
  const labeledShort = value.match(
    /\b(?:society|soc(?:iety)?)\s+([A-Za-z\u0900-\u097F][\p{L}'.]{1,24})/iu,
  );
  if (labeledShort?.[1]) {
    const candidate = prettyArea(labeledShort[1].trim());
    if (
      candidate.length >= 3 &&
      !isGibberishToken(candidate) &&
      !isServiceLikeLocationToken(candidate)
    ) {
      return withBuildingNumber(candidate, text);
    }
  }

  const afterFlat = value.match(
    /\b(?:flat|plat|house|door|plot|shop|office|room|apt|apartment|unit|villa|घर|फ्लॅट|फ्लैट)\s*(?:no\.?|number|num|#)?\s*[:\-]?\s*\d+[A-Za-z]?\s*[, ]+\s*([^,]+)/iu,
  );
  if (afterFlat?.[1]) {
    let candidate = stripBroadTokens(stripSectorNumbers(afterFlat[1]))
      .replace(/\b(near|landmark|जवळ)\b.*$/i, "")
      .replace(/\s+/g, " ")
      .trim();
    const words = candidate
      .split(" ")
      .filter(
        (word) =>
          word.length >= 2 &&
          !/^\d+$/.test(word) &&
          !PROPERTY_LABEL.test(word) &&
          !isGibberishToken(word) &&
          !isServiceLikeLocationToken(word),
      );
    candidate = words.slice(0, 4).join(" ");
    if (
      candidate.length >= 3 &&
      !normalizePalgharArea(candidate) &&
      isSpecificArea(candidate)
    ) {
      return withBuildingNumber(prettyArea(candidate), text);
    }
  }

  const beforeFlat = value.match(
    /^([^,\n]{3,60}?)\s*,\s*(?:flat|plat|house|door|plot|shop|office|room|apt|apartment|unit|villa|घर|फ्लॅट|फ्लैट)\b/iu,
  );
  if (beforeFlat?.[1]) {
    const candidate = stripBroadTokens(beforeFlat[1]).replace(/\s+/g, " ").trim();
    if (
      candidate.length >= 3 &&
      !normalizePalgharArea(candidate) &&
      !isSuspiciousAddressToken(candidate) &&
      !isServiceLikeLocationToken(candidate) &&
      isSpecificArea(candidate)
    ) {
      return withBuildingNumber(prettyArea(candidate), text);
    }
  }

  const unlabeled = extractUnlabeledSocietyName(text);
  if (unlabeled) return withBuildingNumber(unlabeled, text);
  return null;
}

function extractUnlabeledSocietyName(text: string): string | null {
  const area = extractSpecificArea(text).area;
  const serviceCity = getHomigoServiceAreaCity();
  let leftover = stripPins(text)
    .replace(BUILDING_NUMBER_LABEL_RE, " ")
    .replace(PROPERTY_NUMBER_RE, " ")
    .replace(ADDRESS_FILLER_RE, " ")
    .replace(SERVICE_NOISE, " ");
  if (area) leftover = leftover.replace(new RegExp(`\\b${escapeReg(area)}\\b`, "gi"), " ");
  leftover = leftover
    .split(/\s+/)
    .filter((word) => word && !normalizePalgharArea(word))
    .join(" ");
  leftover = leftover.replace(new RegExp(`\\b${escapeReg(serviceCity)}\\b`, "gi"), " ")
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = leftover.split(/\s+/).filter((word) => {
    if (word.length < 2 || /^\d+$/.test(word)) return false;
    if (PROPERTY_LABEL.test(word) || BUILDING_HEAD.test(word)) return false;
    if (isGibberishToken(word) || isSuspiciousAddressToken(word)) return false;
    if (isServiceLikeLocationToken(word) || isConversationalLocationToken(word)) return false;
    return /^[\p{L}'.]+$/u.test(word);
  });
  if (words.length < 2) return null;
  const phrase = prettyArea(words.slice(0, 5).join(" "));
  if (!isSpecificArea(phrase) || isServiceLikeLocationToken(phrase)) return null;
  return phrase;
}

export function extractLandmarkFromText(text: string): string | null {
  const match = text.match(/\b(?:near|landmark|जवळ)\s+([^,.\n]+)/i);
  const value = match?.[1]?.trim();
  return value && value.length >= 3 ? prettyArea(value.replace(/\s+/g, " ")) : null;
}

export function parseAddressComponents(input: {
  area?: string | null;
  pincode?: string | null;
  addressLine?: string | null;
  landmark?: string | null;
  flatNumber?: string | null;
  buildingName?: string | null;
}): AddressComponents {
  const addressLine = isPendingLocationValue(input.addressLine)
    ? null
    : String(input.addressLine).trim();
  const combined = [addressLine, input.area, input.pincode].filter(Boolean).join(" ");
  const fromAddress = addressLine
    ? extractSpecificArea(addressLine)
    : { area: undefined, broadOnly: false };
  const storedArea = isPendingLocationValue(input.area) ? null : input.area!.trim();
  const storedPin = isPendingLocationValue(input.pincode) ? null : input.pincode!.trim();
  const pinFromAddress = combined.match(/\b([1-9]\d{5})\b/)?.[1] ?? null;
  const storedFlat = isPendingLocationValue(input.flatNumber) ? null : input.flatNumber!.trim();
  const storedBuilding = isPendingLocationValue(input.buildingName)
    ? null
    : input.buildingName!.trim();

  const area =
    storedArea && !isServiceLikeLocationToken(storedArea) && storedArea.length >= 2
      ? normalizePalgharArea(storedArea) ?? prettyArea(storedArea)
      : fromAddress.area && !isServiceLikeLocationToken(fromAddress.area)
        ? normalizePalgharArea(fromAddress.area) ?? fromAddress.area
        : null;
  const pincode =
    storedPin && isValidIndianPincode(storedPin)
      ? storedPin
      : pinFromAddress && isValidIndianPincode(pinFromAddress)
        ? pinFromAddress
        : null;

  return {
    fullAddress: addressLine,
    flatNumber: storedFlat ?? extractFlatNumber(combined) ?? extractLooseHouseNumber(combined, { anywhere: true }),
    buildingName:
      storedBuilding &&
      !isServiceLikeLocationToken(storedBuilding) &&
      storedBuilding.trim().length >= 2
        ? prettyArea(storedBuilding)
        : extractBuildingName(combined) ?? extractShortBuildingToken(addressLine),
    area,
    city: extractCity(combined),
    state: extractState(combined),
    pincode,
    landmark: isPendingLocationValue(input.landmark)
      ? extractLandmarkFromText(combined)
      : prettyArea(input.landmark!.trim()),
  };
}

export function hasPropertyIdentifier(addressLine: string | null | undefined): boolean {
  return Boolean(extractFlatNumber(addressLine ?? ""));
}

export function hasBuildingOrPropertyName(addressLine: string | null | undefined): boolean {
  return Boolean(extractBuildingName(addressLine ?? ""));
}

const SHORT_BUILDING_STOP = new Set([
  "at",
  "in",
  "of",
  "on",
  "or",
  "to",
  "no",
  "ok",
  "mr",
  "ms",
]);

/** A 2-letter building written after the flat, such as "403, Ib, Palghar". */
export function extractShortBuildingToken(addressLine: string | null | undefined): string | null {
  if (!addressLine?.trim()) return null;
  const parts = addressLine.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2 || !/^\d{1,4}[A-Za-z]?$/.test(parts[0] ?? "")) return null;
  const building = parts[1] ?? "";
  if (!/^[\p{L}]{2}$/u.test(building)) return null;
  if (SHORT_BUILDING_STOP.has(building.toLowerCase())) return null;
  if (normalizePalgharArea(building) || isServiceLikeLocationToken(building)) return null;
  return building;
}

export function hasVisitAddressDetails(addressLine: string | null | undefined): boolean {
  if (isPendingLocationValue(addressLine)) return false;
  const value = addressLine!.trim();
  if (isMeaninglessAddressInput(value) && !VISIT_HINT.test(value)) return false;
  const withoutPin = value
    .replace(/\b[1-9]\d{5}\b/g, " ")
    .replace(SERVICE_NOISE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (withoutPin.length < 8) return false;
  if (isGibberishToken(withoutPin)) return false;

  const flat = extractFlatNumber(value);
  const building = extractBuildingName(value) ?? extractShortBuildingToken(value);
  if (flat && building && building.trim().length >= 2 && !isServiceLikeLocationToken(building)) {
    return true;
  }

  const hasHint = VISIT_HINT.test(value) || PROPERTY_LABEL.test(value) || BUILDING_TAIL.test(value);
  const meaningfulWords = withoutPin
    .split(/[,\s]+/)
    .map((word) => word.trim())
    .filter(
      (word) =>
        word.length >= 3 &&
        /[\p{L}]/u.test(word) &&
        !isGibberishToken(word) &&
        !isSuspiciousAddressToken(word) &&
        !/^\d+[A-Za-z]?$/.test(word),
    );
  if (hasHint && Boolean(flat || PROPERTY_LABEL.test(value)) && meaningfulWords.length >= 2) {
    return true;
  }
  return false;
}

export function extractLooseHouseNumber(
  text: string | null | undefined,
  options: { anywhere?: boolean } = {},
): string | null {
  const labeled = extractFlatNumber(text ?? "");
  if (labeled) return labeled;
  if (isPendingLocationValue(text)) return null;
  const raw = String(text).trim();
  if (isSequentialDigits(raw) || isGibberishToken(raw)) return null;
  const value = stripSectorNumbers(stripPins(raw));
  const leading = value.match(/^\s*(\d{1,4}[A-Za-z]?)\b/);
  if (leading?.[1] && !isValidIndianPincode(leading[1]) && !isSequentialDigits(leading[1])) {
    return leading[1];
  }
  if (!options.anywhere) return null;
  const matches = value.matchAll(/\b(\d{1,4}[A-Za-z]?)\b/g);
  for (const match of matches) {
    const token = match[1];
    if (!token || isValidIndianPincode(token) || isSequentialDigits(token)) continue;
    if (/^\d{5,}$/.test(token)) continue;
    return token;
  }
  return null;
}

export function hasMalformedAddressRemainder(
  text: string,
  area?: string | null,
  pincode?: string | null,
): boolean {
  let remaining = text;
  if (pincode) remaining = remaining.replace(pincode, " ");
  if (area) remaining = remaining.replace(new RegExp(escapeReg(area), "gi"), " ");
  remaining = remaining
    .replace(
      /\b(?:flat|house|door|plot|shop|office|room|apt|apartment|unit|villa|घर|फ्लॅट|फ्लैट)\s*(?:no\.?|number|num|#)?\s*[:\-]?\s*\d+[A-Za-z]?\b/giu,
      " ",
    )
    .replace(/\b(?:sector|sec|phase|node|plot|wing|floor)\s+\d+[A-Za-z]?\b/gi, " ")
    .replace(new RegExp(`\\b(?:${BUILDING_TAIL_BODY})\\b`, "gi"), " ")
    .replace(/\b(area|pin|pincode|near|landmark|navi|mumbai)\b/gi, " ")
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!remaining) return false;
  return remaining
    .split(" ")
    .some((token) => isSuspiciousAddressToken(token));
}

export function locationFieldStatuses(loc: LocationValidation): {
  area: FieldStatus;
  pincode: FieldStatus;
  address: FieldStatus;
  reason: AddressGap | null;
} {
  return {
    area: loc.gaps.includes("broad_area")
      ? "INVALID"
      : loc.specificArea
        ? "VALID"
        : "MISSING",
    pincode:
      loc.gaps.includes("invalid_pincode") ||
      loc.gaps.includes("not_maharashtra_pincode") ||
      loc.gaps.includes("pincode_area_mismatch") ||
      loc.gaps.includes("outside_service_area")
        ? "INVALID"
        : loc.validPincode
          ? "VALID"
          : "MISSING",
    address:
      loc.status === "VALID"
        ? "VALID"
        : loc.hasVisitAddress
          ? "PARTIAL"
          : loc.gaps.includes("invalid_input") || loc.gaps.includes("malformed_component")
            ? "INVALID"
            : "MISSING",
    reason: loc.gaps[0] ?? null,
  };
}

export function isAreaAndPincodeOnly(text: string | null | undefined): boolean {
  if (isPendingLocationValue(text)) return true;
  const value = String(text).trim();
  if (hasVisitAddressDetails(value)) return false;
  const found = extractSpecificArea(value);
  let remaining = stripPins(stripBroadTokens(value));
  if (found.area) {
    remaining = remaining.replace(new RegExp(escapeReg(found.area), "i"), " ");
  }
  remaining = remaining.replace(/[.,\-]/g, " ").replace(/\s+/g, " ").trim();
  return remaining.length < 3;
}

function hasSavedVisitAddressLine(value: string | null | undefined): boolean {
  if (isPendingLocationValue(value)) return false;
  if (isMeaninglessAddressInput(value as string)) return false;
  if (isAreaAndPincodeOnly(value)) return false;
  return hasVisitAddressDetails(value) || String(value).trim().length >= 12;
}

export function hasPreviousSavedAddress(input: {
  area?: string | null;
  pincode?: string | null;
  address_line?: string | null;
  addressLine?: string | null;
}): boolean {
  if (hasSavedVisitAddressLine(input.addressLine ?? input.address_line)) return true;
  const pin = String(input.pincode ?? "").trim();
  return isSpecificArea(input.area) && isValidIndianPincode(pin);
}

export function capturePreviousAddress(input: {
  area?: string | null;
  pincode?: string | null;
  address_line?: string | null;
  addressLine?: string | null;
}): SavedAddressSnapshot | null {
  if (!hasPreviousSavedAddress(input)) return null;
  const rawLine = input.addressLine ?? input.address_line;
  const line = hasSavedVisitAddressLine(rawLine)
    ? String(rawLine).trim()
    : [input.area, input.pincode]
        .map((part) => String(part ?? "").trim())
        .filter((part) => part && !isPendingLocationValue(part))
        .join(", ");
  const parsed = parseAddressComponents({
    area: input.area,
    pincode: input.pincode,
    addressLine: line,
  });
  return {
    area: parsed.area,
    pincode: parsed.pincode,
    addressLine: line || `${parsed.area ?? ""}, ${parsed.pincode ?? ""}`.replace(/^,\s*|,\s*$/g, ""),
  };
}

function areaTokens(value: string): string[] {
  return normalizeLocation(stripBroadTokens(value))
    .replace(/[.,\-]/g, " ")
    .split(" ")
    .filter(
      (word) =>
        word.length >= 3 &&
        !/^\d+$/.test(word) &&
        !/^(sector|sec|near|phase|node)$/i.test(word),
    );
}

export function areasAreConsistent(
  currentArea: string | null | undefined,
  savedArea: string | null | undefined,
): boolean {
  if (!isSpecificArea(currentArea) || !isSpecificArea(savedArea)) return true;
  const current = areaTokens(currentArea as string);
  const saved = areaTokens(savedArea as string);
  if (current.length === 0 || saved.length === 0) return true;
  const currentKey = current.join(" ");
  const savedKey = saved.join(" ");
  if (currentKey === savedKey) return true;
  if (currentKey.includes(savedKey) || savedKey.includes(currentKey)) return true;
  return current.some((token) => saved.includes(token));
}

export function pincodesAreConsistent(
  currentPin: string | null | undefined,
  savedPin: string | null | undefined,
): boolean {
  if (!currentPin || !savedPin) return true;
  if (!isValidIndianPincode(currentPin) || !isValidIndianPincode(savedPin)) return true;
  return currentPin.trim() === savedPin.trim();
}

export function locationsAreConsistent(
  current: { area?: string | null; pincode?: string | null },
  saved: { area?: string | null; pincode?: string | null },
): boolean {
  return (
    areasAreConsistent(current.area, saved.area) &&
    pincodesAreConsistent(current.pincode, saved.pincode)
  );
}

function stripBroadTokens(text: string): string {
  return text.replace(broadPattern(), " ").replace(/\s+/g, " ").trim();
}

function stripPins(text: string): string {
  return text
    .replace(/\b[1-9]\d{5}\b/g, " ")
    .replace(/\b0\d{5}\b/g, " ")
    .replace(/\b\d{5,7}\b/g, " ")
    .replace(SERVICE_NOISE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function prettyArea(value: string): string {
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (/[\u0900-\u097F]/.test(trimmed)) return trimmed;
  return trimmed.replace(/\b([a-z])/gi, (ch) => ch.toUpperCase());
}

export function extractSpecificArea(text: string): {
  area?: string;
  broadOnly: boolean;
} {
  const hasBroad = containsBroadLocation(text);
  const segments = text.split(",").map((part) => part.trim()).filter(Boolean);

  if (segments.length > 1) {
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const cleaned = stripPins(stripBroadTokens(segments[i]));
      if (
        !cleaned ||
        isBuildingLike(cleaned) ||
        isGibberishToken(cleaned) ||
        isSuspiciousAddressToken(cleaned)
      ) {
        continue;
      }
      if (isSpecificArea(cleaned) || normalizePalgharArea(cleaned)) {
        return { area: normalizePalgharArea(cleaned) ?? prettyArea(cleaned), broadOnly: false };
      }
    }
  }

  let remaining = stripPins(stripBroadTokens(text));
  remaining = remaining.replace(
    /\b(flat|house|apartment|apt|plot|shop|office)\s+\d+[A-Za-z]?\b/gi,
    " ",
  );
  remaining = remaining.replace(
    /\b[\w'.]+\s+(heights|society|residency|building|tower|complex|apartments)\b/gi,
    " ",
  );
  remaining = remaining.replace(/[.,\-]/g, " ").replace(/\s+/g, " ").trim();

  if (isSpecificArea(remaining) && !isGibberishToken(remaining)) {
    const words = remaining
      .split(" ")
      .filter((word) => word.length >= 2 && !/^\d+$/.test(word) && !isGibberishToken(word));
    const candidate = words.slice(-3).join(" ");
    if (isSpecificArea(candidate) || normalizePalgharArea(candidate)) {
      return { area: normalizePalgharArea(candidate) ?? prettyArea(candidate), broadOnly: false };
    }
  }

  return { area: undefined, broadOnly: hasBroad };
}

export function mergeAddressLine(
  existing: string | null | undefined,
  incoming: string | null | undefined,
  extra?: { area?: string | null; pincode?: string | null },
): string {
  const existingValue = isPendingLocationValue(existing) ? "" : existing!.trim();
  const incomingValue =
    isPendingLocationValue(incoming) || isMeaninglessAddressInput(incoming ?? "")
      ? ""
      : incoming!.trim();

  let result = existingValue;
  if (incomingValue) {
    if (!result) {
      result = incomingValue;
    } else if (
      hasVisitAddressDetails(incomingValue) &&
      incomingValue.length >= result.length &&
      !result.toLowerCase().includes(incomingValue.toLowerCase())
    ) {
      result = incomingValue;
    } else if (
      !result.toLowerCase().includes(incomingValue.toLowerCase()) &&
      !incomingValue.toLowerCase().includes(result.toLowerCase())
    ) {
      result = `${result}, ${incomingValue}`;
    }
  }

  const area = extra?.area?.trim();
  if (
    area &&
    isSpecificArea(area) &&
    !isServiceLikeLocationToken(area) &&
    !new RegExp(escapeReg(area), "i").test(result)
  ) {
    result = result ? `${result.replace(/[,\s]+$/, "")}, ${area}` : area;
  }

  const pincode = extra?.pincode?.trim();
  if (pincode && isValidIndianPincode(pincode) && !result.includes(pincode)) {
    result = result ? `${result.replace(/[,\s]+$/, "")}, ${pincode}` : pincode;
  }

  return result.replace(/\s+/g, " ").replace(/,\s*,/g, ",").trim();
}

/** Confirmation/display line from address fields only — never service or booking context. */
export function formatVisitAddressLine(input: {
  flatNumber?: string | null;
  buildingName?: string | null;
  buildingNumber?: string | null;
  area?: string | null;
  pincode?: string | null;
}): string {
  const parts: string[] = [];
  const flat = input.flatNumber?.trim();
  let building = input.buildingName?.trim() ?? "";
  const buildingNo = input.buildingNumber?.trim();
  const area = input.area?.trim();
  const pin = input.pincode?.trim();

  if (building && isServiceLikeLocationToken(building)) building = "";
  if (flat) parts.push(`Flat ${flat}`);
  if (building) {
    if (buildingNo && !new RegExp(`\\b${escapeReg(buildingNo)}\\b`).test(building)) {
      parts.push(`${building}, Building ${buildingNo}`);
    } else {
      parts.push(building);
    }
  } else if (buildingNo) {
    parts.push(`Building ${buildingNo}`);
  }
  if (
    area &&
    isSpecificArea(area) &&
    !isServiceLikeLocationToken(area) &&
    !/^(number|num|plat|plot|gone|building|bldg|wing|pin|pincode)$/i.test(area)
  ) {
    parts.push(prettyArea(area));
  }
  if (pin && isValidIndianPincode(pin)) parts.push(pin);
  return parts.join(", ");
}

export function validateBookingLocation(input: {
  area?: string | null;
  pincode?: string | null;
  addressLine?: string | null;
  address_line?: string | null;
  landmark?: string | null;
  flatNumber?: string | null;
  flat_number?: string | null;
  buildingName?: string | null;
  building_name?: string | null;
  city?: string | null;
}): LocationValidation {
  const storedArea = isPendingLocationValue(input.area) ? null : input.area!.trim();
  const storedPin = isPendingLocationValue(input.pincode) ? null : input.pincode!.trim();
  const rawAddress = input.addressLine ?? input.address_line;
  const storedAddress = isPendingLocationValue(rawAddress) ? null : String(rawAddress).trim();

  const fromAddress = storedAddress
    ? extractSpecificArea(storedAddress)
    : { area: undefined, broadOnly: false };

  const pinFromAddress = storedAddress?.match(/\b([1-9]\d{5})\b/)?.[1] ?? null;
  const invalidPinFromAddress =
    storedAddress?.match(/\b(0\d{5}|\d{5}|\d{7})\b/)?.[1] ?? null;

  const components = parseAddressComponents({
    area: storedArea,
    pincode: storedPin,
    addressLine: storedAddress,
    landmark: input.landmark,
    flatNumber: input.flatNumber ?? input.flat_number,
    buildingName:
      input.buildingName ??
      input.building_name ??
      extractShortBuildingToken(storedAddress),
  });

  const area = components.area;
  const pincode = components.pincode;
  const specificArea =
    isSpecificArea(area) ||
    Boolean(
      area &&
        area.length >= 2 &&
        !isBroadLocation(area) &&
        !isServiceLikeLocationToken(area),
    );
  const pinCheck = pincode
    ? validateMaharashtraPincode(pincode)
    : { valid: false, reason: "missing" as const };
  const validPincode = pinCheck.valid;
  const hasPropertyId = Boolean(components.flatNumber);
  const hasBuilding = Boolean(components.buildingName);
  const hasVisitAddress =
    hasVisitAddressDetails(storedAddress) || Boolean(hasPropertyId && hasBuilding);

  const gaps: AddressGap[] = [];

  if (storedAddress && isDigitsOnlyInput(storedAddress) && !hasVisitAddress) {
    gaps.push("numbers_only");
  } else if (storedAddress && isTooShortAddressInput(storedAddress)) {
    gaps.push("too_short");
  } else if (
    storedAddress &&
    isMeaninglessAddressInput(storedAddress) &&
    !specificArea &&
    !validPincode &&
    !hasVisitAddress
  ) {
    gaps.push("invalid_input");
  }

  if (!specificArea) {
    if ((storedArea && isBroadLocation(storedArea)) || fromAddress.broadOnly) {
      gaps.push("broad_area");
    } else {
      gaps.push("missing_area");
    }
  }

  if (!validPincode) {
    if (
      (storedPin && !isValidIndianPincode(storedPin)) ||
      (!pincode && invalidPinFromAddress)
    ) {
      gaps.push("invalid_pincode");
    } else if (pinCheck.reason === "not_maharashtra") {
      gaps.push("not_maharashtra_pincode");
    } else {
      gaps.push("missing_pincode");
    }
  } else if (pincode && !isHomigoServiceAreaPincode(pincode)) {
    gaps.push("outside_service_area");
  } else if (specificArea) {
    const serviceCity = normalizePalgharArea(input.city);
    const localityInsidePalghar =
      Boolean(serviceCity) &&
      Boolean(area) &&
      !normalizePalgharArea(area) &&
      !isOutsideHomigoLocality(area) &&
      isHomigoServiceAreaPincode(pincode);
    if (!localityInsidePalghar) {
      const combo = validateAreaAndPincode({ area, pincode });
      if (combo.reason === "area_mismatch") {
        gaps.push("pincode_area_mismatch");
      }
    }
  }

  if (!hasVisitAddress) {
    gaps.push("missing_full_address");
    if (!hasPropertyId) gaps.push("missing_flat");
    if (!hasBuilding) gaps.push("missing_building");
    if (storedAddress && hasMalformedAddressRemainder(storedAddress, area, pincode)) {
      gaps.push("malformed_component");
    }
  }

  const blocking = gaps.some(
    (gap) => gap === "invalid_input" || gap === "numbers_only" || gap === "too_short",
  );

  return {
    status: gaps.length === 0 ? "VALID" : blocking && !specificArea && !validPincode ? "INVALID" : "INCOMPLETE",
    area,
    pincode,
    addressLine: storedAddress,
    specificArea,
    validPincode,
    hasVisitAddress,
    hasPropertyIdentifier: hasPropertyId,
    hasBuildingName: hasBuilding,
    components,
    gaps,
  };
}

/** Validate a previously saved address on its own — do not trust it blindly. */
export function validateSavedAddress(saved: {
  area?: string | null;
  pincode?: string | null;
  addressLine?: string | null;
  address_line?: string | null;
}): LocationValidation {
  return validateBookingLocation(saved);
}

export function canAssignNearbyWorker(input: {
  area?: string | null;
  pincode?: string | null;
  addressLine?: string | null;
  address_line?: string | null;
  flatNumber?: string | null;
  flat_number?: string | null;
  buildingName?: string | null;
  building_name?: string | null;
  city?: string | null;
}): boolean {
  return validateBookingLocation(input).status === "VALID";
}
