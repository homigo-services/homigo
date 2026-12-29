import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import type { ConversationContext } from "./conversation-context";
import type { ServiceMenuEntry } from "./service-menu";

const CONVERSATION_PHASE_READY = "ready";

/** Keys that must not survive onboarding reset or new-booking start. */
export const BOOKING_CONTEXT_KEYS = [
  "service_menu",
  "service_id",
  "service_name",
  "custom_service_name",
  "collecting_field",
  "original_message",
  "service_date",
  "preferred_time_slot",
  "service_request_id",
  "rate_card_id",
  "confirmation_sent_at",
  "booking_ref",
  "final_amount",
  "assigned_worker_id",
  "matching_status",
  "booking_id",
  "payment_mode",
  "payment_mode_selected_at",
  "matching_batch",
  "offer_count",
  "dev_accept_links",
  "otp_verified_at",
  "cash_completion_sent_at",
  "payment_status",
  "saved_area",
  "saved_pincode",
  "saved_address_line",
  "pending_flat_number",
  "pending_building_name",
  "booking_area",
  "booking_pincode",
  "booking_address_line",
  "booking_flat_number",
  "booking_building_name",
  "booking_landmark",
  "booking_latitude",
  "booking_longitude",
  "booking_location_name",
  "booking_location_address",
  "address_clarify_mode",
  "address_clarify_token",
  "address_clarify_repeats",
  "booking_location_active",
  "booking_service_area_status",
  "awaiting_new_location",
  "awaiting_custom_date",
  "replacing_saved_address",
  "previous_address_offered",
  "previous_address_confirmed",
  "address_source",
  "area_status",
  "pincode_status",
  "address_status",
  "address_validation_reason",
  "processing_lock",
  "processing_lock_at",
] as const;

export function stripBookingContextFields(
  ctx: ConversationContext,
): ConversationContext {
  const next: ConversationContext = { ...ctx };
  for (const key of BOOKING_CONTEXT_KEYS) {
    delete next[key];
  }
  return next;
}

/** Clean onboarding — no booking fields. Preserves language_confirmed_at if provided. */
export function buildFreshOnboardingContext(
  overrides: Partial<ConversationContext> = {},
): ConversationContext {
  return stripBookingContextFields({
    whatsapp_onboarding_started: true,
    ...overrides,
  });
}

/** Restart booking while keeping an already-selected language. */
export function buildLanguagePreservingRestartContext(
  language: CustomerPreferredLanguage,
  languageConfirmedAt?: string,
  extra: Partial<ConversationContext> = {},
): ConversationContext {
  return stripBookingContextFields({
    ...buildLanguageSelectedContext(language, true),
    language_confirmed_at: languageConfirmedAt ?? new Date().toISOString(),
    ...extra,
  });
}

/** After language confirmed — ready for service menu only. */
export function buildLanguageSelectedContext(
  language: CustomerPreferredLanguage,
  whatsappOnboardingStarted = true,
): ConversationContext {
  return {
    whatsapp_onboarding_started: whatsappOnboardingStarted,
    language_confirmed_at: new Date().toISOString(),
    phase: CONVERSATION_PHASE_READY,
  };
}

/** Service chosen — start profile collection for this booking. */
export function buildServiceSelectedContext(input: {
  serviceId: string;
  serviceName: string;
  originalMessage: string;
  languageConfirmedAt?: string;
  whatsappOnboardingStarted?: boolean;
}): ConversationContext {
  return {
    whatsapp_onboarding_started: input.whatsappOnboardingStarted ?? true,
    language_confirmed_at: input.languageConfirmedAt,
    phase: "booking",
    service_id: input.serviceId,
    service_name: input.serviceName,
    original_message: input.originalMessage,
  };
}

/** Booking fields that should survive step changes when already collected. */
export function preserveCollectedBookingProgress(
  base: ConversationContext,
): Partial<ConversationContext> {
  return {
    language_confirmed_at: base.language_confirmed_at,
    whatsapp_onboarding_started: base.whatsapp_onboarding_started,
    service_id: base.service_id,
    service_name: base.service_name,
    custom_service_name: base.custom_service_name,
    original_message: base.original_message,
    problem_description: base.problem_description,
    problem_collected: base.problem_collected,
    service_date: base.service_date,
    preferred_time_slot: base.preferred_time_slot,
    service_menu: base.service_menu,
    replacing_saved_address: base.replacing_saved_address,
    previous_address_offered: base.previous_address_offered,
    previous_address_confirmed: base.previous_address_confirmed,
    address_source: base.address_source,
    area_status: base.area_status,
    pincode_status: base.pincode_status,
    address_status: base.address_status,
    address_validation_reason: base.address_validation_reason,
    saved_area: base.saved_area,
    saved_pincode: base.saved_pincode,
    saved_address_line: base.saved_address_line,
    pending_flat_number: base.pending_flat_number,
    pending_building_name: base.pending_building_name,
    booking_area: base.booking_area,
    booking_pincode: base.booking_pincode,
    booking_city: base.booking_city,
    booking_address_line: base.booking_address_line,
    booking_flat_number: base.booking_flat_number,
    booking_building_name: base.booking_building_name,
    booking_landmark: base.booking_landmark,
    booking_latitude: base.booking_latitude,
    booking_longitude: base.booking_longitude,
    booking_location_name: base.booking_location_name,
    booking_location_address: base.booking_location_address,
    address_clarify_mode: base.address_clarify_mode,
    address_clarify_token: base.address_clarify_token,
    address_clarify_repeats: base.address_clarify_repeats,
    booking_location_active: base.booking_location_active,
    booking_service_area_status: base.booking_service_area_status,
    awaiting_new_location: base.awaiting_new_location,
    new_draft_active: base.new_draft_active,
    preserved_active_work_ids: base.preserved_active_work_ids,
  };
}

/** Collecting a profile field during booking. */
export function buildDetailsCollectionContext(input: {
  base: ConversationContext;
  collectingField: "area" | "pincode" | "address_line";
}): ConversationContext {
  return {
    ...stripBookingContextFields(input.base),
    ...preserveCollectedBookingProgress(input.base),
    phase: "booking",
    collecting_field: input.collectingField,
    replacing_saved_address: input.base.replacing_saved_address,
  };
}

/** Saved address confirmation step. */
export function buildAddressConfirmationContext(input: {
  base: ConversationContext;
  area: string;
  pincode: string;
  addressLine: string;
}): ConversationContext {
  return {
    ...stripBookingContextFields(input.base),
    ...preserveCollectedBookingProgress(input.base),
    phase: "confirm_saved_address",
    collecting_field: undefined,
    previous_address_offered: true,
    saved_area: input.area,
    saved_pincode: input.pincode,
    saved_address_line: input.addressLine,
  };
}

/** Saved vs current area/pincode conflict. */
export function buildAddressConsistencyContext(input: {
  base: ConversationContext;
  area: string;
  pincode: string;
  addressLine: string;
}): ConversationContext {
  return {
    ...stripBookingContextFields(input.base),
    ...preserveCollectedBookingProgress(input.base),
    phase: "confirm_address_consistency",
    collecting_field: undefined,
    previous_address_offered: true,
    saved_area: input.area,
    saved_pincode: input.pincode,
    saved_address_line: input.addressLine,
  };
}

/** Entering date selection with validated service context. */
export function buildDateSelectionContext(base: ConversationContext): ConversationContext {
  return {
    ...stripBookingContextFields(base),
    ...preserveCollectedBookingProgress(base),
    phase: "date_selection",
    collecting_field: undefined,
    awaiting_custom_date: false,
  };
}

/** Customer chose "Another date" — awaiting DD-MM-YYYY input. */
export function buildAwaitingCustomDateContext(
  base: ConversationContext,
): ConversationContext {
  return {
    ...buildDateSelectionContext(base),
    awaiting_custom_date: true,
  };
}

/** Date chosen — slot selection. */
export function buildSlotSelectionContext(
  base: ConversationContext,
  serviceDate: string,
): ConversationContext {
  return {
    ...stripBookingContextFields(base),
    ...preserveCollectedBookingProgress(base),
    phase: "slot_selection",
    service_date: serviceDate,
    awaiting_custom_date: false,
    collecting_field: undefined,
  };
}

/** Service menu attached after language. */
export function buildServiceMenuContext(
  language: CustomerPreferredLanguage,
  menu: ServiceMenuEntry[],
  whatsappOnboardingStarted?: boolean,
  preserved?: Partial<ConversationContext>,
): ConversationContext {
  return {
    ...buildLanguageSelectedContext(language, whatsappOnboardingStarted ?? true),
    ...preserveCollectedBookingProgress({
      ...(preserved ?? {}),
      service_menu: menu,
    }),
    language_confirmed_at:
      preserved?.language_confirmed_at ?? new Date().toISOString(),
    whatsapp_onboarding_started: whatsappOnboardingStarted ?? true,
    service_menu: menu,
    phase:
      preserved?.service_id || preserved?.custom_service_name
        ? "booking"
        : CONVERSATION_PHASE_READY,
  };
}

/** Rate card reject — back to service selection with clean booking fields. */
export function buildRateRejectContext(base: ConversationContext): ConversationContext {
  return {
    phase: CONVERSATION_PHASE_READY,
    whatsapp_onboarding_started: base.whatsapp_onboarding_started,
    language_confirmed_at: base.language_confirmed_at,
  };
}

export function hasValidBookingServiceContext(ctx: ConversationContext): boolean {
  return Boolean(ctx.service_id) || Boolean(String(ctx.custom_service_name ?? "").trim());
}

/** A newly extracted service must not inherit an old date/slot. */
export function dropInheritedScheduleUnlessExtracted(
  ctx: ConversationContext,
  extracted: { serviceName?: string; dateIso?: string; slot?: unknown },
): ConversationContext {
  if (!extracted.serviceName) return ctx;
  const next: ConversationContext = { ...ctx };
  if (!extracted.dateIso) delete next.service_date;
  if (!extracted.slot) delete next.preferred_time_slot;
  return next;
}
