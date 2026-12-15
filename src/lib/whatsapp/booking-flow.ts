import type { SupabaseClient } from "@supabase/supabase-js";
import { getActiveRateCard } from "@/lib/bookings/rate-card";
import { getRateCardById } from "@/lib/rate-cards/queries";
import type { Customer } from "@/lib/customers/types";
import {
  createServiceRequest,
  getServiceRequestById,
  updateRateCardAccepted,
  updateRateCardSent,
  updateServiceRequestDetails,
  updateServiceRequestStatus,
} from "@/lib/service-requests/queries";
import { sendWhatsAppText } from "./client";
import {
  buildAddressConfirmationContext,
  buildAddressConsistencyContext,
  buildAwaitingCustomDateContext,
  buildDateSelectionContext,
  buildDetailsCollectionContext,
  buildRateRejectContext,
  buildServiceMenuContext,
  buildServiceSelectedContext,
  buildSlotSelectionContext,
  dropInheritedScheduleUnlessExtracted,
  hasValidBookingServiceContext,
} from "./context-builders";
import {
  ACK_ADDRESS,
  ACK_OUT_OF_ORDER,
  ACK_NOTED,
  ASK_BROAD_AREA,
  ASK_COMPLETE_ADDRESS,
  ASK_COMPLETE_ADDRESS_SHORT,
  ASK_MISSING_PINCODE,
  ASK_ALMOST_COMPLETE,
  ASK_NEW_COMPLETE_ADDRESS,
  ASK_SERVICE_LOCATION,
  ASK_EDIT_WHICH_FIELD,
  ASK_FLAT_AND_BUILDING,
  ASK_FLAT_ONLY,
  BOOKING_CANCELLED,
  COLLECT_ADDRESS,
  HELP_BOOKING,
  FAQ_RATE,
  FAQ_PAYMENT,
  FAQ_WORKER,
  FAQ_BOOKING_STATUS,
  FAQ_GENERAL,
  FAQ_RESCHEDULE,
  FAQ_RATE_INCLUDED,
  FAQ_GO_BACK,
  faqServiceAvailabilityReply,
  HERE_TO_HELP,
  IRRELEVANT_SHORT,
  ADDRESS_FORMAT_HELP,
  notedLocationAck,
  capturedAddressConfirmationMessage,
  serviceChangeConfirmMessage,
  NO_SAVED_ADDRESS,
  COLLECT_AREA,
  COLLECT_AREA_AND_PINCODE,
  COLLECT_PINCODE,
  CUSTOM_DATE_INSTRUCTION,
  dateSelectionPrompt,
  GENERIC_ERROR,
  INVALID_ADDRESS_CONFIRM_REPLY,
  INVALID_DATE,
  INVALID_PINCODE,
  SERVICE_AREA_UNAVAILABLE,
  OUT_OF_SERVICE_RECOVERY,
  PINCODE_AREA_MISMATCH,
  INVALID_RATE_CARD_REPLY,
  INVALID_SERVICE_SELECTION,
  INVALID_SLOT,
  NO_SLOTS_TODAY,
  SLOT_EXPIRED,
  languageConfirmationWithMenu,
  returningCustomerGreetingWithMenu,
  PRICING_UNAVAILABLE,
  rateCardQuoteMessage,
  RATE_CARD_ACCEPTED,
  RATE_CARD_REJECTED,
  selectedDatePassedMessage,
  selectedSlotPassedMessage,
  SAVED_ADDRESS_INCOMPLETE,
  savedAddressConfirmationMessage,
  addressConsistencyMessage,
  SAVED_ADDRESS_BROAD_AREA,
  SAVED_ADDRESS_MISSING_PIN,
  slotSelectionPrompt,
  updatedPincodeAck,
  updatedLocationAck,
  askVisitDetailsKnown,
  askBuildingKnown,
  ackFlatCaptured,
  ackBuildingCaptured,
  ackBuildingNoted,
  ackAreaCaptured,
  ackPincodeCaptured,
  ackAreaAndPincodeCaptured,
  ackLocationAskBuildingOnly,
  ackLocationAskFlatOnly,
  ackServiceCaptured,
  ackScheduleNoted,
  ackFlatNoted,
  ackBuildingComplete,
  WORKER_MATCHING_PENDING,
} from "./booking-messages";
import {
  canAssignNearbyWorker,
  capturePreviousAddress,
  hasMalformedAddressRemainder,
  hasPreviousSavedAddress,
  hasVisitAddressDetails,
  isConversationalLocationToken,
  isDigitsOnlyInput,
  isGibberishToken,
  isMeaninglessAddressInput,
  isServiceLikeLocationToken,
  isSpecificArea,
  isSuspiciousAddressToken,
  locationFieldStatuses,
  locationsAreConsistent,
  formatVisitAddressLine,
  mergeAddressLine,
  normalizeLocation,
  validateBookingLocation,
  validateSavedAddress,
  type LocationValidation,
  type SavedAddressSnapshot,
} from "./address-validate";
import {
  extractBookingIntent,
  extractYesNo,
  hasUsableExtractedFields,
  isStandaloneConfirmReply,
  type ExtractedBookingIntent,
} from "./intent-extract";
import {
  looksLikeServiceAreaQuery,
  bookingLocationReadyForServiceability,
  looksLikeChangeAddress,
  looksLikeAddressNotYetProvided,
  shouldOfferSavedAddress,
  shouldStartCleanBookingFromGreeting,
  type BookingIntentType,
} from "./booking-intent";
import { isSideQuestionIntent, understandCustomerMessage } from "./understand-message";
import {
  computeMissingBookingFields,
  formatWaFieldLine,
  locationInputFromCustomer,
  mergeCustomerWithContext,
  mergedBookingFieldsLine,
  snapshotBookingContext,
} from "./booking-context";
import {
  type ConversationContext,
  refreshConversation,
  updateConversation,
} from "./conversation";
import { waContextSnapshot, waDebug } from "./debug-log";
import { HOMIGO_BOOKING_SERVICE_NAMES } from "./homigo-services";
import {
  loadServiceMenu,
  resolveServiceFromMenu,
  type ServiceMenuEntry,
} from "./service-menu";
import {
  bookingScheduleNeedsRecovery,
  findSlotByValue,
  isCustomDateMenuChoice,
  isPastDate,
  isSlotAvailableForDate,
  isValidIndianPincode,
  isWithinBookingWindow,
  hasAvailableSlotsForDate,
  parseBookingDateSelection,
  parseSlotSelection,
  formatSlotDisplayLabel,
  validateBookingDateAndSlot,
  validateBookingDateTime,
  type TimeSlotOption,
} from "./slots";
import {
  getHomigoServiceAreaCity,
  isHomigoServiceAreaName,
  isHomigoServiceAreaPincode,
  validateAreaAndPincode,
  validateMaharashtraPincode,
} from "./pincode-validate";
import type { WhatsappConversation, WhatsappConversationState } from "./types";
import type { HandleMessageResult } from "./handler";
import { startWorkerMatchingWithNotifications } from "@/lib/workers/batch-matching";
import { cancelPendingOffersForServiceRequest } from "@/lib/workers/matching";
import { updateBookingStatus } from "@/lib/bookings/queries";
import { WORKER_NOT_FOUND_CUSTOMER } from "@/lib/workers/worker-messages";
import {
  currentLocationFromParts,
  inferLocationCorrection,
  isPaymentOrAssignmentLocked,
  locationChangeLockedMessage,
  looksLikeLocationCorrection,
  mergeCurrentLocation,
  messageHasLocationPayload,
  resolveServiceAreaStatus,
  type LocationMergeResult,
} from "./location-correction";
import { LANGUAGE_CONFIRMATION } from "./messages";
import { resetConversationForNewBooking } from "./conversation";
import { isGreeting } from "./parser";
import {
  classifyInboundMessage,
  shouldKeepStateWithoutAdvance,
  type InboundKind,
} from "./input-classify";

type Lang = "en" | "mr" | "hi";
type CollectingField = "area" | "pincode" | "address_line";

const BOOKING_FLOW_STATES: WhatsappConversationState[] = [
  "service_selection",
  "address_collection",
  "pincode_collection",
  "date_selection",
  "slot_selection",
  "rate_card_confirmation",
  "worker_assignment",
];

export function isBookingFlowState(state: WhatsappConversationState): boolean {
  return BOOKING_FLOW_STATES.includes(state);
}

interface BookingFlowInput {
  supabase: SupabaseClient;
  customer: Customer;
  conversation: WhatsappConversation;
  messageId: string;
  text: string;
  lang: Lang;
}

function ctxOf(conversation: WhatsappConversation): ConversationContext {
  return conversation.context as ConversationContext;
}

function isPendingValue(value: string | null | undefined): boolean {
  return !value?.trim() || value.trim() === "pending";
}

function isValidCurrentMenuChoice(
  state: string,
  phase: string | undefined,
  text: string,
  ctx: ConversationContext,
): boolean {
  const trimmed = text.trim();
  if (phase === "confirm_service_change" || phase === "confirm_captured_address") {
    return trimmed === "1" || trimmed === "2";
  }
  if (phase === "confirm_saved_address" || phase === "confirm_address_consistency") {
    return trimmed === "1" || trimmed === "2";
  }
  if (state === "service_selection" && !ctx.collecting_field) {
    return Boolean(resolveServiceFromMenu(trimmed, menuFromContext(ctx)));
  }
  if (state === "date_selection") {
    return Boolean(parseBookingDateSelection(trimmed)) || isCustomDateMenuChoice(trimmed);
  }
  if (state === "slot_selection") {
    return Boolean(parseSlotSelection(trimmed));
  }
  if (state === "rate_card_confirmation") {
    return trimmed === "1" || trimmed === "2";
  }
  return false;
}

async function currentStepPrompt(input: BookingFlowInput): Promise<string> {
  const ctx = ctxOf(input.conversation);
  const lang = input.lang;
  const state = input.conversation.state;
  const loc = validateBookingLocation(
    locationInputFromCustomer(mergeCustomerWithContext(input.customer, ctx), ctx),
  );

  if (ctx.phase === "confirm_service_change" && ctx.pending_service_name) {
    return serviceChangeConfirmMessage(
      lang,
      String(ctx.service_name ?? "the current service"),
      String(ctx.pending_service_name),
    );
  }
  if (ctx.phase === "confirm_captured_address" || ctx.phase === "confirm_saved_address") {
    const address =
      ctx.saved_address_line ||
      input.customer.address_line ||
      "";
    if (ctx.phase === "confirm_captured_address" && address) {
      return capturedAddressConfirmationMessage(lang, String(address));
    }
    return savedAddressConfirmationMessage(lang, {
      area: String(ctx.saved_area ?? input.customer.area ?? ""),
      pincode: String(ctx.saved_pincode ?? input.customer.pincode ?? ""),
      addressLine: String(address),
    });
  }
  if (ctx.phase === "confirm_address_consistency") {
    return addressConsistencyMessage(lang, {
      savedArea: String(ctx.saved_area ?? "the previous location"),
      currentArea: isSpecificArea(input.customer.area) ? input.customer.area : "",
      currentPincode: input.customer.pincode !== "pending" ? input.customer.pincode : "",
    });
  }
  if (state === "worker_assignment") return WORKER_MATCHING_PENDING[lang];
  if (state === "rate_card_confirmation") {
    const serviceId = String(ctx.service_id ?? "");
    const serviceDate = String(ctx.service_date ?? "");
    const slotValue = String(ctx.preferred_time_slot ?? "");
    if (serviceId && serviceDate && slotValue) {
      const rate = await getActiveRateCard(input.supabase, serviceId, serviceDate);
      if (rate.card && rate.amounts) {
        return rateCardQuoteMessage(
          lang,
          String(ctx.service_name ?? "Service"),
          serviceDate,
          slotValue,
          rate.amounts,
        );
      }
    }
    return INVALID_RATE_CARD_REPLY[lang];
  }
  if (state === "slot_selection") {
    return slotSelectionPrompt(lang, String(ctx.service_date ?? ""));
  }
  if (state === "date_selection") {
    return ctx.awaiting_custom_date
      ? CUSTOM_DATE_INSTRUCTION[lang]
      : dateSelectionPrompt(lang);
  }
  if (state === "service_selection" && !ctx.collecting_field) {
    const menuResult = await loadServiceMenu(input.supabase, lang);
    return menuResult.error ? INVALID_SERVICE_SELECTION[lang] : menuResult.body;
  }
  if (ctx.awaiting_new_location) {
    return ASK_SERVICE_LOCATION[lang];
  }
  return promptForLocationGap(lang, loc, { fromSaved: false });
}

function nudgeIntro(
  lang: Lang,
  kind: InboundKind,
  count: number,
  state: string,
  phase?: string,
): string {
  if (kind === "help" || kind === "question") {
    if (
      state === "address_collection" ||
      state === "pincode_collection" ||
      phase === "confirm_captured_address" ||
      phase === "confirm_saved_address"
    ) {
      return ADDRESS_FORMAT_HELP[lang];
    }
    return HELP_BOOKING[lang];
  }
  if (count >= 1) return IRRELEVANT_SHORT[lang];
  if (kind === "greeting" || kind === "smalltalk") return HERE_TO_HELP[lang];
  return HERE_TO_HELP[lang];
}

async function keepCurrentStep(
  input: BookingFlowInput,
  kind: InboundKind,
): Promise<HandleMessageResult> {
  const ctx = ctxOf(input.conversation);
  const count = Number(ctx.nudge_count ?? 0);
  const intro = nudgeIntro(
    input.lang,
    kind,
    count,
    input.conversation.state,
    ctx.phase,
  );
  const prompt = await currentStepPrompt(input);
  const send = await sendWhatsAppText(
    input.customer.mobile,
    joinAck(intro, prompt),
  );
  await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      nudge_count: count + 1,
    },
  });
  return { handled: true, replied: send.ok };
}

async function startCleanBookingFromGreeting(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const languageConfirmed =
    (typeof ctx.language_confirmed_at === "string" &&
      ctx.language_confirmed_at.trim().length > 0) ||
    input.conversation.state !== "language_selection";
  const reset = await resetConversationForNewBooking(
    input.supabase,
    input.conversation,
    input.messageId,
    { languageConfirmed },
  );
  const conversation = reset.data ?? input.conversation;
  if (!languageConfirmed) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      returningCustomerGreetingWithMenu(input.lang, ""),
    );
    return { handled: true, replied: send.ok };
  }
  return sendReturningCustomerServiceMenu(
    input.supabase,
    input.customer,
    conversation,
    input.lang,
    input.messageId,
    true,
  );
}

async function enterServiceChangeConfirmation(
  input: BookingFlowInput,
  ctx: ConversationContext,
  nextName: string,
  nextId?: string,
  extracted?: ExtractedBookingIntent,
): Promise<HandleMessageResult> {
  const currentName = String(ctx.service_name ?? "the current service");
  const send = await sendWhatsAppText(
    input.customer.mobile,
    serviceChangeConfirmMessage(input.lang, currentName, nextName),
  );
  await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      phase: "confirm_service_change",
      pending_service_name: nextName,
      pending_service_id: nextId,
      service_date: extracted?.dateIso ?? ctx.service_date,
      preferred_time_slot: extracted?.slot?.value ?? ctx.preferred_time_slot,
      nudge_count: 0,
    },
  });
  return { handled: true, replied: send.ok };
}

async function applyConfirmedServiceChange(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const nextName = String(ctx.pending_service_name ?? "").trim();
  let menu = menuFromContext(ctx);
  if (menu.length === 0) {
    menu = (await loadServiceMenu(input.supabase, input.lang)).menu;
  }
  const selected =
    (nextName ? resolveServiceFromMenu(nextName, menu) : null) ??
    (ctx.pending_service_id
      ? menu.find((entry) => entry.id === ctx.pending_service_id)
      : undefined);
  const serviceRequestId = String(
    ctx.service_request_id ?? input.conversation.service_request_id ?? "",
  );
  if (serviceRequestId) {
    await updateRateCardAccepted(input.supabase, serviceRequestId, false);
    await updateServiceRequestStatus(input.supabase, serviceRequestId, "cancelled");
  }
  const nextCtx: ConversationContext = {
    ...ctx,
    service_id:
      selected?.id ??
      (typeof ctx.pending_service_id === "string" ? ctx.pending_service_id : undefined),
    service_name: selected?.name ?? (nextName || ctx.service_name),
    phase: "booking",
    pending_service_id: undefined,
    pending_service_name: undefined,
    service_request_id: undefined,
    rate_card_id: undefined,
    matching_status: undefined,
    matching_batch: undefined,
    offer_count: undefined,
    dev_accept_links: undefined,
    nudge_count: 0,
  };
  const patched = await patchConversation(input.supabase, input.conversation, {
    state:
      input.conversation.state === "worker_assignment" ||
      input.conversation.state === "rate_card_confirmation"
        ? "date_selection"
        : input.conversation.state,
    service_request_id: null,
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: nextCtx,
  });
  return continueFromKnownData(
    { ...input, conversation: patched ?? input.conversation },
    {
      customer: input.customer,
      conversation: patched ?? input.conversation,
      ctx: nextCtx,
      extracted: { serviceName: nextCtx.service_name, hasService: true },
      invalidPincode: false,
      notMaharashtraPincode: false,
      pincodeAreaMismatch: false,
      outsideServiceArea: false,
      saveError: null,
      hadSavedAddress: false,
      previousAddress: null,
      ack: ackServiceCaptured(input.lang, String(nextCtx.service_name)),
    },
  );
}

function confirmationAddressLine(
  addressLine: string,
  area?: string | null,
  pincode?: string | null,
  customer?: Customer,
  ctx?: ConversationContext,
): string {
  const loc = validateBookingLocation({
    area: area && !isServiceLikeLocationToken(area) ? area : null,
    pincode,
    addressLine,
    flatNumber: ctx?.booking_flat_number ?? customer?.flat_number,
    buildingName:
      ctx?.booking_building_name && !isServiceLikeLocationToken(String(ctx.booking_building_name))
        ? String(ctx.booking_building_name)
        : customer?.building_name && !isServiceLikeLocationToken(customer.building_name)
          ? customer.building_name
          : undefined,
  });
  return (
    formatVisitAddressLine({
      flatNumber: loc.components.flatNumber,
      buildingName: loc.components.buildingName,
      area: loc.area,
      pincode: loc.pincode ?? pincode,
    }) || addressLine
  );
}

async function enterCapturedAddressConfirmation(
  input: BookingFlowInput,
  ctx: ConversationContext,
  addressLine: string,
  area?: string | null,
  pincode?: string | null,
): Promise<HandleMessageResult> {
  const displayLine = confirmationAddressLine(
    addressLine,
    area,
    pincode,
    input.customer,
    ctx,
  );
  const send = await sendWhatsAppText(
    input.customer.mobile,
    capturedAddressConfirmationMessage(input.lang, displayLine),
  );
  await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      phase: "confirm_captured_address",
      collecting_field: undefined,
      saved_address_line: displayLine,
      saved_area: area ?? ctx.saved_area,
      saved_pincode: pincode ?? ctx.saved_pincode,
      resume_state_after_address_confirm: input.conversation.state,
      previous_address_confirmed: false,
      nudge_count: 0,
    },
  });
  return { handled: true, replied: send.ok };
}

function locationFromCustomer(
  customer: Customer,
  ctx?: ConversationContext,
) {
  return locationInputFromCustomer(customer, ctx);
}

function getMissingFields(customer: Customer, ctx?: ConversationContext): CollectingField[] {
  const parts = computeMissingBookingFields({ customer, ctx: ctx ?? {} });
  const missing: CollectingField[] = [];
  if (parts.includes("area")) missing.push("area");
  if (parts.includes("pincode")) missing.push("pincode");
  if (parts.includes("flat") || parts.includes("building")) missing.push("address_line");
  return missing;
}

function promptForMissingVisitDetails(
  lang: Lang,
  loc: LocationValidation,
  options: { justConfirmedLocation: boolean; malformedRemainder: boolean },
): string {
  const area = loc.area ?? "";
  const pincode = loc.pincode ?? "";
  const known = loc.specificArea && loc.validPincode;

  if (!known) return ASK_COMPLETE_ADDRESS[lang];
  if (loc.hasPropertyIdentifier && !loc.hasBuildingName) {
    if (options.justConfirmedLocation) {
      return ackLocationAskBuildingOnly(lang, area, pincode);
    }
    const flat = loc.components.flatNumber;
    return flat ? ackFlatCaptured(lang, flat) : askBuildingKnown(lang, area, pincode);
  }
  if (!loc.hasPropertyIdentifier && loc.hasBuildingName) {
    if (options.justConfirmedLocation) {
      return ackLocationAskFlatOnly(lang, area, pincode);
    }
    const building = loc.components.buildingName;
    return building ? ackBuildingCaptured(lang, building) : ASK_FLAT_ONLY[lang];
  }
  if (options.malformedRemainder) {
    return askVisitDetailsKnown(lang, area, pincode);
  }
  if (options.justConfirmedLocation) {
    return ackAreaAndPincodeCaptured(lang, area, pincode);
  }
  return ASK_FLAT_AND_BUILDING[lang];
}

function promptForLocationGap(
  lang: Lang,
  loc: LocationValidation,
  options: {
    fromSaved: boolean;
    justConfirmedLocation?: boolean;
    malformedRemainder?: boolean;
    awaitingNewLocation?: boolean;
  },
): string {
  const gaps = loc.gaps;
  if (options.awaitingNewLocation) {
    if (gaps.includes("pincode_area_mismatch")) return PINCODE_AREA_MISMATCH[lang];
    if (gaps.includes("invalid_pincode")) return INVALID_PINCODE[lang];
    if (gaps.includes("missing_pincode") && loc.specificArea) {
      return loc.area ? ackAreaCaptured(lang, loc.area) : COLLECT_PINCODE[lang];
    }
    if (gaps.includes("missing_area") && loc.validPincode && loc.pincode) {
      return ackPincodeCaptured(lang, loc.pincode);
    }
    return ASK_SERVICE_LOCATION[lang];
  }
  if (gaps.includes("pincode_area_mismatch")) return PINCODE_AREA_MISMATCH[lang];
  if (gaps.includes("outside_service_area")) return SERVICE_AREA_UNAVAILABLE[lang];
  if (gaps.includes("not_maharashtra_pincode")) return SERVICE_AREA_UNAVAILABLE[lang];
  if (gaps.includes("invalid_pincode")) return INVALID_PINCODE[lang];
  if (gaps.includes("invalid_input") || gaps.includes("too_short")) {
    if (loc.specificArea && loc.validPincode) {
      return promptForMissingVisitDetails(lang, loc, {
        justConfirmedLocation: false,
        malformedRemainder: Boolean(options.malformedRemainder),
      });
    }
    return ASK_COMPLETE_ADDRESS[lang];
  }
  if (gaps.includes("numbers_only")) {
    if (loc.specificArea && loc.validPincode) {
      return promptForMissingVisitDetails(lang, loc, {
        justConfirmedLocation: false,
        malformedRemainder: false,
      });
    }
    return ASK_COMPLETE_ADDRESS_SHORT[lang];
  }

  const missingArea = gaps.includes("missing_area") || gaps.includes("broad_area");
  const missingPin = gaps.includes("missing_pincode");

  if (missingArea && missingPin) {
    if (loc.hasVisitAddress) return ASK_ALMOST_COMPLETE[lang];
    return COLLECT_AREA_AND_PINCODE[lang];
  }
  if (missingArea) {
    if (options.fromSaved && gaps.includes("broad_area")) {
      return SAVED_ADDRESS_BROAD_AREA[lang];
    }
    if (gaps.includes("broad_area")) return ASK_BROAD_AREA[lang];
    if (loc.validPincode && loc.pincode) return ackPincodeCaptured(lang, loc.pincode);
    return COLLECT_AREA[lang];
  }
  if (missingPin) {
    if (options.fromSaved) return SAVED_ADDRESS_MISSING_PIN[lang];
    if (loc.hasVisitAddress) return ASK_MISSING_PINCODE[lang];
    if (loc.specificArea && loc.area) return ackAreaCaptured(lang, loc.area);
    return COLLECT_PINCODE[lang];
  }
  return promptForMissingVisitDetails(lang, loc, {
    justConfirmedLocation: Boolean(options.justConfirmedLocation),
    malformedRemainder: Boolean(options.malformedRemainder),
  });
}

function promptForField(field: CollectingField, lang: Lang): string {
  if (field === "area") return COLLECT_AREA_AND_PINCODE[lang];
  if (field === "pincode") return COLLECT_PINCODE[lang];
  return COLLECT_ADDRESS[lang];
}

function joinAck(prefix: string | undefined, prompt: string): string {
  if (!prefix?.trim()) return prompt;
  return `${prefix.trim()}\n\n${prompt}`;
}

function hasCompleteAddress(customer: Customer, ctx?: ConversationContext): boolean {
  return canAssignNearbyWorker(locationInputFromCustomer(customer, ctx));
}

function resolvedVisitAddress(customer: Customer, ctx?: ConversationContext): string {
  const loc = validateBookingLocation(locationInputFromCustomer(customer, ctx));
  if (loc.addressLine && loc.hasVisitAddress) return loc.addressLine;
  const flat = loc.components.flatNumber;
  const building = loc.components.buildingName;
  if (flat && building && loc.area && loc.pincode) {
    return mergeAddressLine(null, `Flat ${flat}, ${building}`, {
      area: loc.area,
      pincode: loc.pincode,
    });
  }
  return loc.addressLine ?? customer.address_line ?? "";
}

function logBookingTrace(input: {
  messageId?: string;
  mobile?: string;
  state: string;
  ctx: ConversationContext;
  customer: Customer;
  extracted?: ExtractedBookingIntent;
  action?: string;
}): void {
  const extracted = input.extracted ?? {};
  waDebug("INTENT", {
    messageId: input.messageId,
    mobile: input.mobile,
    state: input.state,
    extracted: formatWaFieldLine({
      service: extracted.serviceName,
      area: extracted.area,
      pincode: extracted.pincode,
      flat: extracted.houseNumber,
      building: extracted.buildingName,
      date: extracted.dateIso,
      slot: extracted.slot?.value,
    }),
    handler: "handleBookingFlow",
  });
  waDebug("MERGED", {
    messageId: input.messageId,
    mobile: input.mobile,
    state: input.state,
    extracted: mergedBookingFieldsLine({ ctx: input.ctx, customer: input.customer }),
    handler: "handleBookingFlow",
  });
  const missing = computeMissingBookingFields({
    ctx: input.ctx,
    customer: input.customer,
  });
  waDebug("MISSING", {
    messageId: input.messageId,
    mobile: input.mobile,
    state: input.state,
    missing: missing.join(",") || "none",
    handler: "handleBookingFlow",
  });
  waDebug("NEXT", {
    messageId: input.messageId,
    mobile: input.mobile,
    state: input.state,
    next_step: input.action ?? input.state,
    handler: "handleBookingFlow",
  });
}

/** Area+pincode is not enough to skip the previous-address yes/no. */
function isCompleteVisitExtraction(
  extracted: ExtractedBookingIntent,
  text?: string,
): boolean {
  if (extracted.houseNumber && extracted.buildingName) return true;
  if (extracted.addressLine && hasVisitAddressDetails(extracted.addressLine)) return true;
  if (text && hasVisitAddressDetails(text)) return true;
  return false;
}

/** Explicit address change, complete visit, or area+PIN — not a stray flat/building fragment. */
function isIntentionalLocationUpdate(
  extracted: ExtractedBookingIntent,
  text: string,
  intent?: BookingIntentType,
): boolean {
  if (extracted.isCorrection) return true;
  if (intent === "CHANGE_ADDRESS") return true;
  if (looksLikeLocationCorrection(text)) return true;
  if (isCompleteVisitExtraction(extracted, text)) return true;
  if (extracted.area && extracted.pincode) return true;
  if (extracted.pincode || extracted.invalidPincode) return true;
  return false;
}

function sanitizeLocationExtractionForStep(
  state: WhatsappConversationState,
  extracted: ExtractedBookingIntent,
  text: string,
): ExtractedBookingIntent {
  const locked =
    state === "date_selection" ||
    state === "slot_selection" ||
    state === "rate_card_confirmation";
  if (!locked) return extracted;
  if (isIntentionalLocationUpdate(extracted, text)) return extracted;
  if (
    !extracted.houseNumber &&
    !extracted.buildingName &&
    !extracted.addressLine &&
    !extracted.area
  ) {
    return extracted;
  }
  return {
    ...extracted,
    houseNumber: undefined,
    buildingName: undefined,
    addressLine: undefined,
    area: undefined,
  };
}

type CustomerLocationPatch = Partial<
  Record<
    | "area"
    | "pincode"
    | "address_line"
    | "landmark"
    | "flat_number"
    | "building_name"
    | "city"
    | "state",
    string | null
  >
>;

function patchFromComponents(
  loc: ReturnType<typeof validateBookingLocation>,
): CustomerLocationPatch {
  const patch: CustomerLocationPatch = {};
  const { components } = loc;
  if (components.flatNumber) patch.flat_number = components.flatNumber;
  if (components.buildingName) patch.building_name = components.buildingName;
  if (components.city) patch.city = components.city;
  if (components.state) patch.state = components.state;
  if (components.landmark) patch.landmark = components.landmark;
  if (loc.area) patch.area = loc.area;
  if (loc.pincode) patch.pincode = loc.pincode;
  if (loc.addressLine && loc.hasVisitAddress) patch.address_line = loc.addressLine;
  return patch;
}

function inferCollectingField(
  state: WhatsappConversationState,
  customer: Customer,
  ctx: ConversationContext,
): CollectingField | undefined {
  if (ctx.collecting_field) return ctx.collecting_field as CollectingField;
  if (state === "pincode_collection") return "pincode";
  if (state === "address_collection") {
    const missing = getMissingFields(customer, ctx);
    return missing[0];
  }
  return undefined;
}

async function refreshCustomer(
  supabase: SupabaseClient,
  customerId: string,
): Promise<Customer | null> {
  const { data } = await supabase
    .from("customers")
    .select("*")
    .eq("id", customerId)
    .maybeSingle();
  return data as Customer | null;
}

async function saveCustomerField(
  supabase: SupabaseClient,
  customerId: string,
  field: CollectingField,
  value: string,
): Promise<string | null> {
  return saveCustomerPatch(supabase, customerId, { [field]: value.trim() });
}

function isUnknownCustomersColumnError(message: string): boolean {
  return (
    /could not find the '[a-z_]+' column of 'customers'/i.test(message) ||
    /schema cache/i.test(message)
  );
}

async function saveCustomerPatch(
  supabase: SupabaseClient,
  customerId: string,
  patch: CustomerLocationPatch,
): Promise<string | null> {
  const coreKeys = new Set(["area", "pincode", "address_line", "landmark"]);
  const core: Record<string, string> = { updated_at: new Date().toISOString() };
  const extra: Record<string, string> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (
      value === null &&
      (key === "area" || key === "pincode" || key === "address_line")
    ) {
      core[key] = "pending";
      continue;
    }
    if (typeof value !== "string" || !value.trim()) continue;
    const trimmed = value.trim();
    if (coreKeys.has(key)) core[key] = trimmed;
    else extra[key] = trimmed;
  }
  const entries = Object.entries({ ...core, ...extra }).filter(([key]) => key !== "updated_at");
  if (entries.length === 0) return null;

  const payload = { ...core, ...extra };
  const { error } = await supabase.from("customers").update(payload).eq("id", customerId);
  if (!error) return null;

  if (Object.keys(extra).length > 0 && isUnknownCustomersColumnError(error.message)) {
    console.warn(
      "[whatsapp] customer address component columns unavailable; core location saved, pending context remains fallback:",
      error.message,
    );
    const retry = await supabase.from("customers").update(core).eq("id", customerId);
    if (retry.error) {
      console.error("[whatsapp] customer location save failed:", retry.error.message);
      return retry.error.message;
    }
    return null;
  }

  console.error("[whatsapp] customer location save failed:", error.message);
  return error.message;
}

async function patchConversation(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  patch: Parameters<typeof updateConversation>[2],
): Promise<WhatsappConversation | null> {
  const result = await updateConversation(supabase, conversation.id, patch);
  return result.data;
}

function logBookingScheduleDecision(input: {
  mobile?: string;
  date?: string;
  slot?: string;
  dateStatus: string;
  slotStatus: string;
  nextAction: string;
  recovered: boolean;
}): void {
  console.log(
    [
      "[BOOKING_SCHEDULE]",
      `customer=${(input.mobile ?? "").replace(/\D/g, "").slice(-4).padStart(4, "*")}`,
      `date=${input.date || "none"}`,
      `slot=${input.slot || "none"}`,
      `dateStatus=${input.dateStatus}`,
      `slotStatus=${input.slotStatus}`,
      `nextAction=${input.nextAction}`,
      `recovered=${input.recovered}`,
    ].join(" "),
  );
}

async function abandonStaleMatchingRequest(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  ctx: ConversationContext,
): Promise<void> {
  const serviceRequestId = String(
    ctx.service_request_id ?? conversation.service_request_id ?? "",
  );
  if (!serviceRequestId) return;
  await cancelPendingOffersForServiceRequest(supabase, serviceRequestId);
  await updateRateCardAccepted(supabase, serviceRequestId, false);
  await updateServiceRequestStatus(supabase, serviceRequestId, "cancelled");
}

async function reconcileLocationChangeDownstream(
  input: BookingFlowInput,
  applied: AppliedIntent,
): Promise<{ applied: AppliedIntent; locked: boolean; stayOnStep: boolean }> {
  const state = applied.conversation.state;
  const ctx = applied.ctx;
  const blocked =
    applied.outsideServiceArea ||
    applied.invalidPincode ||
    applied.notMaharashtraPincode ||
    applied.pincodeAreaMismatch;

  if (!applied.locationChanged && !applied.matchingKeyChanged) {
    return { applied, locked: false, stayOnStep: false };
  }

  const bookingId = String(
    applied.conversation.booking_id ?? ctx.booking_id ?? "",
  );
  if (bookingId) {
    const { data: booking } = await input.supabase
      .from("booking")
      .select("id, booking_status, payment_status")
      .eq("id", bookingId)
      .maybeSingle();
    if (
      isPaymentOrAssignmentLocked({
        conversationState: state,
        bookingStatus: booking?.booking_status,
        paymentStatus: booking?.payment_status,
      })
    ) {
      return { applied: { ...applied, locationLocked: true }, locked: true, stayOnStep: true };
    }
    if (
      applied.matchingKeyChanged &&
      booking &&
      String(booking.booking_status) === "assigned"
    ) {
      await updateBookingStatus(
        input.supabase,
        bookingId,
        "cancelled",
        "customer_changed_location",
      );
      await abandonStaleMatchingRequest(input.supabase, applied.conversation, ctx);
      const nextCtx = contextWithoutStaleMatching(ctx, { booking_id: undefined });
      const patched = await patchConversation(input.supabase, applied.conversation, {
        service_request_id: null,
        booking_id: null,
        last_message_id: input.messageId,
        last_message_at: new Date().toISOString(),
        context: nextCtx,
      });
      return {
        applied: {
          ...applied,
          conversation: patched ?? applied.conversation,
          ctx: nextCtx,
        },
        locked: false,
        stayOnStep: false,
      };
    }
  }

  const serviceRequestId = String(
    ctx.service_request_id ?? applied.conversation.service_request_id ?? "",
  );

  if (serviceRequestId && applied.matchingKeyChanged) {
    await abandonStaleMatchingRequest(input.supabase, applied.conversation, ctx);
    const nextCtx = contextWithoutStaleMatching(ctx);
    const patched = await patchConversation(input.supabase, applied.conversation, {
      service_request_id: null,
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: nextCtx,
    });
    return {
      applied: {
        ...applied,
        conversation: patched ?? applied.conversation,
        ctx: nextCtx,
      },
      locked: false,
      stayOnStep: false,
    };
  }

  if (serviceRequestId && !applied.matchingKeyChanged && applied.merge?.current) {
    const loc = applied.merge.current;
    if (loc.area && loc.pincode && isHomigoServiceAreaPincode(loc.pincode)) {
      await syncCanonicalServiceRequestForMatching({
        supabase: input.supabase,
        serviceRequestId,
        area: loc.area,
        pincode: loc.pincode,
        address: loc.addressLine ?? "",
        serviceDate: ctx.service_date ? String(ctx.service_date) : undefined,
        slotValue: ctx.preferred_time_slot ? String(ctx.preferred_time_slot) : undefined,
      });
    }
  }

  const loc = validateBookingLocation(locationFromCustomer(applied.customer, applied.ctx));
  const needsAddressConfirm =
    !applied.ctx.previous_address_confirmed &&
    loc.status === "VALID" &&
    Boolean(loc.addressLine || loc.hasVisitAddress) &&
    applied.ctx.phase !== "confirm_saved_address" &&
    applied.ctx.phase !== "confirm_address_consistency" &&
    applied.ctx.phase !== "confirm_captured_address";

  const stay =
    !blocked &&
    !needsAddressConfirm &&
    ((state === "date_selection" && !applied.extracted.dateIso && !applied.matchingKeyChanged) ||
      (state === "slot_selection" && !applied.extracted.slot && !applied.matchingKeyChanged) ||
      (state === "worker_assignment" && !applied.matchingKeyChanged));

  return { applied, locked: false, stayOnStep: stay };
}

function contextWithoutStaleMatching(
  ctx: ConversationContext,
  extra: Partial<ConversationContext> = {},
): ConversationContext {
  return {
    ...ctx,
    preferred_time_slot: undefined,
    service_request_id: undefined,
    rate_card_id: undefined,
    matching_status: undefined,
    matching_batch: undefined,
    offer_count: undefined,
    dev_accept_links: undefined,
    ...extra,
  };
}

/**
 * If the stored appointment date/slot is no longer bookable *now*, recover
 * only the expired schedule fields. Does not touch 24h conversation expiry.
 */
async function recoverStaleBookingSchedule(
  input: BookingFlowInput,
  intro?: string,
): Promise<HandleMessageResult | null> {
  const { supabase, conversation, messageId, lang, customer } = input;
  const ctx = ctxOf(conversation);
  const validation = validateBookingDateAndSlot({
    selectedDate: ctx.service_date,
    selectedSlot: ctx.preferred_time_slot,
  });

  logBookingScheduleDecision({
    mobile: customer.mobile,
    date: ctx.service_date,
    slot: ctx.preferred_time_slot,
    dateStatus: validation.dateStatus,
    slotStatus: validation.slotStatus,
    nextAction: validation.nextAction,
    recovered: bookingScheduleNeedsRecovery(validation),
  });

  if (!bookingScheduleNeedsRecovery(validation)) return null;

  await abandonStaleMatchingRequest(supabase, conversation, ctx);

  const prefix = intro ? `${intro}\n\n` : "";

  if (validation.nextAction === "ASK_DATE") {
    const notice = validation.todayHasNoRemainingSlots
      ? NO_SLOTS_TODAY[lang]
      : selectedDatePassedMessage(lang);
    const send = await sendWhatsAppText(
      customer.mobile,
      `${prefix}${notice}\n\n${dateSelectionPrompt(lang)}`,
    );
    await patchConversation(supabase, conversation, {
      state: "date_selection",
      service_request_id: null,
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDateSelectionContext(
        contextWithoutStaleMatching(ctx, {
          service_date: undefined,
          preferred_time_slot: undefined,
        }),
      ),
    });
    return { handled: true, replied: send.ok };
  }

  const serviceDate = String(ctx.service_date ?? "");
  const send = await sendWhatsAppText(
    customer.mobile,
    `${prefix}${selectedSlotPassedMessage(lang, ctx.preferred_time_slot)}\n\n${slotSelectionPrompt(lang, serviceDate)}`,
  );
  await patchConversation(supabase, conversation, {
    state: "slot_selection",
    service_request_id: null,
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...buildSlotSelectionContext(
        contextWithoutStaleMatching(ctx),
        serviceDate,
      ),
      preferred_time_slot: undefined,
    },
  });
  return { handled: true, replied: send.ok };
}

async function resolveBookingServiceId(
  supabase: SupabaseClient,
  ctx: ConversationContext,
): Promise<string | undefined> {
  if (ctx.service_id) return String(ctx.service_id);
  if (!ctx.rate_card_id) return undefined;
  const card = await getRateCardById(supabase, String(ctx.rate_card_id));
  return card.data?.service_id;
}

function menuFromContext(ctx: ConversationContext): ServiceMenuEntry[] {
  const raw = ctx.service_menu;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (e): e is ServiceMenuEntry =>
      typeof e === "object" &&
      e !== null &&
      typeof (e as ServiceMenuEntry).id === "string" &&
      typeof (e as ServiceMenuEntry).index === "number",
  );
}

export async function persistExtractedBookingDetails(
  supabase: SupabaseClient,
  customerId: string,
  extracted: ExtractedBookingIntent,
  customer: Customer,
  ctx?: ConversationContext,
  originalText = "",
): Promise<string | null> {
  const source = mergeCustomerWithContext(customer, ctx);
  const current = currentLocationFromParts({
    area: source.area,
    pincode: source.pincode,
    addressLine: source.address_line,
    flatNumber: source.flat_number,
    buildingName: source.building_name,
  });
  const isCorrection =
    Boolean(extracted.isCorrection) ||
    inferLocationCorrection({
      text: originalText,
      extracted,
      current,
      collectingField: ctx?.collecting_field,
    });
  const merged = mergeCurrentLocation({
    current,
    incoming: extracted,
    text: originalText,
    isCorrection,
  });

  const patch: CustomerLocationPatch = { ...merged.persist };

  if (extracted.landmark && isPendingValue(source.landmark)) {
    patch.landmark = extracted.landmark;
  }

  const nextArea = merged.current.area;
  const nextPin =
    merged.current.pincode &&
    validateMaharashtraPincode(merged.current.pincode).valid &&
    isHomigoServiceAreaPincode(merged.current.pincode) &&
    !merged.pincodeAreaMismatch
      ? merged.current.pincode
      : null;
  const incomingAddress =
    extracted.addressLine &&
    !isMeaninglessAddressInput(extracted.addressLine) &&
    !hasMalformedAddressRemainder(
      extracted.addressLine,
      extracted.area ?? nextArea,
      extracted.pincode ?? nextPin,
    )
      ? extracted.addressLine
      : null;
  const incomingHasVisit = Boolean(incomingAddress && hasVisitAddressDetails(incomingAddress));
  const displayArea = nextArea && !isServiceLikeLocationToken(nextArea) ? nextArea : null;
  if (incomingHasVisit && incomingAddress) {
    const fromIncoming = validateBookingLocation({
      area: displayArea,
      pincode: nextPin,
      addressLine: incomingAddress,
      flatNumber: merged.current.flatNumber ?? extracted.houseNumber,
      buildingName: merged.current.buildingName ?? extracted.buildingName,
    });
    patch.address_line =
      formatVisitAddressLine({
        flatNumber: fromIncoming.components.flatNumber,
        buildingName: fromIncoming.components.buildingName,
        area: fromIncoming.area,
        pincode: fromIncoming.pincode ?? nextPin,
      }) || incomingAddress;
  }

  const composedFlat = merged.current.flatNumber ?? source.flat_number;
  const composedBuilding =
    merged.current.buildingName && !isServiceLikeLocationToken(merged.current.buildingName)
      ? merged.current.buildingName
      : extracted.buildingName;
  const draft = validateBookingLocation({
    area: nextArea,
    pincode: nextPin,
    addressLine: patch.address_line ?? merged.current.addressLine ?? source.address_line,
    landmark: patch.landmark ?? source.landmark,
    flatNumber: composedFlat,
    buildingName: composedBuilding,
  });

  if (
    !incomingHasVisit &&
    draft.specificArea &&
    draft.validPincode &&
    draft.hasPropertyIdentifier &&
    draft.hasBuildingName &&
    composedFlat &&
    composedBuilding &&
    nextArea &&
    nextPin
  ) {
    patch.address_line = formatVisitAddressLine({
      flatNumber: composedFlat,
      buildingName: composedBuilding,
      area: displayArea,
      pincode: nextPin,
    });
  }

  const loc = validateBookingLocation({
    area: nextArea,
    pincode: nextPin,
    addressLine: patch.address_line ?? merged.current.addressLine ?? source.address_line,
    landmark: patch.landmark ?? source.landmark,
    flatNumber: composedFlat,
    buildingName: composedBuilding,
  });
  if (loc.status === "VALID" && nextPin && isHomigoServiceAreaPincode(nextPin)) {
    Object.assign(patch, patchFromComponents(loc));
  }

  return saveCustomerPatch(supabase, customerId, patch);
}

function mergeExtractedSchedule(
  ctx: ConversationContext,
  extracted: ExtractedBookingIntent,
  originalMessage: string,
): ConversationContext {
  const next: ConversationContext = dropInheritedScheduleUnlessExtracted({ ...ctx }, extracted);
  if (extracted.serviceName) {
    next.service_name = extracted.serviceName;
    next.original_message = ctx.original_message ?? originalMessage;
    next.phase =
      ctx.phase === "confirm_saved_address" || ctx.phase === "confirm_address_consistency"
        ? ctx.phase
        : "booking";
  }
  if (
    extracted.dateIso &&
    !isPastDate(extracted.dateIso) &&
    isWithinBookingWindow(extracted.dateIso) &&
    hasAvailableSlotsForDate(extracted.dateIso)
  ) {
    next.service_date = extracted.dateIso;
  }
  if (extracted.slot) {
    const dateForSlot = String(extracted.dateIso ?? next.service_date ?? "");
    if (!dateForSlot || isSlotAvailableForDate(extracted.slot, dateForSlot)) {
      next.preferred_time_slot = extracted.slot.value;
    }
  }
  if (extracted.houseNumber) {
    next.pending_flat_number = extracted.houseNumber;
  }
  if (extracted.buildingName) {
    next.pending_building_name = extracted.buildingName;
  }
  const pinForReplaceClear =
    extracted.pincode ??
    (typeof next.booking_pincode === "string" ? next.booking_pincode : undefined);
  const areaForReplaceClear =
    extracted.area ??
    (typeof next.booking_area === "string" ? next.booking_area : undefined);
  const serviceableAreaAndPin =
    Boolean(pinForReplaceClear) &&
    isHomigoServiceAreaPincode(pinForReplaceClear) &&
    Boolean(areaForReplaceClear?.trim()) &&
    (areaForReplaceClear?.trim().toLowerCase() ?? "") !== "pending";
  if (extracted.addressLine || serviceableAreaAndPin) {
    next.replacing_saved_address = false;
    next.awaiting_new_location = false;
    if (extracted.addressLine) next.address_source = "extracted";
  }
  return next;
}

async function resolveExtractedService(
  supabase: SupabaseClient,
  lang: Lang,
  ctx: ConversationContext,
  extracted: ExtractedBookingIntent,
): Promise<{ ctx: ConversationContext; menu: ServiceMenuEntry[] }> {
  let menu = menuFromContext(ctx);
  if (menu.length === 0 && (extracted.serviceName || extracted.serviceIndex)) {
    const loaded = await loadServiceMenu(supabase, lang);
    if (!loaded.error) menu = loaded.menu;
  }

  if (!extracted.serviceName && extracted.serviceIndex == null) {
    return { ctx, menu };
  }

  const selected =
    (extracted.serviceIndex != null
      ? menu.find((entry) => entry.index === extracted.serviceIndex)
      : undefined) ??
    menu.find(
      (entry) =>
        entry.name.toLowerCase() === String(extracted.serviceName ?? "").toLowerCase(),
    ) ??
    resolveServiceFromMenu(extracted.serviceName ?? "", menu);

  if (!selected) {
    return {
      ctx: {
        ...ctx,
        service_name: extracted.serviceName ?? ctx.service_name,
      },
      menu,
    };
  }

  return {
    ctx: {
      ...ctx,
      service_id: selected.id,
      service_name: selected.name,
      service_menu: menu.length > 0 ? menu : ctx.service_menu,
      phase:
        ctx.phase === "confirm_saved_address" || ctx.phase === "confirm_address_consistency"
          ? ctx.phase
          : "booking",
    },
    menu,
  };
}

function ackForExtraction(
  lang: Lang,
  extracted: ExtractedBookingIntent,
  loc: ReturnType<typeof validateBookingLocation>,
  options: {
    invalidPincode?: boolean;
  },
): string | undefined {
  if (extracted.isCorrection && extracted.area && loc.specificArea) {
    return updatedLocationAck(
      lang,
      loc.area ?? extracted.area,
      extracted.pincode && loc.validPincode ? loc.pincode ?? extracted.pincode : undefined,
    );
  }
  if (extracted.isCorrection && extracted.pincode && loc.validPincode) {
    return updatedPincodeAck(lang, extracted.pincode);
  }
  if (options.invalidPincode) return undefined;
  if (loc.status === "VALID" && extracted.buildingName) {
    return ackBuildingComplete(lang, extracted.buildingName);
  }
  if (loc.status === "VALID" && (extracted.addressLine || (extracted.houseNumber && extracted.buildingName))) {
    return ACK_ADDRESS[lang];
  }
  if (extracted.houseNumber && (!loc.specificArea || !loc.validPincode)) {
    return ackFlatNoted(lang, extracted.houseNumber);
  }
  if (extracted.buildingName && (!loc.specificArea || !loc.validPincode)) {
    return ackBuildingNoted(lang, extracted.buildingName);
  }
  if (
    extracted.area &&
    extracted.pincode &&
    loc.specificArea &&
    loc.validPincode &&
    !extracted.houseNumber &&
    !extracted.buildingName &&
    !extracted.addressLine
  ) {
    return notedLocationAck(lang, loc.area ?? extracted.area, loc.pincode ?? extracted.pincode);
  }
  if (extracted.hasService && !extracted.area && !extracted.pincode && !extracted.houseNumber) {
    return ackServiceCaptured(lang, extracted.serviceName ?? "Homigo");
  }
  if (extracted.hasSchedule && !extracted.area && !extracted.pincode && !extracted.houseNumber) {
    return ackScheduleNoted(lang);
  }
  if (extracted.hasService || extracted.hasSchedule) return ACK_OUT_OF_ORDER[lang];
  return undefined;
}

interface AppliedIntent {
  customer: Customer;
  conversation: WhatsappConversation;
  ctx: ConversationContext;
  extracted: ExtractedBookingIntent;
  invalidPincode: boolean;
  notMaharashtraPincode: boolean;
  pincodeAreaMismatch: boolean;
  outsideServiceArea: boolean;
  saveError: string | null;
  hadSavedAddress: boolean;
  previousAddress: SavedAddressSnapshot | null;
  ack?: string;
  locationChanged?: boolean;
  matchingKeyChanged?: boolean;
  locationLocked?: boolean;
  merge?: LocationMergeResult;
}

function locationIssueFromExtracted(
  extracted: ExtractedBookingIntent,
  customer: Customer,
): {
  invalidPincode: boolean;
  notMaharashtraPincode: boolean;
  pincodeAreaMismatch: boolean;
  outsideServiceArea: boolean;
} {
  const pinCandidate = extracted.pincode;
  if (pinCandidate) {
    const pin = validateMaharashtraPincode(pinCandidate);
    if (pin.reason === "invalid_format") {
      return {
        invalidPincode: true,
        notMaharashtraPincode: false,
        pincodeAreaMismatch: false,
        outsideServiceArea: false,
      };
    }
    if (pin.reason === "not_maharashtra") {
      return {
        invalidPincode: false,
        notMaharashtraPincode: true,
        pincodeAreaMismatch: false,
        outsideServiceArea: false,
      };
    }
    if (pin.valid && !isHomigoServiceAreaPincode(pinCandidate)) {
      return {
        invalidPincode: false,
        notMaharashtraPincode: false,
        pincodeAreaMismatch: false,
        outsideServiceArea: true,
      };
    }
  }
  const areaCandidate =
    extracted.area && (isSpecificArea(extracted.area) || isHomigoServiceAreaName(extracted.area))
      ? extracted.area
      : isSpecificArea(customer.area) || isHomigoServiceAreaName(customer.area)
        ? customer.area
        : null;
  const pinForCombo = pinCandidate ?? (customer.pincode !== "pending" ? customer.pincode : null);
  if (
    pinForCombo &&
    validateMaharashtraPincode(pinForCombo).valid &&
    !isHomigoServiceAreaPincode(pinForCombo)
  ) {
    if (isHomigoServiceAreaName(areaCandidate) && !pinCandidate) {
      return {
        invalidPincode: false,
        notMaharashtraPincode: false,
        pincodeAreaMismatch: false,
        outsideServiceArea: false,
      };
    }
    return {
      invalidPincode: false,
      notMaharashtraPincode: false,
      pincodeAreaMismatch: false,
      outsideServiceArea: true,
    };
  }
  if (areaCandidate && pinForCombo) {
    const combo = validateAreaAndPincode({
      area: areaCandidate,
      pincode: pinForCombo,
    });
    if (combo.reason === "area_mismatch") {
      return {
        invalidPincode: false,
        notMaharashtraPincode: false,
        pincodeAreaMismatch: true,
        outsideServiceArea: false,
      };
    }
  }
  return {
    invalidPincode: Boolean(extracted.invalidPincode && !extracted.pincode),
    notMaharashtraPincode: false,
    pincodeAreaMismatch: false,
    outsideServiceArea: false,
  };
}

async function abortIfSaveFailed(
  input: BookingFlowInput,
  applied: AppliedIntent,
): Promise<HandleMessageResult | null> {
  if (!applied.saveError) return null;
  const send = await sendWhatsAppText(
    input.customer.mobile,
    GENERIC_ERROR[input.lang],
  );
  return { handled: true, replied: send.ok, error: applied.saveError };
}

async function applyExtractedIntent(
  input: BookingFlowInput,
  extracted: ExtractedBookingIntent,
): Promise<AppliedIntent> {
  extracted = sanitizeLocationExtractionForStep(
    input.conversation.state,
    extracted,
    input.text,
  );
  const previousAddress = capturePreviousAddress(input.customer);
  const hadSavedAddress = Boolean(previousAddress);
  let ctx = mergeExtractedSchedule(ctxOf(input.conversation), extracted, input.text);
  const resolved = await resolveExtractedService(
    input.supabase,
    input.lang,
    ctx,
    extracted,
  );
  ctx = resolved.ctx;

  const isolateFromProfile =
    Boolean(ctx.replacing_saved_address) ||
    Boolean(ctx.awaiting_new_location) ||
    (!ctx.previous_address_confirmed && !ctx.booking_location_active);
  const locationCtx = isolateFromProfile
    ? {
        ...ctx,
        booking_location_active: true,
        booking_area: ctx.booking_area ?? "",
        booking_pincode: ctx.booking_pincode ?? "",
      }
    : ctx;

  const customerWithFragments = mergeCustomerWithContext(
    {
      ...input.customer,
      flat_number:
        input.customer.flat_number ??
        (typeof ctx.pending_flat_number === "string" ? ctx.pending_flat_number : undefined),
      building_name:
        input.customer.building_name ??
        (typeof ctx.pending_building_name === "string" ? ctx.pending_building_name : undefined),
    },
    locationCtx,
  );

  const priorLocation = currentLocationFromParts({
    area: customerWithFragments.area,
    pincode: customerWithFragments.pincode,
    addressLine: customerWithFragments.address_line,
    flatNumber: customerWithFragments.flat_number,
    buildingName: customerWithFragments.building_name,
  });
  const correction = inferLocationCorrection({
    text: input.text,
    extracted,
    current: priorLocation,
    collectingField: ctx.collecting_field,
    state: input.conversation.state,
  });
  const mergedLocation = mergeCurrentLocation({
    current: priorLocation,
    incoming: extracted,
    text: input.text,
    isCorrection: Boolean(extracted.isCorrection) || correction,
  });

  if (
    !ctx.saved_address_line &&
    (correction || extracted.isCorrection) &&
    capturePreviousAddress(input.customer)
  ) {
    const saved = capturePreviousAddress(input.customer);
    if (saved) {
      ctx = {
        ...ctx,
        saved_area: saved.area ?? ctx.saved_area,
        saved_pincode: saved.pincode ?? ctx.saved_pincode,
        saved_address_line: saved.addressLine,
      };
    }
  }

  const saveError = await persistExtractedBookingDetails(
    input.supabase,
    input.customer.id,
    extracted,
    customerWithFragments,
    ctx,
    input.text,
  );
  if (saveError) {
    console.error("[whatsapp] extracted field save failed:", saveError);
  }

  const customerRaw =
    (await refreshCustomer(input.supabase, input.customer.id)) ?? input.customer;
  const appliedLocationPayload = messageHasLocationPayload(extracted);
  ctx = {
    ...ctx,
    booking_location_active: true,
    booking_area: mergedLocation.current.area ?? "",
    booking_pincode: mergedLocation.current.pincode ?? "",
    booking_address_line: mergedLocation.current.addressLine ?? undefined,
    booking_flat_number: mergedLocation.current.flatNumber ?? undefined,
    booking_building_name: mergedLocation.current.buildingName ?? undefined,
    booking_service_area_status: mergedLocation.current.serviceAreaStatus,
    awaiting_new_location:
      appliedLocationPayload && !mergedLocation.insufficient
        ? mergedLocation.outsideServiceArea || mergedLocation.notMaharashtraPincode
        : ctx.awaiting_new_location,
  };
  const customer = mergeCustomerWithContext(
    {
      ...customerRaw,
      flat_number:
        mergedLocation.current.flatNumber ??
        customerRaw.flat_number ??
        customerWithFragments.flat_number ??
        extracted.houseNumber,
      building_name:
        mergedLocation.current.buildingName ??
        customerRaw.building_name ??
        customerWithFragments.building_name ??
        extracted.buildingName,
    },
    ctx,
  );
  const locationIssue = {
    invalidPincode: mergedLocation.invalidPincode || locationIssueFromExtracted(extracted, customer).invalidPincode,
    notMaharashtraPincode: mergedLocation.notMaharashtraPincode,
    pincodeAreaMismatch: mergedLocation.pincodeAreaMismatch,
    outsideServiceArea: mergedLocation.outsideServiceArea,
  };
  const loc = validateBookingLocation(locationFromCustomer(customer, ctx));
  const statuses = locationFieldStatuses(loc);
  ctx = {
    ...ctx,
    area_status: statuses.area,
    pincode_status: statuses.pincode,
    address_status: statuses.address,
    address_validation_reason: statuses.reason ?? undefined,
    nudge_count: 0,
    previous_address_confirmed: mergedLocation.matchingKeyChanged
      ? false
      : ctx.previous_address_confirmed,
  };
  const patched = await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: ctx,
  });
  const conversation = patched ?? input.conversation;

  return {
    customer,
    conversation,
    ctx: ctxOf(conversation),
    extracted,
    invalidPincode: locationIssue.invalidPincode,
    notMaharashtraPincode: locationIssue.notMaharashtraPincode,
    pincodeAreaMismatch: locationIssue.pincodeAreaMismatch,
    outsideServiceArea: locationIssue.outsideServiceArea,
    saveError,
    hadSavedAddress,
    previousAddress,
    locationChanged: mergedLocation.changed,
    matchingKeyChanged: mergedLocation.matchingKeyChanged,
    merge: mergedLocation,
    ack: ackForExtraction(
      input.lang,
      { ...extracted, isCorrection: extracted.isCorrection || correction },
      loc,
      { invalidPincode: locationIssue.invalidPincode },
    ),
  };
}

function conversationLocationIsOutOfService(input: BookingFlowInput): boolean {
  const ctx = ctxOf(input.conversation);
  if (ctx.awaiting_new_location) return false;
  if (!ctx.previous_address_confirmed && !ctx.booking_location_active) return false;
  const status = String(ctx.booking_service_area_status ?? "");
  if (status === "outside" || status === "not_maharashtra") return true;
  const loc = validateBookingLocation(
    locationFromCustomer(mergeCustomerWithContext(input.customer, ctx), ctx),
  );
  return (
    loc.gaps.includes("outside_service_area") ||
    loc.gaps.includes("not_maharashtra_pincode")
  );
}

function authoritativeLocation(applied: AppliedIntent) {
  if (applied.merge) {
    return validateBookingLocation({
      area: applied.merge.current.area,
      pincode: applied.merge.current.pincode,
      addressLine: applied.merge.current.addressLine,
      flatNumber: applied.merge.current.flatNumber,
      buildingName: applied.merge.current.buildingName,
    });
  }
  return validateBookingLocation(locationFromCustomer(applied.customer, applied.ctx));
}

function locationPromptOptions(
  applied: AppliedIntent,
  extra: { fromSaved: boolean; justConfirmedLocation?: boolean; malformedRemainder?: boolean },
) {
  return {
    ...extra,
    awaitingNewLocation: Boolean(applied.ctx.awaiting_new_location),
  };
}

async function sendCurrentOutOfService(
  input: BookingFlowInput,
  applied: AppliedIntent,
  collectingField: CollectingField,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(
    applied.customer.mobile,
    SERVICE_AREA_UNAVAILABLE[input.lang],
  );
  await patchConversation(input.supabase, applied.conversation, {
    state: "pincode_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...buildDetailsCollectionContext({
        base: applied.ctx,
        collectingField,
      }),
      awaiting_new_location: true,
      booking_service_area_status: applied.merge?.current.serviceAreaStatus ?? "outside",
    },
  });
  return { handled: true, replied: send.ok };
}

async function enterWaitingForNewLocation(
  input: BookingFlowInput,
  ctx: ConversationContext,
  message: string,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(input.customer.mobile, message);
  await patchConversation(input.supabase, input.conversation, {
    state: "address_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: beginNewBookingLocationContext(ctx),
  });
  return { handled: true, replied: send.ok };
}

function hasIncomingBookingLocation(
  extracted: ExtractedBookingIntent,
  text: string,
): boolean {
  return messageHasLocationPayload(extracted) || isCompleteVisitExtraction(extracted, text);
}

function beginNewBookingLocationContext(base: ConversationContext): ConversationContext {
  return {
    ...buildDetailsCollectionContext({ base, collectingField: "address_line" }),
    replacing_saved_address: true,
    previous_address_offered: true,
    previous_address_confirmed: false,
    address_source: "new",
    awaiting_new_location: true,
    booking_location_active: true,
    booking_area: "",
    booking_pincode: "",
    booking_address_line: undefined,
    booking_flat_number: undefined,
    booking_building_name: undefined,
    booking_service_area_status: "incomplete",
  };
}

async function continueFromKnownData(
  input: BookingFlowInput,
  applied: AppliedIntent,
  intro?: string,
): Promise<HandleMessageResult> {
  const { supabase, messageId, lang } = input;
  const conversation = applied.conversation;
  const ctx = applied.ctx;
  const customer = applied.customer;
  const extracted = applied.extracted;
  const prefix = joinAck(intro, applied.ack ?? "") || intro;
  const ackConfirmsPincodeUpdate = Boolean(
    extracted.pincode &&
      applied.ack &&
      (applied.ack === updatedPincodeAck(lang, extracted.pincode) ||
        (extracted.area &&
          applied.ack === updatedLocationAck(lang, extracted.area, extracted.pincode))),
  );

  const shouldOfferPrevious = shouldOfferSavedAddress({
    hasSavedAddress: Boolean(applied.previousAddress),
    conversationState: conversation.state,
    ctx,
    hasIncomingLocation: hasIncomingBookingLocation(extracted, input.text),
  });
  if (shouldOfferPrevious && applied.previousAddress) {
    return enterAddressConfirmation(
      { ...input, conversation, customer },
      ctx,
      applied.previousAddress,
    );
  }

  const mayValidateServiceArea = bookingLocationReadyForServiceability({
    shouldOfferSavedAddress: shouldOfferPrevious,
    hasIncomingLocation: hasIncomingBookingLocation(extracted, input.text),
    ctx,
  });

  if (applied.saveError) {
    const failed = await abortIfSaveFailed(input, applied);
    if (failed) return failed;
  }

  if (applied.invalidPincode) {
    const send = await sendWhatsAppText(
      customer.mobile,
      joinAck(prefix, INVALID_PINCODE[lang]),
    );
    await patchConversation(supabase, conversation, {
      state: "pincode_collection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDetailsCollectionContext({ base: ctx, collectingField: "pincode" }),
    });
    return { handled: true, replied: send.ok };
  }

  if (mayValidateServiceArea && applied.notMaharashtraPincode) {
    return sendCurrentOutOfService(input, applied, "pincode");
  }

  if (mayValidateServiceArea && applied.outsideServiceArea) {
    return sendCurrentOutOfService(input, applied, "pincode");
  }

  if (applied.pincodeAreaMismatch) {
    const send = await sendWhatsAppText(
      customer.mobile,
      joinAck(prefix, PINCODE_AREA_MISMATCH[lang]),
    );
    await patchConversation(supabase, conversation, {
      state: "pincode_collection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDetailsCollectionContext({ base: ctx, collectingField: "pincode" }),
    });
    return { handled: true, replied: send.ok };
  }

  const loc = authoritativeLocation(applied);
  const currentStatus =
    applied.merge?.current.serviceAreaStatus ??
    resolveServiceAreaStatus({
      area: loc.area,
      pincode: loc.pincode,
    });
  if (
    mayValidateServiceArea &&
    (currentStatus === "outside" || currentStatus === "not_maharashtra")
  ) {
    return sendCurrentOutOfService(input, applied, "pincode");
  }
  const justConfirmedLocation = Boolean(
    extracted.area &&
      extracted.pincode &&
      loc.specificArea &&
      loc.validPincode &&
      !hasMalformedAddressRemainder(input.text, extracted.area, extracted.pincode),
  );
  const malformedRemainder = hasMalformedAddressRemainder(
    input.text,
    loc.area ?? extracted.area,
    loc.pincode ?? extracted.pincode,
  );

  const inLocationCollection =
    conversation.state === "address_collection" ||
    conversation.state === "pincode_collection" ||
    Boolean(ctx.collecting_field);
  const junkCandidate =
    Boolean(input.text.trim()) &&
    inLocationCollection &&
    !extracted.hasService &&
    !extracted.hasSchedule &&
    !extracted.area &&
    !extracted.pincode &&
    !extracted.addressLine &&
    !extracted.houseNumber &&
    !extracted.buildingName &&
    !extracted.invalidPincode &&
    !extracted.areaTooBroad &&
    extracted.yesNo == null &&
    !ctx.previous_address_confirmed;

  if (
    junkCandidate &&
    ((isDigitsOnlyInput(input.text) && !isValidIndianPincode(input.text.trim())) ||
      isMeaninglessAddressInput(input.text))
  ) {
    const prompt = promptForLocationGap(lang, loc, locationPromptOptions(applied, {
      fromSaved: false,
      justConfirmedLocation: false,
      malformedRemainder: false,
    }));
    const send = await sendWhatsAppText(customer.mobile, joinAck(prefix, prompt));
    await patchConversation(supabase, conversation, {
      state: loc.validPincode || loc.specificArea ? "address_collection" : conversation.state,
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDetailsCollectionContext({
        base: ctx,
        collectingField: loc.specificArea
          ? loc.validPincode
            ? "address_line"
            : "pincode"
          : "area",
      }),
    });
    return { handled: true, replied: send.ok };
  }

  const missing = getMissingFields(customer, ctx);
  const locationStarted =
    missing.length < 3 ||
    Boolean(ctx.collecting_field) ||
    hasValidBookingServiceContext(ctx) ||
    extracted.hasLocation ||
    Boolean(extracted.addressLine) ||
    Boolean(extracted.areaTooBroad);

  if (!locationStarted && !hasValidBookingServiceContext(ctx)) {
    const menuResult = await loadServiceMenu(supabase, lang);
    if (menuResult.error) {
      const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
      return { handled: true, replied: send.ok, error: menuResult.error };
    }
    const send = await sendWhatsAppText(
      customer.mobile,
      joinAck(prefix, menuResult.body),
    );
    await patchConversation(supabase, conversation, {
      state: "service_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildServiceMenuContext(
        lang,
        menuResult.menu,
        ctx.whatsapp_onboarding_started,
        {
          language_confirmed_at: ctx.language_confirmed_at,
          whatsapp_onboarding_started: ctx.whatsapp_onboarding_started,
        },
      ),
    });
    return { handled: true, replied: send.ok };
  }

  if (missing.includes("area") && missing.includes("pincode") && !ackConfirmsPincodeUpdate) {
    const prompt = promptForLocationGap(lang, loc, locationPromptOptions(applied, {
      fromSaved: applied.hadSavedAddress,
      justConfirmedLocation,
      malformedRemainder,
    }));
    const send = await sendWhatsAppText(customer.mobile, joinAck(prefix, prompt));
    await patchConversation(supabase, conversation, {
      state: "address_collection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDetailsCollectionContext({ base: ctx, collectingField: "area" }),
    });
    return { handled: true, replied: send.ok };
  }

  if (missing.includes("area")) {
    const send = await sendWhatsAppText(
      customer.mobile,
      joinAck(
        prefix,
        promptForLocationGap(lang, loc, locationPromptOptions(applied, {
          fromSaved: Boolean(loc.hasVisitAddress && applied.hadSavedAddress),
          justConfirmedLocation,
          malformedRemainder,
        })),
      ),
    );
    await patchConversation(supabase, conversation, {
      state: "address_collection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDetailsCollectionContext({ base: ctx, collectingField: "area" }),
    });
    return { handled: true, replied: send.ok };
  }

  if (missing.includes("pincode") && !ackConfirmsPincodeUpdate) {
    const gapPrompt = promptForLocationGap(lang, loc, locationPromptOptions(applied, {
      fromSaved: Boolean(loc.hasVisitAddress && applied.hadSavedAddress),
      justConfirmedLocation,
      malformedRemainder,
    }));
    const send = await sendWhatsAppText(
      customer.mobile,
      joinAck(prefix, gapPrompt),
    );
    await patchConversation(supabase, conversation, {
      state: "pincode_collection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDetailsCollectionContext({ base: ctx, collectingField: "pincode" }),
    });
    return { handled: true, replied: send.ok };
  }

  if (!hasValidBookingServiceContext(ctx)) {
    const menuResult = await loadServiceMenu(supabase, lang);
    if (menuResult.error) {
      const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
      return { handled: true, replied: send.ok, error: menuResult.error };
    }
    const send = await sendWhatsAppText(
      customer.mobile,
      joinAck(prefix, menuResult.body),
    );
    await patchConversation(supabase, conversation, {
      state: "service_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildServiceMenuContext(
        lang,
        menuResult.menu,
        ctx.whatsapp_onboarding_started,
        {
          language_confirmed_at: ctx.language_confirmed_at,
          whatsapp_onboarding_started: ctx.whatsapp_onboarding_started,
        },
      ),
    });
    return { handled: true, replied: send.ok };
  }

  const justCapturedCompleteVisit =
    loc.status === "VALID" && isCompleteVisitExtraction(extracted, input.text);
  const pinAlreadyServiceable = Boolean(
    loc.validPincode && loc.pincode && isHomigoServiceAreaPincode(loc.pincode),
  );
  const shouldAskNewCompleteAddress =
    Boolean(ctx.replacing_saved_address) && !pinAlreadyServiceable;

  if (
    (missing.includes("address_line") || shouldAskNewCompleteAddress) &&
    !(justCapturedCompleteVisit && !ctx.replacing_saved_address)
  ) {
    const prompt = shouldAskNewCompleteAddress
      ? ASK_NEW_COMPLETE_ADDRESS[lang]
      : promptForLocationGap(lang, loc, locationPromptOptions(applied, {
          fromSaved: false,
          justConfirmedLocation,
          malformedRemainder,
        }));
    const send = await sendWhatsAppText(
      customer.mobile,
      joinAck(prefix, prompt),
    );
    await patchConversation(supabase, conversation, {
      state: "address_collection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDetailsCollectionContext({
        base: ctx,
        collectingField: "address_line",
      }),
    });
    return { handled: true, replied: send.ok };
  }

  const capturedVisit =
    loc.status === "VALID" &&
    Boolean(
      customer.address_line ||
        extracted.addressLine ||
        (extracted.houseNumber && extracted.buildingName),
    );
  if (
    capturedVisit &&
    !ctx.previous_address_confirmed &&
    ctx.phase !== "confirm_saved_address" &&
    ctx.phase !== "confirm_address_consistency" &&
    ctx.phase !== "confirm_captured_address"
  ) {
    return enterCapturedAddressConfirmation(
      { ...input, conversation, customer },
      ctx,
      String(customer.address_line || extracted.addressLine || ""),
      loc.area,
      loc.pincode,
    );
  }

  const recoveredSchedule = await recoverStaleBookingSchedule(
    { ...input, conversation, customer },
    prefix || undefined,
  );
  if (recoveredSchedule) return recoveredSchedule;

  const serviceDate = String(ctx.service_date ?? "");
  if (!serviceDate) {
    const send = await sendWhatsAppText(
      customer.mobile,
      joinAck(prefix, dateSelectionPrompt(lang)),
    );
    await patchConversation(supabase, conversation, {
      state: "date_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDateSelectionContext(ctx),
    });
    return { handled: true, replied: send.ok };
  }

  const slot =
    (ctx.preferred_time_slot
      ? findSlotByValue(String(ctx.preferred_time_slot))
      : null) ?? extracted.slot ?? null;

  if (!slot) {
    const send = await sendWhatsAppText(
      customer.mobile,
      joinAck(prefix, slotSelectionPrompt(lang, serviceDate)),
    );
    await patchConversation(supabase, conversation, {
      state: "slot_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildSlotSelectionContext(ctx, serviceDate),
    });
    return { handled: true, replied: send.ok };
  }

  return proceedToRateCard(
    { ...input, conversation, customer },
    ctx,
    slot,
    serviceDate,
  );
}

async function recoverToServiceSelection(
  input: BookingFlowInput,
  reason: string,
): Promise<HandleMessageResult> {
  waDebug("BRANCH", {
    messageId: input.messageId,
    mobile: input.customer.mobile,
    branch: "recover_to_service_selection",
    error: reason,
  });

  const menuResult = await loadServiceMenu(input.supabase, input.lang);
  if (menuResult.error) {
    const send = await sendWhatsAppText(input.customer.mobile, GENERIC_ERROR[input.lang]);
    return { handled: true, replied: send.ok, error: menuResult.error };
  }

  const send = await sendWhatsAppText(input.customer.mobile, menuResult.body);
  const ctx = ctxOf(input.conversation);
  await patchConversation(input.supabase, input.conversation, {
    state: "service_selection",
    service_request_id: null,
    booking_id: null,
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: buildServiceMenuContext(
      input.lang,
      menuResult.menu,
      ctx.whatsapp_onboarding_started,
      ctx,
    ),
  });
  return { handled: true, replied: send.ok };
}

async function enterAddressConfirmation(
  input: BookingFlowInput,
  ctx: ConversationContext,
  saved: SavedAddressSnapshot,
): Promise<HandleMessageResult> {
  const body = savedAddressConfirmationMessage(input.lang, {
    area: saved.area ?? "",
    pincode: saved.pincode ?? "",
    addressLine: saved.addressLine,
  });
  const send = await sendWhatsAppText(input.customer.mobile, body);
  await patchConversation(input.supabase, input.conversation, {
    state: "address_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: buildAddressConfirmationContext({
      base: ctx,
      area: saved.area ?? "",
      pincode: saved.pincode ?? "",
      addressLine: saved.addressLine,
    }),
  });
  return { handled: true, replied: send.ok };
}

async function enterAddressConsistency(
  input: BookingFlowInput,
  ctx: ConversationContext,
  saved: SavedAddressSnapshot,
  current: { area: string; pincode: string },
): Promise<HandleMessageResult> {
  const body = addressConsistencyMessage(input.lang, {
    savedArea: saved.area ?? "the previous location",
    currentArea: current.area,
    currentPincode: current.pincode,
  });
  const send = await sendWhatsAppText(input.customer.mobile, body);
  await patchConversation(input.supabase, input.conversation, {
    state: "address_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: buildAddressConsistencyContext({
      base: ctx,
      area: saved.area ?? "",
      pincode: saved.pincode ?? "",
      addressLine: saved.addressLine,
    }),
  });
  return { handled: true, replied: send.ok };
}

function savedSnapshotFromContext(ctx: ConversationContext): SavedAddressSnapshot | null {
  if (!ctx.saved_address_line?.trim()) return null;
  return {
    area: ctx.saved_area?.trim() || null,
    pincode: ctx.saved_pincode?.trim() || null,
    addressLine: ctx.saved_address_line.trim(),
  };
}

async function enterDateSelection(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  if (!hasValidBookingServiceContext(ctx)) {
    return recoverToServiceSelection(input, "missing_service_context_for_date");
  }

  const freshCustomer =
    (await refreshCustomer(input.supabase, input.customer.id)) ?? input.customer;
  if (getMissingFields(freshCustomer, ctx).length > 0) {
    return beginProfileCollectionAfterService(input, freshCustomer, ctx);
  }

  const send = await sendWhatsAppText(
    input.customer.mobile,
    dateSelectionPrompt(input.lang),
  );
  await patchConversation(input.supabase, input.conversation, {
    state: "date_selection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: buildDateSelectionContext(ctx),
  });
  return { handled: true, replied: send.ok };
}

async function beginProfileCollectionAfterService(
  input: BookingFlowInput,
  customer: Customer,
  ctx: ConversationContext,
  _source: "service_selection" | "field_saved" = "service_selection",
): Promise<HandleMessageResult> {
  const isolatedCtx =
    ctx.previous_address_confirmed ||
    ctx.booking_location_active ||
    ctx.replacing_saved_address
      ? ctx
      : {
          ...ctx,
          booking_location_active: true,
          booking_area: "",
          booking_pincode: "",
          booking_address_line: undefined,
          booking_flat_number: undefined,
          booking_building_name: undefined,
          booking_service_area_status: "incomplete" as const,
          previous_address_confirmed: false,
        };
  const conversation = {
    ...input.conversation,
    context: isolatedCtx,
  };
  return continueFromKnownData(
    { ...input, customer, conversation },
    {
      customer,
      conversation,
      ctx: isolatedCtx,
      extracted: {},
      invalidPincode: false,
      notMaharashtraPincode: false,
      pincodeAreaMismatch: false,
      outsideServiceArea: false,
      saveError: null,
      hadSavedAddress: hasPreviousSavedAddress(customer),
      previousAddress: capturePreviousAddress(customer),
    },
  );
}

async function handleSavedAddressConfirmation(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const extracted = extractBookingIntent(input.text, {
    menu: menuFromContext(ctx),
    state: input.conversation.state,
    phase: "confirm_saved_address",
    knownArea: input.customer.area,
    knownPincode: input.customer.pincode,
    collectingField: "address_line",
  });
  const saved = savedSnapshotFromContext(ctx) ?? capturePreviousAddress(input.customer);

  if (isCompleteVisitExtraction(extracted, input.text) && isStandaloneConfirmReply(input.text, extracted) == null) {
    const applied = await applyExtractedIntent(
      {
        ...input,
        conversation: {
          ...input.conversation,
          context: beginNewBookingLocationContext(ctx),
        },
      },
      extracted,
    );
    const failed = await abortIfSaveFailed(input, applied);
    if (failed) return failed;
    const loc = validateBookingLocation(
      locationFromCustomer(applied.customer, applied.ctx),
    );
    if (loc.status === "VALID") {
      return enterCapturedAddressConfirmation(
        { ...input, conversation: applied.conversation, customer: applied.customer },
        applied.ctx,
        String(applied.customer.address_line || extracted.addressLine || ""),
        loc.area,
        loc.pincode,
      );
    }
    return continueFromKnownData(
      { ...input, conversation: applied.conversation, customer: applied.customer },
      { ...applied, hadSavedAddress: false, previousAddress: null },
    );
  }

  if (isStandaloneConfirmReply(input.text, extracted) === "yes" || input.text.trim() === "1") {
    if (!saved) {
      const send = await sendWhatsAppText(
        input.customer.mobile,
        ASK_NEW_COMPLETE_ADDRESS[input.lang],
      );
      await patchConversation(input.supabase, input.conversation, {
        state: "address_collection",
        last_message_id: input.messageId,
        last_message_at: new Date().toISOString(),
        context: beginNewBookingLocationContext(ctx),
      });
      return { handled: true, replied: send.ok };
    }

    const savedLoc = validateSavedAddress(saved);
    if (
      savedLoc.gaps.includes("outside_service_area") ||
      savedLoc.gaps.includes("not_maharashtra_pincode")
    ) {
      const send = await sendWhatsAppText(
        input.customer.mobile,
        SERVICE_AREA_UNAVAILABLE[input.lang],
      );
      await patchConversation(input.supabase, input.conversation, {
        state: "pincode_collection",
        last_message_id: input.messageId,
        last_message_at: new Date().toISOString(),
        context: {
          ...beginNewBookingLocationContext(ctx),
          booking_service_area_status: "outside",
        },
      });
      return { handled: true, replied: send.ok };
    }
    if (savedLoc.status !== "VALID") {
      const prompt = joinAck(
        SAVED_ADDRESS_INCOMPLETE[input.lang],
        promptForLocationGap(input.lang, savedLoc, {
          fromSaved: true,
        }),
      );
      const missing = savedLoc.gaps.includes("missing_pincode") || savedLoc.gaps.includes("invalid_pincode")
        ? "pincode"
        : savedLoc.gaps.includes("missing_area") || savedLoc.gaps.includes("broad_area")
          ? "area"
          : "address_line";
      const send = await sendWhatsAppText(input.customer.mobile, prompt);
      await patchConversation(input.supabase, input.conversation, {
        state: missing === "pincode" ? "pincode_collection" : "address_collection",
        last_message_id: input.messageId,
        last_message_at: new Date().toISOString(),
        context: {
          ...buildDetailsCollectionContext({ base: ctx, collectingField: missing }),
          previous_address_offered: true,
          previous_address_confirmed: false,
        },
      });
      return { handled: true, replied: send.ok };
    }

    const currentArea = isSpecificArea(input.customer.area) ? input.customer.area : savedLoc.area;
    const currentPin =
      input.customer.pincode && input.customer.pincode !== "pending"
        ? input.customer.pincode
        : savedLoc.pincode;
    if (
      !locationsAreConsistent(
        { area: currentArea, pincode: currentPin },
        { area: savedLoc.area, pincode: savedLoc.pincode },
      )
    ) {
      return enterAddressConsistency(
        input,
        ctx,
        saved,
        { area: currentArea ?? "", pincode: currentPin ?? "" },
      );
    }

    const saveError = await saveCustomerPatch(
      input.supabase,
      input.customer.id,
      patchFromComponents(savedLoc),
    );
    if (saveError) {
      console.error("[whatsapp] saved address restore failed:", saveError);
      const send = await sendWhatsAppText(
        input.customer.mobile,
        GENERIC_ERROR[input.lang],
      );
      return { handled: true, replied: send.ok, error: saveError };
    }
    const customer =
      (await refreshCustomer(input.supabase, input.customer.id)) ?? input.customer;
    const confirmedCtx = {
      ...ctx,
      phase: "booking" as const,
      previous_address_offered: true,
      previous_address_confirmed: true,
      replacing_saved_address: false,
      collecting_field: undefined,
      address_source: "saved" as const,
      booking_location_active: true,
      booking_area: savedLoc.area ?? "",
      booking_pincode: savedLoc.pincode ?? "",
      booking_address_line: saved.addressLine,
      booking_service_area_status: "valid" as const,
    };
    const patched = await patchConversation(input.supabase, input.conversation, {
      context: confirmedCtx,
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
    });
    return continueFromKnownData(
      { ...input, customer, conversation: patched ?? input.conversation },
      {
        customer,
        conversation: patched ?? input.conversation,
        ctx: confirmedCtx,
        extracted: { yesNo: "yes" },
        invalidPincode: false,
        notMaharashtraPincode: false,
        pincodeAreaMismatch: false,
      outsideServiceArea: false,
        saveError: null,
        hadSavedAddress: false,
        previousAddress: null,
      },
    );
  }

  if (
    (extracted.yesNo === "no" ||
      input.text.trim() === "2" ||
      looksLikeChangeAddress(input.text)) &&
    !hasIncomingBookingLocation(extracted, input.text)
  ) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      ASK_NEW_COMPLETE_ADDRESS[input.lang],
    );
    await patchConversation(input.supabase, input.conversation, {
      state: "address_collection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: beginNewBookingLocationContext(ctx),
    });
    return { handled: true, replied: send.ok };
  }

  if (isCompleteVisitExtraction(extracted, input.text)) {
    const applied = await applyExtractedIntent(
      {
        ...input,
        conversation: {
          ...input.conversation,
          context: beginNewBookingLocationContext(ctx),
        },
      },
      extracted,
    );
    const failed = await abortIfSaveFailed(input, applied);
    if (failed) return failed;
    return continueFromKnownData(
      { ...input, conversation: applied.conversation, customer: applied.customer },
      { ...applied, hadSavedAddress: false, previousAddress: null },
    );
  }

  if (extracted.area || extracted.pincode || extracted.invalidPincode || extracted.areaTooBroad) {
    const applied = await applyExtractedIntent(
      {
        ...input,
        conversation: {
          ...input.conversation,
          context: beginNewBookingLocationContext(ctx),
        },
      },
      extracted,
    );
    const failed = await abortIfSaveFailed(input, applied);
    if (failed) return failed;
    return continueFromKnownData(
      { ...input, conversation: applied.conversation, customer: applied.customer },
      { ...applied, hadSavedAddress: false, previousAddress: null },
    );
  }

  const send = await sendWhatsAppText(
    input.customer.mobile,
    INVALID_ADDRESS_CONFIRM_REPLY[input.lang],
  );
  return { handled: true, replied: send.ok };
}

async function handleAddressConsistency(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const extracted = extractBookingIntent(input.text, {
    menu: menuFromContext(ctx),
    state: input.conversation.state,
    phase: "confirm_address_consistency",
  });
  const saved = savedSnapshotFromContext(ctx);

  if (extracted.yesNo === "yes" || input.text.trim() === "1") {
    if (!saved) {
      return handleSavedAddressConfirmation(
        input,
        { ...ctx, phase: "confirm_saved_address" },
      );
    }
    const savedLoc = validateSavedAddress(saved);
    if (savedLoc.status !== "VALID") {
      return handleSavedAddressConfirmation(
        { ...input, text: "1" },
        { ...ctx, phase: "confirm_saved_address", saved_address_line: saved.addressLine },
      );
    }
    const saveError = await saveCustomerPatch(
      input.supabase,
      input.customer.id,
      patchFromComponents(savedLoc),
    );
    if (saveError) {
      console.error("[whatsapp] consistency previous-address restore failed:", saveError);
      const send = await sendWhatsAppText(
        input.customer.mobile,
        GENERIC_ERROR[input.lang],
      );
      return { handled: true, replied: send.ok, error: saveError };
    }
    const customer =
      (await refreshCustomer(input.supabase, input.customer.id)) ?? input.customer;
    const confirmedCtx = {
      ...ctx,
      phase: "booking" as const,
      previous_address_offered: true,
      previous_address_confirmed: true,
      replacing_saved_address: false,
      collecting_field: undefined,
      address_source: "saved" as const,
      booking_location_active: true,
      booking_area: savedLoc.area ?? "",
      booking_pincode: savedLoc.pincode ?? "",
      booking_address_line: saved.addressLine,
      booking_service_area_status: "valid" as const,
    };
    const patched = await patchConversation(input.supabase, input.conversation, {
      context: confirmedCtx,
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
    });
    return continueFromKnownData(
      { ...input, customer, conversation: patched ?? input.conversation },
      {
        customer,
        conversation: patched ?? input.conversation,
        ctx: confirmedCtx,
        extracted: { yesNo: "yes" },
        invalidPincode: false,
        notMaharashtraPincode: false,
        pincodeAreaMismatch: false,
      outsideServiceArea: false,
        saveError: null,
        hadSavedAddress: false,
        previousAddress: null,
      },
    );
  }

  if (
    (extracted.yesNo === "no" ||
      input.text.trim() === "2" ||
      looksLikeChangeAddress(input.text)) &&
    !hasIncomingBookingLocation(extracted, input.text)
  ) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      ASK_NEW_COMPLETE_ADDRESS[input.lang],
    );
    await patchConversation(input.supabase, input.conversation, {
      state: "address_collection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: beginNewBookingLocationContext(ctx),
    });
    return { handled: true, replied: send.ok };
  }

  if (isCompleteVisitExtraction(extracted, input.text)) {
    const applied = await applyExtractedIntent(
      {
        ...input,
        conversation: {
          ...input.conversation,
          context: beginNewBookingLocationContext(ctx),
        },
      },
      extracted,
    );
    const failed = await abortIfSaveFailed(input, applied);
    if (failed) return failed;
    return continueFromKnownData(
      { ...input, conversation: applied.conversation, customer: applied.customer },
      { ...applied, hadSavedAddress: false, previousAddress: null },
    );
  }

  if (extracted.area || extracted.pincode || extracted.houseNumber || extracted.buildingName) {
    const applied = await applyExtractedIntent(input, extracted);
    const failed = await abortIfSaveFailed(input, applied);
    if (failed) return failed;
    if (saved) {
      return enterAddressConsistency(
        { ...input, conversation: applied.conversation, customer: applied.customer },
        applied.ctx,
        saved,
        {
          area: isSpecificArea(applied.customer.area) ? applied.customer.area : "",
          pincode:
            applied.customer.pincode && applied.customer.pincode !== "pending"
              ? applied.customer.pincode
              : "",
        },
      );
    }
    return continueFromKnownData(
      { ...input, conversation: applied.conversation, customer: applied.customer },
      applied,
    );
  }

  const savedArea = saved?.area ?? "the previous location";
  const send = await sendWhatsAppText(
    input.customer.mobile,
    addressConsistencyMessage(input.lang, {
      savedArea,
      currentArea: isSpecificArea(input.customer.area) ? input.customer.area : "",
      currentPincode: input.customer.pincode !== "pending" ? input.customer.pincode : "",
    }),
  );
  return { handled: true, replied: send.ok };
}

async function handleServiceSelection(
  input: BookingFlowInput,
): Promise<HandleMessageResult> {
  const { supabase, conversation, text, messageId, lang, customer } = input;
  const ctx = ctxOf(conversation);
  const menu = menuFromContext(ctx);

  if (menu.length === 0) {
    const menuResult = await loadServiceMenu(supabase, lang);
    if (menuResult.error) {
      const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
      return { handled: true, replied: send.ok, error: menuResult.error };
    }
    const send = await sendWhatsAppText(customer.mobile, menuResult.body);
    await patchConversation(supabase, conversation, {
      state: "service_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildServiceMenuContext(lang, menuResult.menu, ctx.whatsapp_onboarding_started, ctx),
    });
    return { handled: true, replied: send.ok };
  }

  const selected = resolveServiceFromMenu(text, menu);
  if (!selected) {
    const menuResult = await loadServiceMenu(supabase, lang);
    if (menuResult.error) {
      const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
      return { handled: true, replied: send.ok, error: menuResult.error };
    }
    const body = `${INVALID_SERVICE_SELECTION[lang]}\n\n${menuResult.body}`;
    const send = await sendWhatsAppText(customer.mobile, body);
    await patchConversation(supabase, conversation, {
      state: "service_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildServiceMenuContext(lang, menuResult.menu, ctx.whatsapp_onboarding_started, ctx),
    });
    return { handled: true, replied: send.ok };
  }

  const serviceCtx = buildServiceSelectedContext({
    serviceId: selected.id,
    serviceName: selected.name,
    originalMessage: text,
    languageConfirmedAt: ctx.language_confirmed_at,
    whatsappOnboardingStarted: ctx.whatsapp_onboarding_started,
  });

  const patched = await patchConversation(supabase, conversation, {
    context: serviceCtx,
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
  });

  const freshCustomer = (await refreshCustomer(supabase, customer.id)) ?? customer;
  return beginProfileCollectionAfterService(
    { ...input, conversation: patched ?? conversation },
    freshCustomer,
    serviceCtx,
  );
}

async function handleDetailsCollection(
  input: BookingFlowInput,
): Promise<HandleMessageResult> {
  const { supabase, conversation, text, messageId, lang, customer } = input;
  const ctx = ctxOf(conversation);

  if (ctx.phase === "confirm_saved_address") {
    return handleSavedAddressConfirmation(input, ctx);
  }

  const freshCustomer = (await refreshCustomer(supabase, customer.id)) ?? customer;
  const field = inferCollectingField(conversation.state, freshCustomer, ctx);

  if (!field) {
    return beginProfileCollectionAfterService(input, freshCustomer, ctx);
  }

  const value = text.trim();
  if (!value) {
    const send = await sendWhatsAppText(
      customer.mobile,
      promptForField(field, lang),
    );
    return { handled: true, replied: send.ok };
  }

  if (field === "pincode") {
    const pinCheck = validateMaharashtraPincode(value);
    if (pinCheck.reason === "invalid_format" || pinCheck.reason === "missing") {
      const send = await sendWhatsAppText(customer.mobile, INVALID_PINCODE[lang]);
      return { handled: true, replied: send.ok };
    }
    if (pinCheck.reason === "not_maharashtra") {
      const send = await sendWhatsAppText(customer.mobile, SERVICE_AREA_UNAVAILABLE[lang]);
      return { handled: true, replied: send.ok };
    }
    if (!isHomigoServiceAreaPincode(value)) {
      const send = await sendWhatsAppText(customer.mobile, SERVICE_AREA_UNAVAILABLE[lang]);
      return { handled: true, replied: send.ok };
    }
    const combo = validateAreaAndPincode({
      area: freshCustomer.area,
      pincode: value,
    });
    if (combo.reason === "area_mismatch") {
      const send = await sendWhatsAppText(customer.mobile, PINCODE_AREA_MISMATCH[lang]);
      return { handled: true, replied: send.ok };
    }
  }

  if (field === "area") {
    const combo = validateAreaAndPincode({
      area: value,
      pincode: freshCustomer.pincode,
    });
    if (combo.reason === "area_mismatch") {
      const send = await sendWhatsAppText(customer.mobile, PINCODE_AREA_MISMATCH[lang]);
      return { handled: true, replied: send.ok };
    }
  }

  const saveError = await saveCustomerField(supabase, customer.id, field, value);
  if (saveError) {
    console.error("[whatsapp] customer field save failed:", saveError);
    const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
    return { handled: true, replied: send.ok, error: saveError };
  }

  const updatedCustomer = (await refreshCustomer(supabase, customer.id)) ?? freshCustomer;
  return beginProfileCollectionAfterService(input, updatedCustomer, ctx, "field_saved");
}

async function handleDateSelection(
  input: BookingFlowInput,
): Promise<HandleMessageResult> {
  const { supabase, conversation, text, messageId, lang, customer } = input;
  const ctx = ctxOf(conversation);
  const trimmed = text.trim();

  waDebug("DATE", {
    messageId,
    mobile: customer.mobile,
    textPreview: trimmed,
    state: conversation.state,
    phase: String(ctx.phase ?? ""),
    collecting_field: String(ctx.collecting_field ?? ""),
    service_id: String(ctx.service_id ?? ""),
    service_request_id: String(ctx.service_request_id ?? ""),
    service_date: String(ctx.service_date ?? ""),
  });

  if (!hasValidBookingServiceContext(ctx)) {
    return recoverToServiceSelection(input, "invalid_date_selection_context");
  }

  if (isGreeting(trimmed)) {
    const send = await sendWhatsAppText(customer.mobile, dateSelectionPrompt(lang));
    await patchConversation(supabase, conversation, {
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
    });
    return { handled: true, replied: send.ok };
  }

  if (!ctx.awaiting_custom_date && isCustomDateMenuChoice(trimmed)) {
    const send = await sendWhatsAppText(customer.mobile, CUSTOM_DATE_INSTRUCTION[lang]);
    await patchConversation(supabase, conversation, {
      state: "date_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildAwaitingCustomDateContext(ctx),
    });
    return { handled: true, replied: send.ok };
  }

  const isoDate = parseBookingDateSelection(trimmed);

  waDebug("DATE", {
    messageId,
    mobile: customer.mobile,
    textPreview: trimmed,
    state: conversation.state,
    phase: String(ctx.phase ?? ""),
    collecting_field: String(ctx.collecting_field ?? ""),
    service_id: String(ctx.service_id ?? ""),
    parsed_date: isoDate ?? "null",
    is_past: isoDate ? isPastDate(isoDate) : true,
  });

  if (!isoDate) {
    const looksLikeDate = /^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(trimmed);
    const body = looksLikeDate
      ? `${INVALID_DATE[lang]}\n\n${dateSelectionPrompt(lang)}`
      : `${INVALID_DATE[lang]}\n\n${dateSelectionPrompt(lang)}`;
    const send = await sendWhatsAppText(customer.mobile, body);
    await patchConversation(supabase, conversation, {
      state: "date_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDateSelectionContext(ctx),
    });
    return { handled: true, replied: send.ok };
  }

  if (isPastDate(isoDate)) {
    const send = await sendWhatsAppText(
      customer.mobile,
      `${INVALID_DATE[lang]}\n\n${dateSelectionPrompt(lang)}`,
    );
    await patchConversation(supabase, conversation, {
      state: "date_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDateSelectionContext(ctx),
    });
    return { handled: true, replied: send.ok };
  }

  if (!hasAvailableSlotsForDate(isoDate)) {
    const send = await sendWhatsAppText(
      customer.mobile,
      `${NO_SLOTS_TODAY[lang]}\n\n${dateSelectionPrompt(lang)}`,
    );
    await patchConversation(supabase, conversation, {
      state: "date_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildDateSelectionContext(ctx),
    });
    return { handled: true, replied: send.ok };
  }

  const nextCtx = {
    ...buildDateSelectionContext({ ...ctx, service_date: isoDate }),
    service_date: isoDate,
  };
  const patched = await patchConversation(supabase, conversation, {
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: nextCtx,
  });
  return continueFromKnownData(
    { ...input, conversation: patched ?? conversation },
    {
      customer,
      conversation: patched ?? conversation,
      ctx: nextCtx,
      extracted: { dateIso: isoDate, hasSchedule: true },
      invalidPincode: false,
      notMaharashtraPincode: false,
      pincodeAreaMismatch: false,
      outsideServiceArea: false,
      saveError: null,
      hadSavedAddress: false,
      previousAddress: null,
    },
  );
}

async function handleSlotSelection(
  input: BookingFlowInput,
): Promise<HandleMessageResult> {
  const { supabase, conversation, text, messageId, lang, customer } = input;
  const ctx = ctxOf(conversation);

  if (!hasValidBookingServiceContext(ctx)) {
    return recoverToServiceSelection(input, "invalid_slot_selection_context");
  }

  if (isGreeting(text.trim())) {
    const send = await sendWhatsAppText(
      customer.mobile,
      slotSelectionPrompt(lang, String(ctx.service_date ?? "")),
    );
    await patchConversation(supabase, conversation, {
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
    });
    return { handled: true, replied: send.ok };
  }

  const slot = parseSlotSelection(text);
  if (!slot) {
    const send = await sendWhatsAppText(
      customer.mobile,
      `${INVALID_SLOT[lang]}\n\n${slotSelectionPrompt(lang)}`,
    );
    return { handled: true, replied: send.ok };
  }

  const serviceId = String(ctx.service_id ?? "");
  const serviceName = String(ctx.service_name ?? "Service");
  const serviceDate = String(ctx.service_date ?? "");

  if (!serviceDate) {
    return enterDateSelection(input, ctx);
  }

  if (!isSlotAvailableForDate(slot, serviceDate)) {
    const send = await sendWhatsAppText(
      customer.mobile,
      `${SLOT_EXPIRED[lang]}\n\n${slotSelectionPrompt(lang, serviceDate)}`,
    );
    await patchConversation(supabase, conversation, {
      state: "slot_selection",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildSlotSelectionContext(ctx, serviceDate),
    });
    return { handled: true, replied: send.ok };
  }

  return proceedToRateCard(input, ctx, slot, serviceDate);
}

async function syncCanonicalServiceRequestForMatching(input: {
  supabase: SupabaseClient;
  serviceRequestId: string;
  area: string;
  pincode: string;
  address: string;
  serviceDate?: string;
  slotValue?: string;
}): Promise<{ error: string | null; area: string; pincode: string; address: string }> {
  const combo = validateAreaAndPincode({ area: input.area, pincode: input.pincode });
  if (!combo.valid || !combo.areaMatched) {
    return {
      error: combo.reason === "area_mismatch" ? "pincode_area_mismatch" : "incomplete_location",
      area: input.area,
      pincode: input.pincode,
      address: input.address,
    };
  }
  const result = await updateServiceRequestDetails(input.supabase, input.serviceRequestId, {
    area: input.area,
    pincode: combo.normalizedPincode ?? input.pincode,
    address: input.address,
    service_date: input.serviceDate?.trim() || undefined,
    preferred_time_slot: input.slotValue?.trim() || undefined,
  });
  if (result.error) {
    console.error("[whatsapp] service request canonical update failed:", result.error);
    return {
      error: result.error,
      area: input.area,
      pincode: input.pincode,
      address: input.address,
    };
  }
  return {
    error: null,
    area: input.area,
    pincode: combo.normalizedPincode ?? input.pincode,
    address: input.address,
  };
}

async function proceedToRateCard(
  input: BookingFlowInput,
  ctx: ConversationContext,
  slot: TimeSlotOption,
  serviceDate: string,
): Promise<HandleMessageResult> {
  const recovered = await recoverStaleBookingSchedule({
    ...input,
    conversation: {
      ...input.conversation,
      context: { ...ctx, service_date: serviceDate, preferred_time_slot: slot.value },
    },
  });
  if (recovered) return recovered;

  const { supabase, conversation, text, messageId, lang, customer } = input;
  const serviceId = String(ctx.service_id ?? "");
  const serviceName = String(ctx.service_name ?? "Service");
  const freshCustomer = (await refreshCustomer(supabase, customer.id)) ?? customer;
  const mergedCustomer = mergeCustomerWithContext(freshCustomer, ctx);
  const matchLoc = validateBookingLocation(locationInputFromCustomer(mergedCustomer, ctx));
  const visitAddress = resolvedVisitAddress(mergedCustomer, ctx);

  if (
    !canAssignNearbyWorker({
      area: matchLoc.area ?? mergedCustomer.area,
      pincode: matchLoc.pincode ?? mergedCustomer.pincode,
      addressLine: visitAddress,
      flatNumber: matchLoc.components.flatNumber,
      buildingName: matchLoc.components.buildingName,
    })
  ) {
    logBookingTrace({
      messageId,
      mobile: customer.mobile,
      state: conversation.state,
      ctx,
      customer: mergedCustomer,
      action: "ask_missing_location",
    });
    return continueFromKnownData(
      { ...input, customer: mergedCustomer, conversation },
      {
        customer: mergedCustomer,
        conversation,
        ctx,
        extracted: {},
        invalidPincode: false,
        notMaharashtraPincode: false,
        pincodeAreaMismatch: false,
      outsideServiceArea: false,
        saveError: null,
        hadSavedAddress: false,
        previousAddress: null,
      },
    );
  }

  if (!ctx.previous_address_confirmed) {
    return enterCapturedAddressConfirmation(
      { ...input, customer: mergedCustomer, conversation },
      ctx,
      visitAddress,
      matchLoc.area,
      matchLoc.pincode,
    );
  }

  const existingSrId = String(ctx.service_request_id ?? conversation.service_request_id ?? "").trim();
  let srId = "";
  if (existingSrId) {
    const existing = await getServiceRequestById(supabase, existingSrId);
    const existingStatus = String(existing.data?.status ?? "").toLowerCase();
    if (existing.data && String(existing.data.customer_id) === String(mergedCustomer.id)) {
      if (existingStatus === "assigned" || existingStatus === "completed") {
        const send = await sendWhatsAppText(customer.mobile, WORKER_MATCHING_PENDING[lang]);
        return { handled: true, replied: send.ok };
      }
      if (existingStatus !== "cancelled" && existingStatus !== "canceled") {
        await updateServiceRequestDetails(supabase, existingSrId, {
          area: matchLoc.area ?? mergedCustomer.area ?? undefined,
          pincode: matchLoc.pincode ?? mergedCustomer.pincode ?? undefined,
          address: visitAddress,
          service_date: serviceDate,
          preferred_time_slot: slot.value,
        });
        srId = existingSrId;
      }
    }
  }

  if (!srId) {
    const srResult = await createServiceRequest(supabase, {
      original_message: String(ctx.original_message ?? text),
      service_type: serviceName,
      preferred_time_slot: slot.value,
      area: matchLoc.area ?? mergedCustomer.area,
      pincode: matchLoc.pincode ?? mergedCustomer.pincode,
      address: visitAddress,
      service_date: serviceDate,
      customer_id: mergedCustomer.id,
      customer_mobile: mergedCustomer.mobile,
      status: "new",
      rate_card_sent: false,
      rate_card_accepted: false,
    });

    if (srResult.error || !srResult.data) {
      console.error("[whatsapp] service request create failed:", srResult.error);
      const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
      return { handled: true, replied: send.ok, error: srResult.error ?? undefined };
    }
    srId = srResult.data.id;
  }

  const srResult = { data: { id: srId } };

  const rateResult = await getActiveRateCard(supabase, serviceId, serviceDate);

  if (rateResult.error) {
    console.error("[whatsapp] rate card lookup failed:", rateResult.error);
    const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
    return { handled: true, replied: send.ok, error: rateResult.error };
  }

  if (!rateResult.card || !rateResult.amounts) {
    const menuResult = await loadServiceMenu(supabase, lang);
    const menu = menuResult.menu.length > 0 ? menuResult.menu : menuFromContext(ctx);
    const send = await sendWhatsAppText(customer.mobile, PRICING_UNAVAILABLE[lang]);
    await patchConversation(supabase, conversation, {
      state: "service_selection",
      service_request_id: srResult.data.id,
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...buildServiceMenuContext(lang, menu, ctx.whatsapp_onboarding_started, ctx),
        phase: "rate_unavailable",
        preferred_time_slot: slot.value,
        service_date: serviceDate,
        service_id: serviceId,
        service_name: serviceName,
      },
    });
    return { handled: true, replied: send.ok };
  }

  const quote = rateCardQuoteMessage(
    lang,
    serviceName,
    serviceDate,
    formatSlotDisplayLabel(slot, lang),
    rateResult.amounts,
  );
  const send = await sendWhatsAppText(customer.mobile, quote);

  await updateRateCardSent(supabase, srResult.data.id, true);

  await patchConversation(supabase, conversation, {
    state: "rate_card_confirmation",
    service_request_id: srResult.data.id,
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...buildSlotSelectionContext(ctx, serviceDate),
      phase: "awaiting_rate_confirmation",
      preferred_time_slot: slot.value,
      service_request_id: srResult.data.id,
      rate_card_id: rateResult.card.id,
    },
  });

  return { handled: true, replied: send.ok };
}

async function handleRateCardConfirmation(
  input: BookingFlowInput,
): Promise<HandleMessageResult> {
  const { supabase, conversation, text, messageId, lang, customer } = input;
  const ctx = ctxOf(conversation);
  const serviceRequestId = String(
    ctx.service_request_id ?? conversation.service_request_id ?? "",
  );

  const choice = text.trim();
  if (choice === "1") {
    const recovered = await recoverStaleBookingSchedule(input);
    if (recovered) return recovered;

    const serviceDate = String(ctx.service_date ?? "");
    const slotValue = String(ctx.preferred_time_slot ?? "");
    const validation = validateBookingDateTime(serviceDate, slotValue);
    if (!validation.valid) {
      const fallback = await recoverStaleBookingSchedule(input);
      if (fallback) return fallback;
      const send = await sendWhatsAppText(
        customer.mobile,
        `${INVALID_DATE[lang]}\n\n${dateSelectionPrompt(lang)}`,
      );
      return { handled: true, replied: send.ok };
    }

    const freshCustomer = (await refreshCustomer(supabase, customer.id)) ?? customer;
    const mergedCustomer = mergeCustomerWithContext(freshCustomer, ctx);
    const matchLoc = validateBookingLocation(locationInputFromCustomer(mergedCustomer, ctx));
    const visitAddress = resolvedVisitAddress(mergedCustomer, ctx);
    const workerReady = canAssignNearbyWorker({
      area: matchLoc.area ?? mergedCustomer.area,
      pincode: matchLoc.pincode ?? mergedCustomer.pincode,
      addressLine: visitAddress,
      flatNumber: matchLoc.components.flatNumber,
      buildingName: matchLoc.components.buildingName,
    });

    if (!workerReady) {
      logBookingTrace({
        messageId,
        mobile: customer.mobile,
        state: conversation.state,
        ctx,
        customer: mergedCustomer,
        action: "ask_missing_location",
      });
      return continueFromKnownData(
        { ...input, customer: mergedCustomer, conversation },
        {
          customer: mergedCustomer,
          conversation,
          ctx,
          extracted: {},
          invalidPincode: false,
          notMaharashtraPincode: false,
          pincodeAreaMismatch: false,
      outsideServiceArea: false,
          saveError: null,
          hadSavedAddress: false,
          previousAddress: null,
        },
      );
    }

    if (!ctx.previous_address_confirmed) {
      return enterCapturedAddressConfirmation(
        { ...input, customer: mergedCustomer, conversation },
        ctx,
        visitAddress,
        matchLoc.area,
        matchLoc.pincode,
      );
    }

    if (serviceRequestId) {
      const accepted = await updateRateCardAccepted(supabase, serviceRequestId, true);
      if (accepted.error) {
        console.error("[whatsapp] rate card accept persist failed:", accepted.error);
        const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
        return { handled: true, replied: send.ok, error: accepted.error };
      }
      await updateRateCardSent(supabase, serviceRequestId, true);
    }

    let matchingMessage = RATE_CARD_ACCEPTED[lang];

    if (serviceRequestId) {
      const { data: sr } = await supabase
        .from("service-request")
        .select("service_type, area, pincode, address")
        .eq("id", serviceRequestId)
        .maybeSingle();

      const serviceId = await resolveBookingServiceId(supabase, ctx);
      const matchArea = matchLoc.area ?? mergedCustomer.area;
      const matchPin = matchLoc.pincode ?? mergedCustomer.pincode;
      const matchAddress = visitAddress;

      const synced = await syncCanonicalServiceRequestForMatching({
        supabase,
        serviceRequestId,
        area: matchArea,
        pincode: matchPin,
        address: matchAddress,
        serviceDate,
        slotValue,
      });
      if (synced.error) {
        const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
        return { handled: true, replied: send.ok, error: synced.error };
      }

      const matching = await startWorkerMatchingWithNotifications(supabase, {
        serviceRequestId,
        serviceId,
        serviceType: sr?.service_type ? String(sr.service_type) : undefined,
        area: synced.area,
        pincode: synced.pincode,
        addressLine: synced.address,
      });

      if (matching.error) {
        console.error("[whatsapp] worker matching failed:", matching.error);
        if (
          matching.batch.status !== "no_workers" &&
          matching.batch.offerCount === 0 &&
          !matching.noMoreWorkers
        ) {
          const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
          return { handled: true, replied: send.ok, error: matching.error };
        }
      }

      if (matching.noMoreWorkers || matching.batch.status === "no_workers") {
        matchingMessage = WORKER_NOT_FOUND_CUSTOMER[lang];
      } else {
        matchingMessage = RATE_CARD_ACCEPTED[lang];
      }

      await patchConversation(supabase, conversation, {
        state: "worker_assignment",
        last_message_id: messageId,
        last_message_at: new Date().toISOString(),
        context: {
          ...ctx,
          phase: "worker_matching_pending",
          matching_batch: 1,
          matching_status: matching.batch.status,
          offer_count: matching.batch.offerCount,
          service_request_id: serviceRequestId,
          ...(matching.devAcceptLinks.length > 0
            ? { dev_accept_links: matching.devAcceptLinks }
            : {}),
        },
      });

      const send = await sendWhatsAppText(customer.mobile, matchingMessage);
      return { handled: true, replied: send.ok };
    }

    const send = await sendWhatsAppText(customer.mobile, matchingMessage);
    await patchConversation(supabase, conversation, {
      state: "worker_assignment",
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: { ...ctx, phase: "worker_matching_pending" },
    });
    return { handled: true, replied: send.ok };
  }

  if (choice === "2") {
    if (serviceRequestId) {
      await updateRateCardAccepted(supabase, serviceRequestId, false);
      await updateServiceRequestStatus(supabase, serviceRequestId, "cancelled");
    }

    const send = await sendWhatsAppText(customer.mobile, RATE_CARD_REJECTED[lang]);
    await patchConversation(supabase, conversation, {
      state: "service_selection",
      service_request_id: null,
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildRateRejectContext(ctx),
    });
    return { handled: true, replied: send.ok };
  }

  const send = await sendWhatsAppText(customer.mobile, INVALID_RATE_CARD_REPLY[lang]);
  return { handled: true, replied: send.ok };
}

async function handleWorkerAssignment(
  input: BookingFlowInput,
): Promise<HandleMessageResult> {
  const recovered = await recoverStaleBookingSchedule(input);
  if (recovered) return recovered;

  return keepCurrentStep(input, "irrelevant");
}

async function handleCancelBooking(input: BookingFlowInput): Promise<HandleMessageResult> {
  const { supabase, conversation, messageId, lang, customer } = input;
  const ctx = ctxOf(conversation);
  const serviceRequestId = String(
    ctx.service_request_id ?? conversation.service_request_id ?? "",
  );
  if (serviceRequestId) {
    await updateRateCardAccepted(supabase, serviceRequestId, false);
    await updateServiceRequestStatus(supabase, serviceRequestId, "cancelled");
  }

  const menuResult = await loadServiceMenu(supabase, lang);
  const body =
    menuResult.error || menuResult.menu.length === 0
      ? BOOKING_CANCELLED[lang]
      : `${BOOKING_CANCELLED[lang]}\n\n${menuResult.body}`;
  const send = await sendWhatsAppText(customer.mobile, body);

  await resetConversationForNewBooking(supabase, conversation, messageId, {
    languageConfirmed: true,
  });
  if (!menuResult.error && menuResult.menu.length > 0) {
    await patchConversation(supabase, conversation, {
      state: "service_selection",
      service_request_id: null,
      booking_id: null,
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildServiceMenuContext(
        lang,
        menuResult.menu,
        true,
        { language_confirmed_at: ctx.language_confirmed_at, whatsapp_onboarding_started: true },
      ),
    });
  }
  return { handled: true, replied: send.ok };
}

async function handleHelpBooking(input: BookingFlowInput): Promise<HandleMessageResult> {
  return keepCurrentStep(input, "help");
}

function catalogMenuEntries(): ServiceMenuEntry[] {
  return HOMIGO_BOOKING_SERVICE_NAMES.map((name, index) => ({
    index: index + 1,
    id: name,
    name,
  }));
}

function askedAreaForFaq(extracted: ExtractedBookingIntent): string | null {
  const asked = extracted.area?.trim();
  if (!asked) return null;
  if (isConversationalLocationToken(asked) || !isSpecificArea(asked)) return null;
  return asked;
}

export function sideQuestionReply(
  lang: Lang,
  intent: BookingIntentType,
  extracted: ExtractedBookingIntent,
  state: string,
  text = "",
): string {
  if (intent === "RATE_QUERY") {
    if (/\b(included|include|kay include|what is included)\b/i.test(text)) {
      return FAQ_RATE_INCLUDED[lang];
    }
    return FAQ_RATE[lang];
  }
  if (intent === "PAYMENT_QUERY") return FAQ_PAYMENT[lang];
  if (intent === "WORKER_QUERY") {
    return state === "worker_assignment" ? WORKER_MATCHING_PENDING[lang] : FAQ_WORKER[lang];
  }
  if (intent === "BOOKING_STATUS") return FAQ_BOOKING_STATUS[lang];
  if (intent === "SERVICE_AREA_QUERY" || (intent === "FAQ" && looksLikeServiceAreaQuery(text))) {
    const city = getHomigoServiceAreaCity();
    const asked = askedAreaForFaq(extracted);
    const askedInService = Boolean(
      asked && normalizeLocation(asked) === normalizeLocation(city),
    );
    const selected = extracted.serviceName
      ? resolveServiceFromMenu(extracted.serviceName, catalogMenuEntries())
      : null;
    return faqServiceAvailabilityReply(lang, city, {
      serviceName: selected?.name ?? extracted.serviceName ?? null,
      serviceInCatalog: Boolean(selected),
      askedArea: asked,
      askedInService,
    });
  }
  return FAQ_GENERAL[lang];
}

async function handleSideQuestionThenResume(
  input: BookingFlowInput,
  intent: BookingIntentType,
  extracted: ExtractedBookingIntent,
): Promise<HandleMessageResult> {
  let answer = sideQuestionReply(
    input.lang,
    intent,
    extracted,
    input.conversation.state,
    input.text,
  );
  if (intent === "BOOKING_STATUS") {
    const bookingId = String(
      ctxOf(input.conversation).booking_id ?? input.conversation.booking_id ?? "",
    );
    if (bookingId) {
      const { data } = await input.supabase
        .from("booking")
        .select("booking_status, payment_status")
        .eq("id", bookingId)
        .maybeSingle();
      if (data) {
        const status = String(data.booking_status ?? "unknown");
        const pay = String(data.payment_status ?? "unknown");
        answer =
          input.lang === "mr"
            ? `सध्याची बुकिंग स्थिती: ${status}. पेमेंट: ${pay}.`
            : input.lang === "hi"
              ? `अभी की बुकिंग स्थिति: ${status}. भुगतान: ${pay}.`
              : `Current booking status: ${status}. Payment: ${pay}.`;
      }
    }
  }
  const prompt = await currentStepPrompt(input);
  const send = await sendWhatsAppText(
    input.customer.mobile,
    joinAck(answer, prompt),
  );
  const ctx = ctxOf(input.conversation);
  await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: { ...ctx, nudge_count: Number(ctx.nudge_count ?? 0) + 1 },
  });
  return { handled: true, replied: send.ok };
}

async function handleGoBack(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const state = input.conversation.state;
  const previous: Partial<Record<string, WhatsappConversationState>> = {
    slot_selection: "date_selection",
    date_selection: "address_collection",
    rate_card_confirmation: "slot_selection",
    pincode_collection: "address_collection",
    address_collection: "service_selection",
  };
  const nextState = previous[state];
  if (!nextState || state === "worker_assignment") {
    return keepCurrentStep(input, "help");
  }
  const nextCtx =
    nextState === "date_selection"
      ? buildDateSelectionContext(ctx)
      : nextState === "slot_selection"
        ? buildSlotSelectionContext(ctx, String(ctx.service_date ?? ""))
        : nextState === "service_selection"
          ? { ...ctx, collecting_field: undefined, phase: "booking" }
          : buildDetailsCollectionContext({
              base: ctx,
              collectingField: nextState === "pincode_collection" ? "pincode" : "address_line",
            });
  const patched = await patchConversation(input.supabase, input.conversation, {
    state: nextState,
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: nextCtx,
  });
  const send = await sendWhatsAppText(
    input.customer.mobile,
    joinAck(
      FAQ_GO_BACK[input.lang],
      await currentStepPrompt({
        ...input,
        conversation: patched ?? { ...input.conversation, state: nextState, context: nextCtx },
      }),
    ),
  );
  return { handled: true, replied: send.ok };
}

async function handleRescheduleAsk(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const canKeepService = hasValidBookingServiceContext(ctx);
  const send = await sendWhatsAppText(
    input.customer.mobile,
    joinAck(FAQ_RESCHEDULE[input.lang], dateSelectionPrompt(input.lang)),
  );
  await patchConversation(input.supabase, input.conversation, {
    state: canKeepService ? "date_selection" : input.conversation.state,
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: canKeepService ? buildDateSelectionContext(ctx) : ctx,
  });
  return { handled: true, replied: send.ok };
}

async function handleUnknownMessage(input: BookingFlowInput): Promise<HandleMessageResult> {
  return keepCurrentStep(input, "irrelevant");
}

async function handleUseSavedAddressIntent(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const saved = savedSnapshotFromContext(ctx) ?? capturePreviousAddress(input.customer);
  if (!saved) {
    const send = await sendWhatsAppText(input.customer.mobile, NO_SAVED_ADDRESS[input.lang]);
    await patchConversation(input.supabase, input.conversation, {
      state: "address_collection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: buildDetailsCollectionContext({
        base: ctx,
        collectingField: "address_line",
      }),
    });
    return { handled: true, replied: send.ok };
  }
  return handleSavedAddressConfirmation(
    { ...input, text: "1" },
    {
      ...ctx,
      phase: "confirm_saved_address",
      saved_area: saved.area ?? undefined,
      saved_pincode: saved.pincode ?? undefined,
      saved_address_line: saved.addressLine,
    },
  );
}

async function handleChangeAddressIntent(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const extracted = extractBookingIntent(input.text, {
    menu: menuFromContext(ctx),
    state: input.conversation.state,
    phase: ctx.phase,
    knownArea: input.customer.area,
    knownPincode: input.customer.pincode,
    collectingField: ctx.collecting_field,
    awaitingNewLocation: Boolean(ctx.awaiting_new_location),
  });
  if (messageHasLocationPayload(extracted)) {
    const applied = await applyExtractedIntent(
      {
        ...input,
        conversation: { ...input.conversation, context: { ...ctx, replacing_saved_address: true } },
      },
      { ...extracted, isCorrection: true },
    );
    const failed = await abortIfSaveFailed(input, applied);
    if (failed) return failed;
    const reconciled = await reconcileLocationChangeDownstream(input, applied);
    if (reconciled.locked) {
      const send = await sendWhatsAppText(
        input.customer.mobile,
        locationChangeLockedMessage(input.lang),
      );
      return { handled: true, replied: send.ok };
    }
    if (reconciled.stayOnStep) {
      return keepCurrentStep(
        { ...input, conversation: reconciled.applied.conversation, customer: reconciled.applied.customer },
        "useful",
      );
    }
    return continueFromKnownData(
      { ...input, conversation: reconciled.applied.conversation, customer: reconciled.applied.customer },
      reconciled.applied,
    );
  }

  return enterWaitingForNewLocation(
    input,
    ctx,
    ASK_NEW_COMPLETE_ADDRESS[input.lang],
  );
}

async function enterEditFieldPrompt(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(input.customer.mobile, ASK_EDIT_WHICH_FIELD[input.lang]);
  await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: { ...ctx, phase: "edit_booking_field" },
  });
  return { handled: true, replied: send.ok };
}

async function handleEditFieldSelection(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const choice = input.text.trim().toLowerCase();
  const serviceRequestId = String(
    ctx.service_request_id ?? input.conversation.service_request_id ?? "",
  );
  if (serviceRequestId) {
    await updateRateCardAccepted(input.supabase, serviceRequestId, false);
    await updateServiceRequestStatus(input.supabase, serviceRequestId, "cancelled");
  }

  if (choice === "1" || /\b(service|सेवा)\b/i.test(choice)) {
    const menuResult = await loadServiceMenu(input.supabase, input.lang);
    if (menuResult.error) {
      const send = await sendWhatsAppText(input.customer.mobile, GENERIC_ERROR[input.lang]);
      return { handled: true, replied: send.ok, error: menuResult.error };
    }
    const send = await sendWhatsAppText(input.customer.mobile, menuResult.body);
    await patchConversation(input.supabase, input.conversation, {
      state: "service_selection",
      service_request_id: null,
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...buildServiceMenuContext(
          input.lang,
          menuResult.menu,
          ctx.whatsapp_onboarding_started,
          ctx,
        ),
        service_id: undefined,
        service_name: undefined,
        rate_card_id: undefined,
        service_request_id: undefined,
        phase: "booking",
      },
    });
    return { handled: true, replied: send.ok };
  }

  if (choice === "2" || /\b(date|तारीख)\b/i.test(choice)) {
    const send = await sendWhatsAppText(input.customer.mobile, dateSelectionPrompt(input.lang));
    await patchConversation(input.supabase, input.conversation, {
      state: "date_selection",
      service_request_id: null,
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...buildDateSelectionContext({ ...ctx, service_date: undefined }),
        service_request_id: undefined,
        rate_card_id: undefined,
      },
    });
    return { handled: true, replied: send.ok };
  }

  if (choice === "3" || /\b(time|slot|वेळ|समय)\b/i.test(choice)) {
    const serviceDate = String(ctx.service_date ?? "");
    if (!serviceDate) {
      return handleEditFieldSelection({ ...input, text: "2" }, ctx);
    }
    const send = await sendWhatsAppText(
      input.customer.mobile,
      slotSelectionPrompt(input.lang, serviceDate),
    );
    await patchConversation(input.supabase, input.conversation, {
      state: "slot_selection",
      service_request_id: null,
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...buildSlotSelectionContext({ ...ctx, preferred_time_slot: undefined }, serviceDate),
        preferred_time_slot: undefined,
        service_request_id: undefined,
        rate_card_id: undefined,
      },
    });
    return { handled: true, replied: send.ok };
  }

  if (choice === "4" || /\b(address|पत्ता|पता)\b/i.test(choice)) {
    return handleChangeAddressIntent(input, { ...ctx, phase: "booking" });
  }

  const send = await sendWhatsAppText(input.customer.mobile, ASK_EDIT_WHICH_FIELD[input.lang]);
  return { handled: true, replied: send.ok };
}

/** Phase 4A booking FSM — context + intent + stored data decide the next ask. */
export async function handleBookingFlow(
  input: BookingFlowInput,
): Promise<HandleMessageResult> {
  const state = input.conversation.state;
  const ctx = ctxOf(input.conversation);
  const mergedForExtract = mergeCustomerWithContext(input.customer, ctx);

  if (!input.text.trim()) {
    return keepCurrentStep(input, "irrelevant");
  }

  if (state === "rate_card_confirmation" && ctx.phase !== "confirm_service_change") {
    const recovered = await recoverStaleBookingSchedule(input);
    if (recovered) return recovered;

    const preview = extractBookingIntent(input.text, {
      state,
      phase: ctx.phase,
      knownArea: mergedForExtract.area,
      knownPincode: mergedForExtract.pincode,
    });
    const standalone = isStandaloneConfirmReply(input.text, preview, {
      preferConfirm: true,
    });
    const trimmed = input.text.trim();
    const accept = standalone === "yes" || trimmed === "1";
    const reject = standalone === "no" || trimmed === "2";
    logBookingTrace({
      messageId: input.messageId,
      mobile: input.customer.mobile,
      state,
      ctx,
      customer: mergedForExtract,
      extracted: { yesNo: standalone },
      action: accept ? "rate_card_accept" : reject ? "rate_card_reject" : "rate_card_other",
    });
    if (accept) {
      return handleRateCardConfirmation({ ...input, text: "1" });
    }
    if (reject) {
      return handleRateCardConfirmation({ ...input, text: "2" });
    }
  }

  if (ctx.phase === "confirm_service_change") {
    const choice = input.text.trim();
    const yesNo = isStandaloneConfirmReply(choice);
    if (choice === "1" || yesNo === "yes") {
      return applyConfirmedServiceChange(input, ctx);
    }
    if (choice === "2" || yesNo === "no") {
      const nextCtx = {
        ...ctx,
        phase: "booking",
        pending_service_id: undefined,
        pending_service_name: undefined,
      };
      await patchConversation(input.supabase, input.conversation, {
        last_message_id: input.messageId,
        last_message_at: new Date().toISOString(),
        context: nextCtx,
      });
      return keepCurrentStep(
        { ...input, conversation: { ...input.conversation, context: nextCtx } },
        "irrelevant",
      );
    }
    return keepCurrentStep(input, "irrelevant");
  }

  if (ctx.phase === "confirm_captured_address") {
    const preview = extractBookingIntent(input.text, {
      menu: menuFromContext(ctx),
      state,
      phase: "confirm_captured_address",
      knownArea: mergedForExtract.area,
      knownPincode: mergedForExtract.pincode,
    });
    if (isCompleteVisitExtraction(preview, input.text) && isStandaloneConfirmReply(input.text, preview) == null) {
      const applied = await applyExtractedIntent(
        { ...input, conversation: { ...input.conversation, context: { ...ctx, service_menu: menuFromContext(ctx) } } },
        preview,
      );
      const failed = await abortIfSaveFailed(input, applied);
      if (failed) return failed;
      const loc = validateBookingLocation(
        locationFromCustomer(applied.customer, applied.ctx),
      );
      return enterCapturedAddressConfirmation(
        { ...input, conversation: applied.conversation, customer: applied.customer },
        applied.ctx,
        String(applied.customer.address_line || preview.addressLine || ""),
        loc.area,
        loc.pincode,
      );
    }
    const choice = input.text.trim();
    const yesNo = isStandaloneConfirmReply(choice, preview);
    if (choice === "1" || yesNo === "yes") {
      const nextCtx = {
        ...ctx,
        phase: "booking",
        previous_address_confirmed: true,
        nudge_count: 0,
      };
      const patched = await patchConversation(input.supabase, input.conversation, {
        last_message_id: input.messageId,
        last_message_at: new Date().toISOString(),
        context: nextCtx,
      });
      return continueFromKnownData(
        { ...input, conversation: patched ?? input.conversation },
        {
          customer: input.customer,
          conversation: patched ?? input.conversation,
          ctx: nextCtx,
          extracted: { yesNo: "yes" },
          invalidPincode: false,
          notMaharashtraPincode: false,
          pincodeAreaMismatch: false,
      outsideServiceArea: false,
          saveError: null,
          hadSavedAddress: false,
          previousAddress: null,
        },
      );
    }
    if (choice === "2" || yesNo === "no") {
      const send = await sendWhatsAppText(
        input.customer.mobile,
        ASK_NEW_COMPLETE_ADDRESS[input.lang],
      );
      await patchConversation(input.supabase, input.conversation, {
        state: "address_collection",
        last_message_id: input.messageId,
        last_message_at: new Date().toISOString(),
        context: beginNewBookingLocationContext(ctx),
      });
      return { handled: true, replied: send.ok };
    }
  }

  const menu =
    menuFromContext(ctx).length > 0
      ? menuFromContext(ctx)
      : (await loadServiceMenu(input.supabase, input.lang)).menu;

  const understanding = await understandCustomerMessage({
    text: input.text,
    state,
    phase: ctx.phase,
    menu,
    knownArea: mergedForExtract.area,
    knownPincode: mergedForExtract.pincode,
    collectingField: ctx.collecting_field,
    awaitingNewLocation: Boolean(ctx.awaiting_new_location),
    hasServiceContext: hasValidBookingServiceContext(ctx),
    collected: {
      service: ctx.service_name ? String(ctx.service_name) : null,
      area: mergedForExtract.area,
      pincode: mergedForExtract.pincode,
      date: ctx.service_date ? String(ctx.service_date) : null,
      slot: ctx.preferred_time_slot ? String(ctx.preferred_time_slot) : null,
    },
  });
  let extracted = understanding.extracted;
  if (
    extracted.isCorrection &&
    !looksLikeLocationCorrection(input.text) &&
    !looksLikeChangeAddress(input.text)
  ) {
    extracted = { ...extracted, isCorrection: false };
  }

  if (
    ctx.collecting_field === "address_line" &&
    !extracted.addressLine &&
    hasVisitAddressDetails(input.text) &&
    !isMeaninglessAddressInput(input.text) &&
    !extracted.hasService &&
    !extracted.invalidPincode
  ) {
    extracted = { ...extracted, addressLine: input.text.trim() };
  }

  let intent: BookingIntentType = understanding.intent;
  if (
    (intent === "CHANGE_ADDRESS" || intent === "ADDRESS_NOT_YET_PROVIDED") &&
    !looksLikeChangeAddress(input.text) &&
    !looksLikeLocationCorrection(input.text) &&
    !looksLikeAddressNotYetProvided(input.text)
  ) {
    intent = "UNKNOWN";
  }

  if (intent === "CANCEL_BOOKING") {
    return handleCancelBooking(input);
  }

  if (intent === "GO_BACK") {
    return handleGoBack(input, ctx);
  }

  if (isSideQuestionIntent(intent)) {
    return handleSideQuestionThenResume(input, intent, extracted);
  }

  if (intent === "RESCHEDULE_BOOKING") {
    return handleRescheduleAsk(input, ctx);
  }

  if (shouldStartCleanBookingFromGreeting(state, input.text, extracted)) {
    return startCleanBookingFromGreeting(input, ctx);
  }

  const validMenu = isValidCurrentMenuChoice(state, ctx.phase, input.text, ctx);
  const kind = classifyInboundMessage({
    text: input.text,
    state,
    phase: ctx.phase,
    extracted,
    currentServiceName: ctx.service_name ? String(ctx.service_name) : null,
    hasCurrentServiceId: Boolean(ctx.service_id),
    isValidCurrentMenuChoice: validMenu,
  });

  if (kind === "service_change" && extracted.serviceName) {
    const selected = resolveServiceFromMenu(extracted.serviceName, menu);
    return enterServiceChangeConfirmation(
      input,
      ctx,
      selected?.name ?? extracted.serviceName,
      selected?.id,
      extracted,
    );
  }

  const skipScheduleRecovery =
    (state === "date_selection" &&
      (Boolean(parseBookingDateSelection(input.text)) ||
        isCustomDateMenuChoice(input.text))) ||
    (state === "slot_selection" && Boolean(parseSlotSelection(input.text))) ||
    isIntentionalLocationUpdate(extracted, input.text, intent);

  if (!skipScheduleRecovery) {
    const recovered = await recoverStaleBookingSchedule(input);
    if (recovered) return recovered;
  }

  const currentLocOos = conversationLocationIsOutOfService(input);
  if (
    shouldKeepStateWithoutAdvance(kind) &&
    !validMenu &&
    intent !== "CHANGE_ADDRESS" &&
    intent !== "ADDRESS_NOT_YET_PROVIDED" &&
    intent !== "USE_SAVED_ADDRESS" &&
    intent !== "EDIT_BOOKING"
  ) {
    if (
      (kind === "greeting" || isGreeting(input.text)) &&
      (currentLocOos || ctx.awaiting_new_location)
    ) {
      return enterWaitingForNewLocation(
        input,
        ctx,
        OUT_OF_SERVICE_RECOVERY[input.lang],
      );
    }
    return keepCurrentStep(input, kind);
  }

  if (
    state === "rate_card_confirmation" &&
    ctx.phase !== "confirm_service_change" &&
    ctx.phase !== "confirm_captured_address"
  ) {
    const locationUpdate = isIntentionalLocationUpdate(extracted, input.text, intent);
    if (!locationUpdate) {
      return keepCurrentStep(input, kind === "useful" ? "greeting" : kind);
    }
  }

  if (
    (state === "date_selection" || state === "slot_selection") &&
    ctx.phase !== "confirm_captured_address" &&
    ctx.phase !== "confirm_service_change" &&
    !isIntentionalLocationUpdate(extracted, input.text, intent) &&
    (extracted.houseNumber ||
      extracted.buildingName ||
      extracted.addressLine ||
      extracted.area) &&
    !extracted.dateIso &&
    !extracted.slot &&
    intent !== "CHANGE_ADDRESS"
  ) {
    return keepCurrentStep(input, kind === "useful" ? "greeting" : kind);
  }

  if (
    state === "date_selection" &&
    ctx.phase !== "confirm_captured_address" &&
    /^\d{1,2}$/.test(input.text.trim()) &&
    !parseBookingDateSelection(input.text) &&
    !isCustomDateMenuChoice(input.text) &&
    !extracted.dateIso &&
    intent !== "CHANGE_ADDRESS"
  ) {
    return keepCurrentStep(input, kind === "useful" ? "greeting" : kind);
  }

  if (
    state === "date_selection" &&
    ctx.phase !== "confirm_captured_address" &&
    ctx.phase !== "confirm_service_change" &&
    !extracted.dateIso &&
    !extracted.slot &&
    !isIntentionalLocationUpdate(extracted, input.text, intent) &&
    !validMenu &&
    intent !== "CHANGE_ADDRESS" &&
    intent !== "EDIT_BOOKING" &&
    !extracted.hasService
  ) {
    return keepCurrentStep(input, kind === "useful" ? "greeting" : kind);
  }

  if (ctx.phase === "confirm_captured_address") {
    if (kind === "useful") {
      const applied = await applyExtractedIntent(
        {
          ...input,
          conversation: { ...input.conversation, context: { ...ctx, service_menu: menu } },
        },
        extracted,
      );
      const failed = await abortIfSaveFailed(input, applied);
      if (failed) return failed;
      const loc = validateBookingLocation(
        locationFromCustomer(applied.customer, applied.ctx),
      );
      const capturedVisit =
        loc.status === "VALID" &&
        Boolean(
          extracted.addressLine ||
            (extracted.houseNumber && extracted.buildingName),
        );
      if (capturedVisit) {
        return enterCapturedAddressConfirmation(
          { ...input, conversation: applied.conversation, customer: applied.customer },
          applied.ctx,
          String(applied.customer.address_line || extracted.addressLine || ""),
          loc.area,
          loc.pincode,
        );
      }
      return keepCurrentStep(
        { ...input, conversation: applied.conversation, customer: applied.customer },
        "greeting",
      );
    }
    return keepCurrentStep(input, "irrelevant");
  }

  if (state === "worker_assignment") {
    if (extracted.isCorrection || messageHasLocationPayload(extracted)) {
      const applied = await applyExtractedIntent(
        {
          ...input,
          conversation: { ...input.conversation, context: { ...ctx, service_menu: menu } },
        },
        extracted,
      );
      const failed = await abortIfSaveFailed(input, applied);
      if (failed) return failed;
      const reconciled = await reconcileLocationChangeDownstream(input, applied);
      if (reconciled.locked) {
        const send = await sendWhatsAppText(
          input.customer.mobile,
          locationChangeLockedMessage(input.lang),
        );
        return { handled: true, replied: send.ok };
      }
      if (reconciled.stayOnStep || (!reconciled.applied.locationChanged && !reconciled.applied.matchingKeyChanged)) {
        return keepCurrentStep(
          { ...input, conversation: reconciled.applied.conversation, customer: reconciled.applied.customer },
          "useful",
        );
      }
      return continueFromKnownData(
        { ...input, conversation: reconciled.applied.conversation, customer: reconciled.applied.customer },
        reconciled.applied,
      );
    }
    return handleWorkerAssignment(input);
  }

  if (intent === "HELP") {
    return handleHelpBooking(input);
  }

  const extractedEntitiesForEdit = Boolean(
    extracted.dateIso ||
      extracted.slot ||
      extracted.serviceName ||
      extracted.addressLine ||
      extracted.area ||
      extracted.pincode,
  );

  if (ctx.phase === "edit_booking_field") {
    const menuChoice = /^[1-4]$/.test(input.text.trim());
    if (menuChoice || !extractedEntitiesForEdit) {
      return handleEditFieldSelection(input, ctx);
    }
  }

  const locForGate = validateBookingLocation(locationFromCustomer(mergedForExtract, ctx));
  const addressConfirmationRequired =
    locForGate.status === "VALID" &&
    !ctx.previous_address_confirmed &&
    ctx.phase !== "confirm_saved_address" &&
    ctx.phase !== "confirm_address_consistency" &&
    ctx.phase !== "confirm_captured_address" &&
    ctx.phase !== "confirm_service_change";

  if (
    addressConfirmationRequired &&
    (isCustomDateMenuChoice(input.text) ||
      (state === "date_selection" && Boolean(extracted.dateIso)) ||
      (state === "slot_selection" && Boolean(extracted.slot)))
  ) {
    return enterCapturedAddressConfirmation(
      input,
      ctx,
      String(input.customer.address_line || extracted.addressLine || ""),
      locForGate.area,
      locForGate.pincode,
    );
  }

  if (state === "date_selection" && !ctx.awaiting_custom_date && isCustomDateMenuChoice(input.text)) {
    return handleDateSelection(input);
  }

  const dateOnly =
    state === "date_selection" &&
    ctx.phase !== "confirm_service_change" &&
    ctx.phase !== "confirm_captured_address" &&
    Boolean(extracted.dateIso) &&
    !extracted.area &&
    !extracted.pincode &&
    !extracted.addressLine &&
    !extracted.houseNumber &&
    !extracted.buildingName &&
    !extracted.hasService;
  if (dateOnly) {
    return handleDateSelection(input);
  }

  const slotOnly =
    state === "slot_selection" &&
    Boolean(extracted.slot) &&
    !extracted.area &&
    !extracted.pincode &&
    !extracted.addressLine &&
    !extracted.houseNumber &&
    !extracted.buildingName &&
    !extracted.hasService;
  if (slotOnly) {
    return handleSlotSelection(input);
  }

  if (
    isGreeting(input.text) &&
    state === "service_selection" &&
    !ctx.collecting_field
  ) {
    const menuResult = await loadServiceMenu(input.supabase, input.lang);
    const body =
      menuResult.error || menuResult.menu.length === 0
        ? ACK_NOTED[input.lang]
        : returningCustomerGreetingWithMenu(input.lang, menuResult.body);
    const send = await sendWhatsAppText(input.customer.mobile, body);
    await patchConversation(input.supabase, input.conversation, {
      state: "service_selection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: buildServiceMenuContext(
        input.lang,
        menuResult.menu,
        ctx.whatsapp_onboarding_started,
        {
          language_confirmed_at: ctx.language_confirmed_at,
          whatsapp_onboarding_started: ctx.whatsapp_onboarding_started,
        },
      ),
    });
    return { handled: true, replied: send.ok };
  }

  if (ctx.phase === "confirm_saved_address") {
    return handleSavedAddressConfirmation(input, ctx);
  }

  if (ctx.phase === "confirm_address_consistency") {
    return handleAddressConsistency(input, ctx);
  }

  if (intent === "USE_SAVED_ADDRESS") {
    return handleUseSavedAddressIntent(input, ctx);
  }

  if (intent === "CHANGE_ADDRESS") {
    return handleChangeAddressIntent(input, ctx);
  }

  if (intent === "ADDRESS_NOT_YET_PROVIDED") {
    return enterWaitingForNewLocation(
      input,
      ctx,
      ASK_SERVICE_LOCATION[input.lang],
    );
  }

  if (intent === "EDIT_BOOKING" && !extractedEntitiesForEdit) {
    return enterEditFieldPrompt(input, ctx);
  }

  const inLocation =
    state === "address_collection" ||
    state === "pincode_collection" ||
    Boolean(ctx.collecting_field);

  if (
    intent === "UNKNOWN" &&
    !hasUsableExtractedFields(extracted) &&
    !inLocation &&
    !isGreeting(input.text) &&
    !/^\d{1,2}$/.test(input.text.trim())
  ) {
    return handleUnknownMessage(input);
  }

  const applied = await applyExtractedIntent(
    {
      ...input,
      conversation: { ...input.conversation, context: { ...ctx, service_menu: menu } },
    },
    extracted,
  );

  const reconciled = await reconcileLocationChangeDownstream(input, applied);
  if (reconciled.locked) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      locationChangeLockedMessage(input.lang),
    );
    return { handled: true, replied: send.ok };
  }

  const updated = snapshotBookingContext({
    state: reconciled.applied.conversation.state,
    ctx: reconciled.applied.ctx,
    customer: reconciled.applied.customer,
  });
  logBookingTrace({
    messageId: input.messageId,
    mobile: input.customer.mobile,
    state: reconciled.applied.conversation.state,
    ctx: reconciled.applied.ctx,
    customer: reconciled.applied.customer,
    extracted,
    action: updated.missing_fields[0] ?? updated.current_step,
  });

  if (reconciled.stayOnStep) {
    return keepCurrentStep(
      {
        ...input,
        conversation: reconciled.applied.conversation,
        customer: reconciled.applied.customer,
      },
      "useful",
    );
  }

  return continueFromKnownData(
    { ...input, conversation: reconciled.applied.conversation, customer: reconciled.applied.customer },
    reconciled.applied,
  );
}

/** Send service menu immediately after language confirmation. */
export async function sendPostLanguageServiceMenu(
  supabase: SupabaseClient,
  customer: Customer,
  conversation: WhatsappConversation,
  lang: Lang,
  messageId: string,
): Promise<HandleMessageResult> {
  const menuResult = await loadServiceMenu(supabase, lang);
  if (menuResult.error) {
    console.error("[whatsapp] service catalog failed:", menuResult.error);
    const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
    return { handled: true, replied: send.ok, error: menuResult.error };
  }

  const previous = conversation.context as ConversationContext;
  const body = languageConfirmationWithMenu(
    lang,
    LANGUAGE_CONFIRMATION[lang],
    menuResult.body,
  );

  const merged = buildServiceMenuContext(lang, menuResult.menu, true, previous);
  if (previous.service_name && !merged.service_id) {
    const selected = resolveServiceFromMenu(String(previous.service_name), menuResult.menu);
    if (selected) {
      merged.service_id = selected.id;
      merged.service_name = selected.name;
    }
  }

  const patched = await patchConversation(supabase, conversation, {
    state: "service_selection",
    service_request_id: null,
    booking_id: null,
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: merged,
  });

  const freshCustomer = (await refreshCustomer(supabase, customer.id)) ?? customer;
  const hasProgress =
    Boolean(merged.service_id) ||
    !isPendingValue(freshCustomer.area) ||
    !isPendingValue(freshCustomer.pincode) ||
    !isPendingValue(freshCustomer.address_line) ||
    Boolean(merged.service_date) ||
    Boolean(merged.preferred_time_slot);

  if (hasProgress && patched) {
    return continueFromKnownData(
      {
        supabase,
        customer: freshCustomer,
        conversation: patched,
        messageId,
        text: "",
        lang,
      },
      {
        customer: freshCustomer,
        conversation: patched,
        ctx: merged,
        extracted: {},
        invalidPincode: false,
        notMaharashtraPincode: false,
        pincodeAreaMismatch: false,
      outsideServiceArea: false,
        saveError: null,
        hadSavedAddress: hasCompleteAddress(freshCustomer, merged),
        previousAddress: capturePreviousAddress(freshCustomer),
        ack: LANGUAGE_CONFIRMATION[lang],
      },
    );
  }

  const send = await sendWhatsAppText(customer.mobile, body);

  return { handled: true, replied: send.ok };
}

export async function sendReturningCustomerServiceMenu(
  supabase: SupabaseClient,
  customer: Customer,
  conversation: WhatsappConversation,
  lang: Lang,
  messageId: string,
  isGreetingMessage: boolean,
): Promise<HandleMessageResult> {
  const menuResult = await loadServiceMenu(supabase, lang);
  if (menuResult.error) {
    console.error("[whatsapp] service catalog failed:", menuResult.error);
    const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
    return { handled: true, replied: send.ok, error: menuResult.error };
  }

  const body = isGreetingMessage
    ? returningCustomerGreetingWithMenu(lang, menuResult.body)
    : menuResult.body;

  const send = await sendWhatsAppText(customer.mobile, body);
  const ctx = conversation.context as ConversationContext;

  await patchConversation(supabase, conversation, {
    state: "service_selection",
    service_request_id: null,
    booking_id: null,
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: buildServiceMenuContext(lang, menuResult.menu, ctx.whatsapp_onboarding_started, {
      language_confirmed_at: ctx.language_confirmed_at,
      whatsapp_onboarding_started: ctx.whatsapp_onboarding_started,
    }),
  });

  return { handled: true, replied: send.ok };
}

export async function logConversationStateAfter(
  supabase: SupabaseClient,
  conversationId: string,
  mobile: string,
  messageId: string,
): Promise<void> {
  const refreshed = await refreshConversation(supabase, conversationId);
  if (!refreshed.data) return;
  const ctx = refreshed.data.context as ConversationContext;
  waDebug("STATE-AFTER", {
    messageId,
    mobile,
    stateAfter: refreshed.data.state,
    contextSummary: waContextSnapshot(ctx),
  });
}
