/**
 * Local UI fixture mode. Ignored in production.
 * Screens show labeled sample rows and never open the hosted database.
 */

export function isUiFixtureMode(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.HOMIGO_UI_FIXTURE === "true";
}

export function isUiFixtureClient(): boolean {
  return process.env.NEXT_PUBLIC_HOMIGO_UI_FIXTURE === "true";
}

export const FIXTURE_LABEL = "LOCAL FIXTURE — not a live Homigo record";

const created = "2026-01-01T00:00:00.000Z";

export const fixtureCustomer = {
  id: "fixture-customer-a",
  name: "FIXTURE Customer A",
  mobile: "1000000001",
  area: "Palghar",
  pincode: "401404",
  address_line: "FIXTURE Flat 1, Sample Society, Palghar, 401404",
  created_at: created,
  landmark: "FIXTURE landmark",
  flat_number: "1",
  building_name: "Sample Society",
  city: "Palghar",
  state: "Maharashtra",
  alternate_mobile: null,
  preferred_language: "en" as const,
  is_whatsapp_verified: false,
  status: "active",
  source: "ui-fixture",
  subscription_status: "none",
  updated_at: created,
  is_blocked: false,
  block_reason: null,
  notes: FIXTURE_LABEL,
  deleted_at: null,
  booking_count: 1,
  last_service: "AC Technician",
};

export const fixtureBookingList = [
  {
    id: "fixture-booking-pending",
    customer_name: "FIXTURE Customer A",
    customer_mobile: "1000000001",
    service_type: "AC Technician",
    worker_name: "FIXTURE Worker",
    service_date: "2026-01-02",
    service_time_slot: "10:00-12:00",
    final_amount: 1000,
    payment_status: "pending",
    booking_status: "assigned",
    Payment_mode: "cash",
    area: "Palghar",
    pincode: "401404",
    address: "FIXTURE Flat 1, Sample Society, Palghar, 401404",
    created_at: created,
    location_source: "service_request",
  },
];

export function fixtureBookingDetail(id: string) {
  const row = fixtureBookingList[0];
  return {
    ...row,
    id,
    notes: FIXTURE_LABEL,
    base_amount: 1000,
    lead_charge: 0,
    platform_commission: 0,
    worker_earning: 1000,
    otp_verified: false,
    otp_verified_at: null,
    otp_attempts: 0,
    has_active_otp: false,
    payment_received_at: null,
    updated_at: created,
    cancel_reason: null,
    worker_rating: null,
    canonical_area: "Palghar",
    canonical_pincode: "401404",
    canonical_address: row.address,
    canonical_flat_number: "1",
    canonical_building_name: "Sample Society",
    canonical_landmark: "FIXTURE landmark",
    customer: fixtureCustomer,
    worker: {
      id: "fixture-worker-1",
      name: "FIXTURE Worker",
      mobile: "1000000002",
      rating: 0,
      photo_url: null,
    },
    service_request: {
      id: "fixture-request-1",
      service_type: "AC Technician",
      service_date: "2026-01-02",
      preferred_time_slot: "10:00-12:00",
      area: "Palghar",
      pincode: "401404",
      status: "assigned",
      customer_mobile: "1000000001",
    },
  };
}

export const fixtureWorkerBookings = [
  {
    id: "fixture-booking-pending",
    booking_status: "assigned",
    payment_status: "pending",
    service_date: "02-01-2026",
    time_slot: "10:00-12:00",
    service_type: "AC Technician",
    area: "Palghar",
    final_amount: 1000,
    worker_earning: 1000,
    otp_verified: false,
    otp_pending: false,
    payment_mode: "cash",
    can_request_otp: true,
    can_verify_otp: false,
    can_confirm_cash: false,
    can_request_visit_only: true,
    visit_only_requested: false,
    visit_only_confirmed: false,
  },
];

export const fixtureWorkerOffers = [
  {
    id: "fixture-offer-pending",
    status: "pending",
    expires_at: "2026-01-02T12:00:00.000Z",
    service_type: "AC Technician",
    area: "Palghar",
    service_date: "02-01-2026",
    preferred_time_slot: "10:00-12:00",
    customer_contact: "1000000001",
    estimated_earning: 1000,
    is_expired: false,
  },
];

export const fixtureWorkerProfile = {
  id: "fixture-worker-1",
  worker_code: "FIXTURE-W1",
  "Full name": "FIXTURE Worker",
  mobile_number: "1000000002",
  area: "Palghar",
  pincode: "401404",
  preferred_language: "en",
  is_available: true,
  status: "active",
  is_verified: false,
  services: [{ name: "AC Technician" }],
};

export function fixtureWorkerRecord() {
  return {
    id: "fixture-worker-1",
    worker_code: "FIXTURE-W1",
    "Full name": "FIXTURE Worker",
    mobile_number: "1000000002",
    alternatr_mobile: null,
    address_line: "FIXTURE worker address",
    area: "Palghar",
    pincode: "401404",
    gender: null,
    qualification: null,
    preferred_language: "en",
    preferred_timing: null,
    photo_url: null,
    experience_years: 0,
    aadhaar_url: null,
    certificate_url: null,
    address_proof_url: null,
    police_verification_url: null,
    note: FIXTURE_LABEL,
    rating: 0,
    total_jobs_completed: 0,
    wallet_due_amount: 0,
    status: "active" as const,
    is_verified: false,
    is_available: true,
    created_at: created,
    updated_at: created,
    deleted_at: null,
    last_login_at: null,
    worker_services: [
      {
        id: "fixture-ws-1",
        worker_id: "fixture-worker-1",
        service_id: "fixture-service-ac",
        is_active: true,
        services: { id: "fixture-service-ac", name: "AC Technician" },
      },
    ],
    worker_documents: [],
  };
}

export const fixtureServiceRequests = [
  {
    id: "fixture-request-1",
    original_message: FIXTURE_LABEL,
    service_type: "AC Technician",
    issue_type: null,
    preferred_time_slot: "10:00-12:00",
    area: "Palghar",
    pincode: "401404",
    address: "FIXTURE Flat 1, Sample Society, Palghar, 401404",
    service_date: "2026-01-02",
    status: "assigned",
    created_at: created,
    service_frequency: null,
    service_duration: null,
    customer_id: "fixture-customer-a",
    rate_card_sent: true,
    rate_card_accepted: true,
    customer_mobile: "1000000001",
    customer: {
      id: "fixture-customer-a",
      name: "FIXTURE Customer A",
      mobile: "1000000001",
      preferred_language: "en",
    },
    matching: null,
  },
];

export const fixtureRateCards = [
  {
    id: "fixture-rate-ac",
    service_id: "fixture-service-ac",
    service_name: "AC Technician",
    base_amount: 1000,
    lead_charge: 0,
    platform_commission: 0,
    worker_earning: 1000,
    effective_from: "2026-01-01",
    effective_to: null,
    is_active: true,
    created_at: created,
    updated_at: created,
    notes: FIXTURE_LABEL,
  },
];
