import {
  looksLikeAddressChangeIntent,
  looksLikeAddressNotYetProvided,
  looksLikeArrivalOrStatusQuestion,
} from "./address-change-intent";
import type { ExtractedBookingIntent } from "./intent-extract";
import { extractWholeMessageYesNo, hasUsableExtractedFields, looksLikeNonBookingChatter } from "./intent-extract";
import {
  isPaymentOrAssignmentLocked,
  looksLikeLocationCorrection,
  messageHasLocationPayload,
} from "./location-correction";
import { isGreeting, looksLikeStandaloneNewBookingStart } from "./parser";

/**
 * Modular customer-intent labels for the smart booking layer.
 * Add new values here without changing the existing FSM states.
 */
export type BookingIntentType =
  | "NEW_BOOKING"
  | "CONTINUE_BOOKING"
  | "SERVICE_SELECTION"
  | "DATE_SELECTION"
  | "TIME_SELECTION"
  | "ADDRESS_PROVIDED"
  | "USE_SAVED_ADDRESS"
  | "CHANGE_ADDRESS"
  | "ADDRESS_NOT_YET_PROVIDED"
  | "CONFIRM_BOOKING"
  | "EDIT_BOOKING"
  | "CANCEL_BOOKING"
  | "HELP"
  | "FAQ"
  | "RATE_QUERY"
  | "SERVICE_AREA_QUERY"
  | "PAYMENT_QUERY"
  | "BOOKING_STATUS"
  | "WORKER_QUERY"
  | "RESCHEDULE_BOOKING"
  | "GO_BACK"
  | "UNKNOWN";

/**
 * Deterministic utterance labels used to understand natural customer messages.
 * These do not replace FSM states.
 */
export type CustomerUtteranceIntent =
  | "greeting"
  | "service_selection"
  | "area"
  | "pincode"
  | "address"
  | "address_change"
  | "saved_address_confirmation"
  | "date"
  | "time_slot"
  | "rate_card_confirmation"
  | "booking_confirmation"
  | "cancellation"
  | "reschedule"
  | "payment"
  | "booking_status"
  | "worker_status"
  | "help"
  | "faq"
  | "rate_query"
  | "service_area_query"
  | "yes"
  | "no"
  | "unknown";

const CANCEL_RE =
  /\b(cancel|cancelled|canceled|radd|रद्द|nako ata|stop booking|mala booking nahi)\b|booking\s*cancel|cancel\s*kara|रद्द करा|बुकिंग रद्द|मला बुकिंग नाही/i;
const BACK_RE =
  /^(back|previous|go back|previous step|magcha|magcha step|parat|मागे|मागे जा|परत|change previous)[!.?]*$/i;
const HELP_RE =
  /^(help|help me|मदत|मदद|सहाय्य|i don't understand|i dont understand|i do not understand|don't understand|dont understand|समझ नहीं|समझ नही|समजलं नाही|समजले नाही)[!.?]*$/i;
const USE_SAVED_RE =
  /\b(same address|old address|previous address|use previous|address same|toch address|तोच address|मागचा address|पिछला address|saved address)\b|previous address (continue|use)|old address use|same address theva|toch address use|मागचा.*वापरा/i;
const CHANGE_ADDRESS_RE =
  /\b(change address|address change|new address|another address|different address|address badla|पत्ता बदला|address बदला|नया address|दुसरा address|update (my )?address|correct (my )?address|wrong address|not my address|change (my )?(location|pincode|pin)|wrong pincode|wrong pin)\b/i;
const EDIT_RE =
  /\b(change|edit|update|बदला|बदलायचं|बदलायचे|change date|change time|change service|तारीख बदला|वेळ बदला)\b/i;
const CONFIRM_RE =
  /\b(confirm|book it|accept|yes|yeah|ho|haan|ha|हो|होय|हाँ|हां|करा|yes please|i agree)\b/i;

export function looksLikeCancelIntent(text: string): boolean {
  return CANCEL_RE.test(text.trim());
}

const RESCHEDULE_RE =
  /\b(reschedule|postpone|change (the )?(date|time|slot)|दूसरी तारीख|दुसरी वेळ|वेळ बदला|तारीख बदला)\b/i;
const PAYMENT_RE =
  /\b(pay(ment)?|paid|razorpay|upi|cash|पेमेंट|पैसे|भुगतान)\b/i;
const PAYMENT_QUERY_RE =
  /\b(payment|pay online|online\s+(karu|pay)|razorpay|upi|cash)\b.*\b(karu|shakto|can|possible|ka\??|कसे|कैसे)\b|\b(payment|pay)\s+(online|kaise|kasa)|पेमेंट|भुगतान/i;
const BOOKING_STATUS_RE =
  /^(status|booking status)[!.?]*$|\b(booking status|my booking|where is my booking|booking kuth|kuthparyant|confirm ahe ka|worker assign zala|payment zala|बुकिंग status|बुकिंग कुठे)\b|(magchi|मागची|previous|last).{0,16}(booking|buking|बुकिंग)|(booking|buking|बुकिंग).{0,24}(kay zali|kay zhali|kuthe|pohchli|pahochli|काय झाली)/i;

const ANOTHER_BOOKING_RE =
  /(dusri|dusra|dusrya|doosri|another|new|navin|नवीन|दुसरी).{0,20}(booking|buking|बुकिंग)/i;

const RESUME_BOOKING_RE =
  /(continue|resume|unfinished|adhuri|अधूरी).{0,24}(booking|buking|बुकिंग)|(booking|buking|बुकिंग).{0,16}(continue|resume|pudhe|चालू)/i;
const WORKER_STATUS_RE =
  /\b(worker status|where is (the )?worker|technician (coming|reached)|worker (coming|reached)|worker kadhi|worker yeil|technician kadhi|कार्यकर्ता|टेक्निशियन येत)\b/i;
const RATE_QUERY_RE =
  /\b(rate kiti|rate kitna|kitna rate|kiti rate|kiti paise|how much|charges?|price|pricing|rate card|too expensive|what is included|किंमत|दर|रेट|इतके का)\b/i;
const SERVICE_AREA_QUERY_RE =
  /\b((service|serves?|available|cover)\s+.+\s+(in|at|madhe|में|मध्ये)|(madhe|में|मध्ये)\s+ahe\s+ka|ahe ka|aahe ka|hai kya|available ahe|do you (serve|cover|work))\b/i;
const FAQ_RE =
  /\b(mala kahi vegla|vegla vicharaycha|just asking|i have a (question|doubt)|ek question|एक प्रश्न)\b/i;
const BOOK_VERB_RE =
  /\b(pahije|chahiye|book|need|want|karaycha|karaychi|करायच|पाहिजे|चाहिए)\b/i;

export { looksLikeStandaloneNewBookingStart };

/** Greeting/start with no entities — clear stale booking, not payment/assignment. */
export function shouldStartCleanBookingFromGreeting(
  state: string,
  text: string,
  extracted: ExtractedBookingIntent,
): boolean {
  if (state === "worker_assignment") return false;
  if (
    isGreeting(text) &&
    (state === "service_selection" ||
      state === "alternate_mobile_confirmation" ||
      state === "rate_card_confirmation" ||
      state === "date_selection" ||
      state === "slot_selection" ||
      state === "address_collection" ||
      state === "pincode_collection" ||
      state === "booking_confirmation" ||
      state === "reschedule")
  ) {
    return false;
  }
  if (isPaymentOrAssignmentLocked({ conversationState: state })) return false;
  if (hasUsableExtractedFields(extracted)) return false;
  return looksLikeStandaloneNewBookingStart(text);
}

/** Offer the saved-address choice before any booking-location serviceability check. */
export function shouldOfferSavedAddress(input: {
  hasSavedAddress: boolean;
  conversationState: string;
  ctx: {
    replacing_saved_address?: boolean;
    previous_address_offered?: boolean;
    previous_address_confirmed?: boolean;
    phase?: string;
    collecting_field?: string;
  };
  hasIncomingLocation?: boolean;
}): boolean {
  if (!input.hasSavedAddress) return false;
  if (input.hasIncomingLocation) return false;
  const ctx = input.ctx;
  if (ctx.replacing_saved_address) return false;
  if (ctx.previous_address_offered || ctx.previous_address_confirmed) return false;
  if (
    ctx.phase === "confirm_saved_address" ||
    ctx.phase === "confirm_address_consistency" ||
    ctx.phase === "date_selection" ||
    ctx.phase === "slot_selection" ||
    ctx.phase === "awaiting_rate_confirmation"
  ) {
    return false;
  }
  const state = input.conversationState;
  if (
    state === "date_selection" ||
    state === "slot_selection" ||
    state === "rate_card_confirmation" ||
    state === "worker_assignment"
  ) {
    return false;
  }
  return (
    state === "address_collection" ||
    state === "pincode_collection" ||
    state === "service_selection" ||
    Boolean(ctx.collecting_field)
  );
}

/** Serviceability may run only after the customer chose or supplied a booking location. */
export function bookingLocationReadyForServiceability(input: {
  shouldOfferSavedAddress?: boolean;
  hasIncomingLocation?: boolean;
  ctx: {
    previous_address_confirmed?: boolean;
    replacing_saved_address?: boolean;
    booking_location_active?: boolean;
    booking_pincode?: string;
    booking_area?: string;
  };
}): boolean {
  if (input.shouldOfferSavedAddress) return false;
  if (input.hasIncomingLocation) return true;
  if (input.ctx.previous_address_confirmed) return true;
  if (input.ctx.replacing_saved_address) return false;
  const pin = String(input.ctx.booking_pincode ?? "").trim();
  return Boolean(input.ctx.booking_location_active && pin);
}

export function looksLikeHelpIntent(text: string): boolean {
  const trimmed = text.trim();
  if (HELP_RE.test(trimmed)) return true;
  return /^(what address|which address|how to (send|share) address|address kais[ea]|पत्ता कसा|पता कैसे)/i.test(
    trimmed,
  );
}

export function looksLikeRateQuery(text: string): boolean {
  return RATE_QUERY_RE.test(text.trim());
}

export function looksLikeServiceAreaQuery(text: string): boolean {
  return SERVICE_AREA_QUERY_RE.test(text.trim()) && !BOOK_VERB_RE.test(text);
}

export function looksLikePaymentQuery(text: string): boolean {
  return PAYMENT_QUERY_RE.test(text.trim()) || (
    PAYMENT_RE.test(text.trim()) && /\b(ka|kasa|kaise|shakto|can|how|online)\b/i.test(text)
  );
}

export function looksLikeBookingStatusQuery(text: string): boolean {
  return BOOKING_STATUS_RE.test(text.trim());
}

/** A second booking, not a question about the previous one. */
export function looksLikeAnotherBooking(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || looksLikeBookingStatusQuery(trimmed)) return false;
  return ANOTHER_BOOKING_RE.test(trimmed);
}

export function looksLikeResumeBooking(text: string): boolean {
  const trimmed = text.trim();
  if (
    !trimmed ||
    looksLikeAnotherBooking(trimmed) ||
    looksLikeBookingStatusQuery(trimmed)
  ) {
    return false;
  }
  return RESUME_BOOKING_RE.test(trimmed);
}

export function asksForPreviousBooking(text: string): boolean {
  return /(magchi|मागची|previous|last|जुनी)/i.test(text.trim());
}

export function looksLikeWorkerQuery(text: string): boolean {
  return WORKER_STATUS_RE.test(text.trim());
}

export function looksLikeFaqQuestion(text: string): boolean {
  return FAQ_RE.test(text.trim());
}

export function looksLikeRescheduleIntent(text: string): boolean {
  return RESCHEDULE_RE.test(text.trim());
}

export function looksLikeBackIntent(text: string): boolean {
  return BACK_RE.test(text.trim());
}

export function looksLikeUseSavedAddress(text: string): boolean {
  return USE_SAVED_RE.test(text.trim());
}

function hasStrongLocationPayload(extracted: ExtractedBookingIntent): boolean {
  return Boolean(
    extracted.pincode ||
      extracted.invalidPincode ||
      extracted.area ||
      extracted.addressLine ||
      extracted.houseNumber,
  );
}

export function looksLikeChangeAddress(text: string): boolean {
  const trimmed = text.trim();
  if (looksLikeAddressNotYetProvided(trimmed)) return false;
  return (
    CHANGE_ADDRESS_RE.test(trimmed) ||
    looksLikeAddressChangeIntent(trimmed) ||
    looksLikeLocationCorrection(trimmed)
  );
}

export { looksLikeAddressNotYetProvided };

export function looksLikeEditBooking(text: string): boolean {
  if (looksLikeChangeAddress(text) || looksLikeCancelIntent(text)) return false;
  return EDIT_RE.test(text.trim());
}

function entityCount(extracted: ExtractedBookingIntent): number {
  return [
    extracted.serviceName,
    extracted.dateIso,
    extracted.slot,
    extracted.area,
    extracted.pincode,
    extracted.addressLine,
  ].filter(Boolean).length;
}

export function classifyCustomerIntent(input: {
  text: string;
  extracted: ExtractedBookingIntent;
  state: string;
  phase?: string;
  hasServiceContext: boolean;
}): BookingIntentType {
  const text = input.text.trim();
  if (!text) return "UNKNOWN";

  if (looksLikeCancelIntent(text)) return "CANCEL_BOOKING";
  if (looksLikeArrivalOrStatusQuestion(text) && !input.extracted.pincode && !input.extracted.addressLine) {
    return "WORKER_QUERY";
  }
  if (looksLikeBackIntent(text)) return "GO_BACK";
  if (looksLikeHelpIntent(text)) return "HELP";
  if (looksLikeUseSavedAddress(text)) return "USE_SAVED_ADDRESS";
  if (looksLikeAddressNotYetProvided(text)) {
    if (hasStrongLocationPayload(input.extracted)) {
      return input.extracted.addressLine ? "ADDRESS_PROVIDED" : "CONTINUE_BOOKING";
    }
    return "ADDRESS_NOT_YET_PROVIDED";
  }
  if (looksLikeChangeAddress(text)) {
    if (hasStrongLocationPayload(input.extracted)) {
      return input.extracted.addressLine ? "ADDRESS_PROVIDED" : "CONTINUE_BOOKING";
    }
    return "CHANGE_ADDRESS";
  }
  if (looksLikeServiceAreaQuery(text)) {
    return "SERVICE_AREA_QUERY";
  }
  if (looksLikeRateQuery(text)) return "RATE_QUERY";
  if (looksLikePaymentQuery(text) && !input.extracted.hasService) return "PAYMENT_QUERY";
  if (looksLikeBookingStatusQuery(text)) return "BOOKING_STATUS";
  if (looksLikeWorkerQuery(text)) return "WORKER_QUERY";
  if (looksLikeFaqQuestion(text)) return "FAQ";
  if (looksLikeRescheduleIntent(text) && !input.extracted.dateIso && !input.extracted.slot) {
    return "RESCHEDULE_BOOKING";
  }
  if (looksLikeEditBooking(text)) return "EDIT_BOOKING";

  const confirmState =
    input.state === "rate_card_confirmation" ||
    input.phase === "confirm_saved_address" ||
    input.phase === "confirm_address_consistency" ||
    input.phase === "awaiting_rate_confirmation";
  if (confirmState && input.extracted.yesNo !== "no") {
    if (input.extracted.yesNo === "yes" || CONFIRM_RE.test(text)) {
      return "CONFIRM_BOOKING";
    }
  }

  if (/^\d{1,2}$/.test(text)) return "CONTINUE_BOOKING";

  const count = entityCount(input.extracted);
  if (input.extracted.addressLine) return "ADDRESS_PROVIDED";
  if (count >= 2) {
    return input.hasServiceContext ? "CONTINUE_BOOKING" : "NEW_BOOKING";
  }
  if (input.extracted.serviceName) return "SERVICE_SELECTION";
  if (input.extracted.dateIso) return "DATE_SELECTION";
  if (input.extracted.slot) return "TIME_SELECTION";
  if (input.extracted.area || input.extracted.pincode || input.extracted.areaTooBroad) {
    return "CONTINUE_BOOKING";
  }
  if (input.extracted.yesNo === "yes" && input.phase === "confirm_saved_address") {
    return "USE_SAVED_ADDRESS";
  }
  if (input.extracted.yesNo) return "CONTINUE_BOOKING";

  return "UNKNOWN";
}

function confirmationKind(state: string, phase?: string): CustomerUtteranceIntent | undefined {
  if (
    state === "rate_card_confirmation" ||
    phase === "awaiting_rate_confirmation"
  ) {
    return "rate_card_confirmation";
  }
  if (phase === "confirm_saved_address") return "saved_address_confirmation";
  if (
    state === "booking_confirmation" ||
    phase === "confirm_captured_address" ||
    phase === "confirm_booking"
  ) {
    return "booking_confirmation";
  }
  return undefined;
}

/**
 * State-aware utterance classifier. Uses already-extracted fields and the current
 * booking step. Does not guess when confidence is insufficient.
 */
export function classifyCustomerUtterance(input: {
  text: string;
  extracted: ExtractedBookingIntent;
  state?: string;
  phase?: string;
}): CustomerUtteranceIntent {
  const text = input.text.trim();
  if (!text) return "unknown";

  const state = input.state ?? "";
  const phase = input.phase ?? "";
  const extracted = input.extracted;
  const confirmIntent = confirmationKind(state, phase);
  const preferConfirm = Boolean(confirmIntent);
  const yesNo = extracted.yesNo ?? extractWholeMessageYesNo(text, { preferConfirm });

  if (looksLikeCancelIntent(text)) return "cancellation";
  if (looksLikeRescheduleIntent(text)) return "reschedule";
  if (looksLikeHelpIntent(text)) return "help";
  if (looksLikeWorkerQuery(text)) return "worker_status";
  if (looksLikeBookingStatusQuery(text)) return "booking_status";
  if (looksLikeRateQuery(text)) return "rate_query";
  if (looksLikeServiceAreaQuery(text)) return "service_area_query";
  if (looksLikeFaqQuestion(text)) return "faq";
  if ((looksLikePaymentQuery(text) || PAYMENT_RE.test(text)) && !extracted.hasService) {
    return "payment";
  }
  if (looksLikeUseSavedAddress(text) || (yesNo === "yes" && phase === "confirm_saved_address")) {
    return "saved_address_confirmation";
  }
  if (looksLikeAddressNotYetProvided(text) || looksLikeChangeAddress(text)) {
    if (
      !extracted.area &&
      !extracted.pincode &&
      !extracted.addressLine &&
      !extracted.houseNumber &&
      !extracted.buildingName
    ) {
      return "address_change";
    }
  }

  if (yesNo && confirmIntent) return confirmIntent;
  if (yesNo === "yes") return "yes";
  if (yesNo === "no") return "no";

  if (isGreeting(text)) return "greeting";
  if (looksLikeNonBookingChatter(text)) {
    if (/^(good morning|good afternoon|good evening)[!.?]*$/i.test(text)) return "greeting";
    if (looksLikeHelpIntent(text)) return "help";
    return "unknown";
  }

  const fieldCount = [
    extracted.serviceName,
    extracted.area,
    extracted.pincode,
    extracted.addressLine || (extracted.houseNumber && extracted.buildingName),
    extracted.dateIso,
    extracted.slot,
  ].filter(Boolean).length;

  if (fieldCount >= 2) {
    if (extracted.addressLine || (extracted.houseNumber && extracted.buildingName)) return "address";
    if (extracted.serviceName) return "service_selection";
    if (extracted.pincode) return "pincode";
    if (extracted.area) return "area";
    if (extracted.dateIso) return "date";
    if (extracted.slot) return "time_slot";
  }

  if (extracted.addressLine || (extracted.houseNumber && extracted.buildingName)) return "address";
  if (extracted.serviceName) return "service_selection";
  if (extracted.pincode || extracted.invalidPincode) {
    return extracted.invalidPincode && !extracted.pincode ? "unknown" : "pincode";
  }
  if (extracted.area) return "area";
  if (extracted.dateIso) return "date";
  if (extracted.slot) return "time_slot";

  if (
    (state === "service_selection" || phase === "awaiting_service") &&
    /^(technician|technican|repair)$/i.test(text)
  ) {
    return "unknown";
  }

  return "unknown";
}
