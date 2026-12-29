/** Context flag: language onboarding complete; awaiting service selection (Phase 4). */
export const CONVERSATION_PHASE_READY = "ready";

export interface ConversationContext {
  phase?: typeof CONVERSATION_PHASE_READY | string;
  language_confirmed_at?: string;
  /** True once we've sent the language menu during WhatsApp onboarding. */
  whatsapp_onboarding_started?: boolean;
  /** Cached numbered service menu entries for selection parsing. */
  service_menu?: Array<{ index: number; id: string; name: string }>;
  service_id?: string;
  service_name?: string;
  /** Typed Other service that did not match an existing catalog row. */
  custom_service_name?: string;
  collecting_field?: "area" | "pincode" | "address_line";
  original_message?: string;
  /** Free-text problem, stored on the conversation. No extra database column. */
  problem_description?: string;
  problem_collected?: boolean;
  service_date?: string;
  preferred_time_slot?: string;
  service_request_id?: string;
  rate_card_id?: string;
  confirmation_sent_at?: string;
  booking_ref?: string;
  final_amount?: number;
  assigned_worker_id?: string;
  matching_status?: string;
  booking_id?: string;
  payment_mode?: string;
  payment_mode_selected_at?: string;
  saved_area?: string;
  saved_pincode?: string;
  saved_address_line?: string;
  awaiting_custom_date?: boolean;
  /** True while re-collecting address after the user declined the saved one. */
  replacing_saved_address?: boolean;
  /** Previous-address continuation was already offered this booking. */
  previous_address_offered?: boolean;
  /** User confirmed using the previous/saved address. */
  previous_address_confirmed?: boolean;
  /** Field-level location validation, stored on existing context JSON. */
  area_status?: "MISSING" | "INVALID" | "PARTIAL" | "VALID" | "CONFIRMED";
  pincode_status?: "MISSING" | "INVALID" | "PARTIAL" | "VALID" | "CONFIRMED";
  address_status?: "MISSING" | "INVALID" | "PARTIAL" | "VALID" | "CONFIRMED";
  address_validation_reason?: string;
  pending_flat_number?: string;
  pending_building_name?: string;
  /** Authoritative current-booking location (may differ from saved profile). */
  booking_area?: string;
  booking_pincode?: string;
  booking_address_line?: string;
  booking_flat_number?: string;
  booking_building_name?: string;
  booking_landmark?: string;
  booking_subarea?: string;
  booking_main_area_id?: string;
  booking_area_verification_status?: "pending" | "approved" | "rejected";
  booking_area_verification_request_id?: string;
  booking_latitude?: number;
  booking_longitude?: number;
  booking_location_name?: string;
  booking_location_address?: string;
  address_clarify_mode?: string;
  address_clarify_token?: string;
  address_clarify_repeats?: number;
  booking_location_active?: boolean;
  booking_service_area_status?: string;
  /** Customer asked to change/enter address; do not replay stale out-of-service. */
  awaiting_new_location?: boolean;
  processing_lock?: string;
  processing_lock_at?: string;
  /** Set when conversational FSM was reset after 24h customer inactivity. */
  inactivity_reset_at?: string;
  /** Idempotency marker — inbound message that triggered inactivity reset. */
  inactivity_reset_message_id?: string;
  /** Fallback when last_activity_at / expires_at columns are not migrated yet. */
  customer_last_activity_at?: string;
  customer_expires_at?: string;
  /** Idempotency marker — inbound message that refreshed the sliding expiry. */
  activity_refresh_message_id?: string;
  /** Short-lived extra booking started while another booking is still active. */
  new_draft_active?: boolean;
  /** Active booking/request IDs kept while a new draft is collected. */
  preserved_active_work_ids?: string[];
  /** Snapshot of an unfinished draft paused by Hi during an active booking. */
  paused_draft?: Record<string, unknown>;
  [key: string]: unknown;
}

const ACTIVE_BOOKING_NAV_KEYS = [
  "nav_screen",
  "active_support_item_id",
  "active_support_item_kind",
  "active_support_ids",
  "active_support_page",
  "active_support_has_more",
  "active_support_has_prev",
] as const;

/** Drop leftover active-booking menu fields so payment replies are not treated as menu choices. */
export function clearActiveBookingNavContext(
  ctx: ConversationContext,
): ConversationContext {
  const next: ConversationContext = { ...ctx };
  for (const key of ACTIVE_BOOKING_NAV_KEYS) {
    delete next[key];
  }
  return next;
}

/** Context written when completion OTP verification opens customer payment selection. */
export function buildPaymentSelectionContext(
  currentContext: ConversationContext,
  bookingId: string,
  otpVerifiedAt: string,
): ConversationContext {
  return {
    ...clearActiveBookingNavContext(currentContext),
    phase: "payment_selection",
    booking_id: bookingId,
    otp_verified_at: otpVerifiedAt,
  };
}
