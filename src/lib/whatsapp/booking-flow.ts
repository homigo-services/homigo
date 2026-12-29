import type { SupabaseClient } from "@supabase/supabase-js";
import { getActiveRateCard } from "@/lib/bookings/rate-card";
import { getRateCardById } from "@/lib/rate-cards/queries";
import type { Customer } from "@/lib/customers/types";
import { fetchServiceCatalog } from "@/lib/workers/service-resolver";
import {
  createServiceRequest,
  getServiceRequestById,
  updateRateCardAccepted,
  updateRateCardSent,
  updateServiceRequestDetails,
  updateServiceRequestStatus,
} from "@/lib/service-requests/queries";
import { sendWhatsAppButtons as sendWhatsAppButtonsRaw, sendWhatsAppList as sendWhatsAppListRaw } from "./client";
import { deliverPresentedMenu, presentKnownMenu, sendCustomerText } from "./menu-presentation";
import {
  currentWebhookLease,
  isWebhookRpcMissing,
  parseRpcObject,
  WebhookOwnershipLost,
} from "./webhook-lease";
import {
  looksLikeArrivalOrStatusQuestion,
  looksLikeProblemDescription,
  looksLikeUnspecifiedServiceChange,
} from "./address-change-intent";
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
  bookingSummaryMessage,
  BOOKING_CANCELLED,
  COLLECT_ADDRESS,
  FAQ_RATE,
  FAQ_PAYMENT,
  FAQ_WORKER,
  FAQ_BOOKING_STATUS,
  FAQ_GENERAL,
  FAQ_RESCHEDULE,
  FAQ_RATE_INCLUDED,
  FAQ_GO_BACK,
  faqServiceAvailabilityReply,
  IRRELEVANT_SHORT,
  ADDRESS_FORMAT_HELP,
  notedLocationAck,
  capturedAddressConfirmationMessage,
  serviceChangeConfirmMessage,
  NO_SAVED_ADDRESS,
  COLLECT_AREA,
  COLLECT_AREA_AND_PINCODE,
  COLLECT_PINCODE,
  ASK_PROBLEM,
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
  ASK_OTHER_SERVICE_NAME,
  EMPTY_OTHER_SERVICE_NAME,
  CUSTOM_SERVICE_SAVED,
  INVALID_SLOT,
  NO_SLOTS_TODAY,
  SLOT_EXPIRED,
  PRICING_UNAVAILABLE,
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
  asksForPreviousBooking,
  looksLikeAnotherBooking,
  looksLikeCancelIntent,
  looksLikeResumeBooking,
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
import {
  isOtherMenuEntry,
  resolveOtherServiceName,
} from "./service-catalog-map";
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
  formatCustomerTimeSlotLabel,
  formatDisplayDate,
  validateBookingDateAndSlot,
  validateBookingDateTime,
  type TimeSlotOption,
} from "./slots";
import {
  getHomigoServiceAreaCity,
  isHomigoServiceAreaName,
  isHomigoServiceAreaPincode,
  normalizePalgharArea,
  validateAreaAndPincode,
  validateMaharashtraPincode,
} from "./pincode-validate";
import type { WhatsappConversation, WhatsappConversationState } from "./types";
import type { HandleMessageResult } from "./handler";
import { updateBookingStatus } from "@/lib/bookings/queries";
import {
  assignmentHoldReason,
  bookingAreaAllowed,
  catalogCityForPincode,
  mainAreasForPin,
  subAreasForParent,
  submitOtherArea,
} from "@/lib/locations/booking-area";
import { findApprovedArea } from "@/lib/locations/catalog";
import {
  AREA_VERIFICATION_PENDING,
  ASK_LANDMARK,
  ASK_OTHER_AREA,
  mainAreaMenu,
  subAreaMenu,
} from "@/lib/locations/messages";
import { startWorkerMatchingWithNotifications } from "@/lib/workers/batch-matching";
import { cancelPendingOffersForServiceRequest } from "@/lib/workers/matching";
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
import { LANGUAGE_CONFIRMATION, ONBOARDING_WELCOME_WITH_LANGUAGE } from "./messages";
import {
  bookingAcceptedStatusLabel,
  customerFacingStatusLabel,
} from "./customer-status";
import {
  addressChoiceBody,
  addressChoiceButtonLabel,
  addressChoiceRows,
  addressSummary,
  clarificationTurn,
  clarifyPrompt,
  sameSharedLocation,
  shouldOfferAddressChoices,
  snapshotAddressLine,
  type AddressClarifyMode,
} from "./address-clarification";
import { resetConversationForNewBooking } from "./conversation";
import { canMutateBooking, resumeContextFromSession } from "./session-model";
import { findResumableSession, loadCustomerBookingSummaries } from "./session-store";
import { isGreeting } from "./parser";
import {
  INVALID_MENU_OPTION,
  addressFieldPrompt,
  addressSelectionMenu,
  bookingClosedNotice,
  changeDetailsMenu,
  firstMissingAddressField,
  formatCollectedAddress,
  greetingReplayTarget,
  myAddressesMenuBody,
  welcomeMessage,
  nextAddressStep,
  serviceProblemLabel,
  serviceProblemMenu,
  helpMenuBody,
  helpReply,
  isExactMainMenuKey,
  languageContinueChoice,
  languageFromMenuChoice,
  languageMenuBody,
  contactActionReply,
  contactChoiceFromMenu,
  contactMenuBody,
  contactMenuChoices,
  mainMenuBody,
  myBookingsMenuBody,
  parseMenuNumber,
  savedAddressChoice,
  strictServiceSelection,
  summaryMenuChoice,
} from "./option-menus";
import {
  classifyInboundMessage,
  shouldKeepStateWithoutAdvance,
  type InboundKind,
} from "./input-classify";
import type { WhatsAppListRow, WhatsAppReplyButton } from "./interactive";

const sendWhatsAppText = sendCustomerText;

async function sendWhatsAppButtons(
  to: string,
  body: string,
  buttons: WhatsAppReplyButton[],
) {
  const presented = presentKnownMenu(body);
  if (presented) return deliverPresentedMenu(to, presented);
  return sendWhatsAppButtonsRaw(to, body, buttons);
}

async function sendWhatsAppList(
  to: string,
  body: string,
  buttonLabel: string,
  rows: WhatsAppListRow[],
  sectionTitle?: string,
) {
  const presented = presentKnownMenu(body);
  if (presented) return deliverPresentedMenu(to, presented);
  return sendWhatsAppListRaw(to, body, buttonLabel, rows, sectionTitle);
}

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
  location?: {
    latitude: number;
    longitude: number;
    name: string | null;
    address: string | null;
  } | null;
  locationInvalid?: boolean;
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
    return parseMenuNumber(trimmed, 2) !== null || savedAddressChoice(trimmed) !== null;
  }
  if (phase === "confirm_saved_address") {
    return savedAddressChoice(trimmed) !== null;
  }
  if (phase === "confirm_address_consistency") {
    return parseMenuNumber(trimmed, 2) !== null || savedAddressChoice(trimmed) !== null;
  }
  if (ctx.phase === "awaiting_other_service_name") {
    return trimmed.length > 0;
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
    return summaryMenuChoice(trimmed) !== null;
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
  if (ctx.phase === "problem_category") {
    return serviceProblemMenu(lang, String(ctx.service_name ?? ""));
  }
  if (ctx.phase === "problem_description") return ASK_PROBLEM[lang];
  if (
    ctx.phase === "address_fields" ||
    ((state === "address_collection" || state === "pincode_collection") && ctx.address_step)
  ) {
    return addressCollectionPrompt(lang, ctx);
  }
  if (ctx.phase === "address_menu") {
    return addressSelectionMenu(lang, profileAddressText(input.customer));
  }
  if (ctx.phase === "change_booking_details") return changeDetailsMenu(lang);
  if (ctx.phase === "nav_menu") {
    const screen = String(ctx.nav_screen ?? "main");
    if (screen === "help") return helpMenuBody(lang);
    if (screen === "contact") return contactMenuBody(lang);
    if (screen === "bookings") return myBookingsMenuBody(lang);
    if (screen === "language") return languageMenuBody(lang);
    return `${welcomeMessage(lang)}\n\n${mainMenuBody(lang)}`;
  }
  if (state === "worker_assignment") return WORKER_MATCHING_PENDING[lang];
  if (state === "rate_card_confirmation") {
    const serviceId = String(ctx.service_id ?? "");
    const serviceDate = String(ctx.service_date ?? "");
    const slotValue = String(ctx.preferred_time_slot ?? "");
    if (serviceId && serviceDate && slotValue) {
      const rate = await getActiveRateCard(input.supabase, serviceId, serviceDate);
      if (rate.card && rate.amounts) {
        return bookingSummaryMessage(lang, {
          service: String(ctx.service_name ?? "Service"),
          address: resolvedVisitAddress(input.customer, ctx),
          problem: String(ctx.problem_description ?? "—"),
          serviceDate,
          slotValue,
          finalAmount: rate.amounts.final_amount,
        });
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
  if (ctx.phase === "awaiting_other_service_name") {
    return ASK_OTHER_SERVICE_NAME[lang];
  }
  if (state === "service_selection" && !ctx.collecting_field) {
    const menuResult = await loadServiceMenu(input.supabase, lang);
    return menuResult.error ? INVALID_SERVICE_SELECTION[lang] : menuResult.body;
  }
  if (sequentialAddressReady(ctx)) {
    return serviceProblemMenu(lang, String(ctx.service_name ?? ""));
  }
  return promptForLocationGap(lang, loc, {
    fromSaved: false,
    awaitingNewLocation: Boolean(ctx.awaiting_new_location),
  });
}

function profileAddressText(customer: Customer): string {
  const line = String(customer.address_line ?? "").trim();
  if (line && line !== "pending") return line;
  return [customer.flat_number, customer.building_name, customer.area, customer.city, customer.pincode]
    .map((part) => String(part ?? "").trim())
    .filter((part) => part && part !== "pending")
    .join(", ");
}

function addressCollectionPrompt(lang: Lang, ctx: ConversationContext): string {
  const step = String(ctx.address_step ?? "pincode") as
    | "pincode"
    | "city"
    | "area"
    | "subarea"
    | "other_area"
    | "flat"
    | "building"
    | "landmark"
    | "confirm";
  if (step === "area") {
    return mainAreaMenu(
      lang,
      String(ctx.booking_city ?? "Palghar"),
      String(ctx.booking_pincode ?? ""),
      mainAreasForPin(String(ctx.booking_pincode ?? "")),
    );
  }
  if (step === "subarea") {
    return subAreaMenu(
      lang,
      subAreasForParent(String(ctx.booking_main_area_id ?? ""), String(ctx.booking_pincode ?? "")),
    );
  }
  if (step === "other_area") return ASK_OTHER_AREA[lang];
  if (step === "landmark") return ASK_LANDMARK[lang];
  if (step !== "confirm") return addressFieldPrompt(lang, step);
  return `${formatCollectedAddress({
    flat: String(ctx.booking_flat_number ?? ""),
    building: String(ctx.booking_building_name ?? ""),
    area: String(ctx.booking_area ?? ""),
    city: String(ctx.booking_city ?? ""),
    pin: String(ctx.booking_pincode ?? ""),
    landmark: String(ctx.booking_landmark ?? ""),
  }, lang)}\n\n${addressFieldPrompt(lang, "confirm")}`;
}

function nudgeIntro(
  lang: Lang,
  kind: InboundKind,
  count: number,
  state: string,
  phase?: string,
): string {
  if (
    (kind === "help" || kind === "question") &&
    (state === "address_collection" ||
      state === "pincode_collection" ||
      phase === "confirm_captured_address" ||
      phase === "confirm_saved_address")
  ) {
    return ADDRESS_FORMAT_HELP[lang];
  }
  if (count >= 1) return IRRELEVANT_SHORT[lang];
  return INVALID_MENU_OPTION[lang];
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
      ONBOARDING_WELCOME_WITH_LANGUAGE,
    );
    return { handled: true, replied: send.ok };
  }
  return sendExistingCustomerLanguageCheck(
    input.supabase,
    input.customer,
    conversation,
    input.lang,
    input.messageId,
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
  return formatCollectedAddress({
    flat: loc.components.flatNumber ?? "",
    building: loc.components.buildingName ?? "",
    area: loc.area ?? area ?? "",
    city: String(ctx?.booking_city ?? customer?.city ?? ""),
    pin: loc.pincode ?? pincode ?? "",
  });
}

function bookingAreaAccepted(
  area: string,
  pincode: string,
  city: string,
): boolean {
  return bookingAreaAllowed(area, pincode, city);
}

async function enterCapturedAddressConfirmation(
  input: BookingFlowInput,
  ctx: ConversationContext,
  addressLine: string,
  area?: string | null,
  pincode?: string | null,
): Promise<HandleMessageResult> {
  const displayLine = [
    confirmationAddressLine(addressLine, area, pincode, input.customer, ctx),
    ctx.booking_landmark ? `Landmark: ${ctx.booking_landmark}` : "",
    typeof ctx.booking_latitude === "number" && typeof ctx.booking_longitude === "number"
      ? `${ctx.booking_latitude.toFixed(5)}, ${ctx.booking_longitude.toFixed(5)}`
      : "",
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
  const send = await sendWhatsAppButtons(
    input.customer.mobile,
    capturedAddressConfirmationMessage(input.lang, displayLine),
    addressChoiceButtons(input.lang),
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

function sequentialAddressReady(ctx?: ConversationContext): boolean {
  if (!ctx?.previous_address_confirmed) return false;
  return (
    firstMissingAddressField({
      pin: typeof ctx.booking_pincode === "string" ? ctx.booking_pincode : "",
      city: typeof ctx.booking_city === "string" ? ctx.booking_city : "",
      area: typeof ctx.booking_area === "string" ? ctx.booking_area : "",
      flat: typeof ctx.booking_flat_number === "string" ? ctx.booking_flat_number : "",
      building:
        typeof ctx.booking_building_name === "string" ? ctx.booking_building_name : "",
    }) === null &&
    isHomigoServiceAreaPincode(String(ctx.booking_pincode ?? ""))
  );
}

function getMissingFields(customer: Customer, ctx?: ConversationContext): CollectingField[] {
  if (ctx?.previous_address_confirmed || sequentialAddressReady(ctx)) return [];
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
  const nothingCollected = !loc.specificArea && !loc.validPincode && !loc.hasVisitAddress;
  if (options.awaitingNewLocation && nothingCollected) {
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

function choiceButtons(
  lang: Lang,
  yesId: string,
  noId: string,
  titles: Record<Lang, readonly [string, string]>,
): Array<{ id: string; title: string }> {
  return [
    { id: yesId, title: titles[lang][0] },
    { id: noId, title: titles[lang][1] },
  ];
}

function addressChoiceButtons(lang: Lang): Array<{ id: string; title: string }> {
  return choiceButtons(lang, "address:yes", "address:no", {
    en: ["Yes", "No"],
    mr: ["हो", "नाही"],
    hi: ["हाँ", "नहीं"],
  });
}

function savedAddressButtons(lang: Lang): Array<{ id: string; title: string }> {
  return choiceButtons(lang, "saved:yes", "saved:no", {
    en: ["Use this", "New"],
    mr: ["हाच", "नवा"],
    hi: ["यही", "नया"],
  });
}

function confirmCancelButtons(lang: Lang): Array<{ id: string; title: string }> {
  const titles = {
    en: ["Confirm", "Change", "Cancel"],
    mr: ["पुष्टी", "बदला", "रद्द"],
    hi: ["पुष्टि", "बदलें", "रद्द"],
  } as const;
  return [
    { id: "rate:yes", title: titles[lang][0] },
    { id: "rate:change", title: titles[lang][1] },
    { id: "rate:no", title: titles[lang][2] },
  ];
}

async function sendServiceChoices(
  to: string,
  body: string,
  menu: Array<{ index: number; name: string }>,
  lang: Lang,
) {
  const button = { en: "Services", mr: "सेवा", hi: "सेवा" } as const;
  return sendWhatsAppList(
    to,
    body,
    button[lang],
    menu.map((entry) => ({ id: `svc:${entry.index}`, title: entry.name })),
  );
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
  const lease = currentWebhookLease();
  if (lease) {
    if (lease.lost) throw new WebhookOwnershipLost();
    const fenced = await supabase.rpc("update_customer_as_owner", {
      p_message_id: lease.messageId,
      p_token: lease.token,
      p_customer_id: customerId,
      p_patch: payload,
    });
    if (fenced.error) {
      if (isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
      console.error("[whatsapp] customer location save failed:", fenced.error.message);
      return fenced.error.message;
    }
    const body = parseRpcObject(fenced.data);
    if (body?.error === "ownership_lost") throw new WebhookOwnershipLost();
    if (body?.ok === true) return null;
    const message = String(body?.error ?? "customer update failed");
    console.error("[whatsapp] customer location save failed:", message);
    return message;
  }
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
      .eq("customer_id", input.customer.id)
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
        input.customer.id,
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
      typeof (e as ServiceMenuEntry).index === "number" &&
      typeof (e as ServiceMenuEntry).name === "string",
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

  if (!selected || isOtherMenuEntry(selected)) {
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
      custom_service_name: undefined,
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

export function beginNewBookingLocationContext(base: ConversationContext): ConversationContext {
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
    booking_city: "",
    booking_address_line: undefined,
    booking_flat_number: undefined,
    booking_building_name: undefined,
    booking_landmark: undefined,
    booking_latitude: undefined,
    booking_longitude: undefined,
    booking_location_name: undefined,
    booking_location_address: undefined,
    address_clarify_mode: undefined,
    address_clarify_token: undefined,
    address_clarify_repeats: undefined,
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

  if (
    ctx.previous_address_confirmed &&
    hasValidBookingServiceContext(ctx) &&
    !ctx.problem_collected
  ) {
    return askProblemDescription({ ...input, customer, conversation }, ctx);
  }

  const missing = ctx.previous_address_confirmed ? [] : getMissingFields(customer, ctx);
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

  if (
    missing.includes("area") &&
    missing.includes("pincode") &&
    !ackConfirmsPincodeUpdate &&
    hasValidBookingServiceContext(ctx)
  ) {
    return beginSequentialAddress({ ...input, customer, conversation }, ctx);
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
    if (
      !shouldAskNewCompleteAddress &&
      shouldOfferAddressChoices({
        addressComplete: loc.status === "VALID",
        hasBuilding: loc.hasBuildingName,
        hasFlat: loc.hasPropertyIdentifier,
        mode: ctx.address_clarify_mode ? String(ctx.address_clarify_mode) : null,
      })
    ) {
      return sendAddressChoiceMenu(input, ctx, prefix);
    }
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

  const send = await sendServiceChoices(input.customer.mobile, menuResult.body, menuResult.menu, input.lang);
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
  const send = await sendWhatsAppButtons(input.customer.mobile, body, savedAddressButtons(input.lang));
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
  const choice = savedAddressChoice(input.text);
  if (choice === "change" || choice === "add") {
    return beginSequentialAddress(input, beginNewBookingLocationContext(ctx));
  }
  if (!choice && !/\d{6}/.test(input.text) && !/flat|फ्लॅट|फ्लैट|house/i.test(input.text)) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      savedAddressConfirmationMessage(input.lang, {
        area: String(ctx.saved_area ?? input.customer.area ?? ""),
        pincode: String(ctx.saved_pincode ?? input.customer.pincode ?? ""),
        addressLine: String(ctx.saved_address_line ?? input.customer.address_line ?? ""),
      }),
    );
    return { handled: true, replied: send.ok };
  }
  const extracted = extractBookingIntent(input.text, {
    menu: menuFromContext(ctx),
    state: input.conversation.state,
    phase: "confirm_saved_address",
    knownArea: input.customer.area,
    knownPincode: input.customer.pincode,
    collectingField: "address_line",
  });
  extracted.serviceName = undefined;
  extracted.hasService = false;
  extracted.serviceIndex = undefined;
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

  if (
    choice === "confirm" ||
    isStandaloneConfirmReply(input.text, extracted) === "yes" ||
    input.text.trim() === "1"
  ) {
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

async function showAddressSelectionMenu(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(
    input.customer.mobile,
    addressSelectionMenu(input.lang, profileAddressText(input.customer)),
  );
  await patchConversation(input.supabase, input.conversation, {
    state: "address_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      phase: "address_menu",
      collecting_field: undefined,
      awaiting_new_location: false,
      service_id: ctx.service_id,
      service_name: ctx.service_name,
    },
  });
  return { handled: true, replied: send.ok };
}

async function handleAddressMenu(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  if (isExactMainMenuKey(input.text)) return openMainMenu(input, ctx);
  if (isGreeting(input.text)) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      addressSelectionMenu(input.lang, profileAddressText(input.customer)),
    );
    return { handled: true, replied: send.ok };
  }
  const choice = savedAddressChoice(input.text);
  if (!choice) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      `${INVALID_MENU_OPTION[input.lang]}\n\n${addressSelectionMenu(input.lang, profileAddressText(input.customer))}`,
    );
    return { handled: true, replied: send.ok };
  }
  if (choice === "change" || choice === "add") {
    return beginSequentialAddress(input, beginNewBookingLocationContext(ctx));
  }
  const saved = capturePreviousAddress(input.customer);
  const pin = String(saved?.pincode ?? "");
  const savedArea = String(saved?.area ?? input.customer.area ?? "");
  const savedCity = String(input.customer.city ?? ctx.booking_city ?? "");
  if (!saved || !isHomigoServiceAreaPincode(pin) || !bookingAreaAccepted(savedArea, pin, savedCity)) {
    const note = {
      en: "There is no saved address in the service area.",
      mr: "सेवेत जतन केलेला पत्ता नाही.",
      hi: "सेवा में कोई सेव किया पता नहीं है।",
    };
    return beginSequentialAddress(
      input,
      beginNewBookingLocationContext(ctx),
      note[input.lang],
    );
  }
  const nextCtx: ConversationContext = {
    ...ctx,
    phase: "booking",
    previous_address_confirmed: true,
    awaiting_new_location: false,
    replacing_saved_address: false,
    booking_area: saved.area ?? ctx.booking_area,
    booking_pincode: saved.pincode ?? ctx.booking_pincode,
    booking_address_line: saved.addressLine,
    booking_flat_number: input.customer.flat_number ?? ctx.booking_flat_number,
    booking_building_name: input.customer.building_name ?? ctx.booking_building_name,
    booking_city: input.customer.city ?? ctx.booking_city,
    service_id: ctx.service_id,
    service_name: ctx.service_name,
  };
  const patched = await patchConversation(input.supabase, input.conversation, {
    state: "address_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: nextCtx,
  });
  return askProblemDescription(
    { ...input, conversation: patched ?? input.conversation },
    nextCtx,
  );
}

async function askOtherServiceName(
  input: BookingFlowInput,
  ctx: ConversationContext,
  menu: ServiceMenuEntry[],
  prefix?: string,
): Promise<HandleMessageResult> {
  const body = prefix
    ? `${prefix}\n\n${ASK_OTHER_SERVICE_NAME[input.lang]}`
    : ASK_OTHER_SERVICE_NAME[input.lang];
  const send = await sendWhatsAppText(input.customer.mobile, body);
  await patchConversation(input.supabase, input.conversation, {
    state: "service_selection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      phase: "awaiting_other_service_name",
      service_menu: menu,
      collecting_field: undefined,
    },
  });
  return { handled: true, replied: send.ok };
}

async function handleOtherServiceName(
  input: BookingFlowInput,
): Promise<HandleMessageResult> {
  const ctx = ctxOf(input.conversation);
  const menu = menuFromContext(ctx);
  if (isExactMainMenuKey(input.text)) {
    return openMainMenu(input, ctx);
  }

  const entered = input.text.trim();
  if (!entered) {
    return askOtherServiceName(input, ctx, menu, EMPTY_OTHER_SERVICE_NAME[input.lang]);
  }

  const catalogResult = await fetchServiceCatalog(input.supabase);
  if (catalogResult.error) {
    const send = await sendWhatsAppText(input.customer.mobile, GENERIC_ERROR[input.lang]);
    return { handled: true, replied: send.ok, error: catalogResult.error };
  }

  const resolved = resolveOtherServiceName(entered, catalogResult.data);
  if (resolved.kind === "empty") {
    return askOtherServiceName(input, ctx, menu, EMPTY_OTHER_SERVICE_NAME[input.lang]);
  }

  const serviceCtx: ConversationContext = {
    ...ctx,
    phase: "address_menu",
    original_message: entered,
    service_menu: menu.length > 0 ? menu : ctx.service_menu,
    collecting_field: undefined,
    awaiting_new_location: false,
    language_confirmed_at: ctx.language_confirmed_at,
    whatsapp_onboarding_started: ctx.whatsapp_onboarding_started,
    problem_collected: false,
    problem_description: undefined,
    service_date: undefined,
    preferred_time_slot: undefined,
    service_id: resolved.kind === "mapped" ? resolved.serviceId : undefined,
    service_name: resolved.kind === "mapped" ? resolved.displayName : resolved.name,
    custom_service_name: resolved.kind === "custom" ? resolved.name : undefined,
  };

  return showAddressSelectionMenu(
    { ...input, conversation: input.conversation },
    serviceCtx,
  );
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

  if (isExactMainMenuKey(text)) {
    return openMainMenu(input, ctx);
  }

  const selected = strictServiceSelection(text, menu) ?? resolveServiceFromMenu(text, menu);
  if (selected && isOtherMenuEntry(selected)) {
    return askOtherServiceName(input, ctx, menu);
  }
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

  const serviceChanged = Boolean(ctx.service_id) && ctx.service_id !== selected.id;
  const serviceCtx: ConversationContext = {
    ...ctx,
    phase: "address_menu",
    service_id: selected.id,
    service_name: selected.name,
    custom_service_name: undefined,
    original_message: text,
    service_menu: menu,
    collecting_field: undefined,
    awaiting_new_location: false,
    language_confirmed_at: ctx.language_confirmed_at,
    whatsapp_onboarding_started: ctx.whatsapp_onboarding_started,
    problem_collected: serviceChanged ? false : ctx.problem_collected,
    problem_description: serviceChanged ? undefined : ctx.problem_description,
    service_date: serviceChanged ? undefined : ctx.service_date,
    preferred_time_slot: serviceChanged ? undefined : ctx.preferred_time_slot,
  };

  return showAddressSelectionMenu(
    { ...input, conversation },
    serviceCtx,
  );
}

function serviceRequestOriginalMessage(ctx: ConversationContext, text: string): string {
  const problem = String(ctx.problem_description ?? "").trim();
  const base = String(ctx.original_message ?? text).trim();
  if (!problem || base.includes(problem)) return base || problem;
  return `${base} — ${problem}`.slice(0, 500);
}

async function askProblemDescription(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(
    input.customer.mobile,
    serviceProblemMenu(input.lang, String(ctx.service_name ?? "")),
  );
  await patchConversation(input.supabase, input.conversation, {
    state: "service_selection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      phase: "problem_category",
      problem_collected: false,
    },
  });
  return { handled: true, replied: send.ok };
}

async function handleProblemDescription(
  input: BookingFlowInput,
  ctx: ConversationContext,
  extracted: ExtractedBookingIntent,
): Promise<HandleMessageResult> {
  if (looksLikeCancelIntent(input.text)) return handleCancelBooking(input);
  if (looksLikeUnspecifiedServiceChange(input.text) && !extracted.serviceName) {
    return handleEditFieldSelection({ ...input, text: "1" }, ctx);
  }
  if (looksLikeArrivalOrStatusQuestion(input.text)) {
    return askProblemDescription(input, ctx);
  }
  if (isGreeting(input.text) && !messageHasLocationPayload(extracted)) {
    return askProblemDescription(input, ctx);
  }

  const problem = looksLikeProblemDescription(input.text)
    ? input.text.trim().slice(0, 400)
    : messageHasLocationPayload(extracted)
      ? ""
      : input.text.trim().slice(0, 400);
  const nextCtx: ConversationContext = {
    ...ctx,
    phase: "booking",
    problem_collected: true,
    problem_description: problem || undefined,
    original_message: problem
      ? `${String(ctx.service_name ?? "Service")}: ${problem}`
      : ctx.original_message,
  };
  const patched = await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: nextCtx,
  });
  const conversation = patched ?? { ...input.conversation, context: nextCtx };

  if (messageHasLocationPayload(extracted)) {
    const applied = await applyExtractedIntent(
      { ...input, conversation },
      extracted,
    );
    const failed = await abortIfSaveFailed(input, applied);
    if (failed) return failed;
    return continueFromKnownData(
      { ...input, conversation: applied.conversation, customer: applied.customer },
      applied,
    );
  }

  if (nextCtx.previous_address_confirmed && hasValidBookingServiceContext(nextCtx)) {
    const send = await sendWhatsAppText(input.customer.mobile, dateSelectionPrompt(input.lang));
    await patchConversation(input.supabase, conversation, {
      state: "date_selection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: buildDateSelectionContext(nextCtx),
    });
    return { handled: true, replied: send.ok };
  }

  const freshCustomer =
    (await refreshCustomer(input.supabase, input.customer.id)) ?? input.customer;
  return beginProfileCollectionAfterService(
    { ...input, conversation },
    freshCustomer,
    nextCtx,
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

function requestReference(id: string): string {
  return id.replace(/-/g, "").slice(0, 8).toUpperCase();
}

function serviceAreaForMatching(
  area: string | null | undefined,
  city: string | null | undefined,
): string {
  const specific = String(area ?? "").trim();
  if (specific) return specific;
  return normalizePalgharArea(city) ?? "";
}

export function nextIncompleteVisitStep(
  ctx: ConversationContext,
  customer?: Customer,
): "pincode" | "city" | "area" | "flat" | "building" | null {
  const pin = String(ctx.booking_pincode || customer?.pincode || "");
  const city = String(ctx.booking_city || customer?.city || "");
  const area = String(ctx.booking_area || customer?.area || "");
  const flat = String(ctx.booking_flat_number || customer?.flat_number || "");
  const building = String(ctx.booking_building_name || customer?.building_name || "");
  const missing = firstMissingAddressField({ pin, city, area, flat, building });
  if (missing) return missing;
  if (!bookingAreaAccepted(area, pin, city)) return "area";
  return null;
}

async function reopenIncompleteVisit(
  input: BookingFlowInput,
  ctx: ConversationContext,
  reason: string,
): Promise<HandleMessageResult> {
  const step = nextIncompleteVisitStep(ctx, input.customer);
  if (!step) {
    console.error("[whatsapp] visit check failed without a missing field:", reason);
    const send = await sendWhatsAppText(
      input.customer.mobile,
      GENERIC_ERROR[input.lang],
    );
    return { handled: true, replied: send.ok };
  }
  console.error("[whatsapp] visit not ready for matching:", reason, { step });
  const nextCtx: ConversationContext = {
    ...ctx,
    phase: "address_fields",
    address_step: step,
    previous_address_confirmed: false,
    booking_pincode: ctx.booking_pincode || input.customer.pincode || undefined,
    booking_city: ctx.booking_city || input.customer.city || undefined,
    booking_area: ctx.booking_area || input.customer.area || undefined,
    booking_flat_number: ctx.booking_flat_number || input.customer.flat_number || undefined,
    booking_building_name:
      ctx.booking_building_name || input.customer.building_name || undefined,
    service_id: ctx.service_id,
    service_name: ctx.service_name,
    service_request_id: ctx.service_request_id,
  };
  const areaInvalid =
    step === "area" &&
    String(nextCtx.booking_area ?? "").trim().length >= 2 &&
    !bookingAreaAccepted(
      String(nextCtx.booking_area ?? ""),
      String(nextCtx.booking_pincode ?? ""),
      String(nextCtx.booking_city ?? ""),
    );
  const send = await sendWhatsAppText(
    input.customer.mobile,
    areaInvalid
      ? `${PINCODE_AREA_MISMATCH[input.lang]}\n\n${addressFieldPrompt(input.lang, "area")}`
      : addressFieldPrompt(input.lang, step),
  );
  await patchConversation(input.supabase, input.conversation, {
    state: step === "pincode" ? "pincode_collection" : "address_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: nextCtx,
  });
  return { handled: true, replied: send.ok };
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

  const visitReady = canAssignNearbyWorker({
    area: matchLoc.area ?? mergedCustomer.area,
    pincode: matchLoc.pincode ?? mergedCustomer.pincode,
    addressLine: visitAddress,
    flatNumber: matchLoc.components.flatNumber,
    buildingName: matchLoc.components.buildingName,
    city: String(ctx.booking_city ?? mergedCustomer.city ?? ""),
  });
  if (!visitReady && nextIncompleteVisitStep(ctx, mergedCustomer)) {
    logBookingTrace({
      messageId,
      mobile: customer.mobile,
      state: conversation.state,
      ctx,
      customer: mergedCustomer,
      action: "ask_missing_location",
    });
    return reopenIncompleteVisit(
      { ...input, customer: mergedCustomer, conversation },
      ctx,
      "slot_visit_incomplete",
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
        return closeCustomerChatAfterBooking(
          { ...input, customer: mergedCustomer, conversation },
          ctx,
          bookingClosedNotice(lang, {
            reference: requestReference(existingSrId),
            referenceKind: "request",
            service: serviceName,
            address: visitAddress,
            dateLabel: formatDisplayDate(serviceDate, lang),
            timeLabel: formatCustomerTimeSlotLabel(slot.value, lang),
            when: formatDisplayDate(serviceDate, lang),
            statusLabel: bookingAcceptedStatusLabel(lang),
          }),
        );
      }
      if (existingStatus !== "cancelled" && existingStatus !== "canceled") {
        await updateServiceRequestDetails(supabase, existingSrId, {
          area: serviceAreaForMatching(
            matchLoc.area ?? mergedCustomer.area,
            String(ctx.booking_city ?? mergedCustomer.city ?? ""),
          ) || undefined,
          pincode: matchLoc.pincode ?? mergedCustomer.pincode ?? undefined,
          address: snapshotAddressLine(visitAddress, {
            landmark: ctx.booking_landmark ? String(ctx.booking_landmark) : null,
            latitude: ctx.booking_latitude,
            longitude: ctx.booking_longitude,
          }),
          service_date: serviceDate,
          preferred_time_slot: slot.value,
        });
        srId = existingSrId;
      }
    }
  }

  if (!srId) {
    const srResult = await createServiceRequest(supabase, {
      original_message: serviceRequestOriginalMessage(ctx, text),
      service_type: serviceName,
      preferred_time_slot: slot.value,
      area: matchLoc.area ?? mergedCustomer.area,
      pincode: matchLoc.pincode ?? mergedCustomer.pincode,
      address: snapshotAddressLine(visitAddress, {
            landmark: ctx.booking_landmark ? String(ctx.booking_landmark) : null,
            latitude: ctx.booking_latitude,
            longitude: ctx.booking_longitude,
          }),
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

  if (!serviceId && String(ctx.custom_service_name ?? "").trim()) {
    const send = await sendWhatsAppText(
      customer.mobile,
      `${CUSTOM_SERVICE_SAVED[lang]}\n\n🆔 ${lang === "mr" ? "विनंती क्रमांक" : lang === "hi" ? "अनुरोध नंबर" : "Request ID"}: ${requestReference(srResult.data.id)}`,
    );
    await patchConversation(supabase, conversation, {
      state: "completed",
      service_request_id: srResult.data.id,
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...ctx,
        phase: "booking_closed",
        service_request_id: srResult.data.id,
        matching_status: "pending_admin_review",
        service_name: serviceName,
        custom_service_name: ctx.custom_service_name,
      },
    });
    return { handled: true, replied: send.ok };
  }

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

  const send = await sendWhatsAppButtons(
    customer.mobile,
    bookingSummaryMessage(lang, {
      service: serviceName,
      address: visitAddress,
      problem: String(ctx.problem_description ?? "—"),
      serviceDate,
      slotValue: slot.value,
      finalAmount: rateResult.amounts.final_amount,
    }),
    confirmCancelButtons(lang),
  );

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
      city: String(ctx.booking_city ?? mergedCustomer.city ?? ""),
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
      return reopenIncompleteVisit(
        { ...input, customer: mergedCustomer, conversation },
        ctx,
        "confirm_visit_incomplete",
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

    if (!serviceRequestId) {
      const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
      return { handled: true, replied: send.ok, error: "service_request_missing" };
    }

    const { data: sr } = await supabase
      .from("service-request")
      .select("service_type, area, pincode, address")
      .eq("id", serviceRequestId)
      .maybeSingle();

    const serviceId = await resolveBookingServiceId(supabase, ctx);
    const matchArea = serviceAreaForMatching(
      matchLoc.area ?? mergedCustomer.area,
      String(ctx.booking_city ?? mergedCustomer.city ?? ""),
    );
    const matchPin = matchLoc.pincode ?? mergedCustomer.pincode;
    const matchAddress = snapshotAddressLine(visitAddress, {
      landmark: ctx.booking_landmark ? String(ctx.booking_landmark) : null,
      latitude: ctx.booking_latitude,
      longitude: ctx.booking_longitude,
    });

    const synced = await syncCanonicalServiceRequestForMatching({
      supabase,
      serviceRequestId,
      area: matchArea,
      pincode: matchPin,
      address: matchAddress,
      serviceDate,
      slotValue,
    });
    if (synced.error === "pincode_area_mismatch" || synced.error === "incomplete_location") {
      return reopenIncompleteVisit(
        { ...input, customer: mergedCustomer, conversation },
        { ...ctx, service_request_id: serviceRequestId },
        synced.error,
      );
    }
    if (synced.error) {
      const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
      return { handled: true, replied: send.ok, error: synced.error };
    }

    const holdReason = assignmentHoldReason(
      synced.area,
      synced.pincode,
      ctx.booking_area_verification_status,
    );
    if (holdReason) {
      const send = await sendWhatsAppText(
        customer.mobile,
        `${AREA_VERIFICATION_PENDING[lang]}\n\n🆔 ${lang === "mr" ? "विनंती क्रमांक" : lang === "hi" ? "अनुरोध नंबर" : "Request ID"}: ${requestReference(serviceRequestId)}`,
      );
      await patchConversation(supabase, conversation, {
        state: "completed",
        service_request_id: serviceRequestId,
        last_message_id: messageId,
        last_message_at: new Date().toISOString(),
        context: {
          ...ctx,
          phase: "booking_closed",
          service_request_id: serviceRequestId,
          matching_status: "pending_admin_review",
          booking_area_verification_status: ctx.booking_area_verification_status ?? "pending",
        },
      });
      return { handled: true, replied: send.ok };
    }

    const matching = await startWorkerMatchingWithNotifications(supabase, {
      serviceRequestId,
      serviceId,
      serviceType: sr?.service_type ? String(sr.service_type) : undefined,
      area: synced.area,
      pincode: synced.pincode,
      addressLine: synced.address,
      flatNumber: matchLoc.components.flatNumber,
      buildingName: matchLoc.components.buildingName,
    });

    if (matching.error === "area_verification_pending") {
      const send = await sendWhatsAppText(
        customer.mobile,
        `${AREA_VERIFICATION_PENDING[lang]}\n\n🆔 ${lang === "mr" ? "विनंती क्रमांक" : lang === "hi" ? "अनुरोध नंबर" : "Request ID"}: ${requestReference(serviceRequestId)}`,
      );
      return { handled: true, replied: send.ok };
    }

    if (matching.error === "incomplete_location" || matching.error === "pincode_area_mismatch") {
      console.error("[whatsapp] worker matching refused the visit:", matching.error, {
        serviceRequestId,
        hasFlat: Boolean(matchLoc.components.flatNumber),
        hasBuilding: Boolean(matchLoc.components.buildingName),
      });
      return reopenIncompleteVisit(
        { ...input, customer: mergedCustomer, conversation },
        { ...ctx, service_request_id: serviceRequestId },
        matching.error,
      );
    }

    if (
      matching.error &&
      matching.batch.status !== "no_workers" &&
      matching.batch.offerCount === 0 &&
      !matching.noMoreWorkers
    ) {
      console.error("[whatsapp] worker matching failed:", matching.error, { serviceRequestId });
      const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
      return { handled: true, replied: send.ok, error: matching.error };
    }

    if (matching.noMoreWorkers || matching.batch.status === "no_workers") {
      const send = await sendWhatsAppText(
        customer.mobile,
        `${WORKER_NOT_FOUND_CUSTOMER[lang]}\n\n🆔 ${lang === "mr" ? "विनंती क्रमांक" : lang === "hi" ? "अनुरोध नंबर" : "Request ID"}: ${requestReference(serviceRequestId)}`,
      );
      await patchConversation(supabase, conversation, {
        state: "rate_card_confirmation",
        service_request_id: serviceRequestId,
        last_message_id: messageId,
        last_message_at: new Date().toISOString(),
        context: {
          ...ctx,
          phase: "awaiting_rate_confirmation",
          service_request_id: serviceRequestId,
          matching_status: "no_workers",
        },
      });
      return { handled: true, replied: send.ok };
    }

    return closeCustomerChatAfterBooking(
      { ...input, conversation },
      {
        ...ctx,
        service_request_id: serviceRequestId,
        matching_batch: 1,
        matching_status: matching.batch.status,
        offer_count: matching.batch.offerCount,
        ...(matching.devAcceptLinks.length > 0
          ? { dev_accept_links: matching.devAcceptLinks }
          : {}),
      },
      bookingClosedNotice(lang, {
        reference: requestReference(serviceRequestId),
        referenceKind: "request",
        service: String(ctx.service_name ?? "Service"),
        address: visitAddress,
        dateLabel: formatDisplayDate(serviceDate, lang),
        timeLabel: formatCustomerTimeSlotLabel(slotValue, lang),
        when: formatDisplayDate(serviceDate, lang),
      }),
    );
  }

  if (choice === "2") {
    const send = await sendWhatsAppText(customer.mobile, changeDetailsMenu(lang));
    await patchConversation(supabase, conversation, {
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: { ...ctx, phase: "change_booking_details" },
    });
    return { handled: true, replied: send.ok };
  }

  if (choice === "3") {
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
  return [
    { index: 1, id: "Plumber", name: "Plumber", catalogName: "Plumber" },
    { index: 2, id: "Electrician", name: "Electrician", catalogName: "Electrician" },
    {
      index: 3,
      id: "AC Technician",
      name: "AC Installation / Repair",
      catalogName: "AC Technician",
    },
    { index: 4, id: "Carpenter", name: "Carpenter", catalogName: "Carpenter" },
    {
      index: 5,
      id: "Geyser Service & Repair",
      name: "Geyser Service & Repair",
      catalogName: "Geyser Service & Repair",
    },
  ];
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

async function resumeUnfinishedBooking(
  input: BookingFlowInput,
): Promise<HandleMessageResult> {
  const ctx = ctxOf(input.conversation);
  const activeBookingId = String(ctx.booking_id ?? input.conversation.booking_id ?? "");
  if (activeBookingId || ctx.service_id) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      {
        en: "This booking is still open. Say new booking if you want a different one.",
        mr: "ही बुकिंग अजून सुरू आहे. दुसरी हवी असेल तर नवीन बुकिंग म्हणा.",
        hi: "यह बुकिंग अभी खुली है. दूसरी चाहिए तो नई बुकिंग कहें.",
      }[input.lang],
    );
    return { handled: true, replied: send.ok };
  }

  const found = await findResumableSession(input.supabase, input.customer.id);
  if (found.session && found.session.customerId === input.customer.id) {
    const bookingId = found.session.bookingId;
    if (bookingId && activeBookingId && !canMutateBooking(activeBookingId, bookingId)) {
      const send = await sendWhatsAppText(
        input.customer.mobile,
        {
          en: "I will not change a different booking.",
          mr: "दुसरी बुकिंग मी बदलणार नाही.",
          hi: "मैं दूसरी बुकिंग नहीं बदलूँगा.",
        }[input.lang],
      );
      return { handled: true, replied: send.ok };
    }
    const nextState = isBookingFlowState(found.session.state as WhatsappConversationState)
      ? (found.session.state as WhatsappConversationState)
      : "service_selection";
    await patchConversation(input.supabase, input.conversation, {
      state: nextState,
      booking_id: bookingId,
      service_request_id: found.session.serviceRequestId,
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: resumeContextFromSession(found.session),
    });
    const service = found.session.bookingSnapshot.service ?? "service";
    const send = await sendWhatsAppText(
      input.customer.mobile,
      {
        en: `I restored your unfinished ${service} booking. We can continue from here.`,
        mr: `तुमची अधुरी ${service} बुकिंग परत आणली. इथून पुढे जाऊ.`,
        hi: `आपकी अधूरी ${service} बुकिंग वापस ला दी. यहाँ से आगे बढ़ते हैं.`,
      }[input.lang],
    );
    return { handled: true, replied: send.ok };
  }

  const summaries = await loadCustomerBookingSummaries(input.supabase, input.customer.id, 1);
  const latest = summaries[0];
  const reply = latest
    ? {
        en: `Your latest booking is ${customerFacingStatusLabel("en", { kind: "booking", status: String(latest.booking_status ?? ""), workerId: latest.worker_id })}.`,
        mr: `तुमची शेवटची बुकिंग: ${customerFacingStatusLabel("mr", { kind: "booking", status: String(latest.booking_status ?? ""), workerId: latest.worker_id })}.`,
        hi: `आपकी आखिरी बुकिंग: ${customerFacingStatusLabel("hi", { kind: "booking", status: String(latest.booking_status ?? ""), workerId: latest.worker_id })}.`,
      }[input.lang]
    : {
        en: "I could not find an unfinished booking to resume.",
        mr: "पुढे नेण्यासाठी अधुरी बुकिंग सापडली नाही.",
        hi: "आगे बढ़ाने के लिए अधूरी बुकिंग नहीं मिली.",
      }[input.lang];
  const send = await sendWhatsAppText(input.customer.mobile, reply);
  return { handled: true, replied: send.ok };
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
    const activeId = String(
      ctxOf(input.conversation).booking_id ?? input.conversation.booking_id ?? "",
    );
    const summaries = await loadCustomerBookingSummaries(
      input.supabase,
      input.customer.id,
      5,
    );
    const chosen = asksForPreviousBooking(input.text)
      ? (summaries.find((row) => row.id !== activeId) ?? null)
      : (summaries.find((row) => row.id === activeId) ?? summaries[0] ?? null);
    if (
      chosen &&
      (chosen.id === activeId || asksForPreviousBooking(input.text) || !activeId)
    ) {
      const status = customerFacingStatusLabel(input.lang, {
        kind: "booking",
        status: String(chosen.booking_status ?? ""),
        workerId: chosen.worker_id,
      });
      answer =
        input.lang === "mr"
          ? `बुकिंग स्थिती: ${status}.`
          : input.lang === "hi"
            ? `बुकिंग स्थिति: ${status}.`
            : `Booking status: ${status}.`;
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
    const send = await sendServiceChoices(
      input.customer.mobile,
      menuResult.body,
      menuResult.menu,
      input.lang,
    );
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

async function sendAddressChoiceMenu(
  input: BookingFlowInput,
  ctx: ConversationContext,
  prefix?: string,
): Promise<HandleMessageResult> {
  const body = joinAck(prefix, addressChoiceBody(input.lang));
  const send = await sendWhatsAppList(
    input.customer.mobile,
    body,
    addressChoiceButtonLabel(input.lang),
    addressChoiceRows(),
    input.lang === "en" ? "Address" : "पत्ता",
  );
  await patchConversation(input.supabase, input.conversation, {
    state: "address_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      phase: "address_clarification",
      address_clarify_mode: "menu",
      address_clarify_repeats: 0,
      collecting_field: "address_line",
    },
  });
  return { handled: true, replied: send.ok };
}

async function handleAddressClarificationTurn(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult | null> {
  const state = input.conversation.state;
  const collectingAddress =
    state === "address_collection" ||
    state === "pincode_collection" ||
    ctx.phase === "address_clarification";
  if (!collectingAddress && !input.location && !input.locationInvalid) return null;
  if (!collectingAddress && (input.location || input.locationInvalid)) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      input.lang === "hi"
        ? "पता पूछने पर लोकेशन भेजें।"
        : input.lang === "en"
          ? "Send the location when I ask for the address."
          : "पत्ता विचारल्यावर लोकेशन पाठवा.",
    );
    return { handled: true, replied: send.ok };
  }

  const mode = (ctx.address_clarify_mode as AddressClarifyMode | undefined) ?? null;
  if (!mode && !input.location && !input.locationInvalid) return null;

  const turn = clarificationTurn({
    text: input.text,
    mode,
    location: input.location,
    locationInvalid: input.locationInvalid,
    hasArea: Boolean(ctx.booking_area),
    hasPin: Boolean(ctx.booking_pincode),
    hasBuilding: Boolean(ctx.booking_building_name || input.customer.building_name),
    hasFlat: Boolean(ctx.booking_flat_number || input.customer.flat_number),
    pendingToken: ctx.address_clarify_token ? String(ctx.address_clarify_token) : null,
    repeats: Number(ctx.address_clarify_repeats ?? 0),
    isGreeting: isGreeting(input.text),
    isCancel: looksLikeCancelIntent(input.text),
    looksComplete: /\d{6}/.test(input.text) || /flat|फ्लॅट|फ्लैट/i.test(input.text),
  });
  if (turn.action === "passthrough") return null;

  const nextMode = turn.mode;
  const base = {
    ...ctx,
    phase: "address_clarification" as const,
    address_clarify_mode: nextMode,
    address_clarify_repeats: Number(ctx.address_clarify_repeats ?? 0) + 1,
    address_clarify_token: turn.token ?? ctx.address_clarify_token,
  };

  if (turn.action === "saved_location" && turn.location) {
    if (
      sameSharedLocation(
        { latitude: ctx.booking_latitude, longitude: ctx.booking_longitude },
        turn.location,
      )
    ) {
      const send = await sendWhatsAppText(
        input.customer.mobile,
        clarifyPrompt(input.lang, "location"),
      );
      return { handled: true, replied: send.ok };
    }
    const name = turn.location.name;
    const located = turn.location.address;
    await patchConversation(input.supabase, input.conversation, {
      state: "address_collection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...base,
        booking_latitude: turn.location.latitude,
        booking_longitude: turn.location.longitude,
        booking_location_name: name ?? undefined,
        booking_location_address: located ?? undefined,
        address_clarify_mode: located || name ? "full" : "location",
      },
    });
    const summary = addressSummary({
      area: ctx.booking_area ? String(ctx.booking_area) : null,
      pincode: ctx.booking_pincode ? String(ctx.booking_pincode) : null,
      building: ctx.booking_building_name ? String(ctx.booking_building_name) : null,
      landmark: ctx.booking_landmark ? String(ctx.booking_landmark) : null,
      addressLine: located || name,
      latitude: turn.location.latitude,
      longitude: turn.location.longitude,
    });
    if (ctx.booking_area && ctx.booking_pincode && (ctx.booking_building_name || located)) {
      return enterCapturedAddressConfirmation(
        input,
        {
          ...base,
          booking_latitude: turn.location.latitude,
          booking_longitude: turn.location.longitude,
          booking_location_address: located ?? undefined,
        },
        summary,
        ctx.booking_area ? String(ctx.booking_area) : null,
        ctx.booking_pincode ? String(ctx.booking_pincode) : null,
      );
    }
    const send = await sendWhatsAppText(
      input.customer.mobile,
      joinAck(summary, clarifyPrompt(input.lang, "full")),
    );
    return { handled: true, replied: send.ok };
  }

  if (turn.action === "saved_building" && turn.building) {
    await saveCustomerPatch(input.supabase, input.customer.id, {
      building_name: turn.building,
    });
    const hasFlat = Boolean(ctx.booking_flat_number || input.customer.flat_number || turn.flat);
    const context = {
      ...base,
      booking_building_name: turn.building,
      pending_building_name: turn.building,
      address_clarify_mode: hasFlat ? "menu" : "flat",
    };
    if (!hasFlat) {
      const send = await sendWhatsAppText(
        input.customer.mobile,
        clarifyPrompt(input.lang, "flat"),
      );
      await patchConversation(input.supabase, input.conversation, {
        state: "address_collection",
        last_message_id: input.messageId,
        last_message_at: new Date().toISOString(),
        context,
      });
      return { handled: true, replied: send.ok };
    }
    return enterCapturedAddressConfirmation(
      input,
      context,
      addressSummary({
        flat: String(ctx.booking_flat_number || input.customer.flat_number || ""),
        building: turn.building,
        landmark: ctx.booking_landmark ? String(ctx.booking_landmark) : null,
        area: ctx.booking_area ? String(ctx.booking_area) : input.customer.area,
        pincode: ctx.booking_pincode ? String(ctx.booking_pincode) : input.customer.pincode,
      }),
      ctx.booking_area ? String(ctx.booking_area) : input.customer.area,
      ctx.booking_pincode ? String(ctx.booking_pincode) : input.customer.pincode,
    );
  }

  if (turn.action === "saved_building" && turn.flat && !turn.building) {
    await saveCustomerPatch(input.supabase, input.customer.id, {
      flat_number: turn.flat,
    });
    const building = String(ctx.booking_building_name || input.customer.building_name || "");
    return enterCapturedAddressConfirmation(
      input,
      { ...base, booking_flat_number: turn.flat, address_clarify_mode: "menu" },
      addressSummary({
        flat: turn.flat,
        building,
        landmark: ctx.booking_landmark ? String(ctx.booking_landmark) : null,
        area: ctx.booking_area ? String(ctx.booking_area) : input.customer.area,
        pincode: ctx.booking_pincode ? String(ctx.booking_pincode) : input.customer.pincode,
      }),
      ctx.booking_area ? String(ctx.booking_area) : input.customer.area,
      ctx.booking_pincode ? String(ctx.booking_pincode) : input.customer.pincode,
    );
  }

  if (turn.action === "saved_landmark" && turn.landmark) {
    await saveCustomerPatch(input.supabase, input.customer.id, {
      landmark: turn.landmark,
    });
    const send = await sendWhatsAppText(
      input.customer.mobile,
      clarifyPrompt(input.lang, ctx.booking_building_name ? "flat" : "building"),
    );
    await patchConversation(input.supabase, input.conversation, {
      state: "address_collection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...base,
        booking_landmark: turn.landmark,
        address_clarify_mode: ctx.booking_building_name ? "flat" : "building",
      },
    });
    return { handled: true, replied: send.ok };
  }

  if (turn.action === "use_full_text") {
    delete ctx.address_clarify_mode;
    delete ctx.address_clarify_token;
    delete ctx.address_clarify_repeats;
    ctx.phase = "booking";
    return null;
  }

  const promptKind =
    turn.action === "ask_building"
      ? "building"
      : turn.action === "ask_landmark"
        ? "landmark"
        : turn.action === "ask_location"
          ? input.locationInvalid
            ? "location_failed"
            : "location"
          : turn.action === "ask_full"
            ? "full"
            : turn.action === "ask_flat"
              ? "flat"
              : turn.action === "ask_ambiguous"
                ? "ambiguous"
                : turn.action === "menu"
                  ? "building"
                  : null;
  if (!promptKind && turn.action === "repeat") {
    const repeatKind =
      mode === "building"
        ? "building"
        : mode === "landmark"
          ? "landmark"
          : mode === "location"
            ? "location"
            : mode === "full"
              ? "full"
              : mode === "flat"
                ? "flat"
                : mode === "ambiguous"
                  ? "ambiguous"
                  : null;
    const send = await sendWhatsAppText(
      input.customer.mobile,
      repeatKind ? clarifyPrompt(input.lang, repeatKind) : addressChoiceBody(input.lang),
    );
    return { handled: true, replied: send.ok };
  }
  if (!promptKind) return null;
  const send =
    turn.action === "menu"
      ? await sendWhatsAppList(
          input.customer.mobile,
          addressChoiceBody(input.lang),
          addressChoiceButtonLabel(input.lang),
          addressChoiceRows(),
          input.lang === "en" ? "Address" : "पत्ता",
        )
      : await sendWhatsAppText(input.customer.mobile, clarifyPrompt(input.lang, promptKind));
  await patchConversation(input.supabase, input.conversation, {
    state: "address_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: base,
  });
  return { handled: true, replied: send.ok };
}

async function beginSequentialAddress(
  input: BookingFlowInput,
  ctx: ConversationContext,
  intro?: string,
): Promise<HandleMessageResult> {
  const question = addressFieldPrompt(input.lang, "pincode");
  const send = await sendWhatsAppText(
    input.customer.mobile,
    intro ? `${intro}\n\n${question}` : question,
  );
  await patchConversation(input.supabase, input.conversation, {
    state: "pincode_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      phase: "address_fields",
      address_step: "pincode",
      collecting_field: "pincode",
      service_id: ctx.service_id,
      service_name: ctx.service_name,
    },
  });
  return { handled: true, replied: send.ok };
}

async function handleSequentialAddress(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  if (isExactMainMenuKey(input.text)) return openMainMenu(input, ctx);
  if (isGreeting(input.text)) {
    const send = await sendWhatsAppText(input.customer.mobile, addressCollectionPrompt(input.lang, ctx));
    return { handled: true, replied: send.ok };
  }
  const step = String(ctx.address_step ?? "pincode") as
    | "pincode"
    | "city"
    | "area"
    | "subarea"
    | "other_area"
    | "flat"
    | "building"
    | "landmark"
    | "confirm";
  const text = input.text.trim();

  const repeat = async (message: string) => {
    const send = await sendWhatsAppText(input.customer.mobile, message);
    return { handled: true, replied: send.ok };
  };

  if (step === "confirm") {
    const addressChoice = savedAddressChoice(text);
    if (addressChoice === "change" || addressChoice === "add") {
      return beginSequentialAddress(input, beginNewBookingLocationContext(ctx));
    }
    const summary = formatCollectedAddress({
      flat: String(ctx.booking_flat_number ?? ""),
      building: String(ctx.booking_building_name ?? ""),
      area: String(ctx.booking_area ?? ""),
      city: String(ctx.booking_city ?? ""),
      pin: String(ctx.booking_pincode ?? ""),
      landmark: String(ctx.booking_landmark ?? ""),
    });
    if (addressChoice !== "confirm") {
      return repeat(
        `${INVALID_MENU_OPTION[input.lang]}\n\n${summary}\n\n${addressFieldPrompt(input.lang, "confirm")}`,
      );
    }
    const missingField = firstMissingAddressField({
      pin: String(ctx.booking_pincode ?? ""),
      city: String(ctx.booking_city ?? ""),
      area: String(ctx.booking_area ?? ""),
      flat: String(ctx.booking_flat_number ?? ""),
      building: String(ctx.booking_building_name ?? ""),
    });
    if (
      missingField ||
      !isHomigoServiceAreaPincode(String(ctx.booking_pincode ?? "")) ||
      !bookingAreaAccepted(
        String(ctx.booking_area ?? ""),
        String(ctx.booking_pincode ?? ""),
        String(ctx.booking_city ?? ""),
      )
    ) {
      const ask =
        missingField ??
        (!bookingAreaAccepted(
          String(ctx.booking_area ?? ""),
          String(ctx.booking_pincode ?? ""),
          String(ctx.booking_city ?? ""),
        )
          ? "area"
          : "pincode");
      const send = await sendWhatsAppText(
        input.customer.mobile,
        addressFieldPrompt(input.lang, ask),
      );
      await patchConversation(input.supabase, input.conversation, {
        state: ask === "pincode" ? "pincode_collection" : "address_collection",
        last_message_id: input.messageId,
        last_message_at: new Date().toISOString(),
        context: { ...ctx, phase: "address_fields", address_step: ask, service_id: ctx.service_id },
      });
      return { handled: true, replied: send.ok };
    }
    const confirmedLine = [
      ctx.booking_flat_number,
      ctx.booking_building_name,
      ctx.booking_area,
      ctx.booking_city,
      ctx.booking_pincode,
    ]
      .map((part) => String(part ?? "").trim())
      .filter(Boolean)
      .join(", ");
    const locationPatch: CustomerLocationPatch = { address_line: confirmedLine };
    if (ctx.booking_area) locationPatch.area = String(ctx.booking_area);
    if (ctx.booking_pincode) locationPatch.pincode = String(ctx.booking_pincode);
    if (ctx.booking_city) locationPatch.city = String(ctx.booking_city);
    if (ctx.booking_flat_number) locationPatch.flat_number = String(ctx.booking_flat_number);
    if (ctx.booking_building_name) {
      locationPatch.building_name = String(ctx.booking_building_name);
    }
    await saveCustomerPatch(input.supabase, input.customer.id, locationPatch);
    const nextCtx: ConversationContext = {
      ...ctx,
      phase: "booking",
      address_step: undefined,
      collecting_field: undefined,
      previous_address_confirmed: true,
      booking_location_active: true,
      awaiting_new_location: false,
      replacing_saved_address: false,
      booking_address_line: confirmedLine,
      service_id: ctx.service_id,
      service_name: ctx.service_name,
    };
    const patched = await patchConversation(input.supabase, input.conversation, {
      state: "address_collection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: nextCtx,
    });
    if (!hasValidBookingServiceContext(nextCtx)) {
      return sendCustomerWelcomeMenu(
        input.supabase,
        input.customer,
        patched ?? input.conversation,
        input.lang,
        input.messageId,
      );
    }
    if (nextCtx.problem_description && nextCtx.service_date && nextCtx.preferred_time_slot) {
      const savedSlot = findSlotByValue(String(nextCtx.preferred_time_slot));
      if (savedSlot) {
        return proceedToRateCard(
          { ...input, conversation: patched ?? input.conversation },
          nextCtx,
          savedSlot,
          String(nextCtx.service_date),
        );
      }
    }
    return askProblemDescription(
      { ...input, conversation: patched ?? input.conversation },
      nextCtx,
    );
  }

  let saved = "";
  let resolvedCity = String(ctx.booking_city ?? "");
  let resolvedArea = String(ctx.booking_area ?? "");
  let mainAreaId = String(ctx.booking_main_area_id ?? "");
  let verificationStatus = ctx.booking_area_verification_status;
  let verificationRequestId = String(ctx.booking_area_verification_request_id ?? "");
  let forcedNext: typeof step | null = null;

  if (step === "pincode") {
    const pin = text.match(/\d{6}/)?.[0] ?? "";
    const check = validateMaharashtraPincode(pin);
    if (!check.valid || !isHomigoServiceAreaPincode(pin)) {
      return repeat(
        `${input.lang === "mr" ? "हा पिन कोड सेवेत नाही." : input.lang === "hi" ? "यह पिन कोड सेवा में नहीं है।" : "That PIN code is not in the service area."}\n\n${addressFieldPrompt(input.lang, "pincode")}`,
      );
    }
    saved = pin;
    await saveCustomerPatch(input.supabase, input.customer.id, { pincode: pin });
    const catalogCity = catalogCityForPincode(pin);
    if (catalogCity) {
      resolvedCity = catalogCity;
      forcedNext = "area";
      await saveCustomerPatch(input.supabase, input.customer.id, { city: catalogCity });
    }
  } else if (step === "city" || step === "building" || step === "landmark" || step === "other_area") {
    if (text.length < 2 || /\d{6}/.test(text)) {
      return repeat(`${INVALID_MENU_OPTION[input.lang]}\n\n${addressCollectionPrompt(input.lang, { ...ctx, address_step: step })}`);
    }
    saved = text.slice(0, 80);
    if (step === "city") {
      resolvedCity = saved;
      await saveCustomerPatch(input.supabase, input.customer.id, { city: saved });
    }
    if (step === "building") {
      await saveCustomerPatch(input.supabase, input.customer.id, { building_name: saved });
    }
    if (step === "other_area") {
      const pin = String(ctx.booking_pincode ?? "");
      const city = String(ctx.booking_city ?? "");
      if (!bookingAreaAccepted(saved, pin, city)) {
        return repeat(
          `${PINCODE_AREA_MISMATCH[input.lang]}\n\n${ASK_OTHER_AREA[input.lang]}`,
        );
      }
      const request = submitOtherArea({
        customerId: input.customer.id,
        pincode: pin,
        enteredName: saved,
        parentAreaId: mainAreaId || null,
      });
      resolvedArea = saved;
      verificationStatus = "pending";
      verificationRequestId = request.id;
      forcedNext = "flat";
      await saveCustomerPatch(input.supabase, input.customer.id, { area: saved });
    }
  } else if (step === "area") {
    const pin = String(ctx.booking_pincode ?? "");
    const city = String(ctx.booking_city ?? "");
    const mains = mainAreasForPin(pin);
    const choice = parseMenuNumber(text, mains.length + 1);
    const otherChoice =
      choice === mains.length + 1 || /^(other area|इतर परिसर|अन्य इलाका)$/i.test(text);
    if (otherChoice) {
      forcedNext = "other_area";
    } else {
      const listed = choice
        ? mains[choice - 1]
        : findApprovedArea(pin, text) ??
          mains.find((area) => area.name.toLowerCase() === text.toLowerCase());
      saved = listed?.name ?? text.slice(0, 80);
      if (!listed && (saved.length < 2 || /\d{6}/.test(saved))) {
        return repeat(`${INVALID_MENU_OPTION[input.lang]}\n\n${addressCollectionPrompt(input.lang, ctx)}`);
      }
      if (!bookingAreaAccepted(saved, pin, city)) {
        return repeat(
          `${PINCODE_AREA_MISMATCH[input.lang]}\n\n${addressCollectionPrompt(input.lang, ctx)}`,
        );
      }
      resolvedArea = saved;
      mainAreaId = listed?.id ?? findApprovedArea(pin, saved)?.id ?? "";
      const approvedArea =
        Boolean(listed) ||
        Boolean(findApprovedArea(pin, saved)) ||
        saved.toLowerCase() === city.toLowerCase() ||
        isHomigoServiceAreaName(saved);
      if (approvedArea) {
        verificationStatus = "approved";
      } else {
        const request = submitOtherArea({
          customerId: input.customer.id,
          pincode: pin,
          enteredName: saved,
          parentAreaId: mainAreaId || null,
        });
        verificationStatus = "pending";
        verificationRequestId = request.id;
      }
      await saveCustomerPatch(input.supabase, input.customer.id, { area: saved });
      if (mainAreaId && subAreasForParent(mainAreaId, pin).length > 0) forcedNext = "subarea";
    }
  } else if (step === "subarea") {
    const pin = String(ctx.booking_pincode ?? "");
    const subs = subAreasForParent(mainAreaId, pin);
    const choice = parseMenuNumber(text, subs.length + 2);
    if (choice === subs.length + 1 || /^(other area|इतर परिसर|अन्य इलाका)$/i.test(text)) {
      forcedNext = "other_area";
    } else if (choice === subs.length + 2 || /^(skip|वगळा|छोड़ें)$/i.test(text)) {
      forcedNext = "flat";
    } else {
      const listed = choice ? subs[choice - 1] : subs.find((area) => area.name.toLowerCase() === text.toLowerCase());
      if (!listed) {
        return repeat(`${INVALID_MENU_OPTION[input.lang]}\n\n${addressCollectionPrompt(input.lang, ctx)}`);
      }
      saved = listed.name;
      resolvedArea = listed.name;
      verificationStatus = "approved";
      forcedNext = "flat";
      await saveCustomerPatch(input.supabase, input.customer.id, { area: saved });
    }
  } else if (step === "flat") {
    if (!/\d/.test(text)) {
      return repeat(`${INVALID_MENU_OPTION[input.lang]}\n\n${addressFieldPrompt(input.lang, "flat")}`);
    }
    saved = text.slice(0, 40);
    await saveCustomerPatch(input.supabase, input.customer.id, { flat_number: saved });
  }

  const next = forcedNext ?? nextAddressStep(step);
  const addressLine = [
    step === "flat" ? saved : ctx.booking_flat_number,
    step === "building" ? saved : ctx.booking_building_name,
    resolvedArea,
    resolvedCity,
    step === "pincode" ? saved : ctx.booking_pincode,
  ]
    .filter((part) => typeof part === "string" && part.trim())
    .join(", ");
  const context: ConversationContext = {
    ...ctx,
    phase: "address_fields",
    address_step: next ?? "confirm",
    booking_pincode: step === "pincode" ? saved : ctx.booking_pincode,
    booking_city: resolvedCity || (step === "city" ? saved : ctx.booking_city),
    booking_area: resolvedArea || ctx.booking_area,
    booking_flat_number: step === "flat" ? saved : ctx.booking_flat_number,
    booking_building_name: step === "building" ? saved : ctx.booking_building_name,
    booking_landmark: step === "landmark" ? saved : ctx.booking_landmark,
    booking_main_area_id: mainAreaId || undefined,
    booking_area_verification_status: verificationStatus,
    booking_area_verification_request_id: verificationRequestId || undefined,
    booking_address_line: next === "confirm" || !next ? addressLine : ctx.booking_address_line,
    booking_location_active: true,
    service_id: ctx.service_id,
    service_name: ctx.service_name,
  };
  const prompt =
    next && next !== "confirm"
      ? addressCollectionPrompt(input.lang, context)
      : `${formatCollectedAddress({
          flat: String(context.booking_flat_number ?? ""),
          building: String(context.booking_building_name ?? ""),
          area: String(context.booking_area ?? ""),
          city: String(context.booking_city ?? ""),
          pin: String(context.booking_pincode ?? ""),
          landmark: String(context.booking_landmark ?? ""),
        })}\n\n${addressFieldPrompt(input.lang, "confirm")}`;
  const send = await sendWhatsAppText(input.customer.mobile, prompt);
  await patchConversation(input.supabase, input.conversation, {
    state: next === "pincode" || step === "pincode" ? "pincode_collection" : "address_collection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context,
  });
  return { handled: true, replied: send.ok };
}

async function closeCustomerChatAfterBooking(
  input: BookingFlowInput,
  ctx: ConversationContext,
  notice: string,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(input.customer.mobile, notice);
  await patchConversation(input.supabase, input.conversation, {
    state: "completed",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      phase: "booking_closed",
      language_confirmed_at: ctx.language_confirmed_at,
      whatsapp_onboarding_started: true,
      booking_id: ctx.booking_id,
      service_request_id: ctx.service_request_id,
      service_id: ctx.service_id,
      service_name: ctx.service_name,
      service_date: ctx.service_date,
      preferred_time_slot: ctx.preferred_time_slot,
      booking_address_line: ctx.booking_address_line,
    },
  });
  return { handled: true, replied: send.ok };
}

async function handleChangeBookingDetails(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const choice = input.text.trim();
  if (choice === "0") {
    const nextCtx: ConversationContext = { ...ctx, phase: "awaiting_rate_confirmation" };
    const patched = await patchConversation(input.supabase, input.conversation, {
      state: "rate_card_confirmation",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: nextCtx,
    });
    return keepCurrentStep(
      { ...input, conversation: patched ?? { ...input.conversation, context: nextCtx } },
      "irrelevant",
    );
  }
  if (choice === "2") {
    return beginSequentialAddress(input, { ...ctx, phase: "booking" });
  }
  if (choice === "3") {
    const nextCtx: ConversationContext = {
      ...ctx,
      phase: "booking",
      service_date: undefined,
      preferred_time_slot: undefined,
      awaiting_custom_date: undefined,
    };
    const patched = await patchConversation(input.supabase, input.conversation, {
      state: "date_selection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: nextCtx,
    });
    return keepCurrentStep(
      {
        ...input,
        conversation: patched ?? {
          ...input.conversation,
          state: "date_selection",
          context: nextCtx,
        },
      },
      "irrelevant",
    );
  }
  if (choice === "1") {
    const menuResult = await loadServiceMenu(input.supabase, input.lang);
    if (menuResult.error) {
      const send = await sendWhatsAppText(input.customer.mobile, GENERIC_ERROR[input.lang]);
      return { handled: true, replied: send.ok, error: menuResult.error };
    }
    const send = await sendServiceChoices(
      input.customer.mobile,
      menuResult.body,
      menuResult.menu,
      input.lang,
    );
    await patchConversation(input.supabase, input.conversation, {
      state: "service_selection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: buildServiceMenuContext(input.lang, menuResult.menu, true, {
        language_confirmed_at: ctx.language_confirmed_at,
        whatsapp_onboarding_started: ctx.whatsapp_onboarding_started,
        booking_address_line: ctx.booking_address_line,
        booking_area: ctx.booking_area,
        booking_pincode: ctx.booking_pincode,
        booking_city: ctx.booking_city,
        booking_flat_number: ctx.booking_flat_number,
        booking_building_name: ctx.booking_building_name,
        previous_address_confirmed: ctx.previous_address_confirmed,
      }),
    });
    return { handled: true, replied: send.ok };
  }
  const send = await sendWhatsAppText(
    input.customer.mobile,
    `${INVALID_MENU_OPTION[input.lang]}\n\n${changeDetailsMenu(input.lang)}`,
  );
  return { handled: true, replied: send.ok };
}

async function replayCurrentMenu(input: BookingFlowInput): Promise<HandleMessageResult> {
  const ctx = ctxOf(input.conversation);
  const target = greetingReplayTarget({
    state: input.conversation.state,
    phase: typeof ctx.phase === "string" ? ctx.phase : "",
    navScreen: typeof ctx.nav_screen === "string" ? ctx.nav_screen : "",
  });

  if (target === "welcome") {
    return sendExistingCustomerLanguageCheck(
      input.supabase,
      input.customer,
      input.conversation,
      input.lang,
      input.messageId,
    );
  }

  if (target === "address_menu" && ctx.phase !== "address_menu") {
    const nextCtx: ConversationContext = {
      ...ctx,
      phase: "address_menu",
      collecting_field: undefined,
      awaiting_new_location: false,
      service_id: ctx.service_id,
      service_name: ctx.service_name,
    };
    await patchConversation(input.supabase, input.conversation, {
      state: "address_collection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: nextCtx,
    });
    const send = await sendWhatsAppText(
      input.customer.mobile,
      addressSelectionMenu(input.lang, profileAddressText(input.customer)),
    );
    return { handled: true, replied: send.ok };
  }

  const prompt = await currentStepPrompt(input);
  const send = await sendWhatsAppText(input.customer.mobile, prompt);
  await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
  });
  return { handled: true, replied: send.ok };
}

async function applyLanguageChange(
  input: BookingFlowInput,
  ctx: ConversationContext,
  nextLang: Lang,
): Promise<HandleMessageResult> {
  const saved = await input.supabase
    .from("customers")
    .update({
      preferred_language: nextLang,
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.customer.id);
  if (saved.error) {
    console.error("[whatsapp] language save failed:", saved.error.message);
    const send = await sendWhatsAppText(
      input.customer.mobile,
      input.lang === "mr"
        ? "😕 भाषा जतन होऊ शकली नाही. आधीची भाषा तशीच आहे."
        : input.lang === "hi"
          ? "😕 भाषा सेव नहीं हो सकी। पिछली भाषा वही रहेगी।"
          : "😕 The language could not be saved. Your previous language is unchanged.",
    );
    return { handled: true, replied: send.ok, error: saved.error.message };
  }

  const returnPhase = String(ctx.nav_return_phase ?? "");
  const returnState = ctx.nav_return_state;
  const active =
    Boolean(returnState) &&
    returnPhase !== "" &&
    returnPhase !== "nav_menu" &&
    returnPhase !== "ready";

  if (!active || !returnState) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      `${LANGUAGE_CONFIRMATION[nextLang]}\n\n${welcomeMessage(nextLang)}\n\n${mainMenuBody(nextLang)}`,
    );
    await patchConversation(input.supabase, input.conversation, {
      preferred_language: nextLang,
      state: "service_selection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...ctx,
        phase: "nav_menu",
        nav_screen: "main",
        nav_return_state: undefined,
        nav_return_phase: undefined,
        language_confirmed_at: ctx.language_confirmed_at ?? new Date().toISOString(),
      },
    });
    return { handled: true, replied: send.ok };
  }

  const restored: ConversationContext = {
    ...ctx,
    phase: returnPhase,
    nav_screen: undefined,
    nav_return_state: undefined,
    nav_return_phase: undefined,
    language_confirmed_at: ctx.language_confirmed_at ?? new Date().toISOString(),
  };
  const patched = await patchConversation(input.supabase, input.conversation, {
    preferred_language: nextLang,
    state: returnState as WhatsappConversation["state"],
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: restored,
  });
  const prompt = await currentStepPrompt({
    ...input,
    lang: nextLang,
    conversation: patched ?? {
      ...input.conversation,
      preferred_language: nextLang,
      state: returnState as WhatsappConversation["state"],
      context: restored,
    },
  });
  const send = await sendWhatsAppText(
    input.customer.mobile,
    `${LANGUAGE_CONFIRMATION[nextLang]}\n\n${prompt}`,
  );
  return { handled: true, replied: send.ok };
}

async function openMainMenu(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(
    input.customer.mobile,
    `${welcomeMessage(input.lang)}\n\n${mainMenuBody(input.lang)}`,
  );
  await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      phase: "nav_menu",
      nav_screen: "main",
      nav_return_state: input.conversation.state,
      nav_return_phase: ctx.phase,
    },
  });
  return { handled: true, replied: send.ok };
}

async function showNavScreen(
  input: BookingFlowInput,
  ctx: ConversationContext,
  screen: "main" | "bookings" | "help" | "contact" | "addresses" | "language" | "cancel_select" | "cancel_confirm",
  body: string,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(input.customer.mobile, body);
  await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: { ...ctx, phase: "nav_menu", nav_screen: screen },
  });
  return { handled: true, replied: send.ok };
}

async function resumeBookingStep(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const state = String(ctx.nav_return_state ?? input.conversation.state);
  const phase = ctx.nav_return_phase ? String(ctx.nav_return_phase) : "booking";
  const nextCtx: ConversationContext = {
    ...ctx,
    phase,
    nav_screen: undefined,
    nav_return_state: undefined,
    nav_return_phase: undefined,
  };
  const patched = await patchConversation(input.supabase, input.conversation, {
    state: state as WhatsappConversation["state"],
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: nextCtx,
  });
  return keepCurrentStep(
    { ...input, conversation: patched ?? { ...input.conversation, state: state as WhatsappConversation["state"], context: nextCtx } },
    "irrelevant",
  );
}

type CustomerWorkItem = { kind: "request" | "booking"; id: string; status: string; workerId: string | null };

function localizedWorkStatus(
  lang: Lang,
  status: string,
  kind: "request" | "booking",
  workerId?: string | null,
): string {
  return customerFacingStatusLabel(lang, { kind, status, workerId });
}

async function loadCustomerWorkItems(
  supabase: BookingFlowInput["supabase"],
  customerId: string,
): Promise<CustomerWorkItem[]> {
  const bookings = await loadCustomerBookingSummaries(supabase, customerId, 8);
  const { data: requests } = await supabase
    .from("service-request")
    .select("id, status")
    .eq("customer_id", customerId)
    .order("created_at", { ascending: false })
    .limit(8);
  const items: CustomerWorkItem[] = (requests ?? []).map((row) => ({
    kind: "request",
    id: String(row.id),
    status: String(row.status ?? "pending"),
    workerId: null,
  }));
  for (const row of bookings) {
    items.push({
      kind: "booking",
      id: row.id,
      status: String(row.booking_status ?? "pending"),
      workerId: row.worker_id,
    });
  }
  return items;
}

async function beginBookingCancelSelection(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  const items = (await loadCustomerWorkItems(input.supabase, input.customer.id))
    .filter((item) => !/completed|cancelled|canceled/i.test(item.status))
    .slice(0, 4);
  if (items.length === 0) {
    const empty = {
      en: "There is no open request to cancel.",
      mr: "रद्द करण्यासाठी उघडी विनंती नाही.",
      hi: "रद्द करने के लिए कोई खुला अनुरोध नहीं है।",
    };
    return showNavScreen(input, ctx, "bookings", `${empty[input.lang]}\n\n${myBookingsMenuBody(input.lang)}`);
  }
  const lines = items.map((item, index) => {
    const kind =
      item.kind === "booking"
        ? input.lang === "en"
          ? "Booking"
          : "बुकिंग"
        : input.lang === "mr"
          ? "विनंती"
          : input.lang === "hi"
            ? "अनुरोध"
            : "Request";
    return `${index + 1}. ${kind} ${requestReference(item.id)}`;
  });
  const ask = {
    en: "Reply with the number to cancel. This will ask you to confirm.",
    mr: "रद्द करण्यासाठी क्रमांक पाठवा. पुढे पुष्टी विचारली जाईल.",
    hi: "रद्द करने के लिए नंबर भेजें। आगे पुष्टि पूछी जाएगी।",
  };
  return showNavScreen(
    input,
    { ...ctx, cancel_ids: items.map((item) => `${item.kind}:${item.id}`) },
    "cancel_select",
    `${ask[input.lang]}\n\n${lines.join("\n")}`,
  );
}

async function handleBookingCancelScreen(
  input: BookingFlowInput,
  ctx: ConversationContext,
  choice: number | null,
): Promise<HandleMessageResult> {
  const ids = Array.isArray(ctx.cancel_ids) ? ctx.cancel_ids.map(String) : [];
  if (String(ctx.nav_screen) === "cancel_confirm") {
    if (choice === 2 || choice == null) {
      return showNavScreen(input, ctx, "bookings", myBookingsMenuBody(input.lang));
    }
    if (choice !== 1) {
      return showNavScreen(input, ctx, "cancel_confirm", input.lang === "mr" ? "1 पुष्टी किंवा 2 मागे." : input.lang === "hi" ? "1 पुष्टि या 2 वापस।" : "Reply 1 to confirm or 2 to go back.");
    }
    const picked = String(ctx.cancel_pick ?? "");
    const [kind, id] = picked.split(":");
    if (!id || (kind !== "request" && kind !== "booking")) {
      return showNavScreen(input, ctx, "bookings", myBookingsMenuBody(input.lang));
    }
    if (kind === "request") {
      const { data } = await input.supabase
        .from("service-request")
        .select("id")
        .eq("id", id)
        .eq("customer_id", input.customer.id)
        .maybeSingle();
      if (!data) {
        const denied = { en: "That request is not on your account.", mr: "ही विनंती तुमच्या खात्यावर नाही.", hi: "यह अनुरोध आपके खाते पर नहीं है।" };
        return showNavScreen(input, ctx, "bookings", denied[input.lang]);
      }
      await updateServiceRequestStatus(input.supabase, id, "cancelled");
      await cancelPendingOffersForServiceRequest(input.supabase, id);
    } else {
      const updated = await updateBookingStatus(input.supabase, id, "cancelled", "customer_cancel", input.customer.id);
      if (!updated.data) {
        const denied = { en: "That booking is not on your account.", mr: "ही बुकिंग तुमच्या खात्यावर नाही.", hi: "यह बुकिंग आपके खाते पर नहीं है।" };
        return showNavScreen(input, ctx, "bookings", denied[input.lang]);
      }
      if (updated.data.worker_id) {
        const { count: otherJobs } = await input.supabase
          .from("booking")
          .select("id", { count: "exact", head: true })
          .eq("worker_id", updated.data.worker_id)
          .in("booking_status", ["assigned", "in_progress"]);
        if (!otherJobs) {
          const lease = currentWebhookLease();
          if (lease) {
            if (lease.lost) throw new WebhookOwnershipLost();
            const fenced = await input.supabase.rpc("update_worker_availability_as_owner", {
              p_message_id: lease.messageId,
              p_token: lease.token,
              p_worker_id: updated.data.worker_id,
              p_available: true,
            });
            if (fenced.error && isWebhookRpcMissing(fenced.error.message)) throw new WebhookOwnershipLost();
            if (parseRpcObject(fenced.data)?.error === "ownership_lost") throw new WebhookOwnershipLost();
          } else {
            await input.supabase
              .from("workers")
              .update({ is_available: true, updated_at: new Date().toISOString() })
              .eq("id", updated.data.worker_id);
          }
        }
      }
      if (updated.data.sevice_request_id) {
        await updateServiceRequestStatus(input.supabase, String(updated.data.sevice_request_id), "cancelled");
        await cancelPendingOffersForServiceRequest(input.supabase, String(updated.data.sevice_request_id));
      }
    }
    const done = { en: "Cancelled.", mr: "रद्द केले.", hi: "रद्द कर दिया गया।" };
    return showNavScreen(input, { ...ctx, cancel_ids: undefined, cancel_pick: undefined }, "bookings", `${done[input.lang]}\n\n${myBookingsMenuBody(input.lang)}`);
  }

  if (!choice || choice < 1 || choice > ids.length) {
    return beginBookingCancelSelection(input, ctx);
  }
  const picked = ids[choice - 1];
  const ask = {
    en: `Cancel ${requestReference(picked.split(":")[1] ?? "")}?\n\n1. Yes, cancel\n2. No, go back`,
    mr: `${requestReference(picked.split(":")[1] ?? "")} रद्द करायची?\n\n1. हो, रद्द करा\n2. नाही, मागे जा`,
    hi: `${requestReference(picked.split(":")[1] ?? "")} रद्द करें?\n\n1. हाँ, रद्द करें\n2. नहीं, वापस जाएँ`,
  };
  return showNavScreen(input, { ...ctx, cancel_pick: picked }, "cancel_confirm", ask[input.lang]);
}

async function handleNavMenu(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  if (isGreeting(input.text)) return replayCurrentMenu(input);
  const screen = String(ctx.nav_screen ?? "main");
  if (isExactMainMenuKey(input.text) && screen !== "main") {
    return showNavScreen(
      input,
      ctx,
      "main",
      `${welcomeMessage(input.lang)}\n\n${mainMenuBody(input.lang)}`,
    );
  }
  const contactChoices = contactMenuChoices();
  const choice = parseMenuNumber(
    input.text,
    screen === "contact" ? contactChoices.length : 4,
  );
  const savedAddressText = formatCollectedAddress({
    flat: String(ctx.booking_flat_number ?? input.customer.flat_number ?? ""),
    building: String(ctx.booking_building_name ?? input.customer.building_name ?? ""),
    area: String(ctx.booking_area || input.customer.area || ""),
    city: String(ctx.booking_city ?? ""),
    pin: String(ctx.booking_pincode || input.customer.pincode || ""),
  });
    if (!choice && (screen === "cancel_select" || screen === "cancel_confirm")) {
    return handleBookingCancelScreen(input, ctx, null);
  }
  if (!choice) {
    const body =
      screen === "bookings"
        ? myBookingsMenuBody(input.lang)
        : screen === "help"
          ? helpMenuBody(input.lang)
          : screen === "contact"
            ? contactMenuBody(input.lang)
          : screen === "addresses"
            ? myAddressesMenuBody(input.lang, savedAddressText)
            : screen === "language"
              ? languageMenuBody(input.lang)
            : `${welcomeMessage(input.lang)}\n\n${mainMenuBody(input.lang)}`;
    return showNavScreen(
      input,
      ctx,
      screen as "main" | "bookings" | "help" | "contact" | "addresses" | "language",
      `${INVALID_MENU_OPTION[input.lang]}\n\n${body}`,
    );
  }

  if (screen === "addresses") {
    if (choice === 4) {
      return showNavScreen(
        input,
        ctx,
        "main",
        `${welcomeMessage(input.lang)}\n\n${mainMenuBody(input.lang)}`,
      );
    }
    if (choice === 1 && sequentialAddressReady(ctx)) {
      const nextCtx: ConversationContext = {
        ...ctx,
        phase: "booking",
        previous_address_confirmed: true,
        awaiting_new_location: false,
      };
      const patched = await patchConversation(input.supabase, input.conversation, {
        last_message_id: input.messageId,
        last_message_at: new Date().toISOString(),
        context: nextCtx,
      });
      if (!hasValidBookingServiceContext(nextCtx)) {
        return showNavScreen(
          input,
          nextCtx,
          "main",
          `${welcomeMessage(input.lang)}\n\n${mainMenuBody(input.lang)}`,
        );
      }
      return continueFromKnownData(
        { ...input, conversation: patched ?? input.conversation },
        {
          customer: input.customer,
          conversation: patched ?? input.conversation,
          ctx: nextCtx,
          extracted: {},
          invalidPincode: false,
          notMaharashtraPincode: false,
          pincodeAreaMismatch: false,
          outsideServiceArea: false,
          saveError: null,
          hadSavedAddress: true,
          previousAddress: null,
        },
      );
    }
    return beginSequentialAddress(
      input,
      beginNewBookingLocationContext({ ...ctx, service_id: ctx.service_id, service_name: ctx.service_name }),
    );
  }

  if (screen === "language") {
    if (choice === 4) {
      return showNavScreen(
        input,
        ctx,
        "main",
        `${welcomeMessage(input.lang)}\n\n${mainMenuBody(input.lang)}`,
      );
    }
    const nextLang = languageFromMenuChoice(input.text);
    if (!nextLang) {
      return showNavScreen(
        input,
        ctx,
        "language",
        `${INVALID_MENU_OPTION[input.lang]}\n\n${languageMenuBody(input.lang)}`,
      );
    }
    return applyLanguageChange(input, ctx, nextLang);
  }

  if (screen === "help") {
    if (choice === 4) return showNavScreen(input, ctx, "main", mainMenuBody(input.lang));
    if (choice === 3) {
      return showNavScreen(input, ctx, "contact", contactMenuBody(input.lang));
    }
    const send = await sendWhatsAppText(
      input.customer.mobile,
      `${helpReply(input.lang, choice as 1 | 2 | 3)}\n\n${helpMenuBody(input.lang)}`,
    );
    return { handled: true, replied: send.ok };
  }

  if (screen === "contact") {
    const picked = contactChoiceFromMenu(input.text);
    if (!picked) {
      return showNavScreen(
        input,
        ctx,
        "contact",
        `${INVALID_MENU_OPTION[input.lang]}\n\n${contactMenuBody(input.lang)}`,
      );
    }
    if (picked === "back") {
      return showNavScreen(input, ctx, "help", helpMenuBody(input.lang));
    }
    const send = await sendWhatsAppText(
      input.customer.mobile,
      `${contactActionReply(input.lang, picked)}\n\n${contactMenuBody(input.lang)}`,
    );
    await patchConversation(input.supabase, input.conversation, {
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: { ...ctx, phase: "nav_menu", nav_screen: "contact" },
    });
    return { handled: true, replied: send.ok };
  }

  if (screen === "cancel_select" || screen === "cancel_confirm") {
    return handleBookingCancelScreen(input, ctx, choice);
  }

  if (screen === "bookings") {
    if (choice === 4) return showNavScreen(input, ctx, "main", `${welcomeMessage(input.lang)}\n\n${mainMenuBody(input.lang)}`);
    if (choice === 3) return beginBookingCancelSelection(input, ctx);
    const items = await loadCustomerWorkItems(input.supabase, input.customer.id);
    const active = items.filter((item) => !/completed|cancelled|canceled/i.test(item.status));
    const shown = choice === 1 ? active : items;
    const list = shown
      .map((item) => {
        const kind = item.kind === "booking"
          ? input.lang === "mr" ? "बुकिंग" : input.lang === "hi" ? "बुकिंग" : "Booking"
          : input.lang === "mr" ? "विनंती" : input.lang === "hi" ? "अनुरोध" : "Request";
        return `${kind} ${requestReference(item.id)}: ${localizedWorkStatus(input.lang, item.status, item.kind, item.workerId)}`;
      })
      .join("\n");
    const empty = {
      en: "No booking is recorded yet.",
      mr: "अजून बुकिंग नोंदलेली नाही.",
      hi: "अभी कोई बुकिंग दर्ज नहीं है।",
    };
    const send = await sendWhatsAppText(
      input.customer.mobile,
      `${list || empty[input.lang]}\n\n${myBookingsMenuBody(input.lang)}`,
    );
    return { handled: true, replied: send.ok };
  }

  if (choice === 2) return showNavScreen(input, ctx, "bookings", myBookingsMenuBody(input.lang));
  if (choice === 3) return showNavScreen(input, ctx, "help", helpMenuBody(input.lang));
  if (choice === 4) return showNavScreen(input, ctx, "language", languageMenuBody(input.lang));
  const menuResult = await loadServiceMenu(input.supabase, input.lang);
  if (menuResult.error) {
    const send = await sendWhatsAppText(input.customer.mobile, GENERIC_ERROR[input.lang]);
    return { handled: true, replied: send.ok, error: menuResult.error };
  }
  const send = await sendServiceChoices(
    input.customer.mobile,
    menuResult.body,
    menuResult.menu,
    input.lang,
  );
  await patchConversation(input.supabase, input.conversation, {
    state: "service_selection",
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: buildServiceMenuContext(input.lang, menuResult.menu, true, ctx),
  });
  return { handled: true, replied: send.ok };
}

async function handleProblemCategory(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  if (isGreeting(input.text) || isExactMainMenuKey(input.text)) {
    if (isGreeting(input.text)) {
      const send = await sendWhatsAppText(
        input.customer.mobile,
        serviceProblemMenu(input.lang, String(ctx.service_name ?? "")),
      );
      return { handled: true, replied: send.ok };
    }
    return openMainMenu(input, ctx);
  }
  const choice = parseMenuNumber(input.text, 4);
  if (!choice) {
    const send = await sendWhatsAppText(
      input.customer.mobile,
      `${INVALID_MENU_OPTION[input.lang]}\n\n${serviceProblemMenu(input.lang, String(ctx.service_name ?? ""))}`,
    );
    return { handled: true, replied: send.ok };
  }
  if (choice === 4) {
    const send = await sendWhatsAppText(input.customer.mobile, ASK_PROBLEM[input.lang]);
    await patchConversation(input.supabase, input.conversation, {
      state: "service_selection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: { ...ctx, phase: "problem_description", problem_collected: false },
    });
    return { handled: true, replied: send.ok };
  }
  const label = serviceProblemLabel(input.lang, String(ctx.service_name ?? ""), choice as 1 | 2 | 3);
  const nextCtx: ConversationContext = {
    ...ctx,
    phase: "booking",
    problem_collected: true,
    problem_description: label,
    original_message: `${String(ctx.service_name ?? "Service")}: ${label}`,
  };
  const patched = await patchConversation(input.supabase, input.conversation, {
    last_message_id: input.messageId,
    last_message_at: new Date().toISOString(),
    context: nextCtx,
  });
  if (nextCtx.previous_address_confirmed && hasValidBookingServiceContext(nextCtx)) {
    const send = await sendWhatsAppText(input.customer.mobile, dateSelectionPrompt(input.lang));
    await patchConversation(input.supabase, patched ?? input.conversation, {
      state: "date_selection",
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: buildDateSelectionContext(nextCtx),
    });
    return { handled: true, replied: send.ok };
  }
  const freshCustomer =
    (await refreshCustomer(input.supabase, input.customer.id)) ?? input.customer;
  return beginProfileCollectionAfterService(
    { ...input, conversation: patched ?? input.conversation },
    freshCustomer,
    nextCtx,
  );
}

/** Phase 4A booking FSM — context + intent + stored data decide the next ask. */
export async function handleBookingFlow(
  input: BookingFlowInput,
): Promise<HandleMessageResult> {
  const state = input.conversation.state;
  const ctx = ctxOf(input.conversation);
  const mergedForExtract = mergeCustomerWithContext(input.customer, ctx);

  if (ctx.phase === "language_continue" || ctx.phase === "language_change") {
    return handleExistingCustomerLanguage(input, ctx);
  }

  if (isGreeting(input.text) && !input.location) {
    return replayCurrentMenu(input);
  }

  if (input.location || input.locationInvalid || ctx.phase === "address_clarification") {
    const clarified = await handleAddressClarificationTurn(input, ctx);
    if (clarified) return clarified;
  }

  if (ctx.phase === "address_fields") {
    return handleSequentialAddress(input, ctx);
  }

  if (ctx.phase === "address_menu") {
    return handleAddressMenu(input, ctx);
  }

  if (ctx.phase === "nav_menu") {
    return handleNavMenu(input, ctx);
  }

  if (ctx.phase === "change_booking_details") {
    return handleChangeBookingDetails(input, ctx);
  }

  if (ctx.phase === "problem_category") {
    return handleProblemCategory(input, ctx);
  }

  if (ctx.phase === "problem_description") {
    if (isExactMainMenuKey(input.text)) return openMainMenu(input, ctx);
    const problemExtract = extractBookingIntent(input.text, {
      state,
      phase: ctx.phase,
      menu: menuFromContext(ctx),
    });
    return handleProblemDescription(input, ctx, problemExtract);
  }

  if (ctx.phase === "confirm_saved_address") {
    return handleSavedAddressConfirmation(input, ctx);
  }

  if (ctx.phase === "awaiting_other_service_name") {
    if (!input.text.trim() && !isExactMainMenuKey(input.text)) {
      return askOtherServiceName(
        input,
        ctx,
        menuFromContext(ctx),
        EMPTY_OTHER_SERVICE_NAME[input.lang],
      );
    }
    return handleOtherServiceName(input);
  }

  if (
    isExactMainMenuKey(input.text) &&
    state !== "address_collection" &&
    state !== "pincode_collection"
  ) {
    return openMainMenu(input, ctx);
  }

  if (
    state === "service_selection" &&
    !ctx.collecting_field &&
    ctx.phase !== "confirm_captured_address" &&
    ctx.phase !== "confirm_service_change" &&
    ctx.phase !== "confirm_address_consistency"
  ) {
    if (!input.text.trim()) return keepCurrentStep(input, "irrelevant");
    return handleServiceSelection(input);
  }

  if (
    state === "date_selection" &&
    !ctx.awaiting_custom_date &&
    ctx.phase !== "confirm_captured_address" &&
    ctx.phase !== "confirm_service_change"
  ) {
    if (!parseBookingDateSelection(input.text) && !isCustomDateMenuChoice(input.text)) {
      return keepCurrentStep(input, "irrelevant");
    }
  }

  if (state === "slot_selection" && ctx.phase !== "confirm_captured_address") {
    if (!parseSlotSelection(input.text)) return keepCurrentStep(input, "irrelevant");
  }

  if (
    state === "rate_card_confirmation" &&
    ctx.phase !== "confirm_service_change" &&
    ctx.phase !== "confirm_captured_address"
  ) {
    if (!summaryMenuChoice(input.text)) {
      return keepCurrentStep(input, "irrelevant");
    }
  }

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
    const choice = summaryMenuChoice(input.text);
    const accept = choice === 1;
    const change = choice === 2;
    const reject = choice === 3;
    logBookingTrace({
      messageId: input.messageId,
      mobile: input.customer.mobile,
      state,
      ctx,
      customer: mergedForExtract,
      extracted: { yesNo: standalone },
      action: accept ? "rate_card_accept" : change ? "rate_card_change" : reject ? "rate_card_reject" : "rate_card_other",
    });
    if (accept) {
      return handleRateCardConfirmation({ ...input, text: "1" });
    }
    if (change) {
      return handleRateCardConfirmation({ ...input, text: "2" });
    }
    if (reject) {
      return handleRateCardConfirmation({ ...input, text: "3" });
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
    aiClient: null,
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
  if (ctx.phase === "problem_description" && hasValidBookingServiceContext(ctx)) {
    return handleProblemDescription(input, ctx, extracted);
  }
  if (looksLikeUnspecifiedServiceChange(input.text) && !extracted.serviceName) {
    return handleEditFieldSelection({ ...input, text: "1" }, ctx);
  }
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

  if (looksLikeAnotherBooking(input.text)) {
    return startCleanBookingFromGreeting(input, ctx);
  }

  if (looksLikeResumeBooking(input.text)) {
    return resumeUnfinishedBooking(input);
  }

  if (intent === "GO_BACK") {
    return handleGoBack(input, ctx);
  }

  if (isSideQuestionIntent(intent)) {
    return keepCurrentStep(input, "irrelevant");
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
    hasCurrentServiceId: hasValidBookingServiceContext(ctx),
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
    if (looksLikeArrivalOrStatusQuestion(input.text)) {
      return handleSideQuestionThenResume(input, "WORKER_QUERY", extracted);
    }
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
    !ctx.collecting_field &&
    !hasValidBookingServiceContext(ctx)
  ) {
    return sendExistingCustomerLanguageCheck(
      input.supabase,
      input.customer,
      input.conversation,
      input.lang,
      input.messageId,
    );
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

/**
 * Start a new unconfirmed draft while an earlier booking stays active.
 * Saves service-selection context before sending the list so a fast tap
 * is not rejected. Does not update booking rows.
 */
export async function startAdditionalServiceDraft(
  supabase: SupabaseClient,
  customer: Customer,
  conversation: WhatsappConversation,
  lang: Lang,
  messageId: string,
  preservedActiveWorkIds: string[],
): Promise<HandleMessageResult> {
  const previous = {
    state: conversation.state,
    booking_id: conversation.booking_id,
    service_request_id: conversation.service_request_id,
    context: { ...(conversation.context as ConversationContext) },
  };
  const reset = await resetConversationForNewBooking(
    supabase,
    conversation,
    messageId,
    { languageConfirmed: true },
  );
  const current = reset.data ?? conversation;
  const menuResult = await loadServiceMenu(supabase, lang);
  if (menuResult.error) {
    await updateConversation(supabase, conversation.id, {
      state: previous.state,
      booking_id: previous.booking_id,
      service_request_id: previous.service_request_id,
      context: previous.context,
    });
    const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
    return { handled: true, replied: send.ok, error: menuResult.error };
  }

  const nextContext: ConversationContext = {
    ...buildServiceMenuContext(lang, menuResult.menu, true, {
      language_confirmed_at: (current.context as ConversationContext)
        .language_confirmed_at,
    }),
    new_draft_active: true,
    preserved_active_work_ids: preservedActiveWorkIds,
  };
  const saved = await updateConversation(supabase, current.id, {
    state: "service_selection",
    service_request_id: null,
    booking_id: null,
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: nextContext,
  });
  if (saved.error) {
    await updateConversation(supabase, conversation.id, {
      state: previous.state,
      booking_id: previous.booking_id,
      service_request_id: previous.service_request_id,
      context: previous.context,
    });
    const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
    return { handled: true, replied: send.ok, error: saved.error };
  }

  const send = await sendServiceChoices(
    customer.mobile,
    menuResult.body,
    menuResult.menu,
    lang,
  );
  if (!send.ok) {
    await updateConversation(supabase, conversation.id, {
      state: previous.state,
      booking_id: previous.booking_id,
      service_request_id: previous.service_request_id,
      context: previous.context,
    });
  }
  return { handled: true, replied: send.ok };
}

/** Restore a paused unfinished draft and resend the current booking question. */
export async function resumePausedBookingDraft(
  supabase: SupabaseClient,
  customer: Customer,
  conversation: WhatsappConversation,
  lang: Lang,
  messageId: string,
): Promise<HandleMessageResult> {
  const ctx = conversation.context as ConversationContext;
  const paused = ctx.paused_draft;
  if (!paused || typeof paused !== "object") {
    const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
    return { handled: true, replied: send.ok, error: "paused_draft_missing" };
  }
  const pausedState = String(paused.state ?? "service_selection") as WhatsappConversation["state"];
  const pausedContext = {
    ...((paused.context as ConversationContext | undefined) ?? {}),
    new_draft_active:
      paused.new_draft_active === true || ctx.new_draft_active === true,
    preserved_active_work_ids:
      (paused.preserved_active_work_ids as string[] | undefined) ??
      ctx.preserved_active_work_ids,
  };
  delete pausedContext.paused_draft;
  delete pausedContext.nav_screen;
  delete pausedContext.active_support_item_id;
  delete pausedContext.active_support_item_kind;
  delete pausedContext.active_support_ids;
  delete pausedContext.active_support_page;
  const saved = await updateConversation(supabase, conversation.id, {
    state: pausedState,
    booking_id:
      typeof paused.booking_id === "string" ? paused.booking_id : null,
    service_request_id:
      typeof paused.service_request_id === "string"
        ? paused.service_request_id
        : null,
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: pausedContext,
  });
  if (saved.error || !saved.data) {
    const send = await sendWhatsAppText(customer.mobile, GENERIC_ERROR[lang]);
    return { handled: true, replied: send.ok, error: saved.error ?? "resume_failed" };
  }
  const prompt = await currentStepPrompt({
    supabase,
    customer,
    conversation: saved.data,
    messageId,
    text: "",
    lang,
  });
  const send = await sendWhatsAppText(customer.mobile, prompt);
  return { handled: true, replied: send.ok };
}

/** Send service menu immediately after language confirmation. */
export async function sendPostLanguageServiceMenu(
  supabase: SupabaseClient,
  customer: Customer,
  conversation: WhatsappConversation,
  lang: Lang,
  messageId: string,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(
    customer.mobile,
    `${LANGUAGE_CONFIRMATION[lang]}\n\n${mainMenuBody(lang)}`,
  );
  const previous = conversation.context as ConversationContext;
  await patchConversation(supabase, conversation, {
    state: "service_selection",
    service_request_id: null,
    booking_id: null,
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: {
      phase: "nav_menu",
      nav_screen: "main",
      language_confirmed_at: previous.language_confirmed_at,
      whatsapp_onboarding_started: true,
    },
  });
  return { handled: true, replied: send.ok };
}

export async function sendExistingCustomerLanguageCheck(
  supabase: SupabaseClient,
  customer: Customer,
  conversation: WhatsappConversation,
  lang: Lang,
  messageId: string,
): Promise<HandleMessageResult> {
  return sendCustomerWelcomeMenu(
    supabase,
    customer,
    conversation,
    lang,
    messageId,
  );
}

async function handleExistingCustomerLanguage(
  input: BookingFlowInput,
  ctx: ConversationContext,
): Promise<HandleMessageResult> {
  if (isGreeting(input.text)) {
    return sendExistingCustomerLanguageCheck(
      input.supabase,
      input.customer,
      input.conversation,
      input.lang,
      input.messageId,
    );
  }

  if (ctx.phase === "language_change") {
    if (parseMenuNumber(input.text, 4) === 4 || isExactMainMenuKey(input.text)) {
      return sendCustomerWelcomeMenu(
        input.supabase,
        input.customer,
        input.conversation,
        input.lang,
        input.messageId,
      );
    }
    const nextLang = languageFromMenuChoice(input.text);
    if (!nextLang) {
      const send = await sendWhatsAppText(
        input.customer.mobile,
        `${INVALID_MENU_OPTION[input.lang]}\n\n${languageMenuBody(input.lang)}`,
      );
      return { handled: true, replied: send.ok };
    }
    return applyLanguageChange(input, ctx, nextLang);
  }

  const choice = languageContinueChoice(input.text);
  if (choice === "continue") {
    return sendCustomerWelcomeMenu(
      input.supabase,
      input.customer,
      input.conversation,
      input.lang,
      input.messageId,
    );
  }
  if (choice === "change") {
    const send = await sendWhatsAppText(input.customer.mobile, languageMenuBody(input.lang));
    await patchConversation(input.supabase, input.conversation, {
      state: "service_selection",
      preferred_language: input.lang,
      last_message_id: input.messageId,
      last_message_at: new Date().toISOString(),
      context: {
        ...ctx,
        phase: "language_change",
        language_confirmed_at: ctx.language_confirmed_at ?? new Date().toISOString(),
      },
    });
    return { handled: true, replied: send.ok };
  }

    return sendCustomerWelcomeMenu(
      input.supabase,
      input.customer,
      input.conversation,
      input.lang,
      input.messageId,
    );
}

export async function sendCustomerWelcomeMenu(
  supabase: SupabaseClient,
  customer: Customer,
  conversation: WhatsappConversation,
  lang: Lang,
  messageId: string,
  freshHome = true,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(
    customer.mobile,
    `${welcomeMessage(lang)}\n\n${mainMenuBody(lang)}`,
  );
  const ctx = conversation.context as ConversationContext;
  await patchConversation(supabase, conversation, {
    state: "service_selection",
    ...(freshHome ? { service_request_id: null, booking_id: null } : {}),
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: freshHome
      ? {
          phase: "nav_menu",
          nav_screen: "main",
          language_confirmed_at: ctx.language_confirmed_at,
          whatsapp_onboarding_started: true,
        }
      : {
          ...ctx,
          phase: "nav_menu",
          nav_screen: "main",
        },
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
