/**
 * Deterministic current-location merge and correction detection.
 * No LLM. Service-area validation stays PIN6-based (Palghar city).
 * Never invents a PIN from an area name or an area from an unvalidated PIN.
 */

import {
  looksLikeAddressChangeIntent,
  looksLikeAddressNotYetProvided,
  looksLikePincodeAlreadyProvided,
} from "./address-change-intent";
import {
  hasVisitAddressDetails,
  isConversationalLocationToken,
  isGibberishToken,
  isMeaninglessAddressInput,
  isNonLocalityWord,
  isServiceLikeLocationToken,
  isSpecificArea,
  isSuspiciousAddressToken,
  mergeAddressLine,
  normalizeLocation,
} from "./address-validate";
import type { ExtractedBookingIntent } from "./intent-extract";
import { looksLikeNonBookingChatter } from "./intent-extract";
import { isGreeting } from "./parser";
import {
  isHomigoServiceAreaName,
  isHomigoServiceAreaPincode,
  normalizePalgharArea,
  validateAreaAndPincode,
  validateMaharashtraPincode,
} from "./pincode-validate";

export type LocationServiceStatus =
  | "valid"
  | "outside"
  | "invalid_pin"
  | "not_maharashtra"
  | "mismatch"
  | "incomplete";

export interface CurrentLocation {
  addressLine: string | null;
  flatNumber: string | null;
  buildingName: string | null;
  area: string | null;
  pincode: string | null;
  serviceAreaStatus: LocationServiceStatus;
}

export type LocationAskField = "area" | "pincode" | "address_line" | "clarification";

export interface LocationPersistPatch {
  area?: string | null;
  pincode?: string | null;
  address_line?: string | null;
  flat_number?: string | null;
  building_name?: string | null;
  landmark?: string | null;
}

export interface LocationMergeResult {
  current: CurrentLocation;
  changed: boolean;
  matchingKeyChanged: boolean;
  replacedFields: string[];
  clearedFields: string[];
  insufficient: boolean;
  askFor: LocationAskField | null;
  persist: LocationPersistPatch;
  invalidPincode: boolean;
  notMaharashtraPincode: boolean;
  pincodeAreaMismatch: boolean;
  outsideServiceArea: boolean;
}

const LOCATION_CORRECTION_RE =
  /\b(change|update|correct|edit)\s+(my\s+)?(address|location|area|pin|pincode|building|flat|house)\b|\b(address|location|area|pin|pincode)\s+(change|update|correct|edit|badla|karaych)\b|\b(wrong|incorrect|invalid)\s+(address|pin|pincode|area|location)\b|\b(address|pin|pincode|area)\s+(i\s+)?(gave|entered|shared|sent)?\s*(was\s+)?(wrong|incorrect)\b|\b(i\s+)?(entered|gave|shared|sent)\s+(the\s+)?wrong\b|\b(that'?s|this\s+is)\s+not\s+(my\s+)?(address|location|area|pin)\b|\bsorry.{0,24}wrong\s+(pin|pincode|address|area)\b|\b(my\s+)?(pincode|pin|area|address|building|flat)\s+(is\s+)?actually\b|\bactually\s+(my\s+)?(address|pin|pincode|area|building|flat|i\s+(stay|live|am)|i'?m)\b|\bi\s+moved\s+to\b|\bi\s+am\s+currently\s+in\b|\bi(?:'?m| am)\s+now\s+in\b|\buse\s+this\s+address\s+instead\b|\b(the\s+)?address\s+i\s+gave.{0,24}wrong\b|\blet\s+me\s+(give|enter).{0,24}(correct|right|my)?\s*address\b|\bi\s+meant\b|\bnew\s+address\b|\banother\s+address\b|\bdifferent\s+address\b|\bchange\s+address\b|\baddress\s+change\b|\bupdate\s+address\b|\baddress\s+badla\b|\bkaraych[aei]?\b.{0,12}(address|पत्ता|पता)|\b(address|पत्ता|पता).{0,16}karaych|\bi\s+stay\s+in\b|\bi\s+live\s+in\b|पत्ता\s*बदला|पता\s*बदल|पता\s*अपडेट|गलत\s*(पता|पत्ता|पिन|पिनकोड)|चुकीच[ाे]\s*(पत्ता|पिन)|नया\s*(पता|address)|नवीन\s*(पत्ता|address)|दुसर[ाे]\s*(पत्ता|address)|पिनकोड\s*(बदल|गलत|चुकी)|पिन\s*बदला|मैं.{0,16}(रहता|रहती|हूँ|हूं)|मी.{0,16}(राहतो|राहते|आहे)|अभी\s+मैं|आत्ता\s+मी|\bबदला\b|\bनको\b.{0,16}(पत्ता|पता|address|pin|पिन)/i;

const COMPONENT_LABEL_RE =
  /\b(area|city|locality|building|society|flat|house|pin|pincode|address|पत्ता|पता|पिन|पिनकोड|इमारत|सोसायटी|फ्लॅट|फ्लैट)\s+(is|hai|आहे|है)\b/i;

function pending(value: string | null | undefined): boolean {
  return !value?.trim() || value.trim().toLowerCase() === "pending";
}

function sameNorm(a: string | null | undefined, b: string | null | undefined): boolean {
  if (pending(a) && pending(b)) return true;
  if (pending(a) || pending(b)) return false;
  return normalizeLocation(String(a)) === normalizeLocation(String(b));
}

function cleanArea(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const palghar = normalizePalgharArea(trimmed);
  if (palghar) return palghar;
  if (!isSpecificArea(trimmed) || isServiceLikeLocationToken(trimmed)) return null;
  if (isConversationalLocationToken(trimmed) || isMeaninglessAddressInput(trimmed)) {
    return null;
  }
  return trimmed;
}

function cleanBuilding(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (
    !trimmed ||
    isGibberishToken(trimmed) ||
    isConversationalLocationToken(trimmed) ||
    isSuspiciousAddressToken(trimmed) ||
    isServiceLikeLocationToken(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function cleanFlat(value: string | undefined): string | null {
  if (!value || isSuspiciousAddressToken(value)) return null;
  return value.trim() || null;
}

export function looksLikeLocationCorrection(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (looksLikeAddressNotYetProvided(trimmed)) return true;
  return (
    LOCATION_CORRECTION_RE.test(trimmed) ||
    COMPONENT_LABEL_RE.test(trimmed) ||
    looksLikeAddressChangeIntent(trimmed)
  );
}

export type LocationResponseKind =
  | "out_of_service"
  | "ask_new_location"
  | "oos_recovery"
  | "ask_area"
  | "ask_pincode"
  | "ask_address"
  | "continue_booking"
  | "invalid_pincode"
  | "mismatch"
  | "keep_waiting";

export function isOutOfServiceStatus(status: LocationServiceStatus | string | undefined): boolean {
  return status === "outside" || status === "not_maharashtra";
}

/**
 * One authoritative next reply for a location-related turn.
 * Never returns out-of-service for address-change, not-yet-provided, or greetings.
 */
export function nextLocationResponseKind(input: {
  text: string;
  extracted: ExtractedBookingIntent;
  current: CurrentLocation;
  awaitingNewLocation?: boolean;
}): {
  kind: LocationResponseKind;
  intent: "CHANGE_ADDRESS" | "ADDRESS_NOT_YET_PROVIDED" | "GREETING" | "LOCATION" | "OTHER";
  next: CurrentLocation;
  status: LocationServiceStatus;
} {
  const text = input.text.trim();
  const notYet = looksLikeAddressNotYetProvided(text);
  const change = !notYet && looksLikeAddressChangeIntent(text);
  const greeting = isGreeting(text);
  const payload = Boolean(
    input.extracted.area ||
      input.extracted.pincode ||
      input.extracted.invalidPincode ||
      input.extracted.addressLine ||
      input.extracted.houseNumber,
  );

  if (notYet && !payload) {
    return {
      kind: "ask_new_location",
      intent: "ADDRESS_NOT_YET_PROVIDED",
      next: input.current,
      status: input.current.serviceAreaStatus,
    };
  }
  if (change && !payload) {
    return {
      kind: "ask_new_location",
      intent: "CHANGE_ADDRESS",
      next: input.current,
      status: input.current.serviceAreaStatus,
    };
  }
  if (greeting && !payload) {
    return {
      kind:
        input.awaitingNewLocation || isOutOfServiceStatus(input.current.serviceAreaStatus)
          ? "oos_recovery"
          : "keep_waiting",
      intent: "GREETING",
      next: input.current,
      status: input.current.serviceAreaStatus,
    };
  }

  if (payload) {
    const merged = mergeCurrentLocation({
      current: input.current,
      incoming: input.extracted,
      text,
      isCorrection:
        Boolean(input.extracted.isCorrection) ||
        change ||
        notYet ||
        Boolean(input.awaitingNewLocation) ||
        isOutOfServiceStatus(input.current.serviceAreaStatus),
    });
    const status = merged.current.serviceAreaStatus;
    if (merged.invalidPincode) {
      return { kind: "invalid_pincode", intent: "LOCATION", next: merged.current, status };
    }
    if (merged.pincodeAreaMismatch || status === "mismatch") {
      return { kind: "mismatch", intent: "LOCATION", next: merged.current, status };
    }
    if (isOutOfServiceStatus(status)) {
      return { kind: "out_of_service", intent: "LOCATION", next: merged.current, status };
    }
    if (status === "incomplete") {
      const kind = !merged.current.area
        ? "ask_area"
        : !merged.current.pincode
          ? "ask_pincode"
          : "ask_address";
      return { kind, intent: "LOCATION", next: merged.current, status };
    }
    return { kind: "continue_booking", intent: "LOCATION", next: merged.current, status };
  }

  if (input.awaitingNewLocation) {
    return {
      kind: "keep_waiting",
      intent: "OTHER",
      next: input.current,
      status: input.current.serviceAreaStatus,
    };
  }
  if (isOutOfServiceStatus(input.current.serviceAreaStatus)) {
    return {
      kind: "oos_recovery",
      intent: "OTHER",
      next: input.current,
      status: input.current.serviceAreaStatus,
    };
  }

  const status = resolveServiceAreaStatus({
    area: input.current.area,
    pincode: input.current.pincode,
  });
  return {
    kind: "keep_waiting",
    intent: "OTHER",
    next: input.current,
    status,
  };
}

export function messageHasLocationPayload(extracted: ExtractedBookingIntent): boolean {
  return Boolean(
    extracted.area ||
      extracted.pincode ||
      extracted.invalidPincode ||
      extracted.addressLine ||
      extracted.houseNumber ||
      extracted.buildingName ||
      extracted.areaTooBroad,
  );
}

export function inferLocationCorrection(input: {
  text: string;
  extracted: ExtractedBookingIntent;
  current: CurrentLocation;
  collectingField?: string | null;
  state?: string;
}): boolean {
  if (looksLikeLocationCorrection(input.text)) return true;
  if (input.extracted.isCorrection) return true;
  if (!messageHasLocationPayload(input.extracted)) return false;

  const collecting = Boolean(input.collectingField);
  const earlyCollection =
    collecting ||
    input.state === "address_collection" ||
    input.state === "pincode_collection";

  const incomingArea = cleanArea(input.extracted.area);
  const incomingPin = input.extracted.pincode ?? null;
  const hasKnownLocation = Boolean(input.current.area || input.current.pincode);

  if (hasKnownLocation && incomingArea && !sameNorm(incomingArea, input.current.area)) {
    return true;
  }
  if (hasKnownLocation && incomingPin && !sameNorm(incomingPin, input.current.pincode)) {
    return true;
  }
  if (
    hasKnownLocation &&
    !earlyCollection &&
    (incomingArea ||
      incomingPin ||
      (input.extracted.houseNumber && input.extracted.buildingName) ||
      (input.extracted.addressLine && hasVisitAddressDetails(input.extracted.addressLine)))
  ) {
    return true;
  }
  return false;
}

export function resolveServiceAreaStatus(input: {
  area?: string | null;
  pincode?: string | null;
  invalidPincode?: string | null;
}): LocationServiceStatus {
  if (input.invalidPincode && !input.pincode) return "invalid_pin";
  const pin = input.pincode?.trim() || null;
  if (pin) {
    const check = validateMaharashtraPincode(pin);
    if (check.reason === "invalid_format") return "invalid_pin";
    if (check.reason === "not_maharashtra") return "not_maharashtra";
    if (check.valid && !isHomigoServiceAreaPincode(pin)) return "outside";
    const area = input.area?.trim() || null;
    if (area && check.valid) {
      const combo = validateAreaAndPincode({ area, pincode: pin });
      if (combo.reason === "area_mismatch") return "mismatch";
    }
    if (check.valid && isHomigoServiceAreaPincode(pin)) {
      return area && !isSpecificArea(area) ? "incomplete" : "valid";
    }
  }
  return "incomplete";
}

export function currentLocationFromParts(input: {
  area?: string | null;
  pincode?: string | null;
  addressLine?: string | null;
  flatNumber?: string | null;
  buildingName?: string | null;
}): CurrentLocation {
  const area = !pending(input.area) && isSpecificArea(input.area) ? String(input.area).trim() : null;
  const pincode = !pending(input.pincode) ? String(input.pincode ?? "").trim() || null : null;
  return {
    area,
    pincode,
    addressLine: !pending(input.addressLine) ? String(input.addressLine).trim() : null,
    flatNumber: !pending(input.flatNumber) ? String(input.flatNumber).trim() : null,
    buildingName: !pending(input.buildingName) ? String(input.buildingName).trim() : null,
    serviceAreaStatus: resolveServiceAreaStatus({ area, pincode }),
  };
}

export function locationFingerprint(location: CurrentLocation): string {
  return [
    normalizeLocation(location.area ?? ""),
    normalizeLocation(location.pincode ?? ""),
    normalizeLocation(location.flatNumber ?? ""),
    normalizeLocation(location.buildingName ?? ""),
  ].join("|");
}

export function matchingLocationKey(location: CurrentLocation): string {
  return `${normalizeLocation(location.area ?? "")}|${normalizeLocation(location.pincode ?? "")}`;
}

function isHomigoCityName(area: string | null): boolean {
  return isHomigoServiceAreaName(area);
}

export function mergeCurrentLocation(input: {
  current: CurrentLocation;
  incoming: ExtractedBookingIntent;
  text: string;
  isCorrection: boolean;
}): LocationMergeResult {
  const empty: LocationMergeResult = {
    current: input.current,
    changed: false,
    matchingKeyChanged: false,
    replacedFields: [],
    clearedFields: [],
    insufficient: false,
    askFor: null,
    persist: {},
    invalidPincode: false,
    notMaharashtraPincode: false,
    pincodeAreaMismatch: false,
    outsideServiceArea: false,
  };

  if (looksLikeNonBookingChatter(input.text) && !messageHasLocationPayload(input.incoming)) {
    return empty;
  }

  const savedPin = input.current.pincode?.trim() || "";
  if (
    looksLikePincodeAlreadyProvided(input.text) &&
    savedPin &&
    isHomigoServiceAreaPincode(savedPin)
  ) {
    return empty;
  }

  let incomingArea = cleanArea(input.incoming.area);
  if (incomingArea && isNonLocalityWord(incomingArea)) {
    incomingArea = null;
  }
  const incomingPin = input.incoming.pincode?.trim() || null;
  const incomingInvalid = input.incoming.invalidPincode?.trim() || null;
  const incomingFlat = cleanFlat(input.incoming.houseNumber);
  const incomingBuilding = cleanBuilding(input.incoming.buildingName);
  if (
    incomingArea &&
    incomingBuilding &&
    (sameNorm(incomingArea, incomingBuilding) ||
      incomingBuilding.toLowerCase().includes(incomingArea.toLowerCase()))
  ) {
    incomingArea = null;
  }
  const incomingAddress =
    input.incoming.addressLine &&
    !isMeaninglessAddressInput(input.incoming.addressLine) &&
    hasVisitAddressDetails(input.incoming.addressLine)
      ? input.incoming.addressLine.trim()
      : null;

  const hasIncoming = Boolean(
    incomingArea ||
      incomingPin ||
      incomingInvalid ||
      incomingFlat ||
      incomingBuilding ||
      incomingAddress,
  );

  if (!hasIncoming) {
    if (
      input.isCorrection &&
      !looksLikeNonBookingChatter(input.text) &&
      !looksLikePincodeAlreadyProvided(input.text)
    ) {
      return { ...empty, insufficient: true, askFor: "address_line" };
    }
    return empty;
  }

  if (incomingInvalid && !incomingPin) {
    const nextArea =
      incomingArea && !sameNorm(input.current.area, incomingArea)
        ? incomingArea
        : input.current.area;
    const areaChanged = incomingArea && !sameNorm(input.current.area, incomingArea);
    return {
      ...empty,
      current: {
        ...input.current,
        area: nextArea,
      },
      changed: Boolean(areaChanged),
      matchingKeyChanged: Boolean(areaChanged),
      replacedFields: areaChanged ? ["area"] : [],
      persist: areaChanged && nextArea ? { area: nextArea } : {},
      invalidPincode: true,
      askFor: "pincode",
    };
  }

  let area = isServiceLikeLocationToken(input.current.area ?? "") ? null : input.current.area;
  let pincode = input.current.pincode;
  let addressLine = input.current.addressLine;
  let flat = input.current.flatNumber;
  let building = isServiceLikeLocationToken(input.current.buildingName ?? "")
    ? null
    : input.current.buildingName;
  const replaced: string[] = [];
  const cleared: string[] = [];

  if (incomingPin) {
    const pinCheck = validateMaharashtraPincode(incomingPin);
    if (pinCheck.reason === "invalid_format") {
      return { ...empty, invalidPincode: true, askFor: "pincode" };
    }
    if (pinCheck.reason === "not_maharashtra") {
      if (!sameNorm(pincode, incomingPin)) {
        pincode = incomingPin;
        replaced.push("pincode");
        if (area && isHomigoCityName(area) && !incomingArea) {
          area = null;
          cleared.push("area");
        }
      }
    } else if (!sameNorm(pincode, incomingPin)) {
      pincode = incomingPin;
      replaced.push("pincode");
    }
  }

  if (incomingArea) {
    const canonicalIncoming = incomingArea;
    if (!sameNorm(area, canonicalIncoming)) {
      area = canonicalIncoming;
      replaced.push("area");
    }
    // A first area, or a restated area, must not delete a PIN that still
    // belongs there. Clear only when this locality cannot use the saved PIN.
    if (!incomingPin && pincode) {
      const combo = validateAreaAndPincode({ area: canonicalIncoming, pincode });
      const homigoAreaRejectsSavedPin =
        isHomigoServiceAreaName(canonicalIncoming) && !isHomigoServiceAreaPincode(pincode);
      if (combo.reason === "area_mismatch" || homigoAreaRejectsSavedPin) {
        pincode = null;
        cleared.push("pincode");
      }
    }
  }

  if (area && pincode) {
    const combo = validateAreaAndPincode({ area, pincode });
    if (combo.reason === "area_mismatch") {
      if (incomingPin && !incomingArea) {
        area = null;
        cleared.push("area");
      } else if (incomingArea && !incomingPin) {
        pincode = null;
        cleared.push("pincode");
      }
    }
  }

  const incomingReplacesVisit =
    Boolean(incomingAddress) ||
    Boolean(incomingFlat && incomingBuilding) ||
    Boolean(incomingFlat && incomingPin && incomingArea);

  if (incomingReplacesVisit) {
    if (incomingFlat) {
      if (!sameNorm(flat, incomingFlat)) replaced.push("flat");
      flat = incomingFlat;
    }
    if (!sameNorm(building, incomingBuilding)) replaced.push("building");
    building = incomingBuilding;
  } else {
    if (incomingFlat && !sameNorm(flat, incomingFlat)) {
      flat = incomingFlat;
      replaced.push("flat");
    }
    if (incomingBuilding && !sameNorm(building, incomingBuilding)) {
      building = incomingBuilding;
      replaced.push("building");
    }
  }

  if (incomingAddress) {
    addressLine = mergeAddressLine(null, incomingAddress, { area, pincode });
    replaced.push("address");
  } else if (
    flat &&
    building &&
    (replaced.includes("flat") ||
      replaced.includes("building") ||
      replaced.includes("area") ||
      replaced.includes("pincode") ||
      cleared.includes("pincode") ||
      cleared.includes("area"))
  ) {
    addressLine = mergeAddressLine(null, `Flat ${flat}, ${building}`, {
      area,
      pincode,
    });
    if (addressLine) replaced.push("address");
  }

  const status = resolveServiceAreaStatus({
    area,
    pincode,
    invalidPincode: incomingInvalid,
  });

  const next: CurrentLocation = {
    area,
    pincode: status === "invalid_pin" ? input.current.pincode : pincode,
    addressLine,
    flatNumber: flat,
    buildingName: building,
    serviceAreaStatus: status,
  };

  if (status === "outside" || status === "not_maharashtra" || status === "mismatch") {
    // Rejected PIN is current for this booking but not authoritative persist.
    next.pincode = pincode;
  }

  const persist: LocationPersistPatch = {};
  if (replaced.includes("area") || cleared.includes("area")) {
    persist.area = area;
  }
  if (replaced.includes("pincode") || cleared.includes("pincode")) {
    if (pincode && isHomigoServiceAreaPincode(pincode) && status !== "mismatch") {
      persist.pincode = pincode;
    } else {
      persist.pincode = null;
    }
  } else if (
    replaced.includes("area") &&
    pincode &&
    isHomigoServiceAreaPincode(pincode) &&
    status !== "mismatch" &&
    status !== "outside" &&
    status !== "not_maharashtra"
  ) {
    persist.pincode = pincode;
  }
  if (replaced.includes("flat")) persist.flat_number = flat;
  if (replaced.includes("building")) persist.building_name = building;
  if (
    replaced.includes("address") &&
    addressLine &&
    status !== "outside" &&
    status !== "not_maharashtra" &&
    status !== "mismatch"
  ) {
    persist.address_line = addressLine;
  }

  const changed =
    locationFingerprint(next) !== locationFingerprint(input.current) ||
    next.serviceAreaStatus !== input.current.serviceAreaStatus;
  const matchingKeyChanged = matchingLocationKey(next) !== matchingLocationKey(input.current);

  let askFor: LocationAskField | null = null;
  if (status === "mismatch") askFor = "pincode";
  else if (status === "invalid_pin") askFor = "pincode";
  else if (status === "incomplete" && !area) askFor = "area";
  else if (status === "incomplete" && !pincode) askFor = "pincode";
  else if ((status === "incomplete" || status === "valid") && (!flat || !building)) {
    askFor = "address_line";
  }

  return {
    current: next,
    changed,
    matchingKeyChanged,
    replacedFields: replaced,
    clearedFields: cleared,
    insufficient: false,
    askFor,
    persist,
    invalidPincode: status === "invalid_pin",
    notMaharashtraPincode: status === "not_maharashtra",
    pincodeAreaMismatch: status === "mismatch",
    outsideServiceArea: status === "outside" || status === "not_maharashtra",
  };
}

export function locationChangeLockedMessage(lang: "en" | "hi" | "mr"): string {
  return {
    en: "This booking is already confirmed or in payment. The address cannot be changed now.",
    hi: "यह बुकिंग पहले ही कन्फर्म है या पेमेंट में है। अभी पता नहीं बदला जा सकता।",
    mr: "ही बुकिंग आधीच कन्फर्म आहे किंवा पेमेंटमध्ये आहे. आत्ता पत्ता बदलता येणार नाही.",
  }[lang];
}

export function isPaymentOrAssignmentLocked(input: {
  conversationState?: string | null;
  bookingStatus?: string | null;
  paymentStatus?: string | null;
}): boolean {
  const state = String(input.conversationState ?? "");
  if (
    state === "payment_pending" ||
    state === "booking_confirmed" ||
    state === "service_completion" ||
    state === "service_in_progress" ||
    state === "completed"
  ) {
    return true;
  }
  const payment = String(input.paymentStatus ?? "").toLowerCase();
  if (payment === "paid" || payment === "completed") return true;
  const booking = String(input.bookingStatus ?? "").toLowerCase();
  return booking === "completed" || booking === "in_progress";
}
