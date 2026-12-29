import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveCustomerNotificationLang } from "@/lib/customers/language";
import { getConversationForCustomer, updateConversation } from "@/lib/whatsapp/conversation";
import { sendWhatsAppButtons } from "@/lib/whatsapp/client";
import { loadFinanceSettings } from "./settings";
import { calculateVisitOnlySplit } from "./calculate";

export type VisitOnlyError =
  | "booking_not_found"
  | "worker_not_assigned"
  | "otp_already_verified"
  | "already_confirmed"
  | "booking_ineligible"
  | "schema_unavailable"
  | "update_failed"
  | "customer_not_found";

function visitOnlyPrompt(lang: "en" | "hi" | "mr", amount: number): string {
  return {
    en: `The technician reported a visit with no service work. Visit charge is ₹${amount}. Reply 1 to confirm visit only, or 2 if service work was done.`,
    mr: `तंत्रज्ञांनी सांगितले की सेवा काम झाले नाही. भेट शुल्क ₹${amount} आहे. फक्त भेट असल्यास 1 पाठवा, सेवा झाली असल्यास 2 पाठवा.`,
    hi: `Technician ने बताया कि सेवा कार्य नहीं हुआ। विज़िट शुल्क ₹${amount} है। केवल विज़िट हो तो 1 भेजें, सेवा हुई हो तो 2 भेजें।`,
  }[lang];
}

export async function requestVisitOnlyCharge(
  supabase: SupabaseClient,
  input: { bookingId: string; workerId: string },
): Promise<{ ok: boolean; error?: VisitOnlyError; alreadyRequested?: boolean }> {
  const { data: booking, error } = await supabase
    .from("booking")
    .select(
      "id, worker_id, customer_id, booking_status, otp_verified, visit_only_requested_at, visit_only_customer_confirmed_at, payment_status",
    )
    .eq("id", input.bookingId)
    .maybeSingle();

  if (error && /visit_only_/i.test(error.message)) {
    return { ok: false, error: "schema_unavailable" };
  }
  if (!booking) return { ok: false, error: "booking_not_found" };
  if (String(booking.worker_id) !== String(input.workerId)) {
    return { ok: false, error: "worker_not_assigned" };
  }
  const status = String(booking.booking_status ?? "").toLowerCase();
  if (status === "cancelled" || status === "canceled" || status === "completed") {
    return { ok: false, error: "booking_ineligible" };
  }
  if (booking.otp_verified) return { ok: false, error: "otp_already_verified" };
  if (booking.visit_only_customer_confirmed_at) {
    return { ok: false, error: "already_confirmed" };
  }

  const now = new Date().toISOString();
  if (!booking.visit_only_requested_at) {
    const { error: updateError } = await supabase
      .from("booking")
      .update({
        visit_only_requested_at: now,
        booking_status: "in_progress",
        updated_at: now,
      })
      .eq("id", booking.id)
      .eq("worker_id", input.workerId)
      .is("otp_verified", false);
    if (updateError) {
      return {
        ok: false,
        error: /visit_only_/i.test(updateError.message) ? "schema_unavailable" : "update_failed",
      };
    }
  }

  const { data: customer } = await supabase
    .from("customers")
    .select("id, mobile, preferred_language")
    .eq("id", booking.customer_id)
    .maybeSingle();
  if (!customer?.mobile) return { ok: false, error: "customer_not_found" };

  const lang = resolveCustomerNotificationLang(customer.preferred_language);
  const settings = await loadFinanceSettings(supabase);
  const amount = calculateVisitOnlySplit(settings).customer_bill_amount;
  const body = visitOnlyPrompt(lang, amount);
  const send = await sendWhatsAppButtons(
    String(customer.mobile),
    body,
    [
      { id: "visit:confirm", title: "Visit only" },
      { id: "visit:service", title: "Service was done" },
    ],
    `${body}\n\n1. Visit only\n2. Service was done`,
  );

  const conv = await getConversationForCustomer(supabase, {
    mobile: String(customer.mobile),
    customerId: String(customer.id),
  });
  if (conv.data) {
    await updateConversation(supabase, conv.data.id, {
      state: "service_completion",
      booking_id: booking.id,
      context: {
        ...(conv.data.context ?? {}),
        phase: "visit_only_confirmation",
        booking_id: booking.id,
      },
    });
  }

  return {
    ok: send.ok || Boolean(booking.visit_only_requested_at),
    alreadyRequested: Boolean(booking.visit_only_requested_at),
  };
}

export function parseVisitOnlyCustomerReply(text: string): "confirm" | "service" | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (t === "1" || t === "visit only" || t === "visit:confirm") return "confirm";
  if (t === "2" || t === "service was done" || t === "visit:service") return "service";
  return null;
}

export async function confirmVisitOnlyByCustomer(
  supabase: SupabaseClient,
  bookingId: string,
): Promise<{ ok: boolean; error?: string }> {
  const { data: booking } = await supabase
    .from("booking")
    .select("id, otp_verified, visit_only_requested_at, visit_only_customer_confirmed_at, booking_status")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return { ok: false, error: "booking_not_found" };
  if (booking.otp_verified) return { ok: false, error: "otp_already_verified" };
  if (!booking.visit_only_requested_at) return { ok: false, error: "visit_only_not_requested" };
  if (booking.visit_only_customer_confirmed_at) return { ok: true };

  const settings = await loadFinanceSettings(supabase);
  const amount = calculateVisitOnlySplit(settings).customer_bill_amount;
  const now = new Date().toISOString();
  const { error } = await supabase
    .from("booking")
    .update({
      visit_only_customer_confirmed_at: now,
      finance_kind: "visit_only",
      final_amount: amount,
      payment_status: "pending",
      updated_at: now,
    })
    .eq("id", bookingId)
    .is("otp_verified", false)
    .is("visit_only_customer_confirmed_at", null);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
