/**
 * Phase 4A WhatsApp booking flow tests — WHATSAPP_MOCK_SEND=true (no live Meta).
 *
 * Usage:
 *   node scripts/test-whatsapp-booking-flow.mjs
 *   node scripts/test-whatsapp-booking-flow.mjs http://localhost:3000
 */

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const baseUrl = process.argv[2] ?? "http://localhost:3000";
const envPath = resolve(process.cwd(), ".env.local");

function loadEnv() {
  try {
    const raw = readFileSync(envPath, "utf8");
    for (const line of raw.split("\n")) {
      const match = line.match(/^([^#=]+)=(.*)$/);
      if (match) {
        let value = match[2].trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        process.env[match[1].trim()] = value;
      }
    }
  } catch {
    console.warn("No .env.local found");
  }
}

loadEnv();
process.env.WHATSAPP_MOCK_SEND = "true";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function supabaseClient() {
  if (!supabaseUrl || !serviceKey) return null;
  return createClient(supabaseUrl, serviceKey);
}

function buildPayload(messageId, from, body) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA_TEST",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550000000",
                phone_number_id: "PHONE_TEST",
              },
              contacts: [{ profile: { name: "Test User" }, wa_id: from }],
              messages: [
                {
                  from,
                  id: messageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: "text",
                  text: { body },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

async function postWebhook(from, body, messageId = `wamid.p4a.${Date.now()}.${Math.random()}`) {
  const res = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildPayload(messageId, from, body)),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, json, messageId };
}

async function getConversation(mobile) {
  const sb = supabaseClient();
  if (!sb) return null;
  const { data } = await sb
    .from("whatsapp_conversations")
    .select("*")
    .eq("whatsapp_mobile", mobile)
    .maybeSingle();
  return data;
}

async function getCustomer(mobile) {
  const sb = supabaseClient();
  if (!sb) return null;
  const { data } = await sb
    .from("customers")
    .select("*")
    .eq("mobile", mobile)
    .maybeSingle();
  return data;
}

async function getServiceRequest(id) {
  const sb = supabaseClient();
  if (!sb || !id) return null;
  const { data } = await sb.from("service-request").select("*").eq("id", id).maybeSingle();
  return data;
}

async function countProcessedEvents(messageId) {
  const sb = supabaseClient();
  if (!sb) return 0;
  const { count } = await sb
    .from("whatsapp_processed_events")
    .select("message_id", { count: "exact", head: true })
    .eq("message_id", messageId);
  return count ?? 0;
}

const HOMIGO_SERVICE_NAMES = [
  "AC Technician",
  "Electrician",
  "Plumber",
  "Carpenter",
  "Motor Technician",
];

async function fetchServices() {
  const sb = supabaseClient();
  if (!sb) return [];

  const primary = await sb.from("services").select("id, name").eq("is_active", true).order("name");
  const namedRows = (primary.data ?? []).filter(
    (s) => typeof s.name === "string" && s.name.trim().length > 0,
  );
  if (!primary.error && namedRows.length) {
    return namedRows.map((s) => ({ id: s.id, name: s.name }));
  }

  const fallback = await sb
    .from("services")
    .select("id, service_name")
    .eq("is_active", true)
    .order("service_name");

  return (fallback.data ?? []).map((s) => ({
    id: s.id,
    name: s.service_name,
  }));
}

function filterHomigoServices(services) {
  const byName = new Map(services.map((s) => [s.name.toLowerCase(), s]));
  return HOMIGO_SERVICE_NAMES.map((name) => byName.get(name.toLowerCase())).filter(Boolean);
}

async function cleanupTestMobile(mobile) {
  const sb = supabaseClient();
  if (!sb) return;

  const { data: conv } = await sb
    .from("whatsapp_conversations")
    .select("service_request_id, customer_id, booking_id")
    .eq("whatsapp_mobile", mobile)
    .maybeSingle();

  if (conv?.booking_id) {
    await sb.from("booking").delete().eq("id", conv.booking_id);
  }
  if (conv?.service_request_id) {
    await sb.from("worker_service_offers").delete().eq("service_request_id", conv.service_request_id);
    await sb.from("service-request").delete().eq("id", conv.service_request_id);
  }

  await sb.from("whatsapp_processed_events").delete().eq("whatsapp_mobile", mobile);
  await sb.from("whatsapp_conversations").delete().eq("whatsapp_mobile", mobile);

  const { data: customer } = await sb
    .from("customers")
    .select("id")
    .eq("mobile", mobile)
    .maybeSingle();

  if (customer?.id) {
    const { data: srs } = await sb
      .from("service-request")
      .select("id")
      .eq("customer_id", customer.id);
    for (const sr of srs ?? []) {
      await sb.from("worker_service_offers").delete().eq("service_request_id", sr.id);
      await sb.from("booking").delete().eq("sevice_request_id", sr.id);
    }
    const { data: bookings } = await sb
      .from("booking")
      .select("id, sevice_request_id")
      .eq("customer_id", customer.id);
    for (const row of bookings ?? []) {
      if (row.sevice_request_id) {
        await sb.from("worker_service_offers").delete().eq("service_request_id", row.sevice_request_id);
        await sb.from("service-request").delete().eq("id", row.sevice_request_id);
      }
      await sb.from("booking").delete().eq("id", row.id);
    }
    await sb.from("service-request").delete().eq("customer_id", customer.id);
    await sb.from("customers").delete().eq("id", customer.id);
  }
}

async function onboardToServiceSelection(mobile, langCode = "3") {
  await postWebhook(mobile, "hello", `wamid.p4a.greet.${mobile}.${Date.now()}`);
  await postWebhook(mobile, langCode, `wamid.p4a.lang.${mobile}.${Date.now()}`);
  await postWebhook(mobile, "1", `wamid.p4a.book.${mobile}.${Date.now()}`);
  return getConversation(mobile);
}

async function selectService(mobile, serviceIndex) {
  return postWebhook(mobile, String(serviceIndex), `wamid.p4a.svc.${mobile}.${Date.now()}`);
}

async function confirmPendingAddress(mobile) {
  const conv = await getConversation(mobile);
  const phase = conv?.context?.phase;
  if (phase === "confirm_saved_address" || phase === "confirm_captured_address") {
    await postWebhook(mobile, "1", `wamid.p4a.confirm.${mobile}.${Date.now()}`);
    return true;
  }
  return false;
}

async function completeProfileForBooking(mobile) {
  if (await confirmPendingAddress(mobile)) return;

  const conv = await getConversation(mobile);
  if (conv?.context?.phase === "address_fields" || conv?.state === "pincode_collection") {
    await postWebhook(mobile, "401404", `wamid.p4a.pin.${mobile}.${Date.now()}`);
    await postWebhook(mobile, "Palghar", `wamid.p4a.city.${mobile}.${Date.now()}`);
    await postWebhook(mobile, "Palghar", `wamid.p4a.area.${mobile}.${Date.now()}`);
    await postWebhook(mobile, "12", `wamid.p4a.flat.${mobile}.${Date.now()}`);
    await postWebhook(mobile, "Sample Society", `wamid.p4a.bldg.${mobile}.${Date.now()}`);
    await postWebhook(mobile, "1", `wamid.p4a.addrconfirm.${mobile}.${Date.now()}`);
    return;
  }

  await postWebhook(mobile, "Palghar", `wamid.p4a.area.${mobile}.${Date.now()}`);
  await postWebhook(mobile, "401404", `wamid.p4a.pin.${mobile}.${Date.now()}`);
  await postWebhook(mobile, "Flat 12, Sample Society", `wamid.p4a.addr.${mobile}.${Date.now()}`);
  await confirmPendingAddress(mobile);
}

/** @deprecated use completeProfileForBooking */
async function completeDetails(mobile) {
  return completeProfileForBooking(mobile);
}

async function selectTomorrow(mobile) {
  return postWebhook(mobile, "2", `wamid.p4a.date.${mobile}.${Date.now()}`);
}

async function selectValidSlot(mobile, slot = "3") {
  return postWebhook(mobile, slot, `wamid.p4a.slot.${mobile}.${Date.now()}`);
}

function tomorrowIso() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

async function run() {
  console.log(`Phase 4A booking flow tests at ${baseUrl}\n`);

  if (!supabaseUrl || !serviceKey) {
    console.error("SUPABASE_SERVICE_ROLE_KEY and NEXT_PUBLIC_SUPABASE_URL required.\n");
    process.exit(1);
  }

  const services = await fetchServices();
  const homigoServices = filterHomigoServices(services);
  if (homigoServices.length === 0) {
    console.error("No Homigo booking services in public.services — run npm run seed:homigo:booking first.\n");
    process.exit(1);
  }

  const testMobile = `91999${String(Date.now()).slice(-7)}`;
  const existingMobile = `91998${String(Date.now()).slice(-7)}`;
  let tempRateCardId = null;
  let tempRateCardServiceId = null;

  // A. New customer greeting
  {
    await cleanupTestMobile(testMobile);
    const { ok } = await postWebhook(testMobile, "hi");
    const conv = await getConversation(testMobile);
    log(
      "A. New customer greeting",
      ok && conv?.state === "language_selection" && conv?.context?.whatsapp_onboarding_started === true,
      `state=${conv?.state}`,
    );
  }

  // B. Language selection
  {
    await cleanupTestMobile(testMobile);
    const conv = await onboardToServiceSelection(testMobile, "3");
    const customer = await getCustomer(testMobile);
    log(
      "B. Language selection",
      conv?.state === "service_selection" &&
        conv?.context?.phase === "ready" &&
        customer?.preferred_language === "en" &&
        Array.isArray(conv?.context?.service_menu) &&
        conv.context.service_menu.length > 0,
      `lang=${customer?.preferred_language} menu=${conv?.context?.service_menu?.length ?? 0}`,
    );
  }

  // C. Homigo service menu (5 services max, canonical order)
  {
    await cleanupTestMobile(testMobile);
    const conv = await onboardToServiceSelection(testMobile);
    const menu = conv?.context?.service_menu ?? [];
    const matchesHomigo =
      menu.length === homigoServices.length &&
      menu.every((m, i) => m.id === homigoServices[i].id && m.name === homigoServices[i].name);
    log(
      "C. Homigo service menu (5 services)",
      matchesHomigo,
      `menu=${menu.length} homigo=${homigoServices.length}`,
    );
  }

  // D. Invalid service selection
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    const { ok } = await postWebhook(testMobile, "999");
    const conv = await getConversation(testMobile);
    log(
      "D. Invalid service selection",
      ok && conv?.state === "service_selection" && !conv?.context?.service_id,
      `state=${conv?.state}`,
    );
  }

  // E. Valid service selection
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    const conv = await getConversation(testMobile);
    log(
      "E. Valid service selection",
      conv?.context?.service_id === homigoServices[0].id &&
        conv?.context?.service_name === homigoServices[0].name,
      `service=${conv?.context?.service_name}`,
    );
  }

  // F. Missing customer details collection
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    const conv = await getConversation(testMobile);
    log(
      "F. Missing details → collection state",
      conv?.state === "address_collection" && conv?.context?.collecting_field === "area",
      `state=${conv?.state} field=${conv?.context?.collecting_field}`,
    );
  }

  // F2. Area + pincode → full address, never language selection
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "Palghar", `wamid.p4a.area2.${testMobile}.${Date.now()}`);
    await postWebhook(testMobile, "401404", `wamid.p4a.pin2.${testMobile}.${Date.now()}`);
    const conv = await getConversation(testMobile);
    log(
      "F2. Pincode → full address (not language)",
      conv?.state === "address_collection" &&
        conv?.context?.collecting_field === "address_line" &&
        conv?.state !== "language_selection" &&
        Boolean(conv?.context?.language_confirmed_at),
      `state=${conv?.state} field=${conv?.context?.collecting_field}`,
    );
  }

  // G. Date selection
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await completeDetails(testMobile);
    const conv = await getConversation(testMobile);
    log(
      "G. Date selection prompt",
      conv?.state === "date_selection",
      `state=${conv?.state}`,
    );
  }

  // H. Reject past date
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await completeDetails(testMobile);
    const { ok } = await postWebhook(testMobile, "01-01-2020");
    const conv = await getConversation(testMobile);
    log(
      "H. Reject past date",
      ok && conv?.state === "date_selection",
      `state=${conv?.state}`,
    );
  }

  // I. Valid 2-hour slot
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await completeDetails(testMobile);
    await selectTomorrow(testMobile);
    await selectValidSlot(testMobile, "3");
    const conv = await getConversation(testMobile);
    log(
      "I. Valid 2-hour slot",
      conv?.context?.preferred_time_slot === "12:00-14:00",
      `slot=${conv?.context?.preferred_time_slot}`,
    );
  }

  // J. Invalid slot
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await completeDetails(testMobile);
    await selectTomorrow(testMobile);
    const { ok } = await postWebhook(testMobile, "99");
    const conv = await getConversation(testMobile);
    log(
      "J. Invalid slot",
      ok && conv?.state === "slot_selection",
      `state=${conv?.state}`,
    );
  }

  // K. No rate card → graceful response
  {
    await cleanupTestMobile(testMobile);
    const sb = supabaseClient();
    const serviceId = homigoServices[0].id;
    const { data: activeCards } = await sb
      .from("service_rate_cards")
      .select("id")
      .eq("service_id", serviceId)
      .eq("is_active", true);

    for (const card of activeCards ?? []) {
      await sb.from("service_rate_cards").update({ is_active: false }).eq("id", card.id);
    }

    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await completeDetails(testMobile);
    await selectTomorrow(testMobile);
    await selectValidSlot(testMobile);
    const conv = await getConversation(testMobile);
    const sr = await getServiceRequest(conv?.service_request_id);
    log(
      "K. No rate card → graceful",
      conv?.state === "service_selection" &&
        conv?.context?.phase === "rate_unavailable" &&
        sr?.id &&
        sr.rate_card_accepted === false,
      `state=${conv?.state} sr=${sr?.id ? "yes" : "no"}`,
    );

    for (const card of activeCards ?? []) {
      await sb.from("service_rate_cards").update({ is_active: true }).eq("id", card.id);
    }
  }

  // L+M+N — seed temp rate card, quote displayed, accept
  {
    const rateMobile = "919999777002";
    await cleanupTestMobile(rateMobile);
    tempRateCardServiceId = homigoServices[0].id;

    const sb = supabaseClient();
    const { data: card } = await sb
      .from("service_rate_cards")
      .insert({
        service_id: tempRateCardServiceId,
        base_amount: 500,
        lead_charge: 50,
        platform_commission: 100,
        worker_earning: 450,
        is_active: true,
        notes: "Phase 4A test — safe to delete",
      })
      .select("id")
      .single();
    tempRateCardId = card?.id ?? null;

    await onboardToServiceSelection(rateMobile);
    await selectService(rateMobile, 1);
    await completeDetails(rateMobile);
    await selectTomorrow(rateMobile);
    await selectValidSlot(rateMobile);

    let conv = await getConversation(rateMobile);
    const srBeforeAccept = await getServiceRequest(conv?.service_request_id);

    log(
      "L. Temp rate card seeded",
      Boolean(tempRateCardId),
      `card=${tempRateCardId ? "yes" : "no"}`,
    );

    log(
      "M. Rate card displayed",
      conv?.state === "rate_card_confirmation" &&
        Boolean(conv?.context?.rate_card_id) &&
        srBeforeAccept?.rate_card_sent === true,
      `state=${conv?.state}`,
    );

    await postWebhook(rateMobile, "1", `wamid.p4a.accept.${rateMobile}.${Date.now()}`);
    conv = await getConversation(rateMobile);
    const sr = await getServiceRequest(conv?.service_request_id);

    log(
      "N. Rate card accept",
      conv?.state === "completed" &&
        conv?.context?.phase === "booking_closed" &&
        sr?.rate_card_accepted === true,
      `state=${conv?.state} accepted=${sr?.rate_card_accepted}`,
    );

    await cleanupTestMobile(rateMobile);
    if (tempRateCardId) {
      await sb.from("service_rate_cards").delete().eq("id", tempRateCardId);
      tempRateCardId = null;
    }
  }

  // O. Rate card reject
  {
    const rejectMobile = "919999777003";
    await cleanupTestMobile(rejectMobile);

    const sb = supabaseClient();
    const { data: card } = await sb
      .from("service_rate_cards")
      .insert({
        service_id: homigoServices[0].id,
        base_amount: 400,
        lead_charge: 40,
        platform_commission: 80,
        worker_earning: 360,
        is_active: true,
        notes: "Phase 4A reject test",
      })
      .select("id")
      .single();

    await onboardToServiceSelection(rejectMobile);
    await selectService(rejectMobile, 1);
    await completeDetails(rejectMobile);
    await selectTomorrow(rejectMobile);
    await selectValidSlot(rejectMobile);
    const convBefore = await getConversation(rejectMobile);
    const srId = convBefore?.service_request_id;
    await postWebhook(rejectMobile, "3", `wamid.p4a.reject.${rejectMobile}.${Date.now()}`);

    const conv = await getConversation(rejectMobile);
    const sr = await getServiceRequest(srId);

    log(
      "O. Rate card reject",
      conv?.state === "service_selection" &&
        conv?.context?.phase === "ready" &&
        sr?.rate_card_accepted === false &&
        sr?.status === "cancelled",
      `state=${conv?.state} sr_status=${sr?.status}`,
    );

    await cleanupTestMobile(rejectMobile);
    if (card?.id) await sb.from("service_rate_cards").delete().eq("id", card.id);
  }

  // P. Duplicate inbound message ID
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    const msgId = `wamid.p4a.dup.${Date.now()}`;
    await postWebhook(testMobile, "999", msgId);
    const before = await countProcessedEvents(msgId);
    await postWebhook(testMobile, "999", msgId);
    const after = await countProcessedEvents(msgId);
    log(
      "P. Duplicate message ID",
      before === 1 && after === 1,
      `events=${after}`,
    );
  }

  // Q. Existing customer + hi on service_selection → keep language, restart at service
  {
    await cleanupTestMobile(existingMobile);
    const sb = supabaseClient();

    const { data: customer } = await sb
      .from("customers")
      .insert({
        name: "Existing P4A",
        mobile: existingMobile,
        area: "Baner",
        pincode: "411045",
        address_line: "Existing Address",
        preferred_language: "en",
        is_whatsapp_verified: true,
        source: "admin",
        status: "active",
        subscription_status: "free",
      })
      .select("*")
      .single();

    await sb.from("whatsapp_conversations").insert({
      whatsapp_mobile: existingMobile,
      customer_id: customer.id,
      preferred_language: "en",
      state: "service_selection",
      context: { phase: "ready", service_menu: services.map((s, i) => ({ index: i + 1, id: s.id, name: s.name })) },
    });

    const { ok } = await postWebhook(existingMobile, "hi");
    const conv = await getConversation(existingMobile);

    log(
      "Q. Existing customer + hi → keep language, service menu",
      ok &&
        conv?.state === "service_selection" &&
        conv?.state !== "language_selection" &&
        !conv?.context?.service_id &&
        customer?.preferred_language === "en",
      `state=${conv?.state}`,
    );

    await cleanupTestMobile(existingMobile);
  }

  // Intelligent conversation A–G
  {
    await cleanupTestMobile(testMobile);
    await postWebhook(testMobile, "Hi", `wamid.int.a.hi.${Date.now()}`);
    await postWebhook(testMobile, "1", `wamid.int.a.lang.${Date.now()}`);
    await postWebhook(testMobile, "Palghar 401404", `wamid.int.a.loc.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "INT-A. Language persisted, area+pin extracted, not language_selection",
      conv?.state !== "language_selection" &&
        customer?.preferred_language === "mr" &&
        Boolean(conv?.context?.language_confirmed_at) &&
        /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        (conv?.state === "address_collection" ||
          conv?.state === "service_selection" ||
          conv?.context?.collecting_field === "address_line"),
      `state=${conv?.state} lang=${customer?.preferred_language} area=${customer?.area} pin=${customer?.pincode}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(
      testMobile,
      "Flat 302, Sai Heights, Sector 15, Palghar, Navi Mumbai 401404",
      `wamid.int.b.addr.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "INT-B. Full address skips area/pincode/address questions",
      conv?.state !== "language_selection" &&
        conv?.context?.collecting_field !== "area" &&
        conv?.context?.collecting_field !== "pincode" &&
        conv?.context?.collecting_field !== "address_line" &&
        /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        /sai heights/i.test(customer?.address_line ?? ""),
      `state=${conv?.state} field=${conv?.context?.collecting_field}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await postWebhook(
      testMobile,
      "Palghar 401404, electrician tomorrow morning",
      `wamid.int.c.multi.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "INT-C. Multi-field extract asks only missing address",
      /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        /electric/i.test(conv?.context?.service_name ?? "") &&
        conv?.context?.service_date &&
        conv?.context?.preferred_time_slot === "08:00-10:00" &&
        conv?.context?.collecting_field === "address_line" &&
        conv?.state !== "language_selection",
      `service=${conv?.context?.service_name} date=${conv?.context?.service_date} slot=${conv?.context?.preferred_time_slot} field=${conv?.context?.collecting_field}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(
      testMobile,
      "I need a plumber tomorrow at 10 AM.",
      `wamid.int.d.ooo.${Date.now()}`,
    );
    let conv = await getConversation(testMobile);
    if (conv?.context?.phase === "confirm_service_change") {
      await postWebhook(testMobile, "1", `wamid.int.d.confirm.${Date.now()}`);
      conv = await getConversation(testMobile);
    }
    const customer = await getCustomer(testMobile);
    log(
      "INT-D. Out-of-order service/date/time still asks location",
      /plumber/i.test(conv?.context?.service_name ?? "") &&
        conv?.context?.service_date &&
        conv?.context?.preferred_time_slot === "10:00-12:00" &&
        (conv?.context?.collecting_field === "area" ||
          conv?.state === "address_collection" ||
          conv?.state === "pincode_collection") &&
        conv?.state !== "language_selection" &&
        (customer?.area === "pending" || !customer?.area || customer?.pincode === "pending"),
      `service=${conv?.context?.service_name} slot=${conv?.context?.preferred_time_slot} field=${conv?.context?.collecting_field}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "Palghar 40120", `wamid.int.e.badpin.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "INT-E. Invalid pincode asks only pin, keeps language/service/area",
      /palghar/i.test(customer?.area ?? "") &&
        (customer?.pincode === "pending" || customer?.pincode !== "41021") &&
        conv?.state === "pincode_collection" &&
        conv?.state !== "language_selection" &&
        Boolean(conv?.context?.language_confirmed_at) &&
        Boolean(conv?.context?.service_id),
      `state=${conv?.state} area=${customer?.area} pin=${customer?.pincode}`,
    );
  }

  {
    const savedMobile = "919999777088";
    await cleanupTestMobile(savedMobile);
    const sb = supabaseClient();
    await sb.from("customers").insert({
      name: "Saved Address User",
      mobile: savedMobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 1, Saved Society",
      preferred_language: "mr",
      is_whatsapp_verified: true,
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
    });

    await postWebhook(savedMobile, "hi", `wamid.int.f.hi.${Date.now()}`);
    await selectService(savedMobile, 1);
    let conv = await getConversation(savedMobile);
    if (conv?.context?.phase !== "confirm_saved_address") {
      await postWebhook(savedMobile, "Palghar 401404", `wamid.int.f.loc.${Date.now()}`);
      conv = await getConversation(savedMobile);
    }
    const showedConfirm = conv?.context?.phase === "confirm_saved_address";
    await postWebhook(savedMobile, "हो, तोच address वापरा.", `wamid.int.f.yes.${Date.now()}`);
    conv = await getConversation(savedMobile);
    log(
      "INT-F. Saved address yes in Marathi, no language reset",
      showedConfirm &&
        conv?.state !== "language_selection" &&
        conv?.state === "date_selection" &&
        Boolean(conv?.context?.language_confirmed_at),
      `confirm=${showedConfirm} state=${conv?.state}`,
    );
    await cleanupTestMobile(savedMobile);
  }

  {
    const rateMobile = "919999777004";
    await cleanupTestMobile(rateMobile);
    const sb = supabaseClient();
    const { data: card } = await sb
      .from("service_rate_cards")
      .insert({
        service_id: homigoServices[0].id,
        base_amount: 500,
        lead_charge: 50,
        platform_commission: 100,
        worker_earning: 450,
        is_active: true,
        notes: "Intent test G — safe to delete",
      })
      .select("id")
      .single();

    await onboardToServiceSelection(rateMobile);
    await selectService(rateMobile, 1);
    await completeDetails(rateMobile);
    await selectTomorrow(rateMobile);
    await selectValidSlot(rateMobile);
    await postWebhook(rateMobile, "हो करा", `wamid.int.g.accept.${Date.now()}`);
    const conv = await getConversation(rateMobile);
    const sr = await getServiceRequest(conv?.service_request_id);
    log(
      "INT-G. Rate card हो करा accepts, no language question",
      conv?.state === "completed" &&
        conv?.state !== "language_selection" &&
        sr?.rate_card_accepted === true,
      `state=${conv?.state} accepted=${sr?.rate_card_accepted}`,
    );
    await cleanupTestMobile(rateMobile);
    if (card?.id) await sb.from("service_rate_cards").delete().eq("id", card.id);
  }

  // Address validation — specific area + 6-digit pin + visit address
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "Flat 302 Sai Heights Navi Mumbai", `wamid.addr.1.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-1. Navi Mumbai without pin/area is incomplete",
      conv?.state !== "language_selection" &&
        conv?.state !== "date_selection" &&
        (conv?.context?.collecting_field === "area" ||
          conv?.context?.collecting_field === "pincode" ||
          conv?.state === "address_collection" ||
          conv?.state === "pincode_collection") &&
        !/^navi mumbai$/i.test(customer?.area ?? ""),
      `state=${conv?.state} field=${conv?.context?.collecting_field} area=${customer?.area}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "Flat 302 Sai Heights Palghar", `wamid.addr.2.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-2. Palghar without pin asks only pincode",
      /palghar/i.test(customer?.area ?? "") &&
        (customer?.pincode === "pending" || !customer?.pincode) &&
        conv?.state === "pincode_collection" &&
        conv?.state !== "language_selection",
      `state=${conv?.state} area=${customer?.area} pin=${customer?.pincode}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(
      testMobile,
      "Flat 302 Sai Heights Navi Mumbai 401404",
      `wamid.addr.3.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-3. Valid pin + broad city asks specific locality",
      customer?.pincode === "401404" &&
        !/^navi mumbai$/i.test(customer?.area ?? "") &&
        (conv?.context?.collecting_field === "area" || conv?.state === "address_collection") &&
        conv?.state !== "date_selection" &&
        conv?.state !== "language_selection",
      `state=${conv?.state} area=${customer?.area} pin=${customer?.pincode}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(
      testMobile,
      "Flat 302 Sai Heights Palghar 401404",
      `wamid.addr.4.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-4. Specific area + pin + visit address is valid",
      /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        /sai heights/i.test(customer?.address_line ?? "") &&
        conv?.context?.collecting_field !== "area" &&
        conv?.context?.collecting_field !== "pincode" &&
        conv?.context?.collecting_field !== "address_line" &&
        conv?.state !== "language_selection",
      `state=${conv?.state} area=${customer?.area} pin=${customer?.pincode}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "Palghar 40120", `wamid.addr.5.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-5. Invalid 5-digit pin asks only pin",
      /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode !== "41021" &&
        conv?.state === "pincode_collection" &&
        conv?.state !== "language_selection",
      `state=${conv?.state} area=${customer?.area} pin=${customer?.pincode}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "Palghar 401404", `wamid.addr.6.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-6. Area+pin without visit address asks full address",
      /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        conv?.context?.collecting_field === "address_line" &&
        conv?.state !== "language_selection",
      `state=${conv?.state} field=${conv?.context?.collecting_field}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await postWebhook(
      testMobile,
      "Flat 302 Sai Heights Palghar 401404, electrician tomorrow morning",
      `wamid.addr.7.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-7. Full address plus service/date/time extracted",
      /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        /sai heights/i.test(customer?.address_line ?? "") &&
        /electric/i.test(conv?.context?.service_name ?? "") &&
        Boolean(conv?.context?.service_date) &&
        conv?.context?.preferred_time_slot === "08:00-10:00" &&
        conv?.context?.collecting_field !== "address_line" &&
        conv?.context?.collecting_field !== "area" &&
        conv?.context?.collecting_field !== "pincode" &&
        conv?.state !== "language_selection",
      `state=${conv?.state} service=${conv?.context?.service_name} field=${conv?.context?.collecting_field}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "qbcd", `wamid.addr.8.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-8. qbcd is rejected as address/area",
      !/qbcd/i.test(customer?.area ?? "") &&
        conv?.state !== "date_selection" &&
        conv?.state !== "language_selection" &&
        (conv?.state === "address_collection" || conv?.state === "pincode_collection"),
      `state=${conv?.state} area=${customer?.area}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "1234", `wamid.addr.9.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-9. 1234 is not accepted as address or pincode",
      customer?.pincode !== "1234" &&
        conv?.state !== "date_selection" &&
        conv?.state !== "language_selection",
      `state=${conv?.state} pin=${customer?.pincode} area=${customer?.area}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "123456", `wamid.addr.10.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-10. 123456 is not a complete address",
      conv?.state !== "date_selection" &&
        conv?.state !== "rate_card_confirmation" &&
        customer?.pincode !== "123456" &&
        (conv?.context?.collecting_field === "area" ||
          conv?.context?.collecting_field === "address_line" ||
          conv?.context?.collecting_field === "pincode" ||
          conv?.state === "address_collection" ||
          conv?.state === "pincode_collection"),
      `state=${conv?.state} field=${conv?.context?.collecting_field} pin=${customer?.pincode}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "Palghar", `wamid.addr.11.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-11. Palghar asks for pincode, not full reset",
      /palghar/i.test(customer?.area ?? "") &&
        conv?.state === "pincode_collection" &&
        conv?.state !== "language_selection",
      `state=${conv?.state} area=${customer?.area}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(
      testMobile,
      "Flat 302 Sai Heights, Sector 15, Palghar, Navi Mumbai 401404",
      `wamid.addr.12.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "ADDR-12. Sector 15 Palghar full address accepted",
      /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        conv?.context?.collecting_field !== "area" &&
        conv?.context?.collecting_field !== "pincode" &&
        conv?.context?.collecting_field !== "address_line" &&
        conv?.state !== "language_selection",
      `state=${conv?.state} area=${customer?.area} pin=${customer?.pincode}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "403,10g1, ib 401404, palghar", `wamid.addr.13a.${Date.now()}`);
    let conv = await getConversation(testMobile);
    let customer = await getCustomer(testMobile);
    const firstOk =
      /palghar/i.test(customer?.area ?? "") &&
      customer?.pincode === "401404" &&
      !/10g1/i.test(customer?.address_line ?? "") &&
      conv?.state !== "date_selection" &&
      conv?.state !== "worker_assignment" &&
      conv?.state !== "language_selection";
    await postWebhook(testMobile, "403,10", `wamid.addr.13b.${Date.now()}`);
    await postWebhook(testMobile, "403,10, palghar", `wamid.addr.13c.${Date.now()}`);
    await postWebhook(testMobile, "lb", `wamid.addr.13d.${Date.now()}`);
    await postWebhook(testMobile, "401404", `wamid.addr.13e.${Date.now()}`);
    conv = await getConversation(testMobile);
    customer = await getCustomer(testMobile);
    log(
      "ADDR-13. Malformed Palghar fragments do not confirm a complete address",
      firstOk &&
        /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        conv?.state !== "date_selection" &&
        conv?.state !== "worker_assignment" &&
        conv?.state !== "language_selection" &&
        Boolean(conv?.context?.language_confirmed_at),
      `state=${conv?.state} area=${customer?.area} pin=${customer?.pincode} addr=${customer?.address_line}`,
    );
  }

  {
    const prevMobile = "919999777201";
    await cleanupTestMobile(prevMobile);
    const sb = supabaseClient();
    await sb.from("customers").insert({
      name: "Previous Address Yes",
      mobile: prevMobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 302, Sai Heights, Palghar, Navi Mumbai 401404",
      preferred_language: "hi",
      is_whatsapp_verified: true,
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
    });
    await postWebhook(prevMobile, "hi", `wamid.prev.1.hi.${Date.now()}`);
    await selectService(prevMobile, 1);
    let conv = await getConversation(prevMobile);
    if (conv?.context?.phase !== "confirm_saved_address") {
      await postWebhook(prevMobile, "Palghar 401404", `wamid.prev.1.loc.${Date.now()}`);
      conv = await getConversation(prevMobile);
    }
    const askedPrevious = conv?.context?.phase === "confirm_saved_address";
    await postWebhook(prevMobile, "हाँ", `wamid.prev.1.yes.${Date.now()}`);
    conv = await getConversation(prevMobile);
    const customer = await getCustomer(prevMobile);
    log(
      "PREV-1. Returning user हाँ continues without language/address re-ask",
      askedPrevious &&
        conv?.state !== "language_selection" &&
        conv?.state !== "address_collection" &&
        conv?.state !== "pincode_collection" &&
        conv?.context?.phase !== "confirm_saved_address" &&
        /sai heights/i.test(customer?.address_line ?? "") &&
        /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404",
      `confirm=${askedPrevious} state=${conv?.state} phase=${conv?.context?.phase}`,
    );
    await cleanupTestMobile(prevMobile);
  }

  {
    const prevMobile = "919999777202";
    await cleanupTestMobile(prevMobile);
    const sb = supabaseClient();
    await sb.from("customers").insert({
      name: "Previous Address No",
      mobile: prevMobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 302, Sai Heights, Palghar, Navi Mumbai 401404",
      preferred_language: "hi",
      is_whatsapp_verified: true,
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
    });
    await postWebhook(prevMobile, "hi", `wamid.prev.2.hi.${Date.now()}`);
    await selectService(prevMobile, 1);
    let conv = await getConversation(prevMobile);
    if (conv?.context?.phase !== "confirm_saved_address") {
      await postWebhook(prevMobile, "Palghar 401404", `wamid.prev.2.loc.${Date.now()}`);
      conv = await getConversation(prevMobile);
    }
    await postWebhook(prevMobile, "नहीं", `wamid.prev.2.no.${Date.now()}`);
    conv = await getConversation(prevMobile);
    const askedNew = conv?.context?.replacing_saved_address === true;
    await postWebhook(
      prevMobile,
      "Flat 501, ABC Society, Palghar 401404",
      `wamid.prev.2.new.${Date.now()}`,
    );
    conv = await getConversation(prevMobile);
    const customer = await getCustomer(prevMobile);
    log(
      "PREV-2. Returning user नहीं then new complete address continues",
      askedNew &&
        /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        /abc society/i.test(customer?.address_line ?? "") &&
        conv?.state !== "language_selection" &&
        conv?.context?.collecting_field !== "address_line" &&
        conv?.context?.collecting_field !== "area" &&
        conv?.context?.collecting_field !== "pincode",
      `askedNew=${askedNew} state=${conv?.state} area=${customer?.area} pin=${customer?.pincode}`,
    );
    await cleanupTestMobile(prevMobile);
  }

  {
    const prevMobile = "919999777203";
    await cleanupTestMobile(prevMobile);
    const sb = supabaseClient();
    await sb.from("customers").insert({
      name: "Invalid Saved Address",
      mobile: prevMobile,
      area: "pending",
      pincode: "pending",
      address_line: "Flat 302 Sai Heights Navi Mumbai",
      preferred_language: "hi",
      is_whatsapp_verified: true,
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
    });
    await postWebhook(prevMobile, "hi", `wamid.prev.3.hi.${Date.now()}`);
    await selectService(prevMobile, 1);
    await postWebhook(prevMobile, "Palghar 401404", `wamid.prev.3.loc.${Date.now()}`);
    let conv = await getConversation(prevMobile);
    if (conv?.context?.phase !== "confirm_saved_address") {
      log(
        "PREV-3. Invalid saved address हाँ asks missing info, no worker assignment",
        conv?.state !== "language_selection" &&
          conv?.state !== "worker_assignment" &&
          conv?.state !== "rate_card_confirmation" &&
          (conv?.state === "address_collection" ||
            conv?.state === "pincode_collection" ||
            conv?.context?.phase === "confirm_captured_address"),
        `did not offer invalid previous phase=${conv?.context?.phase} state=${conv?.state}`,
      );
    } else {
      await postWebhook(prevMobile, "हाँ", `wamid.prev.3.yes.${Date.now()}`);
      conv = await getConversation(prevMobile);
      log(
        "PREV-3. Invalid saved address हाँ asks missing info, no worker assignment",
        conv?.state !== "language_selection" &&
          conv?.state !== "worker_assignment" &&
          conv?.state !== "date_selection" &&
          conv?.state !== "rate_card_confirmation" &&
          (conv?.state === "address_collection" || conv?.state === "pincode_collection"),
        `state=${conv?.state} field=${conv?.context?.collecting_field}`,
      );
    }
    await cleanupTestMobile(prevMobile);
  }

  {
    const prevMobile = "919999777204";
    await cleanupTestMobile(prevMobile);
    const sb = supabaseClient();
    await sb.from("customers").insert({
      name: "Inconsistent Saved Address",
      mobile: prevMobile,
      area: "Vashi",
      pincode: "400703",
      address_line: "Flat 302, Sai Heights, Vashi, Navi Mumbai 400703",
      preferred_language: "en",
      is_whatsapp_verified: true,
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
    });
    await postWebhook(prevMobile, "hi", `wamid.prev.4.hi.${Date.now()}`);
    await selectService(prevMobile, 1);
    await postWebhook(prevMobile, "Palghar 401404", `wamid.prev.4.loc.${Date.now()}`);
    const conv = await getConversation(prevMobile);
    const customer = await getCustomer(prevMobile);
    log(
      "PREV-4. OOS Vashi saved is not kept; Palghar continues without auto-confirm",
      conv?.state !== "language_selection" &&
        conv?.state !== "worker_assignment" &&
        conv?.state !== "rate_card_confirmation" &&
        conv?.context?.previous_address_confirmed !== true &&
        (conv?.context?.phase === "confirm_address_consistency" ||
          conv?.context?.phase === "confirm_captured_address" ||
          conv?.state === "address_collection" ||
          conv?.state === "pincode_collection" ||
          /palghar/i.test(customer?.area ?? "")),
      `phase=${conv?.context?.phase} state=${conv?.state} area=${customer?.area}`,
    );
    await cleanupTestMobile(prevMobile);
  }

  // Smart conversation layer
  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await postWebhook(
      testMobile,
      "Electrician tomorrow Palghar",
      `wamid.smart.2.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "SMART-2. Service+date+area in one message skips those steps",
      /electric/i.test(conv?.context?.service_name ?? "") &&
        Boolean(conv?.context?.service_id) &&
        Boolean(conv?.context?.service_date) &&
        /palghar/i.test(customer?.area ?? "") &&
        conv?.context?.collecting_field === "pincode" &&
        conv?.state !== "language_selection" &&
        conv?.state !== "service_selection",
      `service=${conv?.context?.service_name} date=${conv?.context?.service_date} field=${conv?.context?.collecting_field} area=${customer?.area}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await completeDetails(testMobile);
    await selectTomorrow(testMobile);
    const before = await getConversation(testMobile);
    const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const pick = names[(new Date().getDay() + 3) % 7];
    await postWebhook(
      testMobile,
      `Actually ${pick} ला पाहिजे`,
      `wamid.smart.6.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    log(
      "SMART-6. Mid-booking date change keeps service and does not restart",
      Boolean(conv?.context?.service_id) &&
        conv?.context?.service_date &&
        conv?.context?.service_date !== before?.context?.service_date &&
        conv?.state !== "language_selection" &&
        conv?.state !== "service_selection",
      `before=${before?.context?.service_date} after=${conv?.context?.service_date} state=${conv?.state}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await completeDetails(testMobile);
    await selectTomorrow(testMobile);
    const before = await getConversation(testMobile);
    await postWebhook(testMobile, "change address", `wamid.smart.7.${Date.now()}`);
    const conv = await getConversation(testMobile);
    log(
      "SMART-7. Change address midway keeps date/service",
      conv?.context?.collecting_field === "address_line" &&
        conv?.context?.replacing_saved_address === true &&
        conv?.context?.service_date === before?.context?.service_date &&
        Boolean(conv?.context?.service_id) &&
        conv?.state !== "language_selection",
      `field=${conv?.context?.collecting_field} date=${conv?.context?.service_date}`,
    );
  }

  {
    const rateMobile = "919999777021";
    await cleanupTestMobile(rateMobile);
    await onboardToServiceSelection(rateMobile);
    await selectService(rateMobile, 1);
    await completeDetails(rateMobile);
    await selectTomorrow(rateMobile);
    await selectValidSlot(rateMobile);
    await postWebhook(rateMobile, "yes", `wamid.smart.8.${Date.now()}`);
    const conv = await getConversation(rateMobile);
    const sr = await getServiceRequest(conv?.service_request_id);
    log(
      "SMART-8. Confirm with yes",
      conv?.state === "completed" && sr?.rate_card_accepted === true,
      `state=${conv?.state} accepted=${sr?.rate_card_accepted}`,
    );
    await cleanupTestMobile(rateMobile);
  }

  {
    const rateMobile = "919999777022";
    await cleanupTestMobile(rateMobile);
    await onboardToServiceSelection(rateMobile);
    await selectService(rateMobile, 1);
    await completeDetails(rateMobile);
    await selectTomorrow(rateMobile);
    await selectValidSlot(rateMobile);
    await postWebhook(rateMobile, "ho", `wamid.smart.9.${Date.now()}`);
    const conv = await getConversation(rateMobile);
    const sr = await getServiceRequest(conv?.service_request_id);
    log(
      "SMART-9. Confirm with ho",
      conv?.state === "completed" && sr?.rate_card_accepted === true,
      `state=${conv?.state} accepted=${sr?.rate_card_accepted}`,
    );
    await cleanupTestMobile(rateMobile);
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await selectService(testMobile, 1);
    await postWebhook(testMobile, "booking cancel kara", `wamid.smart.10.${Date.now()}`);
    const conv = await getConversation(testMobile);
    log(
      "SMART-10. Cancel returns to service menu without language reset",
      conv?.state === "service_selection" &&
        !conv?.context?.service_id &&
        conv?.state !== "language_selection" &&
        Boolean(conv?.context?.language_confirmed_at),
      `state=${conv?.state} service=${conv?.context?.service_id}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await postWebhook(testMobile, "asdfzxcv qwerty", `wamid.smart.11.${Date.now()}`);
    const conv = await getConversation(testMobile);
    log(
      "SMART-11. Unclear message does not overwrite booking context",
      conv?.state === "service_selection" &&
        !conv?.context?.service_id &&
        !conv?.context?.service_date &&
        conv?.state !== "language_selection",
      `state=${conv?.state}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await postWebhook(
      testMobile,
      "प्लंबर उद्या Palghar",
      `wamid.smart.12.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "SMART-12. Marathi mixed message extracts plumber + tomorrow + area",
      /plumber/i.test(conv?.context?.service_name ?? "") &&
        Boolean(conv?.context?.service_date) &&
        /palghar/i.test(customer?.area ?? "") &&
        conv?.state !== "language_selection",
      `service=${conv?.context?.service_name} date=${conv?.context?.service_date} area=${customer?.area}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await postWebhook(
      testMobile,
      "Mala udya maid pahije Palghar madhe, sakali 10 vajta",
      `wamid.smart.14.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "SMART-14. Hinglish maid+date+area+10am keeps date/slot/area, asks only missing",
      Boolean(conv?.context?.service_date) &&
        conv?.context?.preferred_time_slot === "10:00-12:00" &&
        /palghar/i.test(customer?.area ?? "") &&
        conv?.state !== "language_selection" &&
        conv?.state !== "date_selection" &&
        conv?.state !== "slot_selection" &&
        (conv?.state === "service_selection" ||
          conv?.state === "address_collection" ||
          conv?.state === "pincode_collection" ||
          conv?.context?.collecting_field === "area" ||
          conv?.context?.collecting_field === "pincode" ||
          conv?.context?.collecting_field === "address_line"),
      `date=${conv?.context?.service_date} slot=${conv?.context?.preferred_time_slot} area=${customer?.area} state=${conv?.state} field=${conv?.context?.collecting_field}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await postWebhook(testMobile, "same address", `wamid.smart.4b.${Date.now()}`);
    const conv = await getConversation(testMobile);
    log(
      "SMART-4b. Same address with none saved asks for address only",
      conv?.state === "address_collection" &&
        conv?.context?.collecting_field === "address_line" &&
        conv?.state !== "language_selection",
      `state=${conv?.state} field=${conv?.context?.collecting_field}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await postWebhook(testMobile, "Plumber pahije", `wamid.hum.ooo.1.${Date.now()}`);
    await postWebhook(testMobile, "Palghar", `wamid.hum.ooo.2.${Date.now()}`);
    await postWebhook(testMobile, "401404", `wamid.hum.ooo.3.${Date.now()}`);
    await postWebhook(testMobile, "404", `wamid.hum.ooo.4.${Date.now()}`);
    await postWebhook(testMobile, "Taklene", `wamid.hum.ooo.5.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "HUM-16. Out-of-order fragments complete location without repeating language",
      /plumber/i.test(conv?.context?.service_name ?? "") &&
        /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        (String(customer?.flat_number ?? "") === "404" ||
          /404/.test(String(customer?.address_line ?? ""))) &&
        (/taklene/i.test(customer?.building_name ?? "") ||
          /taklene/i.test(customer?.address_line ?? "")) &&
        conv?.state !== "language_selection" &&
        (conv?.context?.phase === "confirm_captured_address" ||
          conv?.state === "date_selection" ||
          conv?.state === "slot_selection" ||
          conv?.state === "rate_card_confirmation" ||
          (conv?.state !== "address_collection" && conv?.state !== "pincode_collection")),
      `state=${conv?.state} area=${customer?.area} pin=${customer?.pincode} flat=${customer?.flat_number} bldg=${customer?.building_name}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await postWebhook(testMobile, "Plumber pahije", `wamid.hum.lb.1.${Date.now()}`);
    await postWebhook(testMobile, "Palghar 401404", `wamid.hum.lb.2.${Date.now()}`);
    await postWebhook(testMobile, "lb, 404", `wamid.hum.lb.3.${Date.now()}`);
    const customer = await getCustomer(testMobile);
    const conv = await getConversation(testMobile);
    log(
      "HUM-10. lb, 404 saves flat 404 and ignores lb",
      (String(customer?.flat_number ?? "") === "404" ||
        /404/.test(String(customer?.address_line ?? "")) ||
        String(conv?.context?.pending_flat_number ?? "") === "404") &&
        !/lb/i.test(customer?.area ?? "") &&
        !/lb/i.test(customer?.building_name ?? "") &&
        conv?.state !== "language_selection",
      `flat=${customer?.flat_number} area=${customer?.area} bldg=${customer?.building_name} state=${conv?.state}`,
    );
    await postWebhook(testMobile, "Taklene", `wamid.hum.lb.4.${Date.now()}`);
    const after = await getCustomer(testMobile);
    const conv2 = await getConversation(testMobile);
    log(
      "HUM-12. Taklene with known area is building",
      (/taklene/i.test(after?.building_name ?? "") ||
        /taklene/i.test(after?.address_line ?? "") ||
        /taklene/i.test(String(conv2?.context?.pending_building_name ?? ""))) &&
        /palghar/i.test(after?.area ?? "") &&
        conv2?.state !== "language_selection",
      `area=${after?.area} bldg=${after?.building_name} state=${conv2?.state}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await postWebhook(testMobile, "Plumber pahije", `wamid.hum.c20.1.${Date.now()}`);
    await postWebhook(testMobile, "404", `wamid.hum.c20.2.${Date.now()}`);
    await postWebhook(testMobile, "Palghar 401404", `wamid.hum.c20.3.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    const locReady =
      /palghar/i.test(customer?.area ?? "") &&
      customer?.pincode === "401404" &&
      (String(customer?.flat_number ?? "") === "404" ||
        String(conv?.context?.pending_flat_number ?? "") === "404");
    log(
      "CASE 20. 404 then Palghar 401404 asks only building",
      locReady &&
        conv?.state === "address_collection" &&
        conv?.state !== "language_selection" &&
        conv?.state !== "pincode_collection" &&
        conv?.state !== "date_selection",
      `state=${conv?.state} area=${customer?.area} pin=${customer?.pincode} flat=${customer?.flat_number} pending=${conv?.context?.pending_flat_number}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await postWebhook(testMobile, "Plumber pahije", `wamid.hum.c17.1.${Date.now()}`);
    await postWebhook(testMobile, "उद्या सकाळी", `wamid.hum.c17.2.${Date.now()}`);
    const conv = await getConversation(testMobile);
    log(
      "CASE 17. date/slot before address is saved, location still asked",
      /plumber/i.test(conv?.context?.service_name ?? "") &&
        Boolean(conv?.context?.service_date) &&
        Boolean(conv?.context?.preferred_time_slot) &&
        conv?.state !== "language_selection" &&
        conv?.state !== "date_selection" &&
        conv?.state !== "slot_selection" &&
        (conv?.state === "address_collection" || conv?.context?.collecting_field === "area"),
      `state=${conv?.state} date=${conv?.context?.service_date} slot=${conv?.context?.preferred_time_slot}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await selectService(testMobile, 3);
    await completeProfileForBooking(testMobile);
    await postWebhook(testMobile, "sakali", `wamid.hum.c18.slot.${Date.now()}`);
    let conv = await getConversation(testMobile);
    const slotSaved = Boolean(conv?.context?.preferred_time_slot);
    await selectTomorrow(testMobile);
    conv = await getConversation(testMobile);
    log(
      "CASE 18. slot before date is kept, date asked, slot not re-asked",
      slotSaved &&
        conv?.state !== "slot_selection" &&
        conv?.state !== "language_selection" &&
        (conv?.state === "rate_card_confirmation" || conv?.state === "completed"),
      `slotSaved=${slotSaved} afterDate=${conv?.state} slot=${conv?.context?.preferred_time_slot}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await postWebhook(
      testMobile,
      "udya sakali plumber pahije Palghar 401404 flat 404 Taklene",
      `wamid.hum.oneshot.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "HUM-17. One-shot plumber+date+slot+location skips known fields",
      /plumber/i.test(conv?.context?.service_name ?? "") &&
        Boolean(conv?.context?.service_date) &&
        Boolean(conv?.context?.preferred_time_slot) &&
        /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        conv?.state !== "language_selection" &&
        (conv?.context?.phase === "confirm_captured_address" ||
          (conv?.state !== "service_selection" && conv?.state !== "address_collection")),
      `state=${conv?.state} date=${conv?.context?.service_date} slot=${conv?.context?.preferred_time_slot} area=${customer?.area}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await selectService(testMobile, 3);
    await completeProfileForBooking(testMobile);
    await selectTomorrow(testMobile);
    await selectValidSlot(testMobile);
    let conv = await getConversation(testMobile);
    const beforeFlat = (await getCustomer(testMobile))?.flat_number;
    if (conv?.state === "rate_card_confirmation") {
      await postWebhook(testMobile, "1", `wamid.hum.rc1.${Date.now()}`);
      conv = await getConversation(testMobile);
      const after = await getCustomer(testMobile);
      log(
        "HUM-18. Rate-card 1 accepts and does not change flat_number",
        conv?.state === "completed" &&
          conv?.state !== "language_selection" &&
          String(after?.flat_number ?? "") === String(beforeFlat ?? ""),
        `state=${conv?.state} flatBefore=${beforeFlat} flatAfter=${after?.flat_number}`,
      );
    } else {
      log(
        "HUM-18. Rate-card 1 accepts and does not change flat_number",
        false,
        `did not reach rate card, state=${conv?.state}`,
      );
    }
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await selectService(testMobile, 3);
    await completeProfileForBooking(testMobile);
    await selectTomorrow(testMobile);
    await selectValidSlot(testMobile);
    let conv = await getConversation(testMobile);
    const before = await getCustomer(testMobile);
    if (conv?.state === "rate_card_confirmation") {
      await postWebhook(testMobile, "Panvel", `wamid.hum.rcpan.${Date.now()}`);
      conv = await getConversation(testMobile);
      const after = await getCustomer(testMobile);
      log(
        "HUM-21. Rate-card Panvel does not mutate location",
        conv?.state === "rate_card_confirmation" &&
          after?.area === before?.area &&
          after?.pincode === before?.pincode &&
          after?.flat_number === before?.flat_number,
        `state=${conv?.state} area=${after?.area}`,
      );
      await postWebhook(testMobile, "haan", `wamid.hum.rchaan.${Date.now()}`);
      conv = await getConversation(testMobile);
      log(
        "HUM-19. Rate-card haan accepts",
        conv?.state === "completed" && conv?.state !== "language_selection",
        `state=${conv?.state}`,
      );
    } else {
      log("HUM-21. Rate-card Panvel does not mutate location", false, `state=${conv?.state}`);
      log("HUM-19. Rate-card haan accepts", false, `state=${conv?.state}`);
    }
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "1");
    await selectService(testMobile, 3);
    await completeProfileForBooking(testMobile);
    await selectTomorrow(testMobile);
    await selectValidSlot(testMobile);
    let conv = await getConversation(testMobile);
    if (conv?.state === "rate_card_confirmation") {
      await postWebhook(testMobile, "करा", `wamid.hum.rckara.${Date.now()}`);
      conv = await getConversation(testMobile);
      log(
        "HUM-20. Rate-card करा accepts without language reset",
        conv?.state === "completed" && conv?.state !== "language_selection",
        `state=${conv?.state}`,
      );
    } else {
      log("HUM-20. Rate-card करा accepts without language reset", false, `state=${conv?.state}`);
    }
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile);
    await postWebhook(testMobile, "Navi Mumbai 410221", `wamid.hum.broad.${Date.now()}`);
    const customer = await getCustomer(testMobile);
    const conv = await getConversation(testMobile);
    log(
      "HUM-7. Navi Mumbai is not saved as specific area",
      !/^navi mumbai$/i.test(String(customer?.area ?? "").trim()) &&
        conv?.state !== "language_selection",
      `area=${customer?.area} state=${conv?.state}`,
    );
  }

  function locFlat(customer, conv) {
    return String(customer?.flat_number ?? conv?.context?.pending_flat_number ?? "");
  }
  function locBuilding(customer, conv) {
    return String(customer?.building_name ?? conv?.context?.pending_building_name ?? "");
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await postWebhook(testMobile, "Plumber pahije", `wamid.test1.svc.${Date.now()}`);
    let conv = await getConversation(testMobile);
    const askedAreaPin =
      conv?.state === "address_collection" &&
      (conv?.context?.collecting_field === "area" || conv?.context?.collecting_field === "pincode");
    await postWebhook(testMobile, "404", `wamid.test1.flat.${Date.now()}`);
    conv = await getConversation(testMobile);
    let customer = await getCustomer(testMobile);
    const afterFlat =
      locFlat(customer, conv) === "404" &&
      conv?.state === "address_collection" &&
      conv?.state !== "language_selection" &&
      (conv?.context?.collecting_field === "area" || conv?.context?.collecting_field === "pincode");
    await postWebhook(testMobile, "Palghar 401404", `wamid.test1.areapin.${Date.now()}`);
    conv = await getConversation(testMobile);
    customer = await getCustomer(testMobile);
    const afterAreaPin =
      /palghar/i.test(customer?.area ?? "") &&
      customer?.pincode === "401404" &&
      locFlat(customer, conv) === "404" &&
      conv?.state === "address_collection" &&
      conv?.context?.collecting_field === "address_line" &&
      conv?.state !== "date_selection";
    await postWebhook(testMobile, "Taklene", `wamid.test1.bldg.${Date.now()}`);
    conv = await getConversation(testMobile);
    customer = await getCustomer(testMobile);
    log(
      "TEST 1. Fragment address 404 → Palghar 401404 → Taklene goes to date",
      askedAreaPin &&
        afterFlat &&
        afterAreaPin &&
        locBuilding(customer, conv).toLowerCase().includes("taklene") &&
        (conv?.state === "date_selection" ||
          conv?.context?.phase === "confirm_captured_address") &&
        conv?.state !== "language_selection",
      `asked=${askedAreaPin} afterFlat=${afterFlat} afterAreaPin=${afterAreaPin} state=${conv?.state} flat=${locFlat(customer, conv)} bldg=${locBuilding(customer, conv)}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await postWebhook(
      testMobile,
      "Plumber pahije Palghar 401404 flat 404 Taklene",
      `wamid.test2.oneshot.${Date.now()}`,
    );
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "TEST 2. One-shot plumber+address skips extra address questions",
      /plumber/i.test(conv?.context?.service_name ?? "") &&
        /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        locFlat(customer, conv) === "404" &&
        locBuilding(customer, conv).toLowerCase().includes("taklene") &&
        conv?.state !== "pincode_collection" &&
        conv?.state !== "language_selection" &&
        (conv?.context?.phase === "confirm_captured_address" ||
          conv?.state === "date_selection" ||
          conv?.state === "slot_selection" ||
          conv?.state === "rate_card_confirmation"),
      `state=${conv?.state} area=${customer?.area} pin=${customer?.pincode} flat=${locFlat(customer, conv)} bldg=${locBuilding(customer, conv)}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await postWebhook(testMobile, "Plumber pahije", `wamid.test3.svc.${Date.now()}`);
    await postWebhook(testMobile, "404", `wamid.test3.flat.${Date.now()}`);
    await postWebhook(testMobile, "Palghar", `wamid.test3.area.${Date.now()}`);
    await postWebhook(testMobile, "401404", `wamid.test3.pin.${Date.now()}`);
    await postWebhook(testMobile, "Taklene", `wamid.test3.bldg.${Date.now()}`);
    const conv = await getConversation(testMobile);
    const customer = await getCustomer(testMobile);
    log(
      "TEST 3. One-field-at-a-time ends with all four address parts",
      locFlat(customer, conv) === "404" &&
        /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        locBuilding(customer, conv).toLowerCase().includes("taklene") &&
        conv?.state !== "language_selection" &&
        (conv?.context?.phase === "confirm_captured_address" || conv?.state !== "address_collection"),
      `flat=${locFlat(customer, conv)} area=${customer?.area} pin=${customer?.pincode} bldg=${locBuilding(customer, conv)} state=${conv?.state}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await postWebhook(testMobile, "Plumber pahije", `wamid.test4.svc.${Date.now()}`);
    await postWebhook(testMobile, "lb, 404", `wamid.test4.lb.${Date.now()}`);
    const customer = await getCustomer(testMobile);
    const conv = await getConversation(testMobile);
    log(
      "TEST 4. lb, 404 saves flat 404 and ignores lb",
      locFlat(customer, conv) === "404" &&
        !/lb/i.test(customer?.area ?? "") &&
        !/lb/i.test(customer?.building_name ?? "") &&
        !/lb/i.test(String(conv?.context?.pending_building_name ?? "")) &&
        conv?.state !== "language_selection",
      `flat=${locFlat(customer, conv)} area=${customer?.area} bldg=${customer?.building_name} pendingBldg=${conv?.context?.pending_building_name}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await postWebhook(testMobile, "Plumber pahije", `wamid.test5.svc.${Date.now()}`);
    await postWebhook(testMobile, "Palghar 401404", `wamid.test5.areapin.${Date.now()}`);
    await postWebhook(testMobile, "Taklene", `wamid.test5.bldg.${Date.now()}`);
    const customer = await getCustomer(testMobile);
    const conv = await getConversation(testMobile);
    log(
      "TEST 5. Taklene becomes building when area+pincode known",
      /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        locBuilding(customer, conv).toLowerCase().includes("taklene") &&
        conv?.state !== "language_selection",
      `area=${customer?.area} pin=${customer?.pincode} bldg=${locBuilding(customer, conv)} state=${conv?.state}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await selectService(testMobile, 3);
    await completeProfileForBooking(testMobile);
    await selectTomorrow(testMobile);
    await selectValidSlot(testMobile);
    let conv = await getConversation(testMobile);
    const before = await getCustomer(testMobile);
    if (conv?.state === "rate_card_confirmation") {
      await postWebhook(testMobile, "1", `wamid.test6.one.${Date.now()}`);
      conv = await getConversation(testMobile);
      await postWebhook(testMobile, "1", `wamid.test6.two.${Date.now()}`);
      const afterRepeat = await getConversation(testMobile);
      const after = await getCustomer(testMobile);
      log(
        "TEST 6. Rate-card 1 accepts, repeated 1 does not become flat or language",
        conv?.state === "completed" &&
          afterRepeat?.state === "completed" &&
          afterRepeat?.state !== "language_selection" &&
          afterRepeat?.state !== "address_collection" &&
          String(after?.flat_number ?? "") === String(before?.flat_number ?? ""),
        `state=${afterRepeat?.state} flatBefore=${before?.flat_number} flatAfter=${after?.flat_number}`,
      );
    } else {
      log("TEST 6. Rate-card 1 accepts, repeated 1 does not become flat or language", false, `state=${conv?.state}`);
    }
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await postWebhook(testMobile, "hi", `wamid.test7.hi.${Date.now()}`);
    const conv = await getConversation(testMobile);
    log(
      "TEST 7. Confirmed language hi shows service menu",
      conv?.state === "service_selection" &&
        conv?.state !== "language_selection" &&
        Boolean(conv?.context?.language_confirmed_at),
      `state=${conv?.state} langAt=${conv?.context?.language_confirmed_at}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await selectService(testMobile, 3);
    await completeProfileForBooking(testMobile);
    await selectTomorrow(testMobile);
    await selectValidSlot(testMobile);
    let conv = await getConversation(testMobile);
    if (conv?.state === "rate_card_confirmation") {
      await postWebhook(testMobile, "1", `wamid.test8.accept.${Date.now()}`);
    }
    const sb = supabaseClient();
    conv = await getConversation(testMobile);
    const confirmedAt = conv?.context?.language_confirmed_at;
    await sb
      .from("whatsapp_conversations")
      .update({ state: "completed" })
      .eq("whatsapp_mobile", testMobile);
    await postWebhook(testMobile, "hi", `wamid.test8.hi.${Date.now()}`);
    conv = await getConversation(testMobile);
    log(
      "TEST 8. After completed booking, hi keeps language and shows service menu",
      conv?.state === "service_selection" &&
        conv?.state !== "language_selection" &&
        Boolean(conv?.context?.language_confirmed_at) &&
        String(conv?.context?.language_confirmed_at ?? "") === String(confirmedAt ?? conv?.context?.language_confirmed_at ?? ""),
      `state=${conv?.state} langAt=${conv?.context?.language_confirmed_at}`,
    );
  }

  {
    const savedMobile = "919888777209";
    await cleanupTestMobile(savedMobile);
    const sb = supabaseClient();
    await sb.from("customers").insert({
      name: "TEST 9 Saved Address",
      mobile: savedMobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 404, Taklene, Palghar, 401404",
      preferred_language: "en",
      is_whatsapp_verified: true,
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
    });
    await postWebhook(savedMobile, "hi", `wamid.test9.hi.${Date.now()}`);
    await selectService(savedMobile, 3);
    let conv = await getConversation(savedMobile);
    const askedSaved =
      conv?.context?.phase === "confirm_saved_address" ||
      conv?.context?.phase === "confirm_captured_address";
    await postWebhook(savedMobile, "yes", `wamid.test9.yes.${Date.now()}`);
    conv = await getConversation(savedMobile);
    const customer = await getCustomer(savedMobile);
    log(
      "TEST 9. yes uses saved address without language/address re-ask",
      askedSaved &&
        conv?.state !== "language_selection" &&
        conv?.state !== "address_collection" &&
        conv?.state !== "pincode_collection" &&
        /palghar/i.test(customer?.area ?? "") &&
        customer?.pincode === "401404" &&
        (/404/.test(String(customer?.flat_number ?? customer?.address_line ?? "")) ||
          /taklene/i.test(String(customer?.building_name ?? customer?.address_line ?? ""))),
      `asked=${askedSaved} state=${conv?.state} phase=${conv?.context?.phase} area=${customer?.area}`,
    );
    await cleanupTestMobile(savedMobile);
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await postWebhook(testMobile, "Plumber pahije", `wamid.test10.svc.${Date.now()}`);
    await postWebhook(testMobile, "qbcd", `wamid.test10.junk.${Date.now()}`);
    const customer = await getCustomer(testMobile);
    const conv = await getConversation(testMobile);
    log(
      "TEST 10. qbcd is rejected as invalid address",
      !/qbcd/i.test(customer?.area ?? "") &&
        !/qbcd/i.test(customer?.address_line ?? "") &&
        !/qbcd/i.test(customer?.building_name ?? "") &&
        conv?.state !== "date_selection" &&
        conv?.state !== "worker_assignment" &&
        conv?.state !== "language_selection",
      `area=${customer?.area} addr=${customer?.address_line} bldg=${customer?.building_name} state=${conv?.state}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await postWebhook(testMobile, "Plumber pahije", `wamid.test11.svc.${Date.now()}`);
    await postWebhook(testMobile, "Panvel", `wamid.test11.area.${Date.now()}`);
    await postWebhook(testMobile, "1234", `wamid.test11.pin.${Date.now()}`);
    const customer = await getCustomer(testMobile);
    const conv = await getConversation(testMobile);
    log(
      "TEST 11. 1234 during pincode collection is rejected",
      customer?.pincode !== "1234" &&
        locFlat(customer, conv) !== "1234" &&
        (conv?.state === "pincode_collection" || conv?.context?.collecting_field === "pincode") &&
        conv?.state !== "worker_assignment" &&
        conv?.state !== "language_selection",
      `pin=${customer?.pincode} flat=${locFlat(customer, conv)} state=${conv?.state} field=${conv?.context?.collecting_field}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await postWebhook(testMobile, "Plumber pahije", `wamid.test12.svc.${Date.now()}`);
    await postWebhook(testMobile, "Navi Mumbai 410221", `wamid.test12.broad.${Date.now()}`);
    const customer = await getCustomer(testMobile);
    const conv = await getConversation(testMobile);
    log(
      "TEST 12. Navi Mumbai 410221 is not a specific area and does not match workers",
      !/^navi mumbai$/i.test(String(customer?.area ?? "").trim()) &&
        customer?.pincode !== "410221" &&
        conv?.state !== "worker_assignment" &&
        conv?.state !== "rate_card_confirmation" &&
        conv?.state !== "language_selection" &&
        (conv?.state === "address_collection" ||
          conv?.state === "pincode_collection" ||
          conv?.context?.collecting_field === "area" ||
          conv?.context?.collecting_field === "pincode"),
      `area=${customer?.area} pin=${customer?.pincode} state=${conv?.state}`,
    );
  }

  {
    await cleanupTestMobile(testMobile);
    await onboardToServiceSelection(testMobile, "3");
    await postWebhook(testMobile, "Plumber pahije", `wamid.test13.svc.${Date.now()}`);
    await postWebhook(testMobile, "Panvel 410221", `wamid.test13.outside.${Date.now()}`);
    const customer = await getCustomer(testMobile);
    const conv = await getConversation(testMobile);
    log(
      "TEST 13. Valid Maharashtra PIN outside Palghar is not saved",
      customer?.pincode !== "410221" &&
        conv?.state !== "date_selection" &&
        conv?.state !== "worker_assignment" &&
        conv?.state !== "rate_card_confirmation" &&
        (conv?.state === "pincode_collection" ||
          conv?.context?.collecting_field === "pincode" ||
          conv?.state === "address_collection"),
      `area=${customer?.area} pin=${customer?.pincode} state=${conv?.state} field=${conv?.context?.collecting_field}`,
    );
  }

  await cleanupTestMobile(testMobile);

  console.log(`\n${passCount}/${tests.length} Phase 4A tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
