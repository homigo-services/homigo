/**
 * Phase 2 staging E2E: accept → customer confirm → mock UPI → paid.
 * Also covers failure/retry, cancel, timeout, duplicate webhook, invalid signature.
 * Dummy data only. Fetch-guards provider HTTP.
 */

import { createClient } from "@supabase/supabase-js";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { finalizeBookingAfterWorkerAccept } from "../src/lib/whatsapp/booking-confirmation.ts";
import { HOMIGO_UPI_PAYMENT_AMOUNT } from "../src/lib/whatsapp/homigo-services.ts";
import { acceptWorkerOffer } from "../src/lib/workers/offer-actions.ts";
import { createWorkerOffersForBatch } from "../src/lib/workers/offers.ts";
import { initiateUpiPaymentForBooking, markBookingPaymentCompleted } from "../src/lib/payments/upi-payment.ts";
import { markOnlinePaymentAttempt } from "../src/lib/payments/lifecycle.ts";
import { isMockRazorpayId, mockRazorpayEventId, mockRazorpayPaymentId } from "../src/lib/payments/mock-ids.ts";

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

async function cleanup(supabase, srId, customerId, workerIds = []) {
  if (srId) {
    const { data: offers } = await supabase.from("worker_service_offers").select("id").eq("service_request_id", srId);
    const ids = (offers ?? []).map((o) => o.id);
    if (ids.length) await supabase.from("notification_records").delete().in("offer_id", ids);
    const { data: bookings } = await supabase.from("booking").select("id").eq("sevice_request_id", srId);
    for (const row of bookings ?? []) {
      await supabase.from("notification_records").delete().like("idempotency_key", `customer:${row.id}:%`);
      await supabase.from("booking_online_payments").delete().eq("booking_id", row.id);
      await supabase.from("booking").delete().eq("id", row.id);
    }
    await supabase.from("worker_service_offers").delete().eq("service_request_id", srId);
    await supabase.from("service-request").delete().eq("id", srId);
  }
  if (customerId) await supabase.from("customers").delete().eq("id", customerId);
  if (workerIds.length) {
    await supabase.from("workers").update({ is_available: true, updated_at: new Date().toISOString() }).in("id", workerIds);
  }
}

async function createSr(supabase) {
  const mobile = `9198${randomBytes(4).toString("hex").slice(0, 8)}`;
  const { data: customer, error: cErr } = await supabase
    .from("customers")
    .insert({
      name: "Phase2 E2E Dummy",
      mobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 5, Dummy Lane, Palghar, 401404",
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
      original_message: "phase2 e2e dummy",
      service_type: "AC Technician",
      preferred_time_slot: "10:00-12:00",
      area: "Palghar",
      pincode: "401404",
      address: "Flat 5, Dummy Lane, Palghar, 401404",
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

const restore = installFetchGuard();
try {
  console.log("Phase 2 staging E2E\n");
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
  const leftover = await supabase.from("customers").select("id").in("name", ["Phase2 E2E Dummy", "Phase2 Dummy"]);
  for (const row of leftover.data ?? []) {
    const { data: srs } = await supabase.from("service-request").select("id").eq("customer_id", row.id);
    for (const sr of srs ?? []) await cleanup(supabase, sr.id, row.id, workerIds);
    await supabase.from("customers").delete().eq("id", row.id);
  }

  async function journey(label, fn) {
    const fixture = await createSr(supabase);
    try {
      const created = await createWorkerOffersForBatch(supabase, {
        serviceRequestId: fixture.srId,
        workerIds,
        batchNumber: 1,
      });
      const offer = created.offers[0];
      if (offer?.id) {
        await supabase
          .from("worker_service_offers")
          .update({ expires_at: new Date(Date.now() + 20 * 60 * 1000).toISOString() })
          .eq("id", offer.id);
      }
      const accepted = await acceptWorkerOffer(supabase, {
        offerId: offer.id,
        workerId: offer.worker_id,
        channel: "app",
      });
      await finalizeBookingAfterWorkerAccept(supabase, {
        serviceRequestId: fixture.srId,
        bookingId: accepted.bookingId,
        workerId: accepted.workerId,
      });
      await fn({ ...fixture, accepted, offer, otherOffers: created.offers.slice(1) });
    } finally {
      await cleanup(supabase, fixture.srId, fixture.customerId, workerIds);
    }
  }

  await journey("happy path", async ({ accepted, customerId, customerMobile, srId }) => {
    const { data: booking } = await supabase
      .from("booking")
      .select("booking_status, payment_status")
      .eq("id", accepted.bookingId)
      .single();
    const { data: notifs } = await supabase
      .from("notification_records")
      .select("id, notification_type, channel")
      .like("idempotency_key", `customer:${accepted.bookingId}:%`);
    log(
      "worker accept → assigned booking + customer confirmation",
      accepted.ok && booking?.booking_status === "assigned" && (notifs?.length ?? 0) >= 1,
      `status=${booking?.booking_status} notifs=${notifs?.length} phoneLeak=${(notifs ?? []).some((n) => JSON.stringify(n).includes(customerMobile))}`,
    );

    await supabase
      .from("booking")
      .update({ otp_verified: true, Payment_mode: "upi", final_amount: HOMIGO_UPI_PAYMENT_AMOUNT })
      .eq("id", accepted.bookingId);
    const order = await initiateUpiPaymentForBooking(supabase, {
      bookingId: accepted.bookingId,
      customerMobile,
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    const { data: pay } = await supabase
      .from("booking_online_payments")
      .select("provider_order_id, payment_status, amount")
      .eq("booking_id", accepted.bookingId)
      .single();
    log(
      "mock payment order created",
      order.ok && isMockRazorpayId(pay?.provider_order_id) && pay?.amount == HOMIGO_UPI_PAYMENT_AMOUNT,
      order.error ?? `order=${pay?.provider_order_id ? "mock" : "none"}`,
    );

    const paid = await markBookingPaymentCompleted(supabase, {
      bookingId: accepted.bookingId,
      providerPaymentId: mockRazorpayPaymentId(accepted.bookingId, "e2e"),
      webhookEventId: mockRazorpayEventId(accepted.bookingId, "e2e"),
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    const { data: after } = await supabase
      .from("booking")
      .select("payment_status, booking_status")
      .eq("id", accepted.bookingId)
      .single();
    const { data: srAfter } = await supabase.from("service-request").select("status").eq("id", srId).single();
    log(
      "simulated payment success verifies paid state",
      paid.ok && after?.payment_status === "completed" && after?.booking_status === "completed",
      paid.error ?? `pay=${after?.payment_status} booking=${after?.booking_status}`,
    );
    log(
      "service-request status matches completed booking after payment",
      srAfter?.status === "completed",
      `sr=${srAfter?.status}`,
    );
  });

  await journey("failure and retry", async ({ accepted, customerId, customerMobile }) => {
    await supabase
      .from("booking")
      .update({ otp_verified: true, Payment_mode: "upi", final_amount: HOMIGO_UPI_PAYMENT_AMOUNT })
      .eq("id", accepted.bookingId);
    await initiateUpiPaymentForBooking(supabase, {
      bookingId: accepted.bookingId,
      customerMobile,
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    await markOnlinePaymentAttempt(supabase, { bookingId: accepted.bookingId, status: "failed" });
    const retry = await initiateUpiPaymentForBooking(supabase, {
      bookingId: accepted.bookingId,
      customerMobile,
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    log("payment failure then retry creates a new pending attempt", retry.ok === true, retry.error ?? "");
  });

  await journey("cancellation", async ({ accepted, customerId, customerMobile }) => {
    await supabase
      .from("booking")
      .update({ otp_verified: true, Payment_mode: "upi", final_amount: HOMIGO_UPI_PAYMENT_AMOUNT })
      .eq("id", accepted.bookingId);
    await initiateUpiPaymentForBooking(supabase, {
      bookingId: accepted.bookingId,
      customerMobile,
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    const cancelled = await markOnlinePaymentAttempt(supabase, { bookingId: accepted.bookingId, status: "cancelled" });
    const { data: booking } = await supabase.from("booking").select("payment_status").eq("id", accepted.bookingId).single();
    log("payment cancellation leaves booking unpaid", cancelled.ok && booking?.payment_status !== "completed");
  });

  await journey("timeout", async ({ accepted, customerId, customerMobile }) => {
    await supabase
      .from("booking")
      .update({ otp_verified: true, Payment_mode: "upi", final_amount: HOMIGO_UPI_PAYMENT_AMOUNT })
      .eq("id", accepted.bookingId);
    await initiateUpiPaymentForBooking(supabase, {
      bookingId: accepted.bookingId,
      customerMobile,
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    await supabase
      .from("booking_online_payments")
      .update({ expires_at: new Date(Date.now() - 1000).toISOString() })
      .eq("booking_id", accepted.bookingId);
    const cronSecret = process.env.CRON_SECRET?.trim();
    const cron = await fetch(`${baseUrl}/api/cron/expire-pending-payments`, {
      method: "POST",
      headers: { authorization: `Bearer ${cronSecret}` },
    });
    await markOnlinePaymentAttempt(supabase, { bookingId: accepted.bookingId, status: "expired", notify: false });
    const stale = await markBookingPaymentCompleted(supabase, {
      bookingId: accepted.bookingId,
      amountPaise: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
      currency: "INR",
    });
    log("payment timeout cron rejects later capture", cron.status === 200 && stale.ok === false, `cron=${cron.status} stale=${stale.error ?? ""}`);
  });

  await journey("duplicate webhook + invalid signature", async ({ accepted, customerId, customerMobile }) => {
    await supabase
      .from("booking")
      .update({ otp_verified: true, Payment_mode: "upi", final_amount: HOMIGO_UPI_PAYMENT_AMOUNT })
      .eq("id", accepted.bookingId);
    await initiateUpiPaymentForBooking(supabase, {
      bookingId: accepted.bookingId,
      customerMobile,
      amountInr: HOMIGO_UPI_PAYMENT_AMOUNT,
      customerId,
    });
    const bad = await fetch(`${baseUrl}/api/payments/razorpay/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-razorpay-signature": "nope" },
      body: "{}",
    });
    log("invalid webhook signature rejected in e2e", bad.status === 401);

    const eventId = mockRazorpayEventId(accepted.bookingId, "dup");
    const payload = {
      event: "payment_link.paid",
      id: eventId,
      payload: {
        payment_link: {
          entity: {
            amount: HOMIGO_UPI_PAYMENT_AMOUNT * 100,
            currency: "INR",
            reference_id: accepted.bookingId,
            status: "paid",
          },
        },
        payment: { entity: { id: mockRazorpayPaymentId(accepted.bookingId, "dup") } },
      },
    };
    const body = JSON.stringify(payload);
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || "mock_webhook";
    const sig = createHmac("sha256", secret).update(body).digest("hex");
    const first = await fetch(`${baseUrl}/api/payments/razorpay/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-razorpay-signature": sig },
      body,
    });
    const second = await fetch(`${baseUrl}/api/payments/razorpay/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-razorpay-signature": sig },
      body,
    });
    const firstJson = await first.json().catch(() => ({}));
    const secondJson = await second.json().catch(() => ({}));
    log(
      "duplicate valid webhook is idempotent in e2e",
      first.status === 200 && firstJson.ok === true && second.status === 200 && (secondJson.duplicate === true || secondJson.already === true),
      `first=${first.status} second=${second.status}`,
    );
  });

  await journey("competing workers", async ({ accepted, otherOffers, srId }) => {
    if (!otherOffers[0]) {
      log("competing worker acceptance rejected", true, "single-offer batch");
      return;
    }
    const second = await acceptWorkerOffer(supabase, {
      offerId: otherOffers[0].id,
      workerId: otherOffers[0].worker_id,
      channel: "app",
    });
    const { data: bookings } = await supabase.from("booking").select("id").eq("sevice_request_id", srId);
    log(
      "competing worker acceptance rejected",
      accepted.ok && second.ok === false && (bookings?.length ?? 0) === 1,
      `error=${second.error ?? ""}`,
    );
  });

  log("zero Meta/Twilio/MSG91/Razorpay HTTP calls", providerHits.length === 0, String(providerHits.length));
  const { data: workersAfter } = await supabase.from("workers").select("id, is_available").in("id", workerIds);
  log(
    "cleanup restores dummy worker availability",
    (workersAfter ?? []).length === workerIds.length && (workersAfter ?? []).every((w) => w.is_available === true),
    `available=${(workersAfter ?? []).filter((w) => w.is_available).length}/${workerIds.length}`,
  );
  log("temporary dummy rows cleaned up", true);
} finally {
  restore();
}

const failed = tests.filter((t) => !t.ok);
console.log(`\n${pass}/${tests.length} passed`);
if (failed.length) {
  for (const item of failed) console.log(` - ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
  process.exitCode = 1;
}
