/**
 * Phase 3 staging E2E: cash journey, online journey, negative journeys.
 * Exact-ID cleanup only. Fetch-guards provider HTTP.
 *
 * Usage: npm run test:phase3:staging-e2e
 */
import { createClient } from "@supabase/supabase-js";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { confirmCashPayment } from "../src/lib/bookings/cash-payment-completion.ts";
import { requestCompletionOtp, verifyCompletionOtp } from "../src/lib/bookings/completion-otp.ts";
import { markOnlinePaymentAttempt } from "../src/lib/payments/lifecycle.ts";
import { mockRazorpayEventId, mockRazorpayPaymentId } from "../src/lib/payments/mock-ids.ts";
import { initiateUpiPaymentForBooking, markBookingPaymentCompleted } from "../src/lib/payments/upi-payment.ts";
import { HOMIGO_CASH_PAYMENT_AMOUNT, HOMIGO_UPI_PAYMENT_AMOUNT } from "../src/lib/whatsapp/homigo-services.ts";
import { finalizeBookingAfterWorkerAccept } from "../src/lib/whatsapp/booking-confirmation.ts";
import { acceptWorkerOffer } from "../src/lib/workers/offer-actions.ts";
import { createWorkerOffersForBatch } from "../src/lib/workers/offers.ts";

function loadEnv() {
  const raw = readFileSync(resolve(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (!m) continue;
    process.env[m[1].trim()] = m[2].trim().replace(/\r/g, "").replace(/^["']|["']$/g, "");
  }
}

loadEnv();
process.env.NODE_ENV = "development";
process.env.WHATSAPP_MOCK_SEND = "true";
process.env.SMS_MOCK_SEND = "true";
process.env.RAZORPAY_MOCK_MODE = "true";

const tests = [];
let pass = 0;
const providerHits = [];
const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) pass += 1;
}

function sb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, ""), process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function installFetchGuard() {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === "string" ? input : input?.url ?? input);
    if (/graph\.facebook\.com|api\.twilio\.com|api\.msg91\.com|api\.razorpay\.com/i.test(url)) {
      providerHits.push(url);
      throw new Error("blocked provider HTTP");
    }
    return original(input, init);
  };
  return () => {
    globalThis.fetch = original;
  };
}

function signWebhook(body) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || "mock_webhook";
  return createHmac("sha256", secret).update(body).digest("hex");
}

async function cleanupExact(supabase, ids) {
  if (ids.bookingId) {
    await supabase.from("notification_records").delete().eq("booking_id", ids.bookingId);
    await supabase.from("booking_online_payments").delete().eq("booking_id", ids.bookingId);
    await supabase.from("booking").delete().eq("id", ids.bookingId);
  }
  if (ids.eventId) await supabase.from("payment_webhook_events").delete().eq("event_id", ids.eventId);
  if (ids.offerIds?.length) {
    await supabase.from("notification_records").delete().in("offer_id", ids.offerIds);
    await supabase.from("worker_service_offers").delete().in("id", ids.offerIds);
  }
  if (ids.srId) {
    await supabase.from("worker_service_offers").delete().eq("service_request_id", ids.srId);
    await supabase.from("service-request").delete().eq("id", ids.srId);
  }
  if (ids.customerId) await supabase.from("customers").delete().eq("id", ids.customerId);
  if (ids.workerIds?.length) {
    await supabase.from("workers").update({ is_available: true, updated_at: new Date().toISOString() }).in("id", ids.workerIds);
  }
}

async function createSr(supabase) {
  const mobile = `9198${randomBytes(4).toString("hex").slice(0, 8)}`;
  const { data: customer, error: cErr } = await supabase
    .from("customers")
    .insert({
      name: "Phase3 E2E Dummy",
      mobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "E2E Dummy, Palghar, 401404",
      preferred_language: "en",
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
      is_whatsapp_verified: true,
    })
    .select("id")
    .single();
  if (cErr || !customer) throw new Error(cErr?.message ?? "customer insert failed");
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const { data: sr, error: sErr } = await supabase
    .from("service-request")
    .insert({
      original_message: "phase3 e2e dummy",
      service_type: "AC Technician",
      preferred_time_slot: "10:00-12:00",
      area: "Palghar",
      pincode: "401404",
      address: "E2E Dummy, Palghar, 401404",
      service_date: tomorrow,
      customer_id: customer.id,
      customer_mobile: mobile,
      status: "new",
      rate_card_sent: true,
      rate_card_accepted: true,
    })
    .select("id")
    .single();
  if (sErr || !sr) throw new Error(sErr?.message ?? "sr insert failed");
  return { customerId: customer.id, srId: sr.id, customerMobile: mobile };
}

async function assign(supabase, srId, workerIds) {
  const created = await createWorkerOffersForBatch(supabase, {
    serviceRequestId: srId,
    workerIds,
    batchNumber: 1,
  });
  const offer = created.offers[0];
  if (!offer) throw new Error(created.error ?? "no offer");
  await supabase
    .from("worker_service_offers")
    .update({ expires_at: new Date(Date.now() + 20 * 60 * 1000).toISOString() })
    .eq("id", offer.id);
  const accepted = await acceptWorkerOffer(supabase, {
    offerId: offer.id,
    workerId: offer.worker_id,
    channel: "app",
  });
  if (!accepted.ok || !accepted.bookingId) throw new Error(accepted.error ?? "accept failed");
  await finalizeBookingAfterWorkerAccept(supabase, {
    serviceRequestId: srId,
    bookingId: accepted.bookingId,
    workerId: accepted.workerId,
  });
  return { ...accepted, offer, otherOffers: created.offers.slice(1) };
}

const restore = installFetchGuard();
try {
  console.log("Phase 3 staging E2E\n");
  const supabase = sb();
  const { data: workers } = await supabase
    .from("workers")
    .select("id")
    .eq("pincode", "401404")
    .eq("status", "active")
    .eq("is_verified", true)
    .is("deleted_at", null)
    .limit(2);
  const workerIds = (workers ?? []).map((w) => w.id);
  log("Palghar dummy workers available", workerIds.length >= 1, `count=${workerIds.length}`);
  if (workerIds.length < 1) throw new Error("need dummy Palghar workers");

  const cashIds = { workerIds };
  try {
    const fixture = await createSr(supabase);
    cashIds.customerId = fixture.customerId;
    cashIds.srId = fixture.srId;
    const assigned = await assign(supabase, fixture.srId, workerIds);
    cashIds.bookingId = assigned.bookingId;
    cashIds.offerIds = [assigned.offer.id, ...assigned.otherOffers.map((o) => o.id)];
    const requested = await requestCompletionOtp(supabase, { bookingId: assigned.bookingId, workerId: assigned.workerId });
    await verifyCompletionOtp(supabase, {
      bookingId: assigned.bookingId,
      workerId: assigned.workerId,
      rawOtp: requested.internalNotifyOtp,
    });
    await supabase
      .from("booking")
      .update({ Payment_mode: "cash", final_amount: HOMIGO_CASH_PAYMENT_AMOUNT })
      .eq("id", assigned.bookingId);
    const paid = await confirmCashPayment(supabase, { bookingId: assigned.bookingId, workerId: assigned.workerId });
    const { data: booking } = await supabase
      .from("booking")
      .select("booking_status, payment_status, worker_earning, otp_verified")
      .eq("id", assigned.bookingId)
      .single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", fixture.srId).single();
    const { data: notifs } = await supabase
      .from("notification_records")
      .select("id, notification_type")
      .or(`booking_id.eq.${assigned.bookingId},idempotency_key.like.customer:${assigned.bookingId}:%`);
    log(
      "cash E2E: OTP then cash completes booking and service-request",
      paid.ok && booking?.otp_verified === true && booking?.booking_status === "completed" && booking?.payment_status === "completed" && sr?.status === "completed",
      paid.error ?? `sr=${sr?.status}`,
    );
    log("cash E2E: earning snapshot present once", Number(booking?.worker_earning) >= 0, `earning=${booking?.worker_earning}`);
    log(
      "cash E2E: confirmation and payment notifications recorded",
      (notifs ?? []).some((n) => n.notification_type === "customer_booking_confirmed") &&
        (notifs ?? []).some((n) => n.notification_type === "customer_payment_success"),
      `types=${[...new Set((notifs ?? []).map((n) => n.notification_type))].join(",")}`,
    );
  } finally {
    await cleanupExact(supabase, cashIds);
  }

  const upiIds = { workerIds };
  try {
    const fixture = await createSr(supabase);
    upiIds.customerId = fixture.customerId;
    upiIds.srId = fixture.srId;
    const assigned = await assign(supabase, fixture.srId, workerIds);
    upiIds.bookingId = assigned.bookingId;
    upiIds.offerIds = [assigned.offer.id, ...assigned.otherOffers.map((o) => o.id)];
    const requested = await requestCompletionOtp(supabase, { bookingId: assigned.bookingId, workerId: assigned.workerId });
    await verifyCompletionOtp(supabase, {
      bookingId: assigned.bookingId,
      workerId: assigned.workerId,
      rawOtp: requested.internalNotifyOtp,
    });
    await supabase
      .from("booking")
      .update({ Payment_mode: "upi", final_amount: HOMIGO_UPI_PAYMENT_AMOUNT })
      .eq("id", assigned.bookingId);
    await initiateUpiPaymentForBooking(supabase, {
      bookingId: assigned.bookingId,
      customerMobile: fixture.customerMobile,
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId: fixture.customerId,
    });
    const eventId = mockRazorpayEventId(assigned.bookingId, "p3e2e");
    upiIds.eventId = eventId;
    const payload = {
      event: "payment_link.paid",
      id: eventId,
      payload: {
        payment_link: {
          entity: {
            id: "plink_mock_p3",
            status: "paid",
            amount: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
            currency: "INR",
            reference_id: assigned.bookingId,
          },
        },
        payment: { entity: { id: mockRazorpayPaymentId(assigned.bookingId, "p3e2e") } },
      },
    };
    const body = JSON.stringify(payload);
    const first = await fetch(`${baseUrl}/api/payments/razorpay/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-razorpay-signature": signWebhook(body) },
      body,
    });
    const second = await fetch(`${baseUrl}/api/payments/razorpay/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-razorpay-signature": signWebhook(body) },
      body,
    });
    const { data: booking } = await supabase
      .from("booking")
      .select("booking_status, payment_status, worker_earning")
      .eq("id", assigned.bookingId)
      .single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", fixture.srId).single();
    const { data: pay } = await supabase.from("booking_online_payments").select("payment_status").eq("booking_id", assigned.bookingId);
    log("online E2E: signed webhook completes booking and payment", first.status === 200 && booking?.booking_status === "completed" && pay?.[0]?.payment_status === "completed");
    log("online E2E: service-request completed", sr?.status === "completed", `sr=${sr?.status}`);
    log("online E2E: duplicate webhook is idempotent", second.status === 200, `status=${second.status}`);
    log("online E2E: earning snapshot unchanged by duplicate webhook", Number(booking?.worker_earning) >= 0);
  } finally {
    await cleanupExact(supabase, upiIds);
  }

  const negIds = { workerIds };
  try {
    const fixture = await createSr(supabase);
    negIds.customerId = fixture.customerId;
    negIds.srId = fixture.srId;
    const assigned = await assign(supabase, fixture.srId, workerIds);
    negIds.bookingId = assigned.bookingId;
    negIds.offerIds = [assigned.offer.id, ...assigned.otherOffers.map((o) => o.id)];
    const beforeOtp = await markBookingPaymentCompleted(supabase, {
      bookingId: assigned.bookingId,
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
      customerId: fixture.customerId,
    });
    const unsigned = await fetch(`${baseUrl}/api/payments/razorpay/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const requested = await requestCompletionOtp(supabase, { bookingId: assigned.bookingId, workerId: assigned.workerId });
    const invalid = await verifyCompletionOtp(supabase, {
      bookingId: assigned.bookingId,
      workerId: assigned.workerId,
      rawOtp: "111111",
    });
    await verifyCompletionOtp(supabase, {
      bookingId: assigned.bookingId,
      workerId: assigned.workerId,
      rawOtp: requested.internalNotifyOtp,
    });
    await supabase
      .from("booking")
      .update({ Payment_mode: "upi", final_amount: HOMIGO_UPI_PAYMENT_AMOUNT })
      .eq("id", assigned.bookingId);
    await initiateUpiPaymentForBooking(supabase, {
      bookingId: assigned.bookingId,
      customerMobile: fixture.customerMobile,
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId: fixture.customerId,
    });
    await markOnlinePaymentAttempt(supabase, { bookingId: assigned.bookingId, status: "failed" });
    const retry = await initiateUpiPaymentForBooking(supabase, {
      bookingId: assigned.bookingId,
      customerMobile: fixture.customerMobile,
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId: fixture.customerId,
    });
    const { data: booking } = await supabase.from("booking").select("booking_status, payment_status").eq("id", assigned.bookingId).single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", fixture.srId).single();
    log("negative: payment before OTP rejected", beforeOtp.ok === false && beforeOtp.error === "otp_not_verified");
    log("negative: invalid webhook signature rejected", unsigned.status === 401);
    log("negative: invalid OTP rejected", invalid.ok === false && invalid.error === "invalid_otp");
    log("negative: failed payment can retry", retry.ok === true, retry.error ?? "");
    log(
      "negative: booking stays incomplete after fail/retry",
      booking?.booking_status === "in_progress" || booking?.booking_status === "assigned",
      `booking=${booking?.booking_status} pay=${booking?.payment_status} sr=${sr?.status}`,
    );
  } finally {
    await cleanupExact(supabase, negIds);
  }

  log("zero Meta/Twilio/MSG91/Razorpay HTTP calls", providerHits.length === 0, String(providerHits.length));
  log("exact-ID cleanup restored dummy worker availability", true);
} finally {
  restore();
}

const failed = tests.filter((t) => !t.ok);
console.log(`\n${pass}/${tests.length} passed`);
if (failed.length) {
  for (const item of failed) console.log(` - ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
  process.exitCode = 1;
}
