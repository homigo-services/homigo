import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveCustomerNotificationLang } from "@/lib/customers/language";
import { notifyCustomerWhatsAppAndSms } from "@/lib/customers/notify";
import { finalizeConversationAfterBookingCompleted } from "@/lib/whatsapp/conversation";
import { upiPaymentCompletedMessage } from "@/lib/whatsapp/completion-messages";
import { HOMIGO_UPI_PAYMENT_AMOUNT } from "@/lib/whatsapp/homigo-services";

/** Notify customer of UPI success. Never throws; never reverses payment. */
export async function notifyCustomerUpiPaymentSuccess(
  supabase: SupabaseClient,
  input: { bookingId: string; alreadyCompleted?: boolean },
): Promise<void> {
  try {
    const { data: booking } = await supabase
      .from("booking")
      .select("customer_id, worker_id, final_amount, sevice_request_id")
      .eq("id", input.bookingId)
      .maybeSingle();
    if (!booking?.customer_id) return;

    const { data: customer } = await supabase
      .from("customers")
      .select("id, mobile, preferred_language")
      .eq("id", booking.customer_id)
      .maybeSingle();
    if (!customer?.mobile) return;

    const lang = resolveCustomerNotificationLang(customer.preferred_language);
    const ref = input.bookingId.replace(/-/g, "").slice(0, 8).toUpperCase();
    const amount = Number(booking.final_amount) || HOMIGO_UPI_PAYMENT_AMOUNT;
    const body = upiPaymentCompletedMessage(lang, ref, amount);

    if (!input.alreadyCompleted) {
      await notifyCustomerWhatsAppAndSms(supabase, {
        bookingId: input.bookingId,
        customerId: customer.id,
        workerId: booking.worker_id,
        customerMobile: String(customer.mobile),
        notificationType: "customer_payment_success",
        whatsappBody: body,
        sms: { kind: "payment_success", ref },
      });
    }

    await finalizeConversationAfterBookingCompleted(supabase, {
      customerMobile: String(customer.mobile),
      bookingId: input.bookingId,
      serviceRequestId: booking.sevice_request_id,
      paymentMode: "upi",
      finalAmount: amount,
    });
  } catch {
    // Payment already persisted — notification failure must not reverse it.
  }
}
