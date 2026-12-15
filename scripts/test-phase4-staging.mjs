/**
 * Phase 4 — booking flow, matching recovery, admin ops, Palghar PIN, webhook reclaim.
 * Staging/dummy only. Exact-ID cleanup. Fetch-guards provider HTTP.
 *
 * Usage: npm run test:phase4:staging
 */
import { randomBytes } from "node:crypto";
import { executeAdminOpsAction } from "../src/lib/admin/ops-recovery.ts";
import { markBookingPaymentCompleted } from "../src/lib/payments/upi-payment.ts";
import { getServiceRequestMatchingSummary } from "../src/lib/service-requests/matching-summary.ts";
import { HOMIGO_UPI_PAYMENT_AMOUNT } from "../src/lib/whatsapp/homigo-services.ts";
import { validateBookingLocation } from "../src/lib/whatsapp/address-validate.ts";
import { shouldStartCleanBookingFromGreeting } from "../src/lib/whatsapp/booking-intent.ts";
import { SERVICE_AREA_UNAVAILABLE } from "../src/lib/whatsapp/booking-messages.ts";
import { markWebhookEventFailed, tryClaimWebhookEvent } from "../src/lib/whatsapp/conversation.ts";
import { isHomigoServiceAreaPincode } from "../src/lib/whatsapp/pincode-validate.ts";
import { createWorkerOffersForBatch, startWorkerMatchingBatch1 } from "../src/lib/workers/offers.ts";
import {
  cleanupExactIds,
  collectFixtureIds,
  createPalgharAssignedBooking,
  emptyFixtureIds,
  installProviderFetchGuard,
  loadStagingEnv,
  palgharDummyWorkers,
  stagingSupabase,
} from "./lib/staging-offer-fixtures.mjs";

loadStagingEnv();

const baseUrl = process.argv[2] ?? "http://localhost:3000";
const tests = [];
let passCount = 0;
const providerHits = [];
const fixtureIds = [];

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function dummyMobile() {
  const ten = String(parseInt(randomBytes(4).toString("hex"), 16) % 10_000_000_000).padStart(10, "0");
  return `91${ten}`;
}

async function run() {
  const restore = installProviderFetchGuard(providerHits);
  const supabase = stagingSupabase();
  if (!supabase) {
    console.error("Supabase not configured");
    process.exit(1);
  }

  console.log("Phase 4 staging tests\n");

  try {
    log(
      "Palghar city whitelist accepts 401404 only (not 401xxx)",
      isHomigoServiceAreaPincode("401404") &&
        !isHomigoServiceAreaPincode("401201") &&
        !isHomigoServiceAreaPincode("401303") &&
        !isHomigoServiceAreaPincode("400001"),
    );

    const missingPin = validateBookingLocation({
      area: "Palghar",
      pincode: null,
      addressLine: "Flat 3, Dummy Lane, Palghar",
    });
    log(
      "missing Palghar PIN is incomplete, not out-of-service",
      missingPin.gaps.includes("missing_pincode") && !missingPin.gaps.includes("outside_service_area"),
      `gaps=${missingPin.gaps.join(",")}`,
    );

    const vasai = validateBookingLocation({
      area: "Vasai",
      pincode: "401201",
      addressLine: "Flat 1, Vasai",
    });
    log(
      "Vasai 401201 is outside Palghar city service area",
      vasai.gaps.includes("outside_service_area"),
      `gaps=${vasai.gaps.join(",")}`,
    );

    log(
      "approved OOS wording is short and unchanged",
      SERVICE_AREA_UNAVAILABLE.en ===
        "Sorry, we have not started our services in your area yet. We will be available soon. Thank you.",
    );

    log(
      "standalone hi/new booking clears stale service without extracted fields",
      shouldStartCleanBookingFromGreeting("service_selection", "hi", {}) &&
        shouldStartCleanBookingFromGreeting("date_selection", "new booking", {}) &&
        !shouldStartCleanBookingFromGreeting("worker_assignment", "hi", {}),
    );

    log(
      "greeting with extracted service does not wipe the in-progress booking",
      !shouldStartCleanBookingFromGreeting("date_selection", "hi plumber", {
        serviceName: "Plumber",
      }),
    );

    const workers = await palgharDummyWorkers(supabase, 2);
    log("Palghar dummy workers available", workers.length >= 1, `count=${workers.length}`);

    const eventId = `wamid.p4.${Date.now()}.${randomBytes(3).toString("hex")}`;
    const firstClaim = await tryClaimWebhookEvent(supabase, {
      messageId: eventId,
      eventType: "text",
      whatsappMobile: dummyMobile(),
    });
    log("webhook first claim succeeds", firstClaim.claimed === true && firstClaim.duplicate === false);
    const dupClaim = await tryClaimWebhookEvent(supabase, { messageId: eventId, eventType: "text" });
    log("processed webhook retry is skipped", dupClaim.claimed === false && dupClaim.duplicate === true);
    await markWebhookEventFailed(supabase, eventId, "forced_fail");
    const reclaim = await tryClaimWebhookEvent(supabase, { messageId: eventId, eventType: "text" });
    log("failed webhook can be reclaimed", reclaim.claimed === true && reclaim.duplicate === false);
    const reclaimDup = await tryClaimWebhookEvent(supabase, { messageId: eventId, eventType: "text" });
    log(
      "successful reclaim is not processed twice",
      reclaimDup.claimed === false && reclaimDup.duplicate === true,
    );
    await supabase.from("whatsapp_processed_events").delete().eq("message_id", eventId);

    const unauth = await fetch(`${baseUrl}/api/admin/ops/recover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "retry_matching", service_request_id: "00000000-0000-0000-0000-000000000001" }),
    });
    log("admin recovery without auth is 401", unauth.status === 401, `status=${unauth.status}`);

    const assigned = await createPalgharAssignedBooking(supabase, { customerName: "Phase4 Dummy" });
    fixtureIds.push(assigned.ids);

    const beforeOtp = await markBookingPaymentCompleted(supabase, {
      bookingId: assigned.bookingId,
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
      customerId: assigned.customer.id,
    });
    log(
      "online payment before OTP is still rejected",
      beforeOtp.ok === false && beforeOtp.error === "otp_not_verified",
      beforeOtp.error ?? "",
    );

    const confirmAgain = await executeAdminOpsAction(supabase, {
      action: "resend_booking_confirmation",
      serviceRequestId: assigned.sr.id,
    });
    log(
      "resend booking confirmation is idempotent",
      confirmAgain.ok === true && confirmAgain.alreadyDone === true,
      `already=${confirmAgain.alreadyDone} err=${confirmAgain.error ?? ""}`,
    );

    const retryAssigned = await executeAdminOpsAction(supabase, {
      action: "retry_matching",
      serviceRequestId: assigned.sr.id,
    });
    log(
      "retry matching after assignment is rejected",
      retryAssigned.ok === false && retryAssigned.error === "already_assigned",
      retryAssigned.error ?? "",
    );

    const { count: bookingCount } = await supabase
      .from("booking")
      .select("id", { count: "exact", head: true })
      .eq("sevice_request_id", assigned.sr.id);
    log("assignment recovery does not add a booking", bookingCount === 1, `count=${bookingCount}`);

    const noWorkerIds = emptyFixtureIds();
    noWorkerIds.workerIds = workers.map((w) => w.id);
    const mobile = dummyMobile();
    const { data: customer, error: cErr } = await supabase
      .from("customers")
      .insert({
        name: "Phase4 NoWorker Dummy",
        mobile,
        area: "Palghar",
        pincode: "401404",
        address_line: "Flat 9, Dummy Lane, Palghar, 401404",
        preferred_language: "en",
        source: "whatsapp",
        status: "active",
        subscription_status: "free",
        is_whatsapp_verified: true,
      })
      .select("*")
      .single();
    if (cErr || !customer) throw new Error(cErr?.message ?? "customer insert failed");
    noWorkerIds.customerId = customer.id;
    noWorkerIds.mobile = mobile;
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const { data: sr, error: sErr } = await supabase
      .from("service-request")
      .insert({
        original_message: "phase4 no worker",
        service_type: "Carpenter",
        preferred_time_slot: "10:00-12:00",
        area: "Palghar",
        pincode: "401404",
        address: "Flat 9, Dummy Lane, Palghar, 401404",
        service_date: tomorrow,
        customer_id: customer.id,
        customer_mobile: mobile,
        status: "new",
        rate_card_sent: true,
        rate_card_accepted: true,
      })
      .select("*")
      .single();
    if (sErr || !sr) throw new Error(sErr?.message ?? "sr insert failed");
    noWorkerIds.srId = sr.id;
    fixtureIds.push(noWorkerIds);
    const { data: conv } = await supabase
      .from("whatsapp_conversations")
      .insert({
        whatsapp_mobile: mobile,
        customer_id: customer.id,
        preferred_language: "en",
        state: "worker_assignment",
        service_request_id: sr.id,
        context: { phase: "worker_matching_pending", service_request_id: sr.id },
      })
      .select("id")
      .single();
    if (conv?.id) noWorkerIds.conversationIds.push(conv.id);

    const matched = await startWorkerMatchingBatch1(supabase, {
      serviceRequestId: sr.id,
      serviceType: "Carpenter",
      area: "Palghar",
      pincode: "401404",
      addressLine: "Flat 9, Dummy Lane, Palghar, 401404",
    });
    const { data: srAfterMatch } = await supabase
      .from("service-request")
      .select("status")
      .eq("id", sr.id)
      .maybeSingle();
    const { count: noWorkerBookings } = await supabase
      .from("booking")
      .select("id", { count: "exact", head: true })
      .eq("sevice_request_id", sr.id);
    log(
      "matching retains the service-request with no booking until a worker accepts",
      Boolean(srAfterMatch) && (noWorkerBookings ?? 0) === 0,
      `sr=${srAfterMatch?.status} offers=${matched.offers.length} batch=${matched.batch.status} bookings=${noWorkerBookings}`,
    );

    if (srAfterMatch?.status !== "worker_not_found") {
      await supabase.from("service-request").update({ status: "worker_not_found" }).eq("id", sr.id);
    }

    const notify1 = await executeAdminOpsAction(supabase, {
      action: "notify_worker_not_found",
      serviceRequestId: sr.id,
    });
    const notify2 = await executeAdminOpsAction(supabase, {
      action: "notify_worker_not_found",
      serviceRequestId: sr.id,
    });
    log("no-worker customer notify succeeds", notify1.ok === true, notify1.error ?? "");
    log(
      "no-worker notify is idempotent",
      notify2.ok === true && notify2.alreadyDone === true,
      `already=${notify2.alreadyDone}`,
    );

    const retry = await executeAdminOpsAction(supabase, {
      action: "retry_matching",
      serviceRequestId: sr.id,
    });
    log(
      "retry matching from worker_not_found is safe",
      retry.ok === true,
      `ok=${retry.ok} err=${retry.error ?? ""} offers=${retry.details?.offerCount ?? ""} noMore=${retry.details?.noMoreWorkers ?? ""}`,
    );

    const expire = await executeAdminOpsAction(supabase, { action: "process_expired_offers" });
    log("process expired offers is idempotent", expire.ok === true, JSON.stringify(expire.details ?? {}));

    const unscopedExpire = await executeAdminOpsAction(supabase, { action: "expire_pending_payments" });
    log(
      "expire pending payments without booking scope is rejected",
      unscopedExpire.ok === false && unscopedExpire.error === "booking_or_service_request_required",
      unscopedExpire.error ?? "",
    );

    const duePay = await createPalgharAssignedBooking(supabase, { customerName: "Phase41 Expire Due" });
    fixtureIds.push(duePay.ids);
    const livePay = await createPalgharAssignedBooking(supabase, { customerName: "Phase41 Expire Live" });
    fixtureIds.push(livePay.ids);
    const donePay = await createPalgharAssignedBooking(supabase, { customerName: "Phase41 Expire Done" });
    fixtureIds.push(donePay.ids);

    const { data: dueRow, error: dueErr } = await supabase
      .from("booking_online_payments")
      .insert({
        booking_id: duePay.bookingId,
        payment_mode: "upi",
        payment_status: "pending",
        amount: HOMIGO_UPI_PAYMENT_AMOUNT,
        currency: "INR",
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      })
      .select("id")
      .single();
    if (dueErr || !dueRow) throw new Error(dueErr?.message ?? "due payment insert failed");
    duePay.ids.paymentIds.push(dueRow.id);

    const { data: liveRow, error: liveErr } = await supabase
      .from("booking_online_payments")
      .insert({
        booking_id: livePay.bookingId,
        payment_mode: "upi",
        payment_status: "pending",
        amount: HOMIGO_UPI_PAYMENT_AMOUNT,
        currency: "INR",
        expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
      })
      .select("id")
      .single();
    if (liveErr || !liveRow) throw new Error(liveErr?.message ?? "live payment insert failed");
    livePay.ids.paymentIds.push(liveRow.id);

    const { data: doneRow, error: doneErr } = await supabase
      .from("booking_online_payments")
      .insert({
        booking_id: donePay.bookingId,
        payment_mode: "upi",
        payment_status: "completed",
        amount: HOMIGO_UPI_PAYMENT_AMOUNT,
        currency: "INR",
        paid_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    if (doneErr || !doneRow) throw new Error(doneErr?.message ?? "completed payment insert failed");
    donePay.ids.paymentIds.push(doneRow.id);

    const expireDue = await executeAdminOpsAction(supabase, {
      action: "expire_pending_payments",
      bookingId: duePay.bookingId,
      serviceRequestId: duePay.sr.id,
    });
    const { data: dueAfter } = await supabase
      .from("booking_online_payments")
      .select("payment_status")
      .eq("id", dueRow.id)
      .maybeSingle();
    const { data: liveAfterDue } = await supabase
      .from("booking_online_payments")
      .select("payment_status")
      .eq("id", liveRow.id)
      .maybeSingle();
    log(
      "booking-scoped expire only processes the due payment",
      expireDue.ok === true &&
        expireDue.details?.processed === 1 &&
        dueAfter?.payment_status === "expired" &&
        liveAfterDue?.payment_status === "pending",
      `processed=${expireDue.details?.processed} due=${dueAfter?.payment_status} live=${liveAfterDue?.payment_status}`,
    );

    const expireDueAgain = await executeAdminOpsAction(supabase, {
      action: "expire_pending_payments",
      bookingId: duePay.bookingId,
    });
    log(
      "booking-scoped expire is idempotent",
      expireDueAgain.ok === true && expireDueAgain.alreadyDone === true && expireDueAgain.details?.processed === 0,
      `already=${expireDueAgain.alreadyDone} processed=${expireDueAgain.details?.processed}`,
    );

    const expireLive = await executeAdminOpsAction(supabase, {
      action: "expire_pending_payments",
      bookingId: livePay.bookingId,
    });
    const { data: liveAfter } = await supabase
      .from("booking_online_payments")
      .select("payment_status")
      .eq("id", liveRow.id)
      .maybeSingle();
    log(
      "not-due pending payment is not expired",
      expireLive.ok === true && expireLive.details?.processed === 0 && liveAfter?.payment_status === "pending",
      `processed=${expireLive.details?.processed} status=${liveAfter?.payment_status}`,
    );

    const expireCompleted = await executeAdminOpsAction(supabase, {
      action: "expire_pending_payments",
      bookingId: donePay.bookingId,
    });
    const { data: doneAfter } = await supabase
      .from("booking_online_payments")
      .select("payment_status")
      .eq("id", doneRow.id)
      .maybeSingle();
    log(
      "completed payment is not altered by expiry",
      expireCompleted.ok === true &&
        expireCompleted.details?.processed === 0 &&
        doneAfter?.payment_status === "completed",
      `processed=${expireCompleted.details?.processed} status=${doneAfter?.payment_status}`,
    );

    const otherWorker = assigned.otherWorker;
    if (otherWorker?.id) {
      const batch2 = await createWorkerOffersForBatch(supabase, {
        serviceRequestId: assigned.sr.id,
        workerIds: [otherWorker.id],
        batchNumber: 2,
      });
      const batch2Offer = batch2.offers[0];
      if (batch2Offer) {
        assigned.ids.offerIds.push(batch2Offer.id);
        const histKey = `p41.hist.${assigned.offer.id}.${Date.now()}`;
        const latestKey = `p41.latest.${batch2Offer.id}.${Date.now()}`;
        const { data: histNotif } = await supabase
          .from("notification_records")
          .insert({
            offer_id: assigned.offer.id,
            worker_id: assigned.workerId,
            channel: "whatsapp",
            notification_type: "worker_offer",
            status: "failed",
            error_message: "p41 historical dummy",
            idempotency_key: histKey,
            failed_at: new Date().toISOString(),
          })
          .select("id")
          .single();
        const { data: latestNotif } = await supabase
          .from("notification_records")
          .insert({
            offer_id: batch2Offer.id,
            worker_id: batch2Offer.worker_id,
            channel: "whatsapp",
            notification_type: "worker_offer",
            status: "failed",
            error_message: "p41 latest dummy",
            idempotency_key: latestKey,
            failed_at: new Date().toISOString(),
          })
          .select("id")
          .single();
        if (histNotif?.id) assigned.ids.notificationIds.push(histNotif.id);
        if (latestNotif?.id) assigned.ids.notificationIds.push(latestNotif.id);
        const summary = await getServiceRequestMatchingSummary(supabase, assigned.sr.id);
        log(
          "matching summary failed notifications are latest-batch scoped",
          summary.error === null &&
            summary.data.latest_batch_number === 2 &&
            summary.data.failed_notifications === 1 &&
            summary.data.failed_notifications_historical === 1,
          `err=${summary.error ?? ""} latest=${summary.data.latest_batch_number} failed=${summary.data.failed_notifications} hist=${summary.data.failed_notifications_historical}`,
        );
      } else {
        log(
          "matching summary failed notifications are latest-batch scoped",
          false,
          batch2.error ?? "no batch-2 offer",
        );
      }
    } else {
      log(
        "matching summary failed notifications are latest-batch scoped",
        false,
        "no second Palghar dummy worker",
      );
    }

    const resendOffers = await executeAdminOpsAction(supabase, {
      action: "resend_worker_offer_notifications",
      serviceRequestId: sr.id,
    });
    log(
      "resend worker offer notifications is safe",
      resendOffers.ok === true,
      `offers=${resendOffers.details?.offerCount ?? resendOffers.error ?? ""}`,
    );

    log("zero Meta/Twilio/MSG91/Razorpay HTTP calls", providerHits.length === 0, String(providerHits.length));
  } finally {
    for (const ids of fixtureIds) {
      await collectFixtureIds(supabase, ids).catch(() => {});
      await cleanupExactIds(supabase, ids).catch(() => {});
    }
    restore();
  }

  console.log(`\n${passCount}/${tests.length} passed`);
  if (passCount !== tests.length) {
    for (const item of tests.filter((t) => !t.ok)) {
      console.log(` - ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
    }
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
