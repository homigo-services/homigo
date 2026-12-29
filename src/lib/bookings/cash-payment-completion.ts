import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveCustomerNotificationLang } from "@/lib/customers/language";
import { notifyCustomerWhatsAppAndSms } from "@/lib/customers/notify";
import { getConversationByMobile, updateConversation } from "@/lib/whatsapp/conversation";
import { cashPaymentCompletedMessage } from "@/lib/whatsapp/completion-messages";
import { resolveCollectableAmount } from "@/lib/finance/collectable";
import {
  completeCashBookingAndPostFinance,
  postBookingFinancialCollection,
} from "@/lib/finance/posting";

export type ConfirmCashPaymentError =
  | "booking_not_found"
  | "worker_not_assigned"
  | "invalid_payment_mode"
  | "payment_not_pending"
  | "otp_not_verified"
  | "already_completed"
  | "booking_ineligible"
  | "update_failed"
  | "customer_not_found";

export interface ConfirmCashPaymentResult {
  ok: boolean;
  error?: ConfirmCashPaymentError;
  alreadyCompleted?: boolean;
  bookingId?: string;
  paymentStatus?: string;
  paymentReceivedAt?: string | null;
  bookingStatus?: string;
  serviceRequestId?: string;
  messageSent?: boolean;
}

interface BookingCashRow {
  id: string;
  worker_id: string;
  customer_id: string;
  sevice_request_id: string;
  Payment_mode: string | null;
  payment_status: string | null;
  payment_received_at: string | null;
  booking_status: string | null;
  otp_verified: boolean | null;
  final_amount: number | null;
  base_amount?: number | null;
  lead_charge?: number | null;
  visit_only_customer_confirmed_at?: string | null;
}

function bookingRefFromId(bookingId: string): string {
  return bookingId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

function isCashCompleted(row: BookingCashRow): boolean {
  return (
    String(row.payment_status ?? "") === "completed" &&
    String(row.booking_status ?? "") === "completed" &&
    row.payment_received_at != null
  );
}

async function loadBooking(
  supabase: SupabaseClient,
  bookingId: string,
): Promise<BookingCashRow | null> {
  const full = await supabase
    .from("booking")
    .select(
      "id, worker_id, customer_id, sevice_request_id, Payment_mode, payment_status, payment_received_at, booking_status, otp_verified, final_amount, base_amount, lead_charge, visit_only_customer_confirmed_at",
    )
    .eq("id", bookingId)
    .maybeSingle();

  if (!full.error && full.data) return full.data as BookingCashRow;

  const fallback = await supabase
    .from("booking")
    .select(
      "id, worker_id, customer_id, sevice_request_id, Payment_mode, payment_status, payment_received_at, booking_status, otp_verified, final_amount, base_amount, lead_charge",
    )
    .eq("id", bookingId)
    .maybeSingle();

  if (fallback.error || !fallback.data) return null;
  return fallback.data as BookingCashRow;
}

async function syncServiceRequestCompleted(
  supabase: SupabaseClient,
  serviceRequestId: string | null | undefined,
): Promise<void> {
  if (!serviceRequestId) return;
  const { error } = await supabase
    .from("service-request")
    .update({ status: "completed" })
    .eq("id", serviceRequestId)
    .neq("status", "completed");
  if (error) {
    console.error("[cash-completion] service-request update failed:", error.message);
  }
}

async function notifyCustomerCashCompleted(
  supabase: SupabaseClient,
  input: {
    booking: BookingCashRow;
    workerName: string;
    serviceType: string;
    bookingRef: string;
  },
): Promise<boolean> {
  const { data: customer } = await supabase
    .from("customers")
    .select("id, mobile, preferred_language")
    .eq("id", input.booking.customer_id)
    .maybeSingle();

  if (!customer?.mobile) return false;

  const lang = resolveCustomerNotificationLang(customer.preferred_language);
  const conv = await getConversationByMobile(supabase, String(customer.mobile));
  const ctx = (conv.data?.context as Record<string, unknown> | undefined) ?? {};

  if (ctx.cash_completion_sent_at) {
    return false;
  }

  const body = cashPaymentCompletedMessage(lang, {
    bookingRef: input.bookingRef,
    serviceType: input.serviceType,
    finalAmount: Number(input.booking.final_amount ?? 0),
    workerName: input.workerName,
  });

  const sent = await notifyCustomerWhatsAppAndSms(supabase, {
    bookingId: input.booking.id,
    customerId: customer.id,
    workerId: input.booking.worker_id,
    customerMobile: String(customer.mobile),
    notificationType: "customer_payment_success",
    whatsappBody: body,
    sms: { kind: "payment_success", ref: input.bookingRef },
  });
  const now = new Date().toISOString();

  const delivered = Boolean(
    sent.whatsapp.notified || sent.sms.notified || sent.whatsapp.mocked || sent.sms.mocked,
  );
  if (conv.data && delivered) {
    await updateConversation(supabase, conv.data.id, {
      state: "completed",
      booking_id: input.booking.id,
      service_request_id: input.booking.sevice_request_id,
      context: {
        ...ctx,
        phase: "completed",
        booking_id: input.booking.id,
        service_request_id: input.booking.sevice_request_id,
        cash_completion_sent_at: now,
        payment_completed_at: now,
        final_amount: input.booking.final_amount ?? undefined,
        payment_mode: "cash",
        payment_status: "completed",
        booking_ref: input.bookingRef,
      },
    });
  }

  return delivered;
}

/** Worker confirms cash received — idempotent, conditional update for concurrency safety. */
export async function confirmCashPayment(
  supabase: SupabaseClient,
  input: { bookingId: string; workerId: string },
): Promise<ConfirmCashPaymentResult> {
  const booking = await loadBooking(supabase, input.bookingId);

  if (!booking) {
    return { ok: false, error: "booking_not_found" };
  }

  if (String(booking.worker_id) !== String(input.workerId)) {
    return { ok: false, error: "worker_not_assigned" };
  }

  if (isCashCompleted(booking)) {
    const activation = await supabase
      .from("finance_settings")
      .select("activated_at")
      .eq("id", 1)
      .maybeSingle();
    const activatedAt = activation.data?.activated_at
      ? new Date(String(activation.data.activated_at)).getTime()
      : null;
    const receivedAt = booking.payment_received_at
      ? new Date(String(booking.payment_received_at)).getTime()
      : null;
    if (
      activatedAt != null &&
      receivedAt != null &&
      Number.isFinite(activatedAt) &&
      Number.isFinite(receivedAt) &&
      receivedAt >= activatedAt
    ) {
      await completeCashBookingAndPostFinance(supabase, {
        bookingId: input.bookingId,
        workerId: input.workerId,
      });
    }
    await syncServiceRequestCompleted(supabase, booking.sevice_request_id);
    return {
      ok: true,
      alreadyCompleted: true,
      bookingId: booking.id,
      paymentStatus: String(booking.payment_status),
      paymentReceivedAt: booking.payment_received_at,
      bookingStatus: String(booking.booking_status),
      serviceRequestId: String(booking.sevice_request_id),
      messageSent: false,
    };
  }

  const bookingStatus = String(booking.booking_status ?? "").toLowerCase();
  if (bookingStatus === "cancelled" || bookingStatus === "canceled") {
    return { ok: false, error: "booking_ineligible" };
  }

  if (String(booking.Payment_mode ?? "").toLowerCase() !== "cash") {
    return { ok: false, error: "invalid_payment_mode" };
  }

  if (String(booking.payment_status ?? "") !== "pending") {
    return { ok: false, error: "payment_not_pending" };
  }

  const visitOnly = Boolean(booking.visit_only_customer_confirmed_at);
  if (!visitOnly && !booking.otp_verified) {
    return { ok: false, error: "otp_not_verified" };
  }
  if (visitOnly && booking.otp_verified) {
    return { ok: false, error: "booking_ineligible" };
  }

  const finance = await completeCashBookingAndPostFinance(supabase, {
    bookingId: input.bookingId,
    workerId: input.workerId,
  });
  if (finance.ok) {
    const refreshed = await loadBooking(supabase, input.bookingId);
    if (!refreshed) return { ok: false, error: "update_failed" };
    await syncServiceRequestCompleted(supabase, refreshed.sevice_request_id);
    const { count: otherJobs } = await supabase
      .from("booking")
      .select("id", { count: "exact", head: true })
      .eq("worker_id", refreshed.worker_id)
      .in("booking_status", ["assigned", "in_progress"]);
    if (!otherJobs) {
      await supabase
        .from("workers")
        .update({ is_available: true, updated_at: new Date().toISOString() })
        .eq("id", refreshed.worker_id);
    }
    const { data: sr } = await supabase
      .from("service-request")
      .select("service_type")
      .eq("id", refreshed.sevice_request_id)
      .maybeSingle();
    const { data: worker } = await supabase
      .from("workers")
      .select('"Full name"')
      .eq("id", refreshed.worker_id)
      .maybeSingle();
    const bookingRef = bookingRefFromId(String(refreshed.id));
    const messageSent = await notifyCustomerCashCompleted(supabase, {
      booking: refreshed,
      workerName: String(worker?.["Full name"] ?? "Worker"),
      serviceType: String(sr?.service_type ?? "Service"),
      bookingRef,
    });
    return {
      ok: true,
      alreadyCompleted: Boolean(finance.already),
      bookingId: refreshed.id,
      paymentStatus: String(refreshed.payment_status),
      paymentReceivedAt: refreshed.payment_received_at,
      bookingStatus: String(refreshed.booking_status),
      serviceRequestId: String(refreshed.sevice_request_id),
      messageSent,
    };
  }
  if (!finance.rpcMissing && finance.error !== "finance_schema_unavailable") {
    const mapped = finance.error as ConfirmCashPaymentError;
    if (
      mapped === "booking_not_found" ||
      mapped === "worker_not_assigned" ||
      mapped === "invalid_payment_mode" ||
      mapped === "payment_not_pending" ||
      mapped === "otp_not_verified" ||
      mapped === "booking_ineligible"
    ) {
      return { ok: false, error: mapped };
    }
    return { ok: false, error: "update_failed" };
  }

  const now = new Date().toISOString();
  const collectedAmount = await resolveCollectableAmount(supabase, booking);

  const { data: updated, error: updateError } = await supabase
    .from("booking")
    .update({
      payment_status: "completed",
      payment_received_at: now,
      booking_status: "completed",
      final_amount: collectedAmount,
      updated_at: now,
    })
    .eq("id", input.bookingId)
    .eq("worker_id", input.workerId)
    .eq("Payment_mode", "cash")
    .eq("payment_status", "pending")
    .eq("otp_verified", visitOnly ? false : true)
    .neq("booking_status", "cancelled")
    .select(
      "id, worker_id, customer_id, sevice_request_id, payment_status, payment_received_at, booking_status, final_amount",
    )
    .maybeSingle();

  if (updateError) {
    return { ok: false, error: "update_failed" };
  }

  if (!updated) {
    const refreshed = await loadBooking(supabase, input.bookingId);
    if (refreshed && isCashCompleted(refreshed)) {
      await syncServiceRequestCompleted(supabase, refreshed.sevice_request_id);
      return {
        ok: true,
        alreadyCompleted: true,
        bookingId: refreshed.id,
        paymentStatus: String(refreshed.payment_status),
        paymentReceivedAt: refreshed.payment_received_at,
        bookingStatus: String(refreshed.booking_status),
        serviceRequestId: String(refreshed.sevice_request_id),
        messageSent: false,
      };
    }
    return { ok: false, error: "update_failed" };
  }

  await syncServiceRequestCompleted(supabase, updated.sevice_request_id);
  await postBookingFinancialCollection(supabase, {
    bookingId: String(updated.id),
    paymentMode: "cash",
    collectedAt: now,
  });
  const { count: otherJobs } = await supabase
    .from("booking")
    .select("id", { count: "exact", head: true })
    .eq("worker_id", updated.worker_id)
    .in("booking_status", ["assigned", "in_progress"]);
  if (!otherJobs) {
    await supabase
      .from("workers")
      .update({ is_available: true, updated_at: new Date().toISOString() })
      .eq("id", updated.worker_id);
  }

  const { data: sr } = await supabase
    .from("service-request")
    .select("service_type")
    .eq("id", updated.sevice_request_id)
    .maybeSingle();

  const { data: worker } = await supabase
    .from("workers")
    .select('"Full name"')
    .eq("id", updated.worker_id)
    .maybeSingle();

  const bookingRef = bookingRefFromId(String(updated.id));
  const messageSent = await notifyCustomerCashCompleted(supabase, {
    booking: updated as BookingCashRow,
    workerName: String(worker?.["Full name"] ?? "Worker"),
    serviceType: String(sr?.service_type ?? "Service"),
    bookingRef,
  });

  return {
    ok: true,
    alreadyCompleted: false,
    bookingId: String(updated.id),
    paymentStatus: String(updated.payment_status),
    paymentReceivedAt: updated.payment_received_at,
    bookingStatus: String(updated.booking_status),
    serviceRequestId: String(updated.sevice_request_id),
    messageSent,
  };
}
