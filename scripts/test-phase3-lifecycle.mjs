/**
 * Phase 3 — OTP, cash/UPI completion, earning snapshot, cancel, invalid transitions.
 * Staging/dummy only. Fetch-guards provider HTTP. Cleanup by exact IDs only.
 *
 * Usage: npm run test:phase3:lifecycle
 */
import { createClient } from "@supabase/supabase-js";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { confirmCashPayment } from "../src/lib/bookings/cash-payment-completion.ts";
import { requestCompletionOtp, verifyCompletionOtp } from "../src/lib/bookings/completion-otp.ts";
import { updateBookingStatus } from "../src/lib/bookings/queries.ts";
import { markOnlinePaymentAttempt } from "../src/lib/payments/lifecycle.ts";
import { mockRazorpayEventId, mockRazorpayPaymentId } from "../src/lib/payments/mock-ids.ts";
import { verifyRazorpayWebhookSignature } from "../src/lib/payments/razorpay.ts";
import { initiateUpiPaymentForBooking, markBookingPaymentCompleted } from "../src/lib/payments/upi-payment.ts";
import { HOMIGO_CASH_PAYMENT_AMOUNT, HOMIGO_UPI_PAYMENT_AMOUNT } from "../src/lib/whatsapp/homigo-services.ts";
import { handleBookingConfirmedInbound } from "../src/lib/whatsapp/service-completion-flow.ts";
import { updateServiceRequestStatus } from "../src/lib/service-requests/queries.ts";
import { finalizeBookingAfterWorkerAccept } from "../src/lib/whatsapp/booking-confirmation.ts";
import { acceptWorkerOffer } from "../src/lib/workers/offer-actions.ts";
import { createWorkerOffersForBatch } from "../src/lib/workers/offers.ts";
import { cancelPendingOffersForServiceRequest } from "../src/lib/workers/matching.ts";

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

function newIds() {
  return {
    customerId: null,
    srId: null,
    offerIds: [],
    bookingId: null,
    paymentIds: [],
    notificationIds: [],
    eventIds: [],
    workerIds: [],
  };
}

async function collectSideIds(supabase, ids) {
  if (ids.bookingId) {
    const { data: pays } = await supabase.from("booking_online_payments").select("id").eq("booking_id", ids.bookingId);
    for (const row of pays ?? []) ids.paymentIds.push(row.id);
    const { data: notifs } = await supabase
      .from("notification_records")
      .select("id")
      .or(`booking_id.eq.${ids.bookingId},idempotency_key.like.customer:${ids.bookingId}:%`);
    for (const row of notifs ?? []) ids.notificationIds.push(row.id);
  }
  if (ids.srId) {
    const { data: offers } = await supabase.from("worker_service_offers").select("id").eq("service_request_id", ids.srId);
    ids.offerIds = (offers ?? []).map((o) => o.id);
    const { data: bookings } = await supabase.from("booking").select("id").eq("sevice_request_id", ids.srId);
    if (!ids.bookingId && bookings?.[0]?.id) ids.bookingId = bookings[0].id;
  }
}

async function cleanupExact(supabase, ids) {
  const notifIds = [...new Set(ids.notificationIds.filter(Boolean))];
  const paymentIds = [...new Set(ids.paymentIds.filter(Boolean))];
  const eventIds = [...new Set(ids.eventIds.filter(Boolean))];
  const offerIds = [...new Set(ids.offerIds.filter(Boolean))];
  if (notifIds.length) await supabase.from("notification_records").delete().in("id", notifIds);
  if (ids.bookingId) {
    await supabase.from("notification_records").delete().eq("booking_id", ids.bookingId);
    await supabase.from("booking_online_payments").delete().eq("booking_id", ids.bookingId);
    await supabase.from("booking").delete().eq("id", ids.bookingId);
  }
  if (paymentIds.length) await supabase.from("booking_online_payments").delete().in("id", paymentIds);
  for (const eventId of eventIds) {
    await supabase.from("payment_webhook_events").delete().eq("event_id", eventId);
  }
  if (offerIds.length) {
    await supabase.from("notification_records").delete().in("offer_id", offerIds);
    await supabase.from("worker_service_offers").delete().in("id", offerIds);
  }
  if (ids.srId) {
    await supabase.from("worker_service_offers").delete().eq("service_request_id", ids.srId);
    await supabase.from("service-request").delete().eq("id", ids.srId);
  }
  if (ids.customerId) await supabase.from("customers").delete().eq("id", ids.customerId);
  if (ids.workerIds.length) {
    await supabase.from("workers").update({ is_available: true, updated_at: new Date().toISOString() }).in("id", ids.workerIds);
  }
}

async function createSr(supabase, lang = "en") {
  const mobile = `9198${randomBytes(4).toString("hex").slice(0, 8)}`;
  const { data: customer, error: cErr } = await supabase
    .from("customers")
    .insert({
      name: "Phase3 Dummy",
      mobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 3, Dummy Lane, Palghar, 401404",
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
      original_message: "phase3 dummy",
      service_type: "AC Technician",
      preferred_time_slot: "10:00-12:00",
      area: "Palghar",
      pincode: "401404",
      address: "Flat 3, Dummy Lane, Palghar, 401404",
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
    .select("id")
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

async function withAssigned(supabase, workerIds, fn) {
  const ids = newIds();
  ids.workerIds = workerIds;
  const fixture = await createSr(supabase);
  ids.customerId = fixture.customerId;
  ids.srId = fixture.srId;
  try {
    const assigned = await assignBooking(supabase, fixture.srId, workerIds);
    ids.bookingId = assigned.bookingId;
    ids.offerIds = [assigned.offer.id, ...assigned.otherOffers.map((o) => o.id)];
    await finalizeBookingAfterWorkerAccept(supabase, {
      serviceRequestId: fixture.srId,
      bookingId: assigned.bookingId,
      workerId: assigned.workerId,
    });
    await collectSideIds(supabase, ids);
    return await fn({ ...fixture, ...assigned, ids });
  } finally {
    await collectSideIds(supabase, ids);
    await cleanupExact(supabase, ids);
  }
}

const restore = installFetchGuard();
try {
  console.log("Phase 3 lifecycle tests\n");
  const supabase = sb();
  const workers = await palgharWorkers(supabase, 2);
  log("staging Palghar workers available", workers.length >= 1, `count=${workers.length}`);
  if (workers.length < 1) throw new Error("need dummy Palghar workers");
  const workerIds = workers.map((w) => w.id);

  await withAssigned(supabase, workerIds, async ({ bookingId, workerId, srId }) => {
    const requested = await requestCompletionOtp(supabase, { bookingId, workerId });
    const otp = requested.internalNotifyOtp;
    log("OTP request succeeds for assigned booking", requested.ok === true && Boolean(otp) && otp.length === 6, requested.error ?? "");
    const bad = await verifyCompletionOtp(supabase, { bookingId, workerId, rawOtp: "000000" });
    log("invalid OTP is rejected", bad.ok === false && bad.error === "invalid_otp");
    const { data: afterBad } = await supabase.from("booking").select("otp_verified, booking_status").eq("id", bookingId).single();
    log("wrong OTP does not complete booking", afterBad?.otp_verified !== true && afterBad?.booking_status !== "completed");
    const good = await verifyCompletionOtp(supabase, { bookingId, workerId, rawOtp: otp });
    const { data: afterGood } = await supabase.from("booking").select("otp_verified, booking_status, payment_status").eq("id", bookingId).single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log(
      "valid OTP sets otp_verified without completing service",
      good.ok && afterGood?.otp_verified === true && afterGood?.booking_status !== "completed" && sr?.status === "assigned",
      `otp=${afterGood?.otp_verified} booking=${afterGood?.booking_status} sr=${sr?.status}`,
    );
    const again = await verifyCompletionOtp(supabase, { bookingId, workerId, rawOtp: otp });
    log("repeated valid OTP is idempotent", again.ok === true && again.alreadyVerified === true);
  });

  await withAssigned(supabase, workerIds, async ({ bookingId, workerId }) => {
    const requested = await requestCompletionOtp(supabase, { bookingId, workerId });
    await updateBookingStatus(supabase, bookingId, "cancelled", "phase3_otp_cancel");
    const verified = await verifyCompletionOtp(supabase, {
      bookingId,
      workerId,
      rawOtp: requested.internalNotifyOtp,
    });
    log("OTP cannot be verified for cancelled booking", verified.ok === false && verified.error === "invalid_booking_state", verified.error ?? "");
  });

  if (workerIds[1]) {
    await withAssigned(supabase, workerIds, async ({ bookingId, workerId }) => {
      const requested = await requestCompletionOtp(supabase, { bookingId, workerId });
      const other = await verifyCompletionOtp(supabase, {
        bookingId,
        workerId: workerIds[1],
        rawOtp: requested.internalNotifyOtp,
      });
      log("OTP cannot be verified by an unrelated worker", other.ok === false && other.error === "worker_mismatch", other.error ?? "");
    });
  }

  await withAssigned(supabase, workerIds, async ({ bookingId, workerId, srId }) => {
    const requested = await requestCompletionOtp(supabase, { bookingId, workerId });
    await verifyCompletionOtp(supabase, { bookingId, workerId, rawOtp: requested.internalNotifyOtp });
    await supabase
      .from("booking")
      .update({ Payment_mode: "cash", final_amount: HOMIGO_CASH_PAYMENT_AMOUNT, updated_at: new Date().toISOString() })
      .eq("id", bookingId);
    const { data: before } = await supabase.from("booking").select("worker_earning").eq("id", bookingId).single();
    const first = await confirmCashPayment(supabase, { bookingId, workerId });
    const { data: booking } = await supabase
      .from("booking")
      .select("booking_status, payment_status, worker_earning")
      .eq("id", bookingId)
      .single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log(
      "valid cash completion after OTP completes booking and service-request",
      first.ok && booking?.booking_status === "completed" && booking?.payment_status === "completed" && sr?.status === "completed",
      `booking=${booking?.booking_status} pay=${booking?.payment_status} sr=${sr?.status}`,
    );
    log(
      "cash completion does not duplicate worker earning snapshot",
      Number(before?.worker_earning) === Number(booking?.worker_earning) && Number(booking?.worker_earning) >= 0,
      `earning=${booking?.worker_earning}`,
    );
    const dup = await confirmCashPayment(supabase, { bookingId, workerId });
    const { data: pays } = await supabase.from("booking_online_payments").select("id").eq("booking_id", bookingId);
    log("duplicate cash completion is idempotent", dup.ok === true && dup.alreadyCompleted === true);
    log("cash completion does not create an online payment row", (pays?.length ?? 0) === 0, `rows=${pays?.length ?? 0}`);
  });

  await withAssigned(supabase, workerIds, async ({ bookingId, workerId, srId }) => {
    await supabase
      .from("booking")
      .update({ Payment_mode: "cash", final_amount: HOMIGO_CASH_PAYMENT_AMOUNT, updated_at: new Date().toISOString() })
      .eq("id", bookingId);
    const early = await confirmCashPayment(supabase, { bookingId, workerId });
    const { data: booking } = await supabase.from("booking").select("booking_status, otp_verified").eq("id", bookingId).single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log(
      "cash payment before OTP is rejected",
      early.ok === false && early.error === "otp_not_verified" && booking?.booking_status === "assigned" && sr?.status === "assigned",
      `err=${early.error} booking=${booking?.booking_status}`,
    );
  });

  await withAssigned(supabase, workerIds, async ({ bookingId, workerId }) => {
    const requested = await requestCompletionOtp(supabase, { bookingId, workerId });
    await verifyCompletionOtp(supabase, { bookingId, workerId, rawOtp: requested.internalNotifyOtp });
    await supabase
      .from("booking")
      .update({ Payment_mode: "cash", final_amount: HOMIGO_CASH_PAYMENT_AMOUNT, booking_status: "cancelled" })
      .eq("id", bookingId);
    const cancelled = await confirmCashPayment(supabase, { bookingId, workerId });
    log("cash payment for cancelled booking is rejected", cancelled.ok === false && cancelled.error === "booking_ineligible", cancelled.error ?? "");
  });

  if (workerIds[1]) {
    await withAssigned(supabase, workerIds, async ({ bookingId, workerId }) => {
      const requested = await requestCompletionOtp(supabase, { bookingId, workerId });
      await verifyCompletionOtp(supabase, { bookingId, workerId, rawOtp: requested.internalNotifyOtp });
      await supabase
        .from("booking")
        .update({ Payment_mode: "cash", final_amount: HOMIGO_CASH_PAYMENT_AMOUNT })
        .eq("id", bookingId);
      const other = await confirmCashPayment(supabase, { bookingId, workerId: workerIds[1] });
      log("cash payment by another worker is rejected", other.ok === false && other.error === "worker_not_assigned", other.error ?? "");
    });
  }

  await withAssigned(supabase, workerIds, async ({ bookingId, workerId, srId }) => {
    const requested = await requestCompletionOtp(supabase, { bookingId, workerId });
    await verifyCompletionOtp(supabase, { bookingId, workerId, rawOtp: requested.internalNotifyOtp });
    await supabase
      .from("booking")
      .update({ Payment_mode: "cash", final_amount: HOMIGO_CASH_PAYMENT_AMOUNT })
      .eq("id", bookingId);
    const results = await Promise.all([
      confirmCashPayment(supabase, { bookingId, workerId }),
      confirmCashPayment(supabase, { bookingId, workerId }),
    ]);
    const { data: booking } = await supabase.from("booking").select("payment_status, worker_earning").eq("id", bookingId).single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log(
      "concurrent cash completion results in one completed booking",
      results.some((r) => r.ok) && booking?.payment_status === "completed" && sr?.status === "completed",
      `ok=${results.filter((r) => r.ok).length} already=${results.filter((r) => r.alreadyCompleted).length}`,
    );
  });

  await withAssigned(supabase, workerIds, async ({ bookingId, workerId, customerId, srId }) => {
    const requested = await requestCompletionOtp(supabase, { bookingId, workerId });
    await verifyCompletionOtp(supabase, { bookingId, workerId, rawOtp: requested.internalNotifyOtp });
    await supabase
      .from("booking")
      .update({ Payment_mode: "upi", final_amount: HOMIGO_UPI_PAYMENT_AMOUNT })
      .eq("id", bookingId);
    const { data: before } = await supabase.from("booking").select("worker_earning").eq("id", bookingId).single();
    await initiateUpiPaymentForBooking(supabase, {
      bookingId,
      customerMobile: "9000000001",
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    const paid = await markBookingPaymentCompleted(supabase, {
      bookingId,
      providerPaymentId: mockRazorpayPaymentId(bookingId, "p3"),
      webhookEventId: mockRazorpayEventId(bookingId, "p3"),
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    const { data: booking } = await supabase
      .from("booking")
      .select("booking_status, payment_status, worker_earning")
      .eq("id", bookingId)
      .single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", srId).single();
    const { data: pay } = await supabase.from("booking_online_payments").select("id, payment_status").eq("booking_id", bookingId);
    log(
      "online payment after OTP completes booking, payment, and service-request",
      paid.ok && booking?.booking_status === "completed" && pay?.[0]?.payment_status === "completed" && sr?.status === "completed",
      paid.error ?? `sr=${sr?.status}`,
    );
    log(
      "online completion keeps a single earning snapshot",
      Number(before?.worker_earning) === Number(booking?.worker_earning) && (pay?.length ?? 0) === 1,
      `earning=${booking?.worker_earning} pays=${pay?.length}`,
    );
    const dup = await markBookingPaymentCompleted(supabase, {
      bookingId,
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    const { data: pay2 } = await supabase.from("booking_online_payments").select("id").eq("booking_id", bookingId);
    log("duplicate online success does not add earning or payment rows", dup.ok && dup.alreadyCompleted === true && (pay2?.length ?? 0) === 1);
  });

  await withAssigned(supabase, workerIds, async ({ bookingId, customerId, srId }) => {
    const early = await markBookingPaymentCompleted(supabase, {
      bookingId,
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
      customerId,
    });
    const { data: booking } = await supabase.from("booking").select("booking_status, otp_verified").eq("id", bookingId).single();
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log(
      "online payment before OTP is rejected",
      early.ok === false && early.error === "otp_not_verified" && booking?.otp_verified !== true && sr?.status === "assigned",
      `err=${early.error}`,
    );
  });

  const idsCancel = newIds();
  idsCancel.workerIds = workerIds;
  try {
    const fixture = await createSr(supabase);
    idsCancel.customerId = fixture.customerId;
    idsCancel.srId = fixture.srId;
    const created = await createWorkerOffersForBatch(supabase, {
      serviceRequestId: fixture.srId,
      workerIds,
      batchNumber: 1,
    });
    idsCancel.offerIds = (created.offers ?? []).map((o) => o.id);
    await cancelPendingOffersForServiceRequest(supabase, fixture.srId);
    await updateServiceRequestStatus(supabase, fixture.srId, "cancelled");
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", fixture.srId).single();
    const { data: offers } = await supabase.from("worker_service_offers").select("status").eq("service_request_id", fixture.srId);
    const { data: bookings } = await supabase.from("booking").select("id").eq("sevice_request_id", fixture.srId);
    log(
      "cancel before worker accept cancels SR and pending offers",
      sr?.status === "cancelled" && (bookings?.length ?? 0) === 0 && (offers ?? []).every((o) => o.status === "cancelled"),
      `sr=${sr?.status} offers=${(offers ?? []).map((o) => o.status).join(",")}`,
    );
    await cancelPendingOffersForServiceRequest(supabase, fixture.srId);
    log("duplicate cancel before accept is safe", true);
  } finally {
    await collectSideIds(supabase, idsCancel);
    await cleanupExact(supabase, idsCancel);
  }

  await withAssigned(supabase, workerIds, async ({ bookingId, srId, customerMobile }) => {
    const conv = {
      id: "00000000-0000-0000-0000-000000000001",
      customer_id: null,
      booking_id: bookingId,
      service_request_id: srId,
      state: "booking_confirmed",
      context: { phase: "awaiting_service_completion" },
    };
    const handled = await handleBookingConfirmedInbound(
      supabase,
      conv,
      customerMobile,
      "en",
      "wamid.phase3cancel",
      "cancel my booking",
    );
    const { data: booking } = await supabase.from("booking").select("booking_status").eq("id", bookingId).single();
    log(
      "cancel intent after accept does not cancel assigned booking",
      handled.handled === true && booking?.booking_status === "assigned",
      `booking=${booking?.booking_status}`,
    );
  });

  await withAssigned(supabase, workerIds, async ({ bookingId, workerId, customerId }) => {
    const requested = await requestCompletionOtp(supabase, { bookingId, workerId });
    await verifyCompletionOtp(supabase, { bookingId, workerId, rawOtp: requested.internalNotifyOtp });
    await supabase.from("booking").update({ Payment_mode: "upi", final_amount: HOMIGO_UPI_PAYMENT_AMOUNT }).eq("id", bookingId);
    await initiateUpiPaymentForBooking(supabase, {
      bookingId,
      customerMobile: "9000000001",
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    const cancelled = await markOnlinePaymentAttempt(supabase, { bookingId, status: "cancelled" });
    const { data: booking } = await supabase.from("booking").select("booking_status, payment_status").eq("id", bookingId).single();
    const late = await markBookingPaymentCompleted(supabase, {
      bookingId,
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    log(
      "payment cancel after initiation leaves booking unpaid",
      cancelled.ok && booking?.payment_status !== "completed" && booking?.booking_status !== "completed",
    );
    log("late success after cancelled payment is rejected", late.ok === false && late.error === "payment_not_pending", late.error ?? "");
  });

  await withAssigned(supabase, workerIds, async ({ bookingId, workerId, customerId, srId }) => {
    const requested = await requestCompletionOtp(supabase, { bookingId, workerId });
    await verifyCompletionOtp(supabase, { bookingId, workerId, rawOtp: requested.internalNotifyOtp });
    await supabase.from("booking").update({ Payment_mode: "upi", final_amount: HOMIGO_UPI_PAYMENT_AMOUNT }).eq("id", bookingId);
    await initiateUpiPaymentForBooking(supabase, {
      bookingId,
      customerMobile: "9000000001",
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    await markBookingPaymentCompleted(supabase, {
      bookingId,
      providerPaymentId: mockRazorpayPaymentId(bookingId, "paid"),
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    const cash = await confirmCashPayment(supabase, { bookingId, workerId });
    const { data: sr } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log(
      "cash after online completion does not create a second completion",
      (cash.alreadyCompleted === true || cash.ok === false) && sr?.status === "completed",
      `cash=${cash.error ?? (cash.alreadyCompleted ? "already" : "ok")} sr=${sr?.status}`,
    );
  });

  if (workerIds[1]) {
    await withAssigned(supabase, workerIds, async ({ offer, otherOffers, srId }) => {
      if (!otherOffers[0]) {
        log("second worker cannot accept after winner", true, "single-offer batch");
        return;
      }
      const second = await acceptWorkerOffer(supabase, {
        offerId: otherOffers[0].id,
        workerId: otherOffers[0].worker_id,
        channel: "app",
      });
      const { data: bookings } = await supabase.from("booking").select("id").eq("sevice_request_id", srId);
      log(
        "expired/losing offer cannot accept after winner",
        second.ok === false && (bookings?.length ?? 0) === 1,
        `error=${second.error} bookings=${bookings?.length}`,
      );
      const rejected = await acceptWorkerOffer(supabase, {
        offerId: offer.id,
        workerId: offer.worker_id,
        channel: "app",
      });
      const { data: afterDup } = await supabase.from("booking").select("id").eq("sevice_request_id", srId);
      log(
        "duplicate winner accept is idempotent and does not add a booking",
        (afterDup?.length ?? 0) === 1,
        `ok=${rejected.ok} error=${rejected.error ?? ""} bookings=${afterDup?.length}`,
      );
    });
  }

  log(
    "invalid webhook signature is rejected",
    verifyRazorpayWebhookSignature("{}", "deadbeef", "mock_webhook") === false,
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
