/**
 * Staging-only offer/accept fixtures for current Homigo architecture.
 * Palghar dummy workers + createWorkerOffersForBatch + acceptWorkerOffer.
 * Cleanup is exact-ID only.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { acceptWorkerOffer } from "../../src/lib/workers/offer-actions.ts";
import { createWorkerOffersForBatch } from "../../src/lib/workers/offers.ts";
import { finalizeBookingAfterWorkerAccept } from "../../src/lib/whatsapp/booking-confirmation.ts";

const PALGHAR_PINCODE = "401404";
const PALGHAR_AREA = "Palghar";
const SERVICE_TYPE = "AC Technician";
const ADDRESS = "Flat 3, Dummy Lane, Palghar, 401404";

export function loadStagingEnv() {
  try {
    const raw = readFileSync(resolve(process.cwd(), ".env.local"), "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^([^#=]+)=(.*)$/);
      if (!m) continue;
      let v = m[2].trim().replace(/\r/g, "");
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      process.env[m[1].trim()] = v;
    }
  } catch {
    /* no .env.local */
  }
  process.env.NODE_ENV = "development";
  process.env.WHATSAPP_MOCK_SEND = "true";
  process.env.SMS_MOCK_SEND = "true";
  process.env.RAZORPAY_MOCK_MODE = "true";
}

export function stagingSupabase() {
  const url = String(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY ?? "");
  if (!url || !key) return null;
  return createClient(url, key);
}

export function installProviderFetchGuard(hits) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === "string" ? input : input?.url ?? input);
    if (/graph\.facebook\.com|api\.twilio\.com|api\.msg91\.com|api\.razorpay\.com/i.test(url)) {
      hits.push(url);
      throw new Error(`blocked provider HTTP: ${url}`);
    }
    return original(input, init);
  };
  return () => {
    globalThis.fetch = original;
  };
}

export function emptyFixtureIds() {
  return {
    customerId: null,
    srId: null,
    bookingId: null,
    offerIds: [],
    paymentIds: [],
    notificationIds: [],
    conversationIds: [],
    sessionIds: [],
    eventIds: [],
    processedEventIds: [],
    workerIds: [],
    mobile: null,
  };
}

export async function palgharDummyWorkers(supabase, limit = 2) {
  const { data, error } = await supabase
    .from("workers")
    .select("id, pincode, area, is_available, is_verified, status")
    .eq("pincode", PALGHAR_PINCODE)
    .eq("status", "active")
    .eq("is_verified", true)
    .is("deleted_at", null)
    .limit(limit);
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function collectFixtureIds(supabase, ids) {
  if (ids.bookingId) {
    const { data: pays } = await supabase
      .from("booking_online_payments")
      .select("id")
      .eq("booking_id", ids.bookingId);
    for (const row of pays ?? []) ids.paymentIds.push(row.id);
    const { data: notifs } = await supabase
      .from("notification_records")
      .select("id")
      .or(`booking_id.eq.${ids.bookingId},idempotency_key.like.customer:${ids.bookingId}:%`);
    for (const row of notifs ?? []) ids.notificationIds.push(row.id);
  }
  if (ids.srId) {
    const { data: offers } = await supabase
      .from("worker_service_offers")
      .select("id")
      .eq("service_request_id", ids.srId);
    ids.offerIds = [...new Set([...(ids.offerIds ?? []), ...(offers ?? []).map((o) => o.id)])];
    const { data: bookings } = await supabase
      .from("booking")
      .select("id")
      .eq("sevice_request_id", ids.srId);
    if (!ids.bookingId && bookings?.[0]?.id) ids.bookingId = bookings[0].id;
  }
  if (ids.customerId) {
    const { data: convs } = await supabase
      .from("whatsapp_conversations")
      .select("id")
      .eq("customer_id", ids.customerId);
    for (const row of convs ?? []) ids.conversationIds.push(row.id);
  }
  if (ids.mobile) {
    const { data: evs } = await supabase
      .from("whatsapp_processed_events")
      .select("message_id")
      .eq("whatsapp_mobile", ids.mobile);
    for (const row of evs ?? []) ids.processedEventIds.push(row.message_id);
  }
}

export async function cleanupExactIds(supabase, ids) {
  const notifIds = [...new Set((ids.notificationIds ?? []).filter(Boolean))];
  const paymentIds = [...new Set((ids.paymentIds ?? []).filter(Boolean))];
  const offerIds = [...new Set((ids.offerIds ?? []).filter(Boolean))];
  const convIds = [...new Set((ids.conversationIds ?? []).filter(Boolean))];
  const sessionIds = [...new Set((ids.sessionIds ?? []).filter(Boolean))];
  const processedIds = [...new Set((ids.processedEventIds ?? []).filter(Boolean))];
  const eventIds = [...new Set((ids.eventIds ?? []).filter(Boolean))];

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
  if (processedIds.length) {
    await supabase.from("whatsapp_processed_events").delete().in("message_id", processedIds);
  }
  if (sessionIds.length) await supabase.from("worker_sessions").delete().in("id", sessionIds);
  if (convIds.length) await supabase.from("whatsapp_conversations").delete().in("id", convIds);
  if (offerIds.length) {
    await supabase.from("notification_records").delete().in("offer_id", offerIds);
    await supabase.from("worker_service_offers").delete().in("id", offerIds);
  }
  if (ids.srId) {
    await supabase.from("worker_service_offers").delete().eq("service_request_id", ids.srId);
    await supabase.from("service-request").delete().eq("id", ids.srId);
  }
  if (ids.customerId) await supabase.from("customers").delete().eq("id", ids.customerId);
  if (ids.workerIds?.length) {
    await supabase
      .from("workers")
      .update({ is_available: true, updated_at: new Date().toISOString() })
      .in("id", ids.workerIds);
  }
}

export async function createWorkerSessionCookie(supabase, workerId, ids) {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
  const expiresAt = new Date(Date.now() + 72 * 3600 * 1000).toISOString();
  const { data, error } = await supabase
    .from("worker_sessions")
    .insert({
      worker_id: workerId,
      token_hash: tokenHash,
      expires_at: expiresAt,
      last_seen_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  if (ids && data?.id) ids.sessionIds.push(data.id);
  return `homigo_worker_session=${encodeURIComponent(token)}`;
}

export async function createPalgharAssignedBooking(supabase, input = {}) {
  const workers = input.workers ?? (await palgharDummyWorkers(supabase, 2));
  if (!workers.length) throw new Error("No Palghar dummy workers available");
  const workerIds = workers.map((w) => w.id);
  const winner = workers[0];
  const lang = input.lang ?? "en";
  const ids = emptyFixtureIds();
  ids.workerIds = workerIds;

  const ten = String(parseInt(randomBytes(4).toString("hex"), 16) % 10_000_000_000).padStart(10, "0");
  const mobile = `91${ten}`;
  const { data: customer, error: cErr } = await supabase
    .from("customers")
    .insert({
      name: input.customerName ?? "Phase35 Dummy",
      mobile,
      area: PALGHAR_AREA,
      pincode: PALGHAR_PINCODE,
      address_line: ADDRESS,
      preferred_language: lang,
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
      is_whatsapp_verified: true,
    })
    .select("*")
    .single();
  if (cErr || !customer) throw new Error(cErr?.message ?? "customer insert failed");
  ids.customerId = customer.id;
  ids.mobile = mobile;

  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const { data: sr, error: sErr } = await supabase
    .from("service-request")
    .insert({
      original_message: "phase35 dummy",
      service_type: SERVICE_TYPE,
      preferred_time_slot: "10:00-12:00",
      area: PALGHAR_AREA,
      pincode: PALGHAR_PINCODE,
      address: ADDRESS,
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
  ids.srId = sr.id;

  const { data: conv, error: convErr } = await supabase
    .from("whatsapp_conversations")
    .insert({
      whatsapp_mobile: mobile,
      customer_id: customer.id,
      preferred_language: lang,
      state: "worker_assignment",
      service_request_id: sr.id,
      context: { phase: "worker_matching_pending", service_request_id: sr.id },
    })
    .select("id")
    .single();
  if (convErr || !conv) throw new Error(convErr?.message ?? "conversation insert failed");
  ids.conversationIds.push(conv.id);

  await supabase.from("workers").update({ is_available: true }).in("id", workerIds);

  const created = await createWorkerOffersForBatch(supabase, {
    serviceRequestId: sr.id,
    workerIds,
    batchNumber: 1,
  });
  const offer = created.offers[0];
  if (!offer) throw new Error(created.error ?? "no offer created");
  ids.offerIds = created.offers.map((o) => o.id);

  await supabase
    .from("worker_service_offers")
    .update({ expires_at: new Date(Date.now() + 20 * 60 * 1000).toISOString() })
    .eq("id", offer.id);

  const accepted = await acceptWorkerOffer(supabase, {
    offerId: offer.id,
    workerId: offer.worker_id,
    channel: "app",
  });
  if (!accepted.ok || !accepted.bookingId) {
    throw new Error(accepted.error ?? "accept failed");
  }
  ids.bookingId = accepted.bookingId;

  await finalizeBookingAfterWorkerAccept(supabase, {
    serviceRequestId: sr.id,
    bookingId: accepted.bookingId,
    workerId: accepted.workerId,
  });

  await collectFixtureIds(supabase, ids);

  return {
    ids,
    customer,
    sr,
    mobile,
    worker: winner,
    workers,
    otherWorker: workers[1] ?? null,
    offer,
    otherOffers: created.offers.slice(1),
    bookingId: accepted.bookingId,
    workerId: accepted.workerId,
    acceptResult: accepted,
    serviceType: SERVICE_TYPE,
  };
}
