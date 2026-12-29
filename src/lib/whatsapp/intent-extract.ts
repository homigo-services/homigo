import {
  looksLikeAddressChangeIntent,
  looksLikeAddressMetaIntent,
  looksLikeAddressNotYetProvided,
  looksLikeArrivalOrStatusQuestion,
  looksLikeProblemDescription,
  looksLikePincodeAlreadyProvided,
  looksLikePromotionalIcebreaker,
  looksLikeUnspecifiedServiceChange,
  stripAddressMetaPhrases,
} from "./address-change-intent";
import type { ServiceMenuEntry } from "./service-menu";
import { isGreeting, looksLikeStandaloneNewBookingStart } from "./parser";
import {
  extractBuildingName,
  extractLooseHouseNumber,
  extractSpecificArea,
  hasVisitAddressDetails,
  isBuildingLike,
  isConversationalLocationToken,
  isGibberishToken,
  isMeaninglessAddressInput,
  isServiceLikeLocationToken,
  isSpecificArea,
  isSuspiciousAddressToken,
  normalizeLocation,
  looksLikeAddressPayload,
  prettyArea,
  BROAD_LOCATION_NAMES,
} from "./address-validate";
import {
  getHomigoServiceAreaCity,
  isHomigoServiceAreaName,
  normalizePalgharArea,
} from "./pincode-validate";
import {
  addDaysIso,
  isValidIndianPincode,
  isWithinBookingWindow,
  parseBookingDateSelection,
  TIME_SLOTS,
  todayIso,
  tomorrowIso,
  type TimeSlotOption,
} from "./slots";

export type YesNoIntent = "yes" | "no";

export interface ExtractedBookingIntent {
  area?: string;
  pincode?: string;
  invalidPincode?: string;
  addressLine?: string;
  landmark?: string;
  houseNumber?: string;
  buildingName?: string;
  areaTooBroad?: boolean;
  serviceIndex?: number;
  serviceName?: string;
  dateIso?: string;
  slot?: TimeSlotOption;
  yesNo?: YesNoIntent;
  isCorrection?: boolean;
  hasLocation?: boolean;
  hasSchedule?: boolean;
  hasService?: boolean;
}

const SERVICE_ALIASES: Array<{ name: string; pattern: RegExp }> = [
  {
    name: "AC Technician",
    pattern:
      /\b(ac\s*techni[cs][ia]n|ac\s*installation|ac\s*repair|ac\s*service|ac\s*wala|ac\s*wale|ac\s*wali|ac\s*guy|ac\s*check|\bac\b)\b|एसी|ए\.?\s*सी/i,
  },
  { name: "Electrician", pattern: /\b(electrician|electric|wiring)\b|इलेक्ट्रीशियन|विज/i },
  { name: "Plumber", pattern: /\b(plumber|plumbing|nall|nal)\b|प्लंबर|नळ/i },
  { name: "Carpenter", pattern: /\b(carpenter|carpentry)\b|सुतार|कारपेंटर/i },
  { name: "Motor Technician", pattern: /\b(motor\s*techni[cs][ia]n|motor\s*repair|\bmotor\b)\b|मोटर/i },
  {
    name: "Geyser Service & Repair",
    pattern: /\b(geyser|geyser\s*repair|geyser\s*service)\b|गीझर|गीजर/i,
  },
  { name: "Maid", pattern: /\b(maid|housemaid|house\s*maid|house\s*cleaning|home\s*cleaning|bathroom\s*cleaning|sofa\s*cleaning|ghar\s+clean|cleaning)\b|झाडू|सफाई|कामवाली/i },
];

/** Non-Palghar locality typos only. Palghar aliases live in normalizePalgharArea(). */

const CHATTER_ONLY_RE =
  /^(thanks|thank you|thx|thanx|good morning|good afternoon|good evening|hello how are you|hi how are you|hey how are you|i don't understand|i dont understand|i do not understand|don't understand|dont understand|asdfgh|asdfg|asdf|qwerty|qwert|xyz|qbcd)[!.?]*$/i;

const SOFT_CONFIRM_YES_RE =
  /^(ok|okay|k|kk|sure|that's fine|thats fine|that is fine|perfect|fine|chalega|barobar|theek|thik|go ahead|yes go ahead)[!.?]*$/i;

const MENU_NUMBER_STATES = new Set([
  "language_selection",
  "service_selection",
  "date_selection",
  "slot_selection",
  "rate_card_confirmation",
  "worker_assignment",
]);

const HESITANT_YES_RE = /\b(maybe|perhaps|not sure|i think|might)\b/i;

export type ExtractYesNoOptions = {
  /** Treat ok/okay/sure as yes only when the current step is a confirmation. */
  preferConfirm?: boolean;
};

function normalizeMatchText(text: string): string {
  return text
    .trim()
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "")
    .replace(/\bpin\s*code\b/gi, "pincode")
    .replace(/\badress\b/gi, "address")
    .replace(/\btechnican\b/gi, "technician")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeConfirmText(text: string): string {
  return normalizeMatchText(text)
    .replace(/[,]+/g, " ")
    .replace(/[.)!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function resolveAreaAlias(value: string): string {
  return normalizePalgharArea(value) ?? prettyArea(value);
}

export function looksLikeNonBookingChatter(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/https?:\/\//i.test(trimmed) || /\bwww\./i.test(trimmed)) return true;
  if (
    trimmed.length > 160 &&
    !/\d{6}/.test(trimmed) &&
    !/\b(flat|house|building|society|residency|palghar|pin|pincode)\b/i.test(trimmed)
  ) {
    return true;
  }
  if (/^\d{4,7}$/.test(trimmed)) return false;
  if (isGreeting(trimmed)) return true;
  if (looksLikePromotionalIcebreaker(trimmed)) return true;
  if (looksLikeStandaloneNewBookingStart(trimmed)) return true;
  if (CHATTER_ONLY_RE.test(trimmed)) return true;
  if (isGibberishToken(trimmed) && !/\d{5,}/.test(trimmed)) return true;
  return false;
}

/** Entire message is Yes/No. Does not treat menu 1/2 or "address … yes" as confirmation. */
export function extractWholeMessageYesNo(
  text: string,
  options: ExtractYesNoOptions = {},
): YesNoIntent | undefined {
  const normalized = normalizeConfirmText(text);
  if (!normalized || normalized === "1" || normalized === "2") return undefined;
  if (HESITANT_YES_RE.test(normalized)) return undefined;

  if (options.preferConfirm && SOFT_CONFIRM_YES_RE.test(normalized)) {
    return "yes";
  }

  if (
    /^(yes|y|yeah|yep|correct|right|accept|confirm|confirmed|book it|yes book it|ho|haan|haa|han|ha|kara|yes please|haan please|i agree|use this|same address|continue|previous|use previous address|that's fine|thats fine|that is fine|karun taka|book kara|tech theva|thech theva|ho tech|ho thech|haan thech|yes that|yes that one)$/i.test(
      normalized,
    )
  ) {
    return "yes";
  }
  if (/^(हो|होय|हाँ|हां|ठीक आहे|ठीक है|करा|बरोबर|वापरा|हो करा)$/u.test(normalized)) {
    return "yes";
  }
  if (/^(no|n|nope|nah|nahi|naahi|cancel|reject|wrong|edit|not now|thamba|stop|too expensive|nako ata|not this)$/i.test(normalized)) {
    return "no";
  }
  if (/^(नाही|नको|नहीं|नही)$/u.test(normalized)) {
    return "no";
  }
  if (
    !/\d{5,}/.test(normalized) &&
    !/\bflat\b/i.test(normalized) &&
    /हो करा|हो वापरा|तोच address|हा address|मागचा address|पिछला address|use previous address|same address|use this address/u.test(
      normalized,
    )
  ) {
    return "yes";
  }
  return undefined;
}

export function extractYesNo(
  text: string,
  options: ExtractYesNoOptions = {},
): YesNoIntent | undefined {
  const whole = extractWholeMessageYesNo(text, options);
  if (whole) return whole;

  const normalized = normalizeConfirmText(text);
  if (!normalized) return undefined;
  if (HESITANT_YES_RE.test(normalized)) return undefined;

  if (options.preferConfirm && SOFT_CONFIRM_YES_RE.test(normalized)) {
    return "yes";
  }

  if (
    /^(1|yes|y|yeah|yep|correct|right|accept|confirm|confirmed|book it|yes book it|ho|haan|haa|han|ha|kara|yes please|i agree|use this|same address|continue|previous|use previous address|that's fine|thats fine|that is fine|karun taka|book kara|tech theva|thech theva|ho tech|ho thech|haan thech|yes that|yes that one)$/i.test(
      normalized,
    )
  ) {
    return "yes";
  }
  if (/^(हो|होय|हाँ|हां|ठीक आहे|ठीक है|करा|बरोबर|वापरा|हो करा)$/u.test(normalized)) {
    return "yes";
  }
  if (
    /\b(yes please|yes book it|i agree|yes|yeah|accept|confirm|book it|haan|haa|han|ho|use this|same address|continue|use previous address|previous address|karun taka|book kara|tech theva)\b/i.test(
      normalized,
    )
  ) {
    return "yes";
  }
  if (/हो वापरा|तोच address|हा address|ठीक आहे|हो करा|बरोबर|मागचा address|पिछला address/u.test(normalized)) {
    return "yes";
  }

  if (/^(2|no|n|nope|nah|nahi|naahi|cancel|reject|wrong|edit|not now|thamba|stop|too expensive|nako ata|not this)$/i.test(normalized)) {
    return "no";
  }
  if (/^(नाही|नको|नहीं|नही)$/u.test(normalized)) {
    return "no";
  }
  if (
    /\b(no|nahi|cancel|reject|change address|different address|new address|another address|not now|too expensive|mala nahi pahije)\b/i.test(
      normalized,
    )
  ) {
    return "no";
  }
  if (/नवीन पत्ता|दुसरा address|दुसरा|नको|नया address/u.test(normalized)) {
    return "no";
  }

  return undefined;
}

function extractPincodes(text: string): { valid?: string; invalid?: string } {
  const sixValid = text.match(/\b([1-9]\d{5})\b/);
  if (sixValid && isValidIndianPincode(sixValid[1])) {
    return { valid: sixValid[1] };
  }
  const leadingZero = text.match(/\b(0\d{5})\b/);
  if (leadingZero) return { invalid: leadingZero[1] };
  const five = text.match(/\b(\d{5})\b/);
  if (five) return { invalid: five[1] };
  const seven = text.match(/\b(\d{7})\b/);
  if (seven) return { invalid: seven[1] };
  const sixInvalid = text.match(/\b(\d{6})\b/);
  if (sixInvalid && !isValidIndianPincode(sixInvalid[1])) {
    return { invalid: sixInvalid[1] };
  }
  const mixed = text.match(/\b(\d{2,3}[a-z]\d{2,4})\b/i);
  if (mixed?.[1]) return { invalid: mixed[1] };
  return {};
}

function resolveMenuService(
  name: string,
  menu: ServiceMenuEntry[],
): { index?: number; name?: string } {
  const lower = name.toLowerCase();
  const match = menu.find(
    (entry) =>
      entry.name.toLowerCase() === lower ||
      String(entry.catalogName ?? "").toLowerCase() === lower,
  );
  return { index: match?.index, name: match?.name ?? name };
}

function extractContextualService(
  text: string,
  state: string,
  menu: ServiceMenuEntry[],
): { index?: number; name?: string } {
  const awaitingService =
    state === "service_selection" ||
    state === "language_selection" ||
    state === "";
  if (!awaitingService) return {};

  const normalized = normalizeConfirmText(text);
  if (!normalized) return {};

  if (
    /^(ac|ac wala|ac wale|ac wali|ac guy|ac repair|ac technician|ac technican|ac installation \/ repair|ac installation\/repair)$/i.test(
      normalized,
    )
  ) {
    return resolveMenuService("AC Technician", menu);
  }
  if (/^(geyser|geyser repair|geyser service & repair|geyser service and repair)$/i.test(normalized)) {
    return resolveMenuService("Geyser Service & Repair", menu);
  }
  return {};
}

const BOOK_VERB_HINT =
  /\b(pahije|chahiye|need|want|book|booking|karaycha|karaychi|hava|havi|पाहिजे|चाहिए)\b/i;

function extractService(
  text: string,
  menu: ServiceMenuEntry[],
  allowIndex: boolean,
  state = "",
): { index?: number; name?: string } {
  const trimmed = text.trim();
  const hasBookVerb = BOOK_VERB_HINT.test(trimmed);
  if (allowIndex && /^\d{1,2}$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    const byIndex = menu.find((entry) => entry.index === n);
    if (byIndex) return { index: byIndex.index, name: byIndex.name };
  }

  const matchText = normalizeMatchText(text);
  const lower = matchText.toLowerCase();
  for (const entry of menu) {
    if (entry.name && lower.includes(entry.name.toLowerCase())) {
      return { index: entry.index, name: entry.name };
    }
  }
  for (const alias of SERVICE_ALIASES) {
    if (alias.pattern.test(matchText) || alias.pattern.test(text)) {
      return resolveMenuService(alias.name, menu);
    }
  }
  if (looksLikeAddressPayload(trimmed) && !hasBookVerb) {
    return {};
  }
  return extractContextualService(text, state, menu);
}

function weekdayIso(text: string, now = new Date()): string | undefined {
  const patterns: Array<{ day: number; re: RegExp }> = [
    { day: 0, re: /\b(sunday|रविवार|रविवारी)\b/i },
    { day: 1, re: /\b(monday|सोमवार|सोमवारी)\b/i },
    { day: 2, re: /\b(tuesday|मंगळवार|मंगलवार)\b/i },
    { day: 3, re: /\b(wednesday|बुधवार|बुधवारी)\b/i },
    { day: 4, re: /\b(thursday|गुरुवार|गुरुवारी)\b/i },
    { day: 5, re: /\b(friday|शुक्रवार|शुक्रवारी)\b/i },
    { day: 6, re: /\b(saturday|शनिवार|शनिवारी|shanivar)\b/i },
  ];
  const hit = patterns.find((row) => row.re.test(text));
  if (!hit) return undefined;
  const today = todayIso(now);
  for (let add = 0; add <= 7; add += 1) {
    const iso = addDaysIso(today, add);
    const probe = new Date(`${iso}T06:00:00+05:30`);
    if (probe.getDay() === hit.day && isWithinBookingWindow(iso, now)) return iso;
  }
  return undefined;
}

function extractDate(text: string, allowMenuNumber: boolean): string | undefined {
  const trimmed = text.trim();
  if (allowMenuNumber && /^(1|2)$/.test(trimmed)) {
    return parseBookingDateSelection(trimmed) ?? undefined;
  }

  const weekday = weekdayIso(text);
  if (weekday) return weekday;

  if (/\b(today|aaj)\b|आज/i.test(text)) return todayIso();
  if (/\b(parwa|parvaa|day after tomorrow)\b|परवा/i.test(text)) {
    const iso = addDaysIso(todayIso(), 2);
    if (isWithinBookingWindow(iso)) return iso;
  }
  const rejectsTomorrow =
    (/\b(udya|udyaa|tomorrow|tommorow|tomorow)\b|उद्या|कल/i.test(text) &&
    /\b(नको|nako|nahi|नही|नहीं|not)\b/i.test(text));
  if (!rejectsTomorrow && /\b(tomorrow|tommorow|tomorow|udya|udyaa)\b|उद्या|कल/i.test(text)) {
    return tomorrowIso();
  }
  const embedded = text.match(/\b(\d{1,2}[-/]\d{1,2}[-/]\d{4})\b/);
  if (embedded) return parseBookingDateSelection(embedded[1]) ?? undefined;
  if (/^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(trimmed)) {
    return parseBookingDateSelection(trimmed) ?? undefined;
  }
  return undefined;
}

function extractSlot(text: string, allowMenuNumber: boolean): TimeSlotOption | undefined {
  const trimmed = text.trim();
  if (allowMenuNumber && /^[1-6]$/.test(trimmed)) {
    return TIME_SLOTS.find((slot) => slot.index === Number.parseInt(trimmed, 10));
  }

  const morning = /\b(morning|sakali|sakal)\b|सकाळी|सकाळ|सुबह/i.test(text);
  const afternoon = /\b(afternoon|dupari)\b|दुपारी|दुपार|दोपहर/i.test(text);
  const evening = /\b(evening|sandhyakal)\b|संध्याकाळी|संध्याकाळ|शाम/i.test(text);

  const range = text.match(
    /\b(\d{1,2})\s*(?:te|to|:|-|–)\s*(\d{1,2})\b/i,
  );
  if (range) {
    const start = Number.parseInt(range[1], 10);
    const matched = TIME_SLOTS.find(
      (s) => s.startHour === start || (start >= s.startHour && start < s.endHour),
    );
    if (matched) return matched;
  }

  const corrected = text.match(
    /\b(?:nahi|nako|not|instead)\s+(\d{1,2})(?::(\d{2}))?\s*(?:am|pm|vajta|vaje|waajta|वाजता|la)?\b/i,
  );

  const clock = text.match(
    /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i,
  );
  const spoken = text.match(
    /\b(\d{1,2})(?::(\d{2}))?\s*(?:vajta|vaje|waajta|वाजता|o'?clock|la)\b|(\d{1,2})\s*ला/iu,
  );
  const atHour = text.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\b/i);

  let hour: number | undefined;
  if (corrected?.[1]) {
    hour = Number.parseInt(corrected[1], 10);
  } else if (clock) {
    hour = Number.parseInt(clock[1], 10);
    const meridiem = clock[3]?.toLowerCase();
    if (meridiem === "pm" && hour < 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
  } else if (spoken && !/^\d{1,2}$/.test(trimmed)) {
    hour = Number.parseInt(spoken[1] || spoken[3], 10);
    if (evening && hour <= 7) hour += 12;
    else if (afternoon && hour <= 4) hour += 12;
    else if (morning && hour === 12) hour = 0;
    else if (!morning && !afternoon && !evening && hour <= 7) {
      hour += 12;
    }
  } else if (
    atHour &&
    !/^\d{1,2}$/.test(trimmed) &&
    /\b(today|tomorrow|tommorow|tomorow|udya|udyaa|aaj|parwa|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b|आज|उद्या|परवा/i.test(
      text,
    )
  ) {
    hour = Number.parseInt(atHour[1], 10);
    if (evening && hour <= 7) hour += 12;
    else if (afternoon && hour <= 4) hour += 12;
    else if (morning && hour === 12) hour = 0;
  } else if ((morning || afternoon || evening) && !/^\d{1,2}$/.test(trimmed)) {
    const nearby = text.match(/\b(\d{1,2})\b/);
    if (nearby && !isValidIndianPincode(nearby[1])) {
      hour = Number.parseInt(nearby[1], 10);
      if (evening && hour <= 7) hour += 12;
      else if (afternoon && hour <= 4) hour += 12;
      else if (morning && hour === 12) hour = 0;
    }
  }

  if (hour != null && Number.isFinite(hour)) {
    const slot = TIME_SLOTS.find((s) => hour! >= s.startHour && hour! < s.endHour);
    if (slot) return slot;
  }

  if (morning) return TIME_SLOTS.find((s) => s.index === 1) ?? TIME_SLOTS[0];
  if (afternoon) return TIME_SLOTS.find((s) => s.index === 3);
  if (evening) return TIME_SLOTS.find((s) => s.index === 5);
  return undefined;
}

function stripClockAndSlotTokens(text: string): string {
  return text
    .replace(/\b(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi, " ")
    .replace(/\b\d{1,2}(?::\d{2})?\s*(?:vajta|vaje|waajta|वाजता|o'?clock)\b/gi, " ")
    .replace(/(\d{1,2})\s*ला/gu, " ")
    .replace(/\b\d{1,2}\s*(?:te|to|-|–)\s*\d{1,2}\b/gi, " ")
    .replace(
      /\b(?:sakali|sakal|morning|afternoon|dupari|evening|sandhyakal|सकाळी|सकाळ|सुबह|दुपारी|संध्याकाळी)\s+\d{1,2}\b/gi,
      " ",
    )
    .replace(/\b(?:at|@)\s+\d{1,2}\b/gi, " ");
}

function houseLooksLikeSlotHour(
  house: string,
  slot: TimeSlotOption | undefined,
): boolean {
  if (!slot) return false;
  const spoken = Number.parseInt(house, 10);
  if (!Number.isFinite(spoken)) return false;
  return (
    spoken === slot.startHour ||
    spoken === slot.endHour ||
    spoken === slot.startHour - 12 ||
    spoken === slot.endHour - 12 ||
    (slot.startHour === 0 && spoken === 12)
  );
}

function extractLandmark(text: string): string | undefined {
  const match = text.match(/\b(?:near|landmark|जवळ)\s+([^,.\n]+)/i);
  const value = match?.[1]?.trim();
  return value && value.length >= 3 ? value.replace(/\s+/g, " ") : undefined;
}

export function looksLikeFullAddress(text: string): boolean {
  return hasVisitAddressDetails(text);
}

function extractArea(text: string): { area?: string; broadOnly: boolean } {
  return extractSpecificArea(text);
}

const AREA_NOISE_RE =
  /\b(mala|mujhe|mera|mere|main|mein|maza|maze|majha|maja|udya|udyaa|maid|pahije|chahiye|havi|hava|aahe|ahe|hai|hoon|hun|sakali|sakal|vajta|vaje|waajta|tomorrow|today|aaj|morning|evening|afternoon|electrician|plumber|carpenter|cleaning|technician|technican|repair|dupari|sandhyakal|please|need|want|stay|live|rehti|rehta|rahti|rahta|karwana|karvana|kharab|theek|problem|check|someone|guy|wala|wale|wali|city|sunday|monday|tuesday|wednesday|thursday|friday|saturday|available|online|payment|cash|upi|gpay|service|services|pay|paid|razorpay|google|phonepe|paytm|bhim|karaycha|karayche|karaychi)\b|सकाळ|सुबह|उद्या|पाहिजे|चाहिए|प्लंबर|इलेक्ट्रीशियन|सुतार|कारपेंटर|मोटर|एसी|खराब|ठीक|करवाना|झाला|वाला|वाले|वाली|मुझे|माझा|मला|राहते|राहतो|आहे|है/i;

function isGoodAreaLabel(value: string): boolean {
  if (!isSpecificArea(value) || isGibberishToken(value)) return false;
  if (isServiceLikeLocationToken(value)) return false;
  if (/^(number|num|plat|plot|gone|building|bldg|wing|pin|pincode)$/i.test(value.trim())) {
    return false;
  }
  if (AREA_NOISE_RE.test(value)) return false;
  if (/^\d/.test(value)) return false;
  if (BROAD_AREA_WORDS.has(value.toLowerCase())) return false;
  if (isBuildingLike(value)) return false;
  return true;
}

const BROAD_AREA_WORDS = new Set(
  BROAD_LOCATION_NAMES.flatMap((name) => name.split(/\s+/)),
);
const AREA_TOKEN_STOP =
  /^(i|me|my|need|want|please|the|for|and|with|from|this|that|have|haven'?t|has|had|did|didn'?t|not|yet|still|send|book|just|also|near|only|some|any|flat|plat|plot|house|apartment|sample|society|building|bldg|wing|number|num|gone|how|what|why|when|where|which|who|are|you|your|actually|maybe|random|here|there|about|stay|live|come|check|someone|understand|hello|thanks|thank|good|morning|city|pin|pincode|address|adress|location|at|in|repair|wala|wale|wali|entered|wrong|gave|given|give|earlier|instead|correct|sorry|change|update|edit|ajun|dilach|dila|diya|diye|nahi|nahin|nahiye|karaycha|karayche|karaychi|karaych|badla|badlaycha|mla|mala|maza|maze|majha|maja|abhi|weather|tomorrow|madhe|madhye|मध्ये|में|ला|आहे|वाला|वाले|वाली|करवाना|झाला|मुझे|माझा|मला|मेरा|मेरे|मैं|मी|पिनकोड|पिन|अजून|दिला|दिलाच|दिया|द्यायचा|द्यायची|नवीन|चुकीचा|नाही|नही|नहीं|available|online|payment|cash|upi|gpay|service|services|pay|paid|razorpay|google|phonepe|paytm|bhim|pathva|pathava|pathav|rahato|rahte|rahto|rehta|rehte|rahate|rahto|business|interested|learning|learn|company|information|details|product|offer|offers|click|website|whatsapp|message|messages|व्यवसाय|बद्दल|जाणून|घ्यायचे|घ्यायचं|अधिक|तुमच्या|तुमचा|नमस्कार|माहिती|kadhi|milel|milal|milega|yeil|yeto|vicharle|vicharla|aayega|aavega)$/i;

function pickSpecificAreaToken(text: string): string | undefined {
  const words = text
    .replace(/[.,]/g, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter(Boolean);
  let last: string | undefined;
  for (const word of words) {
    const lower = word.toLowerCase();
    if (AREA_NOISE_RE.test(word) || AREA_TOKEN_STOP.test(word)) continue;
    if (isServiceLikeLocationToken(word)) continue;
    if (BROAD_AREA_WORDS.has(lower)) continue;
    if (isBuildingLike(word)) continue;
    if (isSuspiciousAddressToken(word)) continue;
    if (!/^[A-Za-z\u0900-\u097F]{4,}$/.test(word)) continue;
    if (!isSpecificArea(word) || isGibberishToken(word)) continue;
    last = resolveAreaAlias(word);
  }
  return last;
}

function extractLabeledArea(text: string): string | undefined {
  const match = text.match(
    /\b(?:area|locality|परिसर)\s+(?:is|aah[e]?|आहे)?\s*[:-]?\s*([A-Za-z\u0900-\u097F]+)/i,
  );
  const value = match?.[1]?.trim();
  if (!value || !isGoodAreaLabel(value)) return undefined;
  return resolveAreaAlias(value);
}

function areaAdjacentToPincode(text: string, pincode: string): string | undefined {
  const tokens = text
    .replace(/[.,]/g, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter(Boolean);
  const idx = tokens.indexOf(pincode);
  if (idx < 0) return undefined;
  const neighbors = [tokens[idx - 1], tokens[idx + 1]].filter(Boolean);
  for (const neighbor of neighbors) {
    if (isGoodAreaLabel(neighbor)) return resolveAreaAlias(neighbor);
  }
  return undefined;
}

function leftoverBuildingToken(
  text: string,
  known: { area?: string; pincode?: string; house?: string; building?: string },
): string | undefined {
  let leftover = text;
  if (known.pincode) leftover = leftover.replace(known.pincode, " ");
  if (known.house) leftover = leftover.replace(new RegExp(`\\b${known.house}\\b`, "i"), " ");
  if (known.area) leftover = leftover.replace(new RegExp(known.area, "gi"), " ");
  if (known.building) leftover = leftover.replace(new RegExp(known.building, "gi"), " ");
  leftover = leftover
    .replace(
      /\b(?:flat|house|door|plot|shop|office|room|apt|apartment|unit|villa|no|number|num|#|घर|फ्लॅट|फ्लैट)\b/giu,
      " ",
    )
    .replace(
      /\b(?:i\s+stay\s+at|i\s+live\s+at|stay\s+at|live\s+at|i\s+stay|i\s+live|rehti\s+hoon|rehta\s+hoon)\b/gi,
      " ",
    )
    .replace(AREA_NOISE_RE, " ")
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!leftover || extractWholeMessageYesNo(leftover) || isConversationalLocationToken(leftover)) {
    return undefined;
  }
  if (isMeaninglessAddressInput(leftover)) return undefined;

  const words = leftover
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => {
      if (!word) return false;
      if (
        (AREA_TOKEN_STOP.test(word) &&
          !/^(building|society|soc(?:iety)?|residency|tower|complex)$/i.test(word)) ||
        AREA_NOISE_RE.test(word)
      ) {
        return false;
      }
      if (BROAD_AREA_WORDS.has(word.toLowerCase())) return false;
      if (isConversationalLocationToken(word) || isGibberishToken(word)) return false;
      if (isSuspiciousAddressToken(word)) return false;
      if (isServiceLikeLocationToken(word)) return false;
      if (/^(gone|plat|plot|pin|number|num)$/i.test(word)) return false;
      return /^[A-Za-z\u0900-\u097F'.]{2,}$/.test(word);
    });

  if (words.length === 0) return undefined;

  const phrase =
    words.length === 1
      ? words[0]
      : words.join(" ");

  if (words.length === 1 && !/^[A-Za-z\u0900-\u097F]{4,}$/.test(words[0])) {
    return undefined;
  }
  if (!isSpecificArea(phrase) || isGibberishToken(phrase) || isSuspiciousAddressToken(phrase)) {
    return undefined;
  }
  if (isConversationalLocationToken(phrase)) return undefined;
  if (known.area && phrase.toLowerCase() === known.area.toLowerCase()) return undefined;
  return prettyArea(phrase);
}

export function extractBookingIntent(
  text: string,
  options: {
    menu?: ServiceMenuEntry[];
    state?: string;
    phase?: string;
    knownArea?: string | null;
    knownPincode?: string | null;
    collectingField?: string | null;
    awaitingNewLocation?: boolean;
  } = {},
): ExtractedBookingIntent {
  const raw = text.trim();
  const result: ExtractedBookingIntent = {};
  if (!raw) return result;

  const state = options.state ?? "";
  const phase = options.phase ?? "";
  const menu = options.menu ?? [];
  const preferConfirm =
    state === "rate_card_confirmation" ||
    phase === "confirm_saved_address" ||
    phase === "confirm_address_consistency" ||
    phase === "confirm_captured_address" ||
    phase === "confirm_service_change" ||
    phase === "awaiting_rate_confirmation" ||
    phase === "confirm_booking";

  const wholeYesNo = extractWholeMessageYesNo(raw, { preferConfirm });
  if (wholeYesNo) {
    result.yesNo = wholeYesNo;
    return result;
  }

  if (
    looksLikeNonBookingChatter(raw) ||
    looksLikePincodeAlreadyProvided(raw) ||
    looksLikeUnspecifiedServiceChange(raw) ||
    looksLikeArrivalOrStatusQuestion(raw)
  ) {
    return result;
  }

  const addressMeta = looksLikeAddressMetaIntent(raw);
  const addressNotYet = looksLikeAddressNotYetProvided(raw);
  const addressChangeOnly = looksLikeAddressChangeIntent(raw);
  if (addressNotYet || addressChangeOnly) {
    result.isCorrection = true;
  }
  const wholeIsMenuNumber = /^\d{1,2}$/.test(raw);
  const skipAddressNumbers =
    wholeIsMenuNumber &&
    (MENU_NUMBER_STATES.has(state) ||
      phase === "awaiting_rate_confirmation" ||
      phase === "confirm_saved_address" ||
      phase === "confirm_address_consistency" ||
      phase === "confirm_captured_address" ||
      phase === "confirm_service_change");
  const knownAreaValid = Boolean(options.knownArea && isSpecificArea(options.knownArea));
  const knownPincodeValid = Boolean(
    options.knownPincode && isValidIndianPincode(options.knownPincode),
  );
  const collectingVisit =
    options.collectingField === "address_line" ||
    (state === "address_collection" && knownAreaValid && knownPincodeValid);

  if (preferConfirm || !wholeIsMenuNumber) {
    const yesNo = extractYesNo(raw, { preferConfirm });
    if (yesNo) result.yesNo = yesNo;
  }

  const pins = extractPincodes(raw);
  if (pins.valid) result.pincode = pins.valid;
  if (pins.invalid) result.invalidPincode = pins.invalid;

  const allowServiceIndex = state === "service_selection" && wholeIsMenuNumber;
  const service = extractService(raw, menu, allowServiceIndex, state);
  if (service.name) {
    result.serviceName = service.name;
    result.serviceIndex = service.index;
    result.hasService = true;
  }

  const allowDateMenu = state === "date_selection" && wholeIsMenuNumber;
  const dateIso = extractDate(raw, allowDateMenu);
  if (dateIso) result.dateIso = dateIso;

  const allowSlotMenu = state === "slot_selection" && wholeIsMenuNumber;
  const slot = extractSlot(raw, allowSlotMenu);
  if (slot) result.slot = slot;

  result.hasSchedule = Boolean(result.dateIso || result.slot);
  result.hasLocation = Boolean(result.pincode || result.invalidPincode);

  const collectingPincode =
    options.collectingField === "pincode" || state === "pincode_collection";
  const pinDigitsRejected =
    collectingPincode && /^\d+$/.test(raw) && !result.pincode;
  if (pinDigitsRejected) {
    result.invalidPincode = result.invalidPincode ?? raw;
  }

  const landmark = extractLandmark(raw);
  if (landmark) result.landmark = landmark;

  const leftoverAfterMeta = addressMeta ? stripAddressMetaPhrases(raw) : raw;
  const leftoverAreaToken = leftoverAfterMeta.length >= 3 ? pickSpecificAreaToken(leftoverAfterMeta) : undefined;
  const skipConversationalArea =
    (addressNotYet || addressChangeOnly) &&
    !result.pincode &&
    !result.invalidPincode &&
    !leftoverAreaToken;
  const skipMetaVisitDetails =
    (addressNotYet || addressChangeOnly) &&
    leftoverAfterMeta.length < 4 &&
    !result.pincode &&
    !result.invalidPincode;

  if (!skipAddressNumbers && !pinDigitsRejected && !skipMetaVisitDetails) {
    if (
      looksLikeFullAddress(raw) &&
      !isMeaninglessAddressInput(raw) &&
      !addressMeta &&
      !result.hasService &&
      (!result.hasSchedule || Boolean(result.pincode || result.area))
    ) {
      result.addressLine = raw.replace(/\s+/g, " ").trim();
    }
    const visitSource =
      addressMeta && leftoverAfterMeta.length >= 4 ? leftoverAfterMeta : raw;
    if (!addressMeta || leftoverAfterMeta.length >= 4) {
      const houseSource = stripClockAndSlotTokens(visitSource);
      const house = extractLooseHouseNumber(houseSource, {
        anywhere: collectingVisit || !wholeIsMenuNumber,
      });
      const hasPropertyLabel =
        /\b(flat|house|door|plot|shop|office|room|apt|apartment|unit|villa|#|घर|फ्लॅट|फ्लैट)\b/i.test(
          visitSource,
        );
      if (
        house &&
        (hasPropertyLabel || !houseLooksLikeSlotHour(house, result.slot))
      ) {
        result.houseNumber = house;
      }
      const building = extractBuildingName(visitSource);
      if (building) result.buildingName = building;
    }
  }

  const areaSource = leftoverAfterMeta;

  const found = skipConversationalArea ? { area: undefined, broadOnly: false } : extractArea(areaSource);
  const cleaned = found.area
    ?.replace(/\b(madhe|madhye|मध्ये|me|में|ला)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!skipAddressNumbers && !skipConversationalArea && cleaned && isGoodAreaLabel(cleaned)) {
    result.area = resolveAreaAlias(
      cleaned
        .replace(/^(near|in|at|from)\s+/i, "")
        .replace(/\s+(city|area)$/i, "")
        .trim(),
    );
    result.hasLocation = true;
  } else if (!skipAddressNumbers && !skipConversationalArea) {
    const token = pickSpecificAreaToken(areaSource);
    if (token) {
      result.area = token;
      result.hasLocation = true;
    } else if (found.broadOnly) {
      result.areaTooBroad = true;
      result.hasLocation = true;
    }
  }

  const meantArea = raw.match(/\bi\s+meant\s+([A-Za-z\u0900-\u097F]{3,})/i);
  if (meantArea?.[1] && isGoodAreaLabel(meantArea[1])) {
    result.area = resolveAreaAlias(meantArea[1]);
    result.hasLocation = true;
    result.isCorrection = true;
    delete result.areaTooBroad;
  }

  if (
    /\b(actually|correction|update|changed|pincode is|pin is|पिनकोड|नको|nako|बदला|badla|meant|wrong|instead|moved|currently|i am in|i stay|i live|use this address|new address|change address|update address|गलत|चुकी|पत्ता बदला|पता बदल)\b/i.test(
      raw,
    ) &&
    (result.pincode ||
      result.invalidPincode ||
      result.dateIso ||
      result.slot ||
      result.area ||
      result.addressLine ||
      result.houseNumber ||
      result.buildingName)
  ) {
    result.isCorrection = true;
  }
  if (
    options.knownArea &&
    result.area &&
    result.area.trim().toLowerCase() !== String(options.knownArea).trim().toLowerCase() &&
    (options.state === "date_selection" ||
      options.state === "slot_selection" ||
      options.state === "rate_card_confirmation" ||
      options.state === "worker_assignment")
  ) {
    result.isCorrection = true;
  }
  if (
    options.knownPincode &&
    result.pincode &&
    result.pincode !== String(options.knownPincode).trim()
  ) {
    result.isCorrection = true;
  }

  if (result.addressLine && !result.area) {
    const guessed = extractArea(raw);
    const guessedClean = guessed.area
      ?.replace(/\b(madhe|madhye|मध्ये|me|में|ला)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (guessedClean && isGoodAreaLabel(guessedClean)) {
      result.area = resolveAreaAlias(guessedClean);
    } else {
      const token = pickSpecificAreaToken(raw);
      if (token) result.area = token;
      else if (guessed.broadOnly) result.areaTooBroad = true;
    }
  }

  if (result.pincode) {
    const labeled = extractLabeledArea(raw);
    const adjacent = areaAdjacentToPincode(raw, result.pincode);
    if (labeled) {
      result.area = labeled;
      result.hasLocation = true;
      delete result.areaTooBroad;
    } else if (adjacent) {
      result.area = adjacent;
      result.hasLocation = true;
      delete result.areaTooBroad;
    }
  } else {
    const labeled = extractLabeledArea(raw);
    if (labeled) {
      result.area = labeled;
      result.hasLocation = true;
    }
  }

  const knownAreaNorm = options.knownArea?.trim().toLowerCase() ?? "";
  const effectiveArea = result.area ?? (knownAreaValid ? String(options.knownArea) : "");
  const effectivePin = result.pincode ?? (knownPincodeValid ? String(options.knownPincode) : "");
  const leftoverArea = knownAreaValid ? String(options.knownArea) : effectiveArea;

  if (
    !skipAddressNumbers &&
    leftoverArea &&
    isSpecificArea(leftoverArea) &&
    effectivePin &&
    isValidIndianPincode(effectivePin) &&
    (addressMeta || !options.awaitingNewLocation)
  ) {
    const leftover = leftoverBuildingToken(addressMeta ? leftoverAfterMeta : raw, {
      area: leftoverArea,
      pincode: effectivePin,
      house: result.houseNumber,
      building: result.buildingName,
    });
    if (
      leftover &&
      leftover.toLowerCase() !== (result.area ?? "").trim().toLowerCase() &&
      leftover.toLowerCase() !== (result.buildingName ?? "").trim().toLowerCase()
    ) {
      const weakBuilding =
        !result.buildingName ||
        /^(number|no|bldg|building|wing)\s*\d+[A-Za-z]?$/i.test(result.buildingName.trim());
      if (
        weakBuilding ||
        leftover.toLowerCase().includes((result.buildingName ?? "").trim().toLowerCase())
      ) {
        result.buildingName = leftover;
      }
    }
  }

  if (
    result.area &&
    /\b(madhe|madhye|rahato|rahte|rahto|rehta|rehte|मध्ये)\b/i.test(raw)
  ) {
    result.isCorrection = true;
  }

  const areaLooksLikeBuilding =
    Boolean(result.area) &&
    knownAreaValid &&
    knownPincodeValid &&
    collectingVisit &&
    !result.pincode &&
    !result.invalidPincode &&
    !result.hasService &&
    !result.isCorrection &&
    !addressMeta &&
    !options.awaitingNewLocation &&
    normalizeLocation(result.area ?? "") !==
      normalizeLocation(getHomigoServiceAreaCity()) &&
    (result.area ?? "").trim().toLowerCase() !== knownAreaNorm &&
    !result.buildingName;

  if (areaLooksLikeBuilding) {
    result.buildingName = result.area;
    delete result.area;
  } else if (
    result.area &&
    result.buildingName &&
    knownAreaValid &&
    collectingVisit &&
    !result.pincode &&
    result.area.trim().toLowerCase() === result.buildingName.trim().toLowerCase() &&
    result.area.trim().toLowerCase() !== knownAreaNorm &&
    !addressMeta &&
    !options.awaitingNewLocation
  ) {
    delete result.area;
  }

  if (
    result.area &&
    result.buildingName &&
    knownAreaValid &&
    collectingVisit &&
    !result.pincode &&
    !addressMeta &&
    !options.awaitingNewLocation &&
    result.area.trim().toLowerCase() !== knownAreaNorm &&
    result.buildingName.toLowerCase().includes(result.area.trim().toLowerCase())
  ) {
    delete result.area;
  }

  if (result.area && isServiceLikeLocationToken(result.area)) {
    delete result.area;
  }

  if (result.buildingName) {
    const area = (result.area ?? (knownAreaValid ? String(options.knownArea) : "")).trim();
    let building = result.buildingName
      .replace(/\b(yes|yeah|yep|yup|no|nope|nah|tomorrow|today|yesterday|please|stay|live|rehti|rehta)\b/gi, " ")
      .replace(/\b(i|at|in)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (area && building.toLowerCase().endsWith(area.toLowerCase())) {
      building = building.slice(0, -area.length).replace(/[,\s]+$/g, "").trim();
    }
    if (
      !building ||
      isConversationalLocationToken(building) ||
      isGibberishToken(building) ||
      isServiceLikeLocationToken(building)
    ) {
      delete result.buildingName;
    } else {
      result.buildingName = prettyArea(building);
    }
  }

  const chatVerb =
    /\b(veda|vedi|pagal|crazy|stupid|zalay|zala|zalas|hotoy|hoto|ahe|aahe|kay|kya|tu|tumhi)\b/i.test(
      raw,
    );
  const locationSignal =
    /\d/.test(raw) ||
    /\b(flat|plat|house|building|bldg|society|wing|floor|plot|apartment|room|फ्लॅट|फ्लैट|घर|इमारत)\b/i.test(
      raw,
    ) ||
    isHomigoServiceAreaName(raw) ||
    isHomigoServiceAreaName(result.area);
  const dropUnscopedLocation =
    looksLikeProblemDescription(raw) ||
    (chatVerb && !locationSignal);
  if (
    dropUnscopedLocation &&
    !result.isCorrection &&
    !result.pincode &&
    !result.houseNumber &&
    !result.invalidPincode
  ) {
    if (!isHomigoServiceAreaName(result.area)) delete result.area;
    delete result.addressLine;
    delete result.buildingName;
    delete result.areaTooBroad;
    result.hasLocation = Boolean(result.area || result.pincode || result.houseNumber);
  }
  if (result.area) {
    const residence = /^(rahato|rahte|rahto|rehta|rehte|rahate|madhe|madhye)$/i;
    const parts = result.area.split(/\s+/).filter((word) => !residence.test(word));
    if (parts.length > 0 && parts.length < result.area.split(/\s+/).length) {
      result.area = parts.map((word) => prettyArea(word)).join(" ");
    }
  }
  if (
    result.buildingName &&
    (result.buildingName.trim().toLowerCase() === result.area?.trim().toLowerCase() ||
      /\b(madhe|madhye|rahato|rahte|rahto|rehta|rehte|मध्ये)\b/i.test(result.buildingName))
  ) {
    delete result.buildingName;
  }
  if (result.area && /^(pathva|pathava|pathav|bhej|bhejo)$/i.test(result.area)) {
    delete result.area;
    if (!result.pincode && !result.houseNumber && !result.buildingName && !result.addressLine) {
      result.hasLocation = false;
    }
  }

  return result;
}

export function extractedHasBookingEntities(extracted: ExtractedBookingIntent): boolean {
  return Boolean(
    extracted.area ||
      extracted.pincode ||
      extracted.addressLine ||
      extracted.serviceName ||
      extracted.dateIso ||
      extracted.slot ||
      extracted.invalidPincode ||
      extracted.houseNumber ||
      extracted.buildingName,
  );
}

/** Yes/No only when the message is a confirmation, not mixed with new booking fields. */
export function isStandaloneConfirmReply(
  text: string,
  extracted?: ExtractedBookingIntent,
  options: ExtractYesNoOptions = {},
): YesNoIntent | undefined {
  const trimmed = text.trim().replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").trim();
  if (/^1[.)]?$/.test(trimmed)) return "yes";
  if (/^2[.)]?$/.test(trimmed)) return "no";
  const whole = extractWholeMessageYesNo(trimmed, options);
  if (whole) return whole;
  if (extracted && extractedHasBookingEntities(extracted)) return undefined;
  return extractYesNo(trimmed, options);
}

export function hasUsableExtractedFields(extracted: ExtractedBookingIntent): boolean {
  return Boolean(
    extracted.area ||
      extracted.pincode ||
      extracted.addressLine ||
      extracted.serviceName ||
      extracted.dateIso ||
      extracted.slot ||
      extracted.yesNo ||
      extracted.invalidPincode ||
      extracted.houseNumber ||
      extracted.buildingName,
  );
}
