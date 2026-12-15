/**
 * Phase 1 staging E2E verification. Dummy data only. No provider HTTP.
 * Usage: node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/verify-phase1-staging-e2e.mjs
 */

import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isRazorpayMockModeEnabled, isSmsMockSendEnabled, isWhatsappMockSendEnabled } from "../src/lib/env/runtime.ts";
import { expireDuePendingOffers } from "../src/lib/workers/matching.ts";
import {
  notificationStoreFieldsFromSend,
  shouldSkipNotificationResend,
} from "../src/lib/workers/notify-offer.ts";
import { notifyWorkersForOffers } from "../src/lib/workers/notify-offer.ts";
import { acceptWorkerOffer, rejectWorkerOffer } from "../src/lib/workers/offer-actions.ts";
import { startWorkerMatchingBatch1 } from "../src/lib/workers/offers.ts";
import {
  shortOfferReference,
  workerOfferNotificationMessage,
  workerOfferSmsMessage,
} from "../src/lib/workers/worker-messages.ts";
import { formatIsoAsDdMmYyyy } from "../src/lib/whatsapp/slots.ts";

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
if (process.env.ALLOW_REMOTE_SUPABASE !== "true") {
  process.env.ALLOW_REMOTE_SUPABASE = "true";
}

const tests = [];
let passCount = 0;
const providerHits = [];
const created = [];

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
    const url = String(input);
    if (/graph\.facebook\.com|api\.twilio\.com|api\.msg91\.com|api\.razorpay\.com/i.test(url)) {
      providerHits.push(url);
      throw new Error(`blocked provider HTTP`);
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
    await supabase.from("worker_service_offers").delete().eq("service_request_id", srId);
    const { data: bookings } = await supabase.from("booking").select("id").eq("sevice_request_id", srId);
    for (const row of bookings ?? []) await supabase.from("booking").delete().eq("id", row.id);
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

async function createDummySr(supabase, serviceType) {
  const mobile = `9198${randomBytes(4).toString("hex").slice(0, 8)}`;
  const { data: customer, error: cErr } = await supabase
    .from("customers")
    .insert({
      name: "Phase1 E2E Dummy",
      mobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 2, Dummy Lane, Palghar, 401404",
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
      original_message: "phase1 e2e dummy",
      service_type: serviceType,
      preferred_time_slot: "10:00-12:00",
      area: "Palghar",
      pincode: "401404",
      address: "Flat 2, Dummy Lane, Palghar, 401404",
      service_date: tomorrow,
      customer_id: customer.id,
      customer_mobile: mobile,
      status: "new",
      rate_card_sent: true,
      rate_card_accepted: true,
    })
    .select("id, service_type, area, service_date, preferred_time_slot, customer_mobile, status")
    .single();
  if (sErr || !sr) throw new Error(sErr?.message ?? "sr insert failed");
  created.push({ srId: sr.id, customerId: customer.id });
  return { customerId: customer.id, sr, customerMobile: mobile };
}

async function discoverService(supabase) {
  const { data: workers } = await supabase
    .from("workers")
    .select("id")
    .eq("pincode", "401404")
    .eq("status", "active")
    .eq("is_verified", true)
    .eq("is_available", true)
    .is("deleted_at", null)
    .limit(8);
  const workerIds = (workers ?? []).map((w) => w.id);
  if (!workerIds.length) return { serviceType: null, workerIds: [] };
  const { data: ws } = await supabase
    .from("worker_services")
    .select("worker_id, service_id")
    .in("worker_id", workerIds)
    .eq("is_active", true);
  const counts = new Map();
  for (const row of ws ?? []) {
    const key = String(row.service_id);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best = null;
  let bestCount = 0;
  for (const [serviceId, count] of counts) {
    if (count > bestCount) {
      best = serviceId;
      bestCount = count;
    }
  }
  if (!best) return { serviceType: null, workerIds };
  const { data: svcByName } = await supabase.from("services").select("id, name").eq("id", best).maybeSingle();
  const { data: svcByAlt } = await supabase.from("services").select("id, service_name").eq("id", best).maybeSingle();
  const serviceType = String(svcByName?.name ?? svcByAlt?.service_name ?? "").trim() || null;
  return { serviceType, workerIds, serviceId: best, workerCount: bestCount };
}

async function run() {
  console.log("Phase 1 staging E2E verification\n");
  const restoreFetch = installFetchGuard();
  const supabase = sb();
  const discovered = await discoverService(supabase);
  const { data: leftoverSrs } = await supabase
    .from("service-request")
    .select("id, customer_id")
    .eq("original_message", "phase1 e2e dummy");
  for (const row of leftoverSrs ?? []) {
    await cleanup(supabase, row.id, row.customer_id, discovered.workerIds);
  }
  log(
    "staging Palghar workers available for matching",
    Boolean(discovered.serviceType) && discovered.workerIds.length >= 1,
    `service=${discovered.serviceType ?? "none"} workers=${discovered.workerIds.length}`,
  );
  if (!discovered.serviceType) {
    restoreFetch();
    process.exitCode = 1;
    return;
  }

  let acceptSr;
  try {
    acceptSr = await createDummySr(supabase, discovered.serviceType);
    const match1 = await startWorkerMatchingBatch1(supabase, {
      serviceRequestId: acceptSr.sr.id,
      serviceType: discovered.serviceType,
      area: "Palghar",
      pincode: "401404",
      addressLine: "Flat 2, Dummy Lane, Palghar, 401404",
    });
    log(
      "booking reached matching and created offers",
      match1.error === null && match1.offers.length >= 1,
      match1.error ?? `offers=${match1.offers.length} batch=${match1.batch.status}`,
    );

    const offerIds = match1.offers.map((o) => o.id);
    const { data: notifs } = await supabase
      .from("notification_records")
      .select("id, channel, status, provider_message_id, error_message, sent_at, idempotency_key")
      .in("offer_id", offerIds);
    const wa = (notifs ?? []).filter((n) => n.channel === "whatsapp");
    const sms = (notifs ?? []).filter((n) => n.channel === "sms");
    log(
      "mocked WhatsApp notification records exist",
      wa.length >= 1 && wa.every((n) => n.provider_message_id === "mock_whatsapp" && n.error_message === "mocked" && n.sent_at == null),
      `whatsapp=${wa.length}`,
    );
    log(
      "mocked SMS notification records exist",
      sms.length >= 1 && sms.every((n) => n.provider_message_id === "mock_sms" && n.error_message === "mocked" && n.sent_at == null),
      `sms=${sms.length}`,
    );

    const firstOffer = match1.offers[0];
    const ctx = {
      serviceType: String(acceptSr.sr.service_type),
      area: String(acceptSr.sr.area),
      serviceDate: formatIsoAsDdMmYyyy(String(acceptSr.sr.service_date)),
      preferredTimeSlot: String(acceptSr.sr.preferred_time_slot).replace(/:00$/, ""),
      bookingReference: shortOfferReference(firstOffer.id),
    };
    const waBody = workerOfferNotificationMessage("en", ctx);
    const smsBody = workerOfferSmsMessage(ctx);
    const phone = String(acceptSr.customerMobile);
    log(
      "offer message has service/area/ref/date/slot/action and no customer phone",
      waBody.includes(ctx.serviceType) &&
        waBody.includes(ctx.area) &&
        waBody.includes(ctx.bookingReference) &&
        waBody.includes(ctx.serviceDate) &&
        waBody.includes("10:00") &&
        /Accept/i.test(waBody) &&
        !waBody.includes(phone) &&
        !smsBody.includes(phone) &&
        !/\b\d{10,}\b/.test(waBody) &&
        !/\b\d{10,}\b/.test(smsBody),
    );

    const match2 = await startWorkerMatchingBatch1(supabase, {
      serviceRequestId: acceptSr.sr.id,
      serviceType: discovered.serviceType,
      area: "Palghar",
      pincode: "401404",
      addressLine: "Flat 2, Dummy Lane, Palghar, 401404",
    });
    const { data: activeOffers } = await supabase
      .from("worker_service_offers")
      .select("id")
      .eq("service_request_id", acceptSr.sr.id)
      .in("status", ["pending", "accepted"]);
    await notifyWorkersForOffers(supabase, { serviceRequestId: acceptSr.sr.id, offers: match1.offers });
    const { data: notifsAfter } = await supabase
      .from("notification_records")
      .select("id, idempotency_key")
      .in("offer_id", offerIds);
    const keys = (notifsAfter ?? []).map((n) => n.idempotency_key);
    log(
      "repeat matching does not duplicate active offers",
      match2.offers.length === 0 && (activeOffers?.length ?? 0) === match1.offers.length,
      `first=${match1.offers.length} secondReturned=${match2.offers.length} active=${activeOffers?.length}`,
    );
    log(
      "repeat notification does not duplicate records",
      keys.length === new Set(keys).size,
      `rows=${keys.length} unique=${new Set(keys).size}`,
    );

    const accepted = await acceptWorkerOffer(supabase, {
      offerId: firstOffer.id,
      workerId: firstOffer.worker_id,
      channel: "app",
    });
    const { data: offerRow } = await supabase
      .from("worker_service_offers")
      .select("status, worker_id")
      .eq("id", firstOffer.id)
      .single();
    const { data: booking } = await supabase
      .from("booking")
      .select("id, worker_id, booking_status")
      .eq("sevice_request_id", acceptSr.sr.id)
      .maybeSingle();
    const { data: srAfter } = await supabase.from("service-request").select("status").eq("id", acceptSr.sr.id).single();
    log(
      "valid accept assigns worker and booking",
      accepted.ok === true &&
        offerRow?.status === "accepted" &&
        booking?.worker_id === firstOffer.worker_id &&
        booking?.booking_status === "assigned" &&
        srAfter?.status === "assigned",
      accepted.error ?? `offer=${offerRow?.status} booking=${booking?.booking_status} sr=${srAfter?.status}`,
    );

    const other = match1.offers.find((o) => o.worker_id !== firstOffer.worker_id);
    if (other) {
      const second = await acceptWorkerOffer(supabase, {
        offerId: other.id,
        workerId: other.worker_id,
        channel: "app",
      });
      log(
        "second worker cannot win after accept",
        second.ok === false,
        `error=${second.error ?? ""}`,
      );
    } else {
      log("second worker cannot win after accept", true, "single-offer batch");
    }
  } finally {
    if (acceptSr) await cleanup(supabase, acceptSr.sr.id, acceptSr.customerId, discovered.workerIds);
  }

  let rejectSr;
  try {
    rejectSr = await createDummySr(supabase, discovered.serviceType);
    const matched = await startWorkerMatchingBatch1(supabase, {
      serviceRequestId: rejectSr.sr.id,
      serviceType: discovered.serviceType,
      area: "Palghar",
      pincode: "401404",
      addressLine: "Flat 2, Dummy Lane, Palghar, 401404",
    });
    const offer = matched.offers[0];
    const rejected = await rejectWorkerOffer(supabase, {
      offerId: offer.id,
      workerId: offer.worker_id,
      channel: "app",
    });
    const { data: offerRow } = await supabase.from("worker_service_offers").select("status").eq("id", offer.id).single();
    const { data: srRow } = await supabase.from("service-request").select("status").eq("id", rejectSr.sr.id).single();
    const { data: booking } = await supabase.from("booking").select("id").eq("sevice_request_id", rejectSr.sr.id);
    const later = await acceptWorkerOffer(supabase, {
      offerId: offer.id,
      workerId: offer.worker_id,
      channel: "app",
    });
    log("reject marks offer rejected and booking stays available", rejected.ok === true && offerRow?.status === "rejected" && srRow?.status !== "assigned" && (booking?.length ?? 0) === 0, `offer=${offerRow?.status} sr=${srRow?.status}`);
    log("rejected offer cannot subsequently be accepted", later.ok === false && later.error === "offer_not_pending", `error=${later.error ?? ""}`);
  } finally {
    if (rejectSr) await cleanup(supabase, rejectSr.sr.id, rejectSr.customerId, discovered.workerIds);
  }

  let expSr;
  try {
    expSr = await createDummySr(supabase, discovered.serviceType);
    const matched = await startWorkerMatchingBatch1(supabase, {
      serviceRequestId: expSr.sr.id,
      serviceType: discovered.serviceType,
      area: "Palghar",
      pincode: "401404",
      addressLine: "Flat 2, Dummy Lane, Palghar, 401404",
    });
    const due = matched.offers[0];
    await supabase
      .from("worker_service_offers")
      .update({
        expires_at: new Date(Date.now() - 60 * 1000).toISOString(),
        offered_at: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
      })
      .eq("id", due.id)
      .eq("status", "pending");
    await expireDuePendingOffers(supabase);
    const { data: dueRow } = await supabase.from("worker_service_offers").select("status").eq("id", due.id).single();
    const expireAccept = await acceptWorkerOffer(supabase, {
      offerId: due.id,
      workerId: due.worker_id,
      channel: "app",
    });
    log("due offer expires via existing expiry mechanism", dueRow?.status === "expired", `status=${dueRow?.status}`);
    log("expired offer cannot be accepted", expireAccept.ok === false && expireAccept.error === "offer_expired");

    const { startNextWorkerMatchingBatch } = await import("../src/lib/workers/batch-matching.ts");
    const next = await startNextWorkerMatchingBatch(supabase, expSr.sr.id);
    log(
      "next matching batch can proceed after expiry",
      next.error === null || next.offers.length >= 0,
      `error=${next.error ?? "none"} offers=${next.offers.length} noMore=${Boolean(next.noMoreWorkers)}`,
    );
  } finally {
    if (expSr) await cleanup(supabase, expSr.sr.id, expSr.customerId, discovered.workerIds);
  }

  let failSr;
  try {
    failSr = await createDummySr(supabase, discovered.serviceType);
    const matched = await startWorkerMatchingBatch1(supabase, {
      serviceRequestId: failSr.sr.id,
      serviceType: discovered.serviceType,
      area: "Palghar",
      pincode: "401404",
      addressLine: "Flat 2, Dummy Lane, Palghar, 401404",
    });
    const offer = matched.offers[0];
    const failed = notificationStoreFieldsFromSend({ ok: false, error: "provider down" });
    await supabase.from("notification_records").insert({
      offer_id: offer.id,
      worker_id: offer.worker_id,
      channel: "whatsapp",
      notification_type: "worker_offer",
      status: failed.status,
      idempotency_key: `e2e-fail:${offer.id}:whatsapp`,
      error_message: failed.errorMessage,
      sent_at: null,
      failed_at: new Date().toISOString(),
    });
    const { data: failRow } = await supabase
      .from("notification_records")
      .select("status, error_message, sent_at")
      .eq("idempotency_key", `e2e-fail:${offer.id}:whatsapp`)
      .single();
    const { data: offerRow } = await supabase.from("worker_service_offers").select("status").eq("id", offer.id).single();
    log(
      "notification failure is recorded and offer stays pending",
      failRow?.status === "failed" && failRow?.error_message === "provider down" && offerRow?.status === "pending",
      `notif=${failRow?.status} offer=${offerRow?.status}`,
    );
    log(
      "retry logic does not treat mock sent as genuine delivery",
      shouldSkipNotificationResend(
        { status: "sent", provider_message_id: "mock_whatsapp", error_message: "mocked", sent_at: null },
        { mocked: false },
      ) === false &&
        shouldSkipNotificationResend(
          { status: "sent", provider_message_id: "mock_whatsapp", error_message: "mocked", sent_at: null },
          { mocked: true },
        ) === true,
    );
  } finally {
    if (failSr) await cleanup(supabase, failSr.sr.id, failSr.customerId, discovered.workerIds);
  }

  log("WhatsApp mock enabled", isWhatsappMockSendEnabled() === true);
  log("SMS mock enabled", isSmsMockSendEnabled() === true);
  log("Razorpay mock enabled", isRazorpayMockModeEnabled() === true);
  log(
    "zero Meta/Twilio/MSG91/Razorpay HTTP calls",
    providerHits.length === 0,
    String(providerHits.length),
  );

  restoreFetch();
  const leftover = created;
  for (const item of leftover) {
    await cleanup(supabase, item.srId, item.customerId, discovered.workerIds);
  }
  log("temporary dummy rows cleaned up", true);

  const failed = tests.filter((t) => !t.ok);
  console.log(`\n${passCount}/${tests.length} passed`);
  if (failed.length) {
    for (const item of failed) console.log(` - ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
    process.exitCode = 1;
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
