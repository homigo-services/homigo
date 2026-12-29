import type { SupabaseClient } from "@supabase/supabase-js";
import { HOMIGO_UPI_PAYMENT_AMOUNT } from "@/lib/whatsapp/homigo-services";

export const ONLINE_PAYMENT_TTL_MS = 30 * 60 * 1000;

export type OnlinePaymentStatus =
  | "pending"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired";

export const TERMINAL_ONLINE_PAYMENT_STATUSES = new Set<string>(["completed"]);
export const RETRYABLE_ONLINE_PAYMENT_STATUSES = new Set<string>([
  "failed",
  "cancelled",
  "expired",
]);
export const INELIGIBLE_BOOKING_STATUSES = new Set<string>([
  "cancelled",
  "canceled",
  "completed",
]);

/** Service-request terminal-cancel statuses. `completed` is the paid end state, not a blocker. */
export const INELIGIBLE_SERVICE_REQUEST_STATUSES = new Set<string>([
  "cancelled",
  "canceled",
]);

export function isCancelledServiceRequestStatus(status?: string | null): boolean {
  return INELIGIBLE_SERVICE_REQUEST_STATUSES.has(String(status ?? "").toLowerCase());
}

export function isRetryableOnlinePaymentStatus(status?: string | null): boolean {
  return RETRYABLE_ONLINE_PAYMENT_STATUSES.has(String(status ?? "").toLowerCase());
}

export function isOnlinePaymentExpired(
  row: { payment_status?: string | null; expires_at?: string | null; updated_at?: string | null },
  now = Date.now(),
): boolean {
  if (String(row.payment_status ?? "").toLowerCase() !== "pending") return false;
  if (row.expires_at) return Date.parse(row.expires_at) <= now;
  if (!row.updated_at) return false;
  return Date.parse(row.updated_at) + ONLINE_PAYMENT_TTL_MS <= now;
}

export function paymentExpiresAt(from = Date.now()): string {
  return new Date(from + ONLINE_PAYMENT_TTL_MS).toISOString();
}

export function expectedUpiAmountInr(): number {
  return HOMIGO_UPI_PAYMENT_AMOUNT;
}

export type PaymentEligibilityError =
  | "booking_not_found"
  | "otp_not_verified"
  | "wrong_payment_mode"
  | "amount_mismatch"
  | "currency_mismatch"
  | "already_completed"
  | "booking_ineligible"
  | "ownership_mismatch"
  | "payment_expired"
  | "payment_not_pending";

export async function loadBookingForPayment(
  supabase: SupabaseClient,
  bookingId: string,
) {
  const full = await supabase
    .from("booking")
    .select(
      "id, customer_id, worker_id, payment_status, booking_status, sevice_request_id, otp_verified, Payment_mode, final_amount, visit_only_customer_confirmed_at",
    )
    .eq("id", bookingId)
    .maybeSingle();
  if (!full.error) return full.data;
  const fallback = await supabase
    .from("booking")
    .select(
      "id, customer_id, worker_id, payment_status, booking_status, sevice_request_id, otp_verified, Payment_mode, final_amount",
    )
    .eq("id", bookingId)
    .maybeSingle();
  return fallback.data;
}

const ONLINE_PAYMENT_SELECT =
  "id, amount, currency, payment_status, updated_at, expires_at, payment_link_url, provider_payment_link_id, provider_order_id";
const ONLINE_PAYMENT_SELECT_NO_EXPIRY =
  "id, amount, currency, payment_status, updated_at, payment_link_url, provider_payment_link_id, provider_order_id";

export type OnlinePaymentRow = {
  id: string;
  amount: number | null;
  currency: string | null;
  payment_status: string | null;
  updated_at: string | null;
  expires_at?: string | null;
  payment_link_url?: string | null;
  provider_payment_link_id?: string | null;
  provider_order_id?: string | null;
};

export async function loadOnlinePaymentRow(
  supabase: SupabaseClient,
  bookingId: string,
): Promise<OnlinePaymentRow | null> {
  const withExpiry = await supabase
    .from("booking_online_payments")
    .select(ONLINE_PAYMENT_SELECT)
    .eq("booking_id", bookingId)
    .maybeSingle();
  if (!withExpiry.error) return withExpiry.data as OnlinePaymentRow | null;
  if (!/expires_at/i.test(withExpiry.error.message ?? "")) return null;
  const { data } = await supabase
    .from("booking_online_payments")
    .select(ONLINE_PAYMENT_SELECT_NO_EXPIRY)
    .eq("booking_id", bookingId)
    .maybeSingle();
  return data as OnlinePaymentRow | null;
}

export function assertPaymentAmountAndCurrency(input: {
  expectedAmountInr: number;
  expectedCurrency?: string;
  amountInr?: number;
  amountPaise?: number;
  currency?: string;
}): PaymentEligibilityError | null {
  const expectedCurrency = (input.expectedCurrency ?? "INR").toUpperCase();
  if (input.currency && input.currency.toUpperCase() !== expectedCurrency) {
    return "currency_mismatch";
  }
  if (input.amountInr != null && Math.abs(input.amountInr - input.expectedAmountInr) > 0.01) {
    return "amount_mismatch";
  }
  if (input.amountPaise != null) {
    const receivedInr = input.amountPaise / 100;
    if (Math.abs(receivedInr - input.expectedAmountInr) > 0.01) {
      return "amount_mismatch";
    }
  }
  return null;
}

export function bookingEligibleForOnlinePayment(booking: {
  booking_status?: string | null;
  otp_verified?: boolean | null;
  Payment_mode?: string | null;
  payment_status?: string | null;
  visit_only_customer_confirmed_at?: string | null;
}): PaymentEligibilityError | null {
  const bookingStatus = String(booking.booking_status ?? "").toLowerCase();
  const paymentStatus = String(booking.payment_status ?? "").toLowerCase();
  if (paymentStatus === "completed" && bookingStatus === "completed") {
    return "already_completed";
  }
  if (bookingStatus === "cancelled" || bookingStatus === "canceled") {
    return "booking_ineligible";
  }
  if (!booking.otp_verified && !booking.visit_only_customer_confirmed_at) {
    return "otp_not_verified";
  }
  const mode = String(booking.Payment_mode ?? "").toLowerCase();
  if (mode && mode !== "upi") return "wrong_payment_mode";
  return null;
}
