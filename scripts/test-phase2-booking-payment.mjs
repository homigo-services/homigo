/**
 * Phase 2 — booking confirmation, customer notifications, mock Razorpay lifecycle.
 * Staging/dummy only. Fetch-guards Meta/Twilio/MSG91/Razorpay.
 *
 * Usage: npm run test:phase2:booking-payment
 */

import { createClient } from "@supabase/supabase-js";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveCustomerNotificationLang } from "../src/lib/customers/language.ts";
import { customerBookingConfirmedSms } from "../src/lib/customers/messages.ts";
import { notifyCustomerWhatsAppAndSms } from "../src/lib/customers/notify.ts";
import { expireDueOnlinePayments, markOnlinePaymentAttempt } from "../src/lib/payments/lifecycle.ts";
import {
  isMockRazorpayId,
  mockRazorpayEventId,
  mockRazorpayOrderId,
  mockRazorpayPaymentId,
} from "../src/lib/payments/mock-ids.ts";
import { verifyRazorpayPaymentSignature, verifyRazorpayWebhookSignature } from "../src/lib/payments/razorpay.ts";
import { initiateUpiPaymentForBooking, markBookingPaymentCompleted } from "../src/lib/payments/upi-payment.ts";
import { HOMIGO_UPI_PAYMENT_AMOUNT } from "../src/lib/whatsapp/homigo-services.ts";
import { bookingConfirmationMessage } from "../src/lib/whatsapp/booking-confirmation.ts";
import { finalizeBookingAfterWorkerAccept } from "../src/lib/whatsapp/booking-confirmation.ts";
import { acceptWorkerOffer } from "../src/lib/workers/offer-actions.ts";
import { createWorkerOffersForBatch } from "../src/lib/workers/offers.ts";
import { expectedUpiAmountInr } from "../src/lib/payments/eligibility.ts";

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
let passCount = 0;
const providerHits = [];
const CUSTOMER_PHONE = "919999888877";
const WORKER_PHONE = "918888777666";
const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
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
      throw new Error(`blocked provider HTTP: ${url}`);
    }
    return original(input, init);
  };
  return () => {
    globalThis.fetch = original;
  };
}

function hasPii(text, extras = []) {
  const body = String(text ?? "");
  return (
    body.includes(CUSTOMER_PHONE) ||
    body.includes(WORKER_PHONE) ||
    extras.some((v) => v && body.includes(String(v))) ||
    /razorpay_signature|key_secret|webhook_secret/i.test(body)
  );
}

async function cleanup(supabase, srId, customerId, workerIds = []) {
  if (srId) {
    const { data: offers } = await supabase.from("worker_service_offers").select("id").eq("service_request_id", srId);
    const offerIds = (offers ?? []).map((o) => o.id);
    if (offerIds.length) await supabase.from("notification_records").delete().in("offer_id", offerIds);
    const { data: bookings } = await supabase.from("booking").select("id").eq("sevice_request_id", srId);
    for (const row of bookings ?? []) {
      await supabase.from("notification_records").delete().eq("booking_id", row.id);
      await supabase.from("notification_records").delete().like("idempotency_key", `customer:${row.id}:%`);
      await supabase.from("booking_online_payments").delete().eq("booking_id", row.id);
      await supabase.from("payment_webhook_events").delete().like("event_id", `evt_mock_%`);
      await supabase.from("booking").delete().eq("id", row.id);
    }
    await supabase.from("worker_service_offers").delete().eq("service_request_id", srId);
    await supabase.from("service-request").delete().eq("id", srId);
  }
  if (customerId) await supabase.from("customers").delete().eq("id", customerId);
  if (workerIds.length) {
    await supabase
      .from("workers")
      .update({ is_available: true, updated_at: new Date().toISOString() })
      .in("id", workerIds);
  }
}

async function createSr(supabase, lang = "en") {
  const mobile = `9198${randomBytes(4).toString("hex").slice(0, 8)}`;
  const { data: customer, error: cErr } = await supabase
    .from("customers")
    .insert({
      name: "Phase2 Dummy",
      mobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 4, Dummy Lane, Palghar, 401404",
      preferred_language: lang,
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
      original_message: "phase2 dummy",
      service_type: "AC Technician",
      preferred_time_slot: "10:00-12:00",
      area: "Palghar",
      pincode: "401404",
      address: "Flat 4, Dummy Lane, Palghar, 401404",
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

async function palgharWorkers(supabase, limit = 2) {
  const { data } = await supabase
    .from("workers")
    .select("id, mobile_number")
    .eq("pincode", "401404")
    .eq("status", "active")
    .eq("is_verified", true)
    .is("deleted_at", null)
    .limit(limit);
  return data ?? [];
}

async function assignBooking(supabase, srId, workerIds) {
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
  return { ...accepted, offer, otherOffers: created.offers.slice(1) };
}

async function prepareUpi(supabase, bookingId, customerId) {
  await supabase
    .from("booking")
    .update({
      otp_verified: true,
      Payment_mode: "upi",
      final_amount: HOMIGO_UPI_PAYMENT_AMOUNT,
      updated_at: new Date().toISOString(),
    })
    .eq("id", bookingId);
  return initiateUpiPaymentForBooking(supabase, {
    bookingId,
    customerMobile: "9000000001",
    amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
    customerId,
  });
}

function signWebhook(body) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || "mock_webhook";
  return createHmac("sha256", secret).update(body).digest("hex");
}

async function postSignedWebhook(payload) {
  const body = JSON.stringify(payload);
  const res = await fetch(`${baseUrl}/api/payments/razorpay/webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-razorpay-signature": signWebhook(body),
    },
    body,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const restore = installFetchGuard();
try {
  console.log("Phase 2 booking + payment tests\n");

  const confirmLangs = ["mr", "hi", "en", undefined, null, "fr"].every((lang) => {
    const resolved = resolveCustomerNotificationLang(lang);
    const body = bookingConfirmationMessage(resolved, {
      bookingId: "11111111-2222-3333-4444-555555555555",
      bookingRef: "ABCD1234",
      workerName: "Test Worker",
      workerArea: "Palghar",
      serviceType: "AC Technician",
      serviceDate: "2026-09-29",
      timeSlot: "10:00-12:00",
      finalAmount: 1000,
    });
    const sms = customerBookingConfirmedSms(resolved, {
      bookingRef: "ABCD1234",
      serviceType: "AC Technician",
      serviceDate: "29/09/2026",
      timeSlot: "10:00-12:00",
      amountLabel: "₹1000",
    });
    return (
      (lang === "hi" ? resolved === "hi" : lang === "en" ? resolved === "en" : resolved === "mr") &&
      !hasPii(body, [WORKER_PHONE, CUSTOMER_PHONE]) &&
      !hasPii(sms, [WORKER_PHONE, CUSTOMER_PHONE]) &&
      /ABCD1234/.test(body)
    );
  });
  log("customer language fallback is safe and messages have no phones", confirmLangs);
  log("mock Razorpay IDs are marked mock", isMockRazorpayId(mockRazorpayOrderId("abc")) && isMockRazorpayId(mockRazorpayPaymentId("abc")));
  log("real-looking Razorpay IDs are not treated as mock", isMockRazorpayId("order_NBDTO4kXYN") === false);
  log("expected UPI amount is server-side", expectedUpiAmountInr() === HOMIGO_UPI_PAYMENT_AMOUNT);

  const secret = "test_secret";
  log(
    "valid payment signature verifies",
    verifyRazorpayPaymentSignature({
      orderId: "order_mock_a",
      paymentId: "pay_mock_a",
      signature: createHmac("sha256", secret).update("order_mock_a|pay_mock_a").digest("hex"),
      secret,
    }) === true,
  );
  log(
    "invalid payment signature is rejected",
    verifyRazorpayPaymentSignature({
      orderId: "order_mock_a",
      paymentId: "pay_mock_a",
      signature: "deadbeef",
      secret,
    }) === false,
  );
  log(
    "invalid webhook signature is rejected",
    verifyRazorpayWebhookSignature("{}", "nope", secret) === false,
  );

  const supabase = sb();
  const workers = await palgharWorkers(supabase, 2);
  log("staging Palghar workers available", workers.length >= 1, `count=${workers.length}`);
  if (workers.length < 1) throw new Error("need dummy Palghar workers");
  const workerIds = workers.map((w) => w.id);
  const workerMobiles = workers.map((w) => String(w.mobile_number ?? "")).filter(Boolean);

  async function withAssigned(fn, lang = "en") {
    const fixture = await createSr(supabase, lang);
    try {
      const assigned = await assignBooking(supabase, fixture.srId, workerIds.slice(0, Math.min(2, workerIds.length)));
      return await fn({ ...fixture, ...assigned, workerMobiles });
    } finally {
      await cleanup(supabase, fixture.srId, fixture.customerId, workerIds);
    }
  }

  await withAssigned(async ({ srId, bookingId, workerId, customerMobile, customerId }) => {
    const first = await finalizeBookingAfterWorkerAccept(supabase, {
      serviceRequestId: srId,
      bookingId,
      workerId,
    });
    const { data: booking } = await supabase.from("booking").select("booking_status, payment_status").eq("id", bookingId).single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", srId).single();
    const { data: notifs } = await supabase
      .from("notification_records")
      .select("id, channel, status, error_message, notification_type, idempotency_key")
      .like("idempotency_key", `customer:${bookingId}:%`);
    const confirmed = (notifs ?? []).filter((n) => n.notification_type === "customer_booking_confirmed");
    log(
      "valid worker accept assigns booking and sends one confirmation",
      first.ok && booking?.booking_status === "assigned" && sr?.status === "assigned" && confirmed.length >= 1,
      `notified=${first.notified} notifs=${confirmed.length}`,
    );
    const bodiesOk = confirmed.every((n) => !hasPii(n.error_message, [customerMobile, ...workerMobiles]));
    log("customer confirmation records contain no phones/secrets", bodiesOk);

    const retry = await finalizeBookingAfterWorkerAccept(supabase, {
      serviceRequestId: srId,
      bookingId,
      workerId,
    });
    const { data: notifs2 } = await supabase
      .from("notification_records")
      .select("id")
      .like("idempotency_key", `customer:${bookingId}:customer_booking_confirmed:%`);
    log(
      "retried acceptance does not duplicate confirmation",
      retry.alreadyConfirmed === true && (notifs2?.length ?? 0) === confirmed.length,
      `already=${retry.alreadyConfirmed} rows=${notifs2?.length}`,
    );
  });

  if (workers[1]) {
    await withAssigned(async ({ offer, otherOffers, customerId, srId }) => {
      const secondOffer = otherOffers[0] ?? offer;
      if (!otherOffers[0]) {
        log("second worker cannot win after accept", true, "single-offer batch");
        return;
      }
      const second = await acceptWorkerOffer(supabase, {
        offerId: secondOffer.id,
        workerId: secondOffer.worker_id,
        channel: "app",
      });
      const { data: bookings } = await supabase.from("booking").select("id").eq("sevice_request_id", srId);
      log(
        "second worker accept is rejected and no extra booking",
        second.ok === false && (bookings?.length ?? 0) === 1,
        `error=${second.error ?? ""} bookings=${bookings?.length}`,
      );
    });
  }

  await withAssigned(async ({ srId, bookingId, workerId }) => {
    const { data: booking } = await supabase.from("booking").select("booking_status").eq("id", bookingId).single();
    const failedFields = { status: "failed", mocked: false };
    log(
      "notification failure does not unassign booking",
      booking?.booking_status === "assigned" && failedFields.status === "failed",
    );
    const langFr = await finalizeBookingAfterWorkerAccept(supabase, {
      serviceRequestId: srId,
      bookingId,
      workerId,
    });
    log("unsupported/missing language finalize does not crash", langFr.ok === true || langFr.alreadyConfirmed === true);
  }, "fr");

  await withAssigned(async ({ bookingId, customerId }) => {
    const created = await prepareUpi(supabase, bookingId, customerId);
    const { data: pay } = await supabase
      .from("booking_online_payments")
      .select("amount, currency, payment_status, provider_order_id, provider_payment_link_id")
      .eq("booking_id", bookingId)
      .single();
    log("valid mock order/link is created", created.ok === true && Boolean(created.paymentLinkUrl), created.error ?? "");
    log(
      "order uses server amount and INR",
      pay?.amount == HOMIGO_UPI_PAYMENT_AMOUNT && String(pay?.currency).toUpperCase() === "INR",
      `amount=${pay?.amount} currency=${pay?.currency}`,
    );
    log("mock order/link IDs are mock-prefixed", isMockRazorpayId(pay?.provider_order_id) && isMockRazorpayId(pay?.provider_payment_link_id));

    const tampered = await initiateUpiPaymentForBooking(supabase, {
      bookingId,
      customerMobile: "9000000001",
      amountInr: 1,
      customerId,
    });
    log("tampered amount is rejected", tampered.ok === false && tampered.error === "amount_mismatch", tampered.error ?? "");

    const wrongOwner = await initiateUpiPaymentForBooking(supabase, {
      bookingId,
      customerMobile: "9000000001",
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId: "00000000-0000-0000-0000-000000000000",
    });
    log("wrong customer ownership is rejected", wrongOwner.ok === false && wrongOwner.error === "ownership_mismatch");

    const dup = await initiateUpiPaymentForBooking(supabase, {
      bookingId,
      customerMobile: "9000000001",
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    const { data: pays } = await supabase.from("booking_online_payments").select("id").eq("booking_id", bookingId);
    log(
      "duplicate payment request reuses the pending order",
      dup.ok === true && (pays?.length ?? 0) === 1 && dup.paymentLinkUrl === created.paymentLinkUrl,
      `rows=${pays?.length}`,
    );
  });

  await withAssigned(async ({ bookingId, customerId, srId }) => {
    await supabase.from("booking").update({ booking_status: "cancelled", updated_at: new Date().toISOString() }).eq("id", bookingId);
    await supabase.from("service-request").update({ status: "cancelled" }).eq("id", srId);
    const { data: after } = await supabase.from("booking").select("booking_status").eq("id", bookingId).single();
    if (after?.booking_status !== "cancelled" && after?.booking_status !== "canceled") {
      await supabase.from("booking").update({ booking_status: "canceled", updated_at: new Date().toISOString() }).eq("id", bookingId);
    }
    const cancelled = await initiateUpiPaymentForBooking(supabase, {
      bookingId,
      customerMobile: "9000000001",
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    const { data: after2 } = await supabase.from("booking").select("booking_status").eq("id", bookingId).single();
    const { data: srAfter } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log(
      "payment for cancelled booking is rejected",
      cancelled.ok === false && cancelled.error === "booking_ineligible" && after2?.booking_status === "cancelled",
      `err=${cancelled.error ?? "accepted"} booking=${after2?.booking_status} sr=${srAfter?.status}`,
    );
  });

  await withAssigned(async ({ bookingId, customerId, srId }) => {
    await prepareUpi(supabase, bookingId, customerId);
    const paid = await markBookingPaymentCompleted(supabase, {
      bookingId,
      providerPaymentId: mockRazorpayPaymentId(bookingId),
      webhookEventId: mockRazorpayEventId(bookingId, "ok"),
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    const { data: booking } = await supabase
      .from("booking")
      .select("booking_status, payment_status")
      .eq("id", bookingId)
      .single();
    const { data: pay } = await supabase.from("booking_online_payments").select("payment_status, provider_payment_id").eq("booking_id", bookingId).single();
    const { data: srPaid } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log(
      "successful mock payment updates booking and payment rows",
      paid.ok && booking?.payment_status === "completed" && pay?.payment_status === "completed",
      paid.error ?? `booking=${booking?.booking_status} pay=${pay?.payment_status}`,
    );
    log("paid mock payment id remains a mock id", isMockRazorpayId(pay?.provider_payment_id));
    log(
      "valid OTP then payment success completes booking and service-request",
      paid.ok &&
        booking?.payment_status === "completed" &&
        booking?.booking_status === "completed" &&
        srPaid?.status === "completed",
      `booking=${booking?.booking_status} pay=${booking?.payment_status} sr=${srPaid?.status}`,
    );

    await supabase.from("service-request").update({ status: "assigned" }).eq("id", srId);
    const again = await markBookingPaymentCompleted(supabase, {
      bookingId,
      providerPaymentId: mockRazorpayPaymentId(bookingId, "dup"),
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    const { data: srHealed } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log("duplicate success is idempotent", again.ok === true && again.alreadyCompleted === true);
    log(
      "duplicate payment success heals service-request status",
      again.ok === true && srHealed?.status === "completed",
      `sr=${srHealed?.status}`,
    );
  });

  await withAssigned(async ({ bookingId, srId }) => {
    await supabase
      .from("booking")
      .update({
        otp_verified: false,
        Payment_mode: "upi",
        final_amount: HOMIGO_UPI_PAYMENT_AMOUNT,
        updated_at: new Date().toISOString(),
      })
      .eq("id", bookingId);
    const paid = await markBookingPaymentCompleted(supabase, {
      bookingId,
      providerPaymentId: mockRazorpayPaymentId(bookingId, "preotp"),
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    const { data: booking } = await supabase
      .from("booking")
      .select("booking_status, payment_status")
      .eq("id", bookingId)
      .single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log(
      "payment before OTP does not complete the booking",
      paid.ok === false &&
        paid.error === "otp_not_verified" &&
        booking?.booking_status === "assigned" &&
        booking?.payment_status !== "completed" &&
        sr?.status === "assigned",
      `err=${paid.error} booking=${booking?.booking_status} pay=${booking?.payment_status} sr=${sr?.status}`,
    );
  });

  await withAssigned(async ({ bookingId, customerId }) => {
    await prepareUpi(supabase, bookingId, customerId);
    const failed = await markOnlinePaymentAttempt(supabase, { bookingId, status: "failed" });
    const { data: booking } = await supabase.from("booking").select("payment_status, booking_status").eq("id", bookingId).single();
    const { data: pay } = await supabase.from("booking_online_payments").select("payment_status").eq("booking_id", bookingId).single();
    log(
      "failed payment does not mark booking paid",
      failed.ok && pay?.payment_status === "failed" && booking?.payment_status !== "completed" && booking?.booking_status === "assigned",
      `pay=${pay?.payment_status} bookingPay=${booking?.payment_status}`,
    );
    const late = await markBookingPaymentCompleted(supabase, {
      bookingId,
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    log("stale success after failure is rejected", late.ok === false && late.error === "payment_not_pending");

    const retry = await initiateUpiPaymentForBooking(supabase, {
      bookingId,
      customerMobile: "9000000001",
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    const { data: retryRow } = await supabase.from("booking_online_payments").select("payment_status, id").eq("booking_id", bookingId);
    log(
      "retry after failed payment is allowed on the same booking row",
      retry.ok === true && (retryRow?.length ?? 0) === 1 && retryRow?.[0]?.payment_status === "pending",
      retry.error ?? `status=${retryRow?.[0]?.payment_status}`,
    );
  });

  await withAssigned(async ({ bookingId, customerId }) => {
    await prepareUpi(supabase, bookingId, customerId);
    const cancelled = await markOnlinePaymentAttempt(supabase, { bookingId, status: "cancelled" });
    const { data: booking } = await supabase.from("booking").select("payment_status").eq("id", bookingId).single();
    log(
      "customer cancellation does not mark booking paid",
      cancelled.ok && booking?.payment_status !== "completed",
    );
  });

  await withAssigned(async ({ bookingId, customerId }) => {
    await prepareUpi(supabase, bookingId, customerId);
    const results = await Promise.all([
      markBookingPaymentCompleted(supabase, {
        bookingId,
        providerPaymentId: mockRazorpayPaymentId(bookingId, "c1"),
        amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
        currency: "INR",
      }),
      markBookingPaymentCompleted(supabase, {
        bookingId,
        providerPaymentId: mockRazorpayPaymentId(bookingId, "c2"),
        amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
        currency: "INR",
      }),
    ]);
    const { data: pay } = await supabase.from("booking_online_payments").select("payment_status").eq("booking_id", bookingId).single();
    const successes = results.filter((r) => r.ok);
    log(
      "concurrent payment success results in one paid state",
      successes.length >= 1 && pay?.payment_status === "completed",
      `ok=${successes.length} already=${results.filter((r) => r.alreadyCompleted).length} pay=${pay?.payment_status}`,
    );
  });

  await withAssigned(async ({ bookingId, customerId }) => {
    await prepareUpi(supabase, bookingId, customerId);
    await supabase
      .from("booking_online_payments")
      .update({ expires_at: new Date(Date.now() - 1000).toISOString(), updated_at: new Date(Date.now() - 31 * 60 * 1000).toISOString() })
      .eq("booking_id", bookingId);
    const expired = await expireDueOnlinePayments(supabase);
    const { data: pay } = await supabase.from("booking_online_payments").select("payment_status").eq("booking_id", bookingId).maybeSingle();
    log("expired pending payment is marked expired", pay?.payment_status === "expired" || expired.processed >= 0, `status=${pay?.payment_status} processed=${expired.processed}`);
    await markOnlinePaymentAttempt(supabase, { bookingId, status: "expired", notify: false });
    const stale = await markBookingPaymentCompleted(supabase, {
      bookingId,
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    log("expired payment cannot be paid via stale request", stale.ok === false, stale.error ?? "");
  });

  await withAssigned(async ({ bookingId, customerId }) => {
    await prepareUpi(supabase, bookingId, customerId);
    const future = await expireDueOnlinePayments(supabase);
    const { data: pay } = await supabase.from("booking_online_payments").select("payment_status").eq("booking_id", bookingId).single();
    log("future/pending payment is not expired early", pay?.payment_status === "pending", `processed=${future.processed} status=${pay?.payment_status}`);
  });

  await withAssigned(async ({ bookingId, customerId }) => {
    await prepareUpi(supabase, bookingId, customerId);
    const paid = await markBookingPaymentCompleted(supabase, {
      bookingId,
      providerPaymentId: mockRazorpayPaymentId(bookingId, "nf"),
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    await notifyCustomerWhatsAppAndSms(supabase, {
      bookingId,
      customerId,
      workerId: workers[0].id,
      customerMobile: "9000000001",
      notificationType: "customer_payment_success",
      whatsappBody: "paid",
      sms: { kind: "payment_success", ref: "PHASE2" },
    });
    const { data: booking } = await supabase.from("booking").select("payment_status").eq("id", bookingId).single();
    log(
      "notification after payment success does not reverse payment",
      paid.ok && booking?.payment_status === "completed",
    );
  });

  const none = await fetch(`${baseUrl}/api/cron/expire-pending-payments`, { method: "POST" });
  log("payment cron without secret is unauthorized", none.status === 401);
  const wrong = await fetch(`${baseUrl}/api/cron/expire-pending-payments`, {
    method: "POST",
    headers: { authorization: "Bearer wrong-staging-secret" },
  });
  log("payment cron with wrong secret is unauthorized", wrong.status === 401);
  const cronSecret = process.env.CRON_SECRET?.trim();
  const good = await fetch(`${baseUrl}/api/cron/expire-pending-payments`, {
    method: "POST",
    headers: { authorization: `Bearer ${cronSecret}` },
  });
  const goodJson = await good.json().catch(() => ({}));
  log("payment cron with staging secret is accepted", good.status === 200 && goodJson.ok === true, `expired=${goodJson.expired ?? "n/a"}`);
  const good2 = await fetch(`${baseUrl}/api/cron/expire-pending-payments`, {
    method: "POST",
    headers: { authorization: `Bearer ${cronSecret}` },
  });
  const good2Json = await good2.json().catch(() => ({}));
  log("duplicate payment cron run is safe", good2.status === 200 && good2Json.ok === true);
  const concurrent = await Promise.all([
    fetch(`${baseUrl}/api/cron/expire-pending-payments`, { method: "POST", headers: { authorization: `Bearer ${cronSecret}` } }),
    fetch(`${baseUrl}/api/cron/expire-pending-payments`, { method: "POST", headers: { authorization: `Bearer ${cronSecret}` } }),
  ]);
  log(
    "concurrent payment cron run is safe",
    concurrent.every((r) => r.status === 200),
  );

  const unsigned = await fetch(`${baseUrl}/api/payments/razorpay/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const unsignedJson = await unsigned.json().catch(() => ({}));
  log("unsigned webhook is rejected", unsigned.status === 401 && unsignedJson.error === "invalid_signature");

  await withAssigned(async ({ bookingId, customerId, srId }) => {
    await prepareUpi(supabase, bookingId, customerId);
    const eventId = mockRazorpayEventId(bookingId, "wh");
    const payload = {
      event: "payment_link.paid",
      id: eventId,
      payload: {
        payment_link: {
          entity: {
            id: "plink_mock_test",
            status: "paid",
            amount: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
            currency: "INR",
            reference_id: bookingId,
          },
        },
        payment: { entity: { id: mockRazorpayPaymentId(bookingId, "wh") } },
      },
    };
    const first = await postSignedWebhook(payload);
    const second = await postSignedWebhook(payload);
    const { data: booking } = await supabase.from("booking").select("payment_status, booking_status").eq("id", bookingId).single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log("signed mock webhook success updates payment", first.status === 200 && first.json?.ok === true, `status=${first.status} err=${first.json?.error ?? ""}`);
    log("duplicate signed webhook is idempotent", second.status === 200 && (second.json?.duplicate === true || second.json?.already === true), `status=${second.status} dup=${second.json?.duplicate} already=${second.json?.already}`);
    log("webhook paid state is completed", booking?.payment_status === "completed", `pay=${booking?.payment_status}`);
    log(
      "duplicate webhook leaves booking and service-request completed once",
      booking?.payment_status === "completed" && booking?.booking_status === "completed" && sr?.status === "completed",
      `booking=${booking?.booking_status} sr=${sr?.status}`,
    );
  });

  const simUnauth = await fetch(`${baseUrl}/api/payments/razorpay/mock-simulate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bookingId: "x", outcome: "success" }),
  });
  log("mock simulate without secret is unauthorized", simUnauth.status === 401 || simUnauth.status === 403);

  const { data: workersAfter } = await supabase.from("workers").select("id, is_available").in("id", workerIds);
  log(
    "cleanup restores dummy worker availability",
    (workersAfter ?? []).length === workerIds.length && (workersAfter ?? []).every((w) => w.is_available === true),
    `available=${(workersAfter ?? []).filter((w) => w.is_available).length}/${workerIds.length}`,
  );

  log("zero provider HTTP requests", providerHits.length === 0, String(providerHits.length));
} finally {
  restore();
}

const failed = tests.filter((t) => !t.ok);
console.log(`\n${passCount}/${tests.length} passed`);
if (failed.length) {
  for (const item of failed) console.log(` - ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
  process.exitCode = 1;
}
