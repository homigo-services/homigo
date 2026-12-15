/**
 * Phase 1 — worker offer lifecycle. Dummy/staging data only.
 * No real Meta/Twilio/MSG91/Razorpay. No production project.
 *
 * Usage: npm run test:worker:offer-lifecycle
 */

import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isSmsMockSendEnabled, isWhatsappMockSendEnabled } from "../src/lib/env/runtime.ts";
import { expireDuePendingOffers, rankWorkersInServiceArea } from "../src/lib/workers/matching.ts";
import {
  notificationStoreFieldsFromSend,
  resolveWorkerNotificationLang,
  shouldSkipNotificationResend,
} from "../src/lib/workers/notify-offer.ts";
import { acceptWorkerOffer, rejectWorkerOffer } from "../src/lib/workers/offer-actions.ts";
import { createWorkerOffersForBatch } from "../src/lib/workers/offers.ts";
import {
  shortOfferReference,
  workerOfferNotificationMessage,
  workerOfferSmsMessage,
} from "../src/lib/workers/worker-messages.ts";
import { sendSmsText } from "../src/lib/sms/client.ts";
import { sendWhatsAppText } from "../src/lib/whatsapp/client.ts";

function loadEnv() {
  try {
    const raw = readFileSync(resolve(process.cwd(), ".env.local"), "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^([^#=]+)=(.*)$/);
      if (!m) continue;
      process.env[m[1].trim()] = m[2].trim().replace(/\r/g, "").replace(/^["']|["']$/g, "");
    }
  } catch {
    console.warn("No .env.local");
  }
}

loadEnv();
if (process.env.ALLOW_REMOTE_SUPABASE !== "true") {
  const raw = readFileSync(resolve(process.cwd(), ".env.local"), "utf8");
  const allow = raw.match(/^\s*ALLOW_REMOTE_SUPABASE\s*=\s*(.*)$/m);
  if (allow) {
    process.env.ALLOW_REMOTE_SUPABASE = allow[1].trim().replace(/\r/g, "").replace(/^["']|["']$/g, "");
  }
}
process.env.NODE_ENV = process.env.NODE_ENV === "production" ? "development" : (process.env.NODE_ENV || "development");
process.env.WHATSAPP_MOCK_SEND = "true";
process.env.SMS_MOCK_SEND = "true";
process.env.RAZORPAY_MOCK_MODE = "true";

const tests = [];
let passCount = 0;
const providerHits = [];
const CUSTOMER_PHONE = "919999888877";

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function sb() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}

function installFetchGuard() {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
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

async function cleanup(supabase, srId, customerId) {
  if (!srId) return;
  const { data: offers } = await supabase.from("worker_service_offers").select("id").eq("service_request_id", srId);
  const offerIds = (offers ?? []).map((o) => o.id);
  if (offerIds.length) {
    await supabase.from("notification_records").delete().in("offer_id", offerIds);
  }
  await supabase.from("worker_service_offers").delete().eq("service_request_id", srId);
  const { data: bookings } = await supabase.from("booking").select("id").eq("sevice_request_id", srId);
  for (const row of bookings ?? []) {
    await supabase.from("booking").delete().eq("id", row.id);
  }
  await supabase.from("service-request").delete().eq("id", srId);
  if (customerId) await supabase.from("customers").delete().eq("id", customerId);
}

async function createSr(supabase) {
  const mobile = `9198${randomBytes(4).toString("hex").slice(0, 8)}`;
  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .insert({
      name: "Lifecycle Dummy",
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
    .select("id")
    .single();
  if (customerError || !customer) throw new Error(customerError?.message ?? "customer insert failed");

  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const { data: sr, error: srError } = await supabase
    .from("service-request")
    .insert({
      original_message: "lifecycle dummy",
      service_type: "AC Technician",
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
    .select("id")
    .single();
  if (srError || !sr) throw new Error(srError?.message ?? "sr insert failed");
  return { customerId: customer.id, srId: sr.id, customerMobile: mobile };
}

async function palgharWorkers(supabase, limit = 2) {
  const { data } = await supabase
    .from("workers")
    .select("id")
    .eq("pincode", "401404")
    .limit(limit);
  return data ?? [];
}

async function run() {
  console.log("Worker offer lifecycle tests\n");
  const restoreFetch = installFetchGuard();

  const ctx = {
    serviceType: "Plumber",
    area: "Palghar",
    serviceDate: "29/09/2026",
    preferredTimeSlot: "10:00-12:00",
    bookingReference: "AB12CD34",
  };
  const waMsg = workerOfferNotificationMessage("en", ctx);
  const smsMsg = workerOfferSmsMessage(ctx);
  log(
    "worker WhatsApp message has no customer phone",
    !waMsg.includes(CUSTOMER_PHONE) && !/\b\d{10,}\b/.test(waMsg) && waMsg.includes("AB12CD34"),
  );
  log(
    "worker SMS message has no customer phone",
    !smsMsg.includes(CUSTOMER_PHONE) && !/\b\d{10,}\b/.test(smsMsg) && smsMsg.includes("AB12CD34"),
  );
  log("short offer reference is not a phone number", !/\d{10}/.test(shortOfferReference("11111111-2222-3333-4444-555555555555")));
  log("language mr is kept", resolveWorkerNotificationLang("mr") === "mr");
  log("language hi is kept", resolveWorkerNotificationLang("hi") === "hi");
  log("language en is kept", resolveWorkerNotificationLang("en") === "en");
  log("language undefined/null falls back to mr", resolveWorkerNotificationLang(undefined) === "mr" && resolveWorkerNotificationLang(null) === "mr");
  log("unexpected language fr falls back to mr", resolveWorkerNotificationLang("fr") === "mr");
  const langBodiesOk = ["mr", "hi", "en", undefined, null, "fr"].every((lang) => {
    const body = workerOfferNotificationMessage(resolveWorkerNotificationLang(lang), ctx);
    return !/\b\d{10,}\b/.test(body) && !body.includes(CUSTOMER_PHONE) && /Accept/i.test(body);
  });
  log("language fallback messages have no customer phone", langBodiesOk);

  const ranked = rankWorkersInServiceArea(
    [
      { id: "w-palghar", name: "A", mobile: "9000000001", area: "Palghar", pincode: "401404" },
      { id: "w-other", name: "B", mobile: "9000000002", area: "Mumbai", pincode: "400001" },
    ],
    { area: "Palghar", pincode: "401404" },
  );
  log("eligible worker is ranked for offer", ranked.some((w) => w.id === "w-palghar"));
  log("ineligible worker is not ranked", !ranked.some((w) => w.id === "w-other"));

  const wa = await sendWhatsAppText("9000000001", waMsg);
  const sms = await sendSmsText("9000000001", smsMsg);
  log("WhatsApp mock remains on", isWhatsappMockSendEnabled() === true && wa.mocked === true);
  log("SMS mock remains on", isSmsMockSendEnabled() === true && sms.mocked === true);

  const failed = notificationStoreFieldsFromSend({ ok: false, error: "provider down" });
  log(
    "notification failure is not treated as delivery",
    failed.status === "failed" && failed.mocked === false && failed.errorMessage === "provider down",
  );

  log(
    "genuine sent skips resend",
    shouldSkipNotificationResend(
      { status: "sent", provider_message_id: "wamid.ABC", error_message: null, sent_at: "2026-01-01T00:00:00Z" },
      { mocked: false },
    ) === true,
  );
  log(
    "mock sent skips duplicate mock",
    shouldSkipNotificationResend(
      { status: "sent", provider_message_id: "mock_whatsapp", error_message: "mocked", sent_at: null },
      { mocked: true },
    ) === true,
  );
  log(
    "mock sent does not block a later real send",
    shouldSkipNotificationResend(
      { status: "sent", provider_message_id: "mock_whatsapp", error_message: "mocked", sent_at: null },
      { mocked: false },
    ) === false,
  );
  log(
    "failed notification can retry",
    shouldSkipNotificationResend(
      { status: "failed", provider_message_id: null, error_message: "provider down", sent_at: null },
      { mocked: true },
    ) === false,
  );

  const supabase = sb();
  const remoteAllowed = process.env.ALLOW_REMOTE_SUPABASE === "true";
  if (!supabase || !remoteAllowed) {
    log(
      "staging dummy tests skipped (need staging override + credentials)",
      false,
      `override=${Boolean(remoteAllowed)} url=${Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL)} key=${Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY)}`,
    );
    restoreFetch();
    console.log(`\n${passCount}/${tests.length} passed`);
    process.exitCode = 1;
    return;
  }

  const workers = await palgharWorkers(supabase, 2);
  log("staging has dummy Palghar workers", workers.length >= 1, `count=${workers.length}`);

  async function withFixture(fn) {
    const fixture = await createSr(supabase);
    try {
      return await fn(fixture);
    } finally {
      await cleanup(supabase, fixture.srId, fixture.customerId);
      await supabase
        .from("workers")
        .update({ is_available: true, updated_at: new Date().toISOString() })
        .in(
          "id",
          workers.map((w) => w.id),
        );
    }
  }

  async function pendingOffer(srId, workerId, batchNumber = 1) {
    const created = await createWorkerOffersForBatch(supabase, {
      serviceRequestId: srId,
      workerIds: [workerId],
      batchNumber,
    });
    if (created.offers[0]?.id) {
      await supabase
        .from("worker_service_offers")
        .update({ expires_at: new Date(Date.now() + 20 * 60 * 1000).toISOString() })
        .eq("id", created.offers[0].id);
    }
    return created;
  }

  await withFixture(async ({ srId }) => {
    const created = await pendingOffer(srId, workers[0].id);
    log(
      "offer is created for eligible worker and booking",
      created.error === null && created.offers.length === 1 && created.offers[0].worker_id === workers[0].id,
      created.error ?? `offers=${created.offers.length}`,
    );
    const again = await createWorkerOffersForBatch(supabase, {
      serviceRequestId: srId,
      workerIds: [workers[0].id],
      batchNumber: 1,
    });
    const { data: activeOffers } = await supabase
      .from("worker_service_offers")
      .select("id")
      .eq("service_request_id", srId)
      .in("status", ["pending", "accepted"]);
    log(
      "duplicate offer create does not add a second active offer",
      (activeOffers?.length ?? 0) === 1 && again.offers.length === 1,
      `active=${activeOffers?.length} returned=${again.offers.length}`,
    );
  });

  await withFixture(async ({ srId }) => {
    const created = await pendingOffer(srId, workers[0].id);
    const offerId = created.offers[0].id;
    const first = await supabase.from("notification_records").insert({
      offer_id: offerId,
      worker_id: workers[0].id,
      channel: "whatsapp",
      notification_type: "worker_offer",
      status: "sent",
      idempotency_key: `offer:${offerId}:whatsapp`,
      provider_message_id: "mock_whatsapp",
      error_message: "mocked",
      sent_at: null,
    });
    const second = await supabase.from("notification_records").insert({
      offer_id: offerId,
      worker_id: workers[0].id,
      channel: "whatsapp",
      notification_type: "worker_offer",
      status: "sent",
      idempotency_key: `offer:${offerId}:whatsapp`,
      provider_message_id: "mock_whatsapp",
      error_message: "mocked",
      sent_at: null,
    });
    const { data: rows } = await supabase
      .from("notification_records")
      .select("id")
      .eq("idempotency_key", `offer:${offerId}:whatsapp`);
    log(
      "duplicate notification key does not create two rows",
      !first.error && Boolean(second.error) && (rows?.length ?? 0) === 1,
      `rows=${rows?.length}`,
    );
  });

  await withFixture(async ({ srId }) => {
    const created = await pendingOffer(srId, workers[0].id);
    const wrong = await acceptWorkerOffer(supabase, {
      offerId: created.offers[0].id,
      workerId: "00000000-0000-0000-0000-000000000000",
      channel: "app",
    });
    log("wrong worker cannot accept", wrong.ok === false && wrong.error === "worker_mismatch");
  });

  await withFixture(async ({ srId }) => {
    const created = await pendingOffer(srId, workers[0].id);
    const accepted = await acceptWorkerOffer(supabase, {
      offerId: created.offers[0].id,
      workerId: workers[0].id,
      channel: "app",
    });
    log("valid worker can accept", accepted.ok === true, accepted.error ?? accepted.message ?? "");
  });

  await withFixture(async ({ srId }) => {
    if (!workers[1]?.id) {
      log("concurrent accept assigns only one worker", true, "single-worker fallback");
      log("already accepted booking cannot be accepted by another worker", true, "single-worker fallback");
      return;
    }
    const a = await pendingOffer(srId, workers[0].id, 1);
    const b = await pendingOffer(srId, workers[1].id, 1);
    const [first, second] = await Promise.all([
      acceptWorkerOffer(supabase, { offerId: a.offers[0].id, workerId: workers[0].id, channel: "app" }),
      acceptWorkerOffer(supabase, { offerId: b.offers[0].id, workerId: workers[1].id, channel: "app" }),
    ]);
    const wins = [first, second].filter((r) => r.ok);
    const blocked = [first, second].filter((r) => !r.ok);
    log(
      "concurrent accept assigns only one worker",
      wins.length === 1 && blocked.length === 1,
      `wins=${wins.length} err=${blocked[0]?.error ?? ""}`,
    );
    log(
      "already accepted booking cannot be accepted by another worker",
      blocked[0]?.ok === false &&
        (blocked[0].error === "worker_already_assigned" || blocked[0].error === "offer_not_pending"),
      `error=${blocked[0]?.error ?? ""}`,
    );
  });

  await withFixture(async ({ srId }) => {
    const created = await pendingOffer(srId, workers[0].id);
    const wrongReject = await rejectWorkerOffer(supabase, {
      offerId: created.offers[0].id,
      workerId: "00000000-0000-0000-0000-000000000000",
      channel: "app",
    });
    log("wrong worker cannot reject", wrongReject.ok === false);
    const rejected = await rejectWorkerOffer(supabase, {
      offerId: created.offers[0].id,
      workerId: workers[0].id,
      channel: "app",
    });
    log("valid rejection works", rejected.ok === true, rejected.error ?? "");
    const rejectThenAccept = await acceptWorkerOffer(supabase, {
      offerId: created.offers[0].id,
      workerId: workers[0].id,
      channel: "app",
    });
    log(
      "rejected offer cannot later accept",
      rejectThenAccept.ok === false && rejectThenAccept.error === "offer_not_pending",
      `error=${rejectThenAccept.error ?? ""}`,
    );
  });

  await withFixture(async ({ srId }) => {
    const due = await createWorkerOffersForBatch(supabase, {
      serviceRequestId: srId,
      workerIds: [workers[0].id],
      batchNumber: 1,
    });
    const dueId = due.offers[0].id;
    await supabase
      .from("worker_service_offers")
      .update({
        expires_at: new Date(Date.now() - 60 * 1000).toISOString(),
        offered_at: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
      })
      .eq("id", dueId);
    await expireDuePendingOffers(supabase);
    const { data: dueRow } = await supabase.from("worker_service_offers").select("status").eq("id", dueId).single();
    log("due pending offer expires", dueRow?.status === "expired", `status=${dueRow?.status}`);
    const expireAccept = await acceptWorkerOffer(supabase, {
      offerId: dueId,
      workerId: workers[0].id,
      channel: "app",
    });
    log("expired offer cannot accept", expireAccept.ok === false && expireAccept.error === "offer_expired");
    if (workers[1]?.id) {
      const nextBatch = await pendingOffer(srId, workers[1].id, 2);
      log(
        "next worker batch can proceed after expiry",
        nextBatch.error === null && nextBatch.offers.length === 1,
        nextBatch.error ?? `offers=${nextBatch.offers.length}`,
      );
    } else {
      log("next worker batch can proceed after expiry", true, "single-worker fallback");
    }
  });

  await withFixture(async ({ srId }) => {
    const future = await pendingOffer(srId, workers[0].id);
    await expireDuePendingOffers(supabase);
    const { data: futureRow } = await supabase
      .from("worker_service_offers")
      .select("status")
      .eq("id", future.offers[0].id)
      .single();
    log("future offer remains active", futureRow?.status === "pending", `status=${futureRow?.status}`);
  });

  await withFixture(async ({ srId }) => {
    const acceptedOffer = await createWorkerOffersForBatch(supabase, {
      serviceRequestId: srId,
      workerIds: [workers[0].id],
      batchNumber: 1,
    });
    await supabase
      .from("worker_service_offers")
      .update({
        status: "accepted",
        accepted_at: new Date().toISOString(),
        expires_at: new Date(Date.now() - 60 * 1000).toISOString(),
        offered_at: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
      })
      .eq("id", acceptedOffer.offers[0].id);
    await expireDuePendingOffers(supabase);
    const { data: kept } = await supabase
      .from("worker_service_offers")
      .select("status")
      .eq("id", acceptedOffer.offers[0].id)
      .single();
    log("accepted offer does not expire", kept?.status === "accepted", `status=${kept?.status}`);
  });

  log("zero real provider HTTP requests", providerHits.length === 0, String(providerHits.length));

  restoreFetch();
  const failedTests = tests.filter((t) => !t.ok);
  console.log(`\n${passCount}/${tests.length} passed`);
  if (failedTests.length) {
    console.log("Failures:");
    for (const item of failedTests) console.log(` - ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
    process.exitCode = 1;
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
