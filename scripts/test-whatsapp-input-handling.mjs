/**
 * Irrelevant / out-of-order WhatsApp input handling.
 *
 * Usage:
 *   npm run test:whatsapp:input
 *   npm run test:whatsapp:input -- http://localhost:3000
 *
 * Unit tests always run. Live webhook cases need the dev server and Supabase.
 */

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  classifyInboundMessage,
  shouldKeepStateWithoutAdvance,
} from "../src/lib/whatsapp/input-classify.ts";
import { extractBookingIntent, extractYesNo } from "../src/lib/whatsapp/intent-extract.ts";
import { looksLikeHelpIntent } from "../src/lib/whatsapp/booking-intent.ts";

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

function classify(text, state, extra = {}) {
  const extracted = extra.extracted ?? extractBookingIntent(text, { state, phase: extra.phase });
  return classifyInboundMessage({
    text,
    state,
    phase: extra.phase,
    extracted,
    currentServiceName: extra.currentServiceName ?? "Plumber",
    hasCurrentServiceId: extra.hasCurrentServiceId ?? true,
    isValidCurrentMenuChoice: extra.isValidCurrentMenuChoice ?? false,
  });
}

function runUnitTests() {
  console.log("Irrelevant-input unit tests\n");

  log("ok is not yes", extractYesNo("ok") == null);
  log("okay is not yes", extractYesNo("okay") == null);
  log("thanks is not yes", extractYesNo("thanks") == null);
  log("great is not yes", extractYesNo("great") == null);

  log(
    "language: xyz is irrelevant and stays",
    classify("xyz", "language_selection", { hasCurrentServiceId: false }) === "irrelevant" &&
      shouldKeepStateWithoutAdvance("irrelevant"),
  );
  log(
    "language: hi is greeting",
    classify("hi", "language_selection", { hasCurrentServiceId: false }) === "greeting",
  );
  log(
    "language: 3 is current answer when menu valid",
    classify("3", "language_selection", {
      hasCurrentServiceId: false,
      isValidCurrentMenuChoice: true,
    }) === "current_answer",
  );

  log(
    "service: random text is irrelevant",
    classify("asdfgh", "service_selection") === "irrelevant",
  );
  log(
    "service: 1 is current answer when menu valid",
    classify("1", "service_selection", { isValidCurrentMenuChoice: true }) === "current_answer",
  );

  log(
    "address: hello is greeting",
    classify("hello", "address_collection") === "greeting",
  );
  log(
    "address: thanks is smalltalk",
    classify("Thanks", "address_collection") === "smalltalk",
  );
  log(
    "address: how are you is question",
    classify("How are you?", "address_collection") === "question",
  );
  log(
    "address: help question",
    looksLikeHelpIntent("What address should I send?") &&
      classify("What address should I send?", "address_collection") === "help",
  );
  log(
    "address: emoji only is smalltalk",
    classify("👍", "address_collection") === "smalltalk",
  );
  log(
    "address: random number 99 is not a menu confirm",
    classify("99", "address_collection") !== "current_answer",
  );

  log(
    "address confirm: 1 is current answer",
    classify("1", "address_collection", {
      phase: "confirm_saved_address",
      isValidCurrentMenuChoice: true,
    }) === "current_answer",
  );
  log(
    "address confirm: ok does not confirm",
    classify("ok", "address_collection", { phase: "confirm_saved_address" }) === "smalltalk",
  );
  log(
    "address confirm: how are you stays",
    shouldKeepStateWithoutAdvance(
      classify("How are you?", "address_collection", { phase: "confirm_saved_address" }),
    ),
  );

  const panvel = extractBookingIntent("Panvel 410221", { state: "date_selection" });
  log(
    "date: Panvel 410221 is useful location not a date",
    panvel.area?.toLowerCase() === "panvel" &&
      panvel.pincode === "410221" &&
      !panvel.dateIso &&
      classify("Panvel 410221", "date_selection", { extracted: panvel }) === "useful",
  );
  log(
    "date: yes is irrelevant",
    classify("yes", "date_selection") === "irrelevant",
  );
  log(
    "date: 1 is current answer when menu valid",
    classify("1", "date_selection", { isValidCurrentMenuChoice: true }) === "current_answer",
  );
  const dateMenu = extractBookingIntent("1", { state: "date_selection" });
  log("date menu 1 is not a house number", !dateMenu.houseNumber && Boolean(dateMenu.dateIso));

  const slotAddr = extractBookingIntent("Panvel 410221", { state: "slot_selection" });
  log(
    "slot: location text is useful not a slot",
    slotAddr.pincode === "410221" &&
      classify("Panvel 410221", "slot_selection", { extracted: slotAddr }) === "useful",
  );

  log(
    "rate-card: unrelated question stays",
    shouldKeepStateWithoutAdvance(classify("What is the address?", "rate_card_confirmation")),
  );
  log(
    "rate-card: 1 is current answer",
    classify("1", "rate_card_confirmation", { isValidCurrentMenuChoice: true }) ===
      "current_answer",
  );
  const rateOne = extractBookingIntent("1", { state: "rate_card_confirmation" });
  log("rate-card 1 is not a house number", rateOne.yesNo === "yes" && !rateOne.houseNumber);

  const change = extractBookingIntent("I actually need an electrician.", {
    state: "date_selection",
  });
  log(
    "mid-flow service change is classified",
    change.serviceName === "Electrician" &&
      classify("I actually need an electrician.", "date_selection", {
        extracted: change,
        currentServiceName: "Plumber",
        hasCurrentServiceId: true,
      }) === "service_change",
  );

  const multi = extractBookingIntent(
    "Tomorrow 8 to 10, Panvel 410221, Flat 404 Taklene",
    { state: "date_selection" },
  );
  log(
    "multi-field extracts location + schedule",
    Boolean(multi.dateIso) &&
      Boolean(multi.pincode === "410221") &&
      Boolean(multi.area) &&
      Boolean(multi.addressLine || (multi.houseNumber && multi.buildingName)),
  );

  log(
    "worker matching: hi stays without advancing",
    classify("hi", "worker_assignment") === "greeting" &&
      shouldKeepStateWithoutAdvance("greeting"),
  );
  log(
    "worker matching: xyz is irrelevant",
    classify("xyz", "worker_assignment") === "irrelevant",
  );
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
              contacts: [{ profile: { name: "Input Test" }, wa_id: from }],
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

async function postWebhook(from, body) {
  const messageId = `wamid.input.${Date.now()}.${Math.random().toString(16).slice(2)}`;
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
  const { data } = await sb.from("customers").select("*").eq("mobile", mobile).maybeSingle();
  return data;
}

async function countServiceRequests(customerId) {
  const sb = supabaseClient();
  if (!sb || !customerId) return 0;
  const { count } = await sb
    .from("service-request")
    .select("id", { count: "exact", head: true })
    .eq("customer_id", customerId);
  return count ?? 0;
}

async function cleanupTestMobile(mobile) {
  const sb = supabaseClient();
  if (!sb) return;
  const { data: customer } = await sb.from("customers").select("id").eq("mobile", mobile).maybeSingle();
  if (customer?.id) {
    const { data: srs } = await sb.from("service-request").select("id").eq("customer_id", customer.id);
    for (const sr of srs ?? []) {
      await sb.from("worker_service_offers").delete().eq("service_request_id", sr.id);
      await sb.from("booking").delete().eq("sevice_request_id", sr.id);
    }
    await sb.from("service-request").delete().eq("customer_id", customer.id);
    await sb.from("booking").delete().eq("customer_id", customer.id);
  }
  await sb.from("whatsapp_processed_events").delete().eq("whatsapp_mobile", mobile);
  await sb.from("whatsapp_conversations").delete().eq("whatsapp_mobile", mobile);
  if (customer?.id) await sb.from("customers").delete().eq("id", customer.id);
}

async function seedBooking(mobile, { state, context = {}, customerPatch = {} }) {
  const sb = supabaseClient();
  const { data: customer, error: customerError } = await sb
    .from("customers")
    .insert({
      name: mobile,
      mobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 404, Taklene, Palghar",
      preferred_language: "en",
      is_whatsapp_verified: true,
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
      ...customerPatch,
    })
    .select("*")
    .single();
  if (customerError) throw new Error(customerError.message);

  const now = new Date().toISOString();
  const { error: convError } = await sb.from("whatsapp_conversations").insert({
    whatsapp_mobile: mobile,
    customer_id: customer.id,
    preferred_language: "en",
    state,
    last_message_at: now,
    context: {
      phase: "booking",
      language_confirmed_at: "2026-01-01T00:00:00.000Z",
      whatsapp_onboarding_started: true,
      service_id: "00000000-0000-0000-0000-000000000101",
      service_name: "Plumber",
      ...context,
    },
  });
  if (convError) throw new Error(convError.message);
  return customer;
}

async function fetchServiceIds() {
  const sb = supabaseClient();
  const { data } = await sb.from("services").select("id, name").eq("is_active", true);
  const byName = new Map((data ?? []).map((row) => [String(row.name).toLowerCase(), row]));
  return {
    plumber: byName.get("plumber"),
    electrician: byName.get("electrician"),
    menu: (data ?? []).map((row, index) => ({
      id: row.id,
      name: row.name,
      index: index + 1,
    })),
  };
}

async function runLiveTests() {
  console.log("\nLive webhook cases\n");
  const ping = await fetch(`${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=skip&hub.challenge=x`).catch(
    () => null,
  );
  if (!ping) {
    console.error(`Dev server not reachable at ${baseUrl}. Start npm run dev.\n`);
    process.exit(1);
  }
  const futureDate = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  if (!supabaseUrl || !serviceKey) {
    console.error("SUPABASE_SERVICE_ROLE_KEY and NEXT_PUBLIC_SUPABASE_URL required.\n");
    process.exit(1);
  }

  const stamp = String(Date.now()).slice(-6);
  let caseNo = 0;
  function nextMobile() {
    caseNo += 1;
    return `9198${stamp}${String(caseNo).padStart(2, "0")}`;
  }
  const services = await fetchServiceIds();
  const plumberId = services.plumber?.id ?? "00000000-0000-0000-0000-000000000101";
  const electricianId = services.electrician?.id;
  const serviceMenu = services.menu.length
    ? services.menu
    : [
        { id: plumberId, name: "Plumber", index: 1 },
        { id: electricianId ?? plumberId, name: "Electrician", index: 2 },
      ];

  async function caseAt(label, state, body, extraContext = {}, customerPatch = {}) {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, {
      state,
      context: {
        service_id: plumberId,
        service_name: "Plumber",
        service_menu: serviceMenu,
        ...extraContext,
      },
      customerPatch,
    });
    const beforeSr = await countServiceRequests(customer.id);
    const beforeConv = await getConversation(mobile);
    const { ok } = await postWebhook(mobile, body);
    const conv = await getConversation(mobile);
    const after = await getCustomer(mobile);
    const afterSr = await countServiceRequests(customer.id);
    return { ok, mobile, customer, beforeConv, conv, after, beforeSr, afterSr };
  }

  {
    const r = await caseAt("hi", "date_selection", "Hi");
    log(
      "1. Hi during stale booking starts clean service selection",
      r.ok &&
        r.conv?.state === "service_selection" &&
        !r.conv?.context?.service_id &&
        !r.conv?.context?.service_name &&
        !r.conv?.context?.service_date &&
        r.conv?.state !== "language_selection",
      `state=${r.conv?.state} service=${r.conv?.context?.service_name ?? "none"}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt("thanks", "slot_selection", "Thanks", {
      service_date: futureDate,
    });
    log(
      "2. Thanks during active booking stays on slot",
      r.ok && r.conv?.state === "slot_selection" && r.conv?.context?.service_date === futureDate,
      `state=${r.conv?.state}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt("question", "address_collection", "How are you?", {
      collecting_field: "address_line",
    });
    log(
      "3. Unrelated question stays collecting address",
      r.ok && r.conv?.state === "address_collection" && r.afterSr === r.beforeSr,
      `state=${r.conv?.state} sr=${r.afterSr}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt("random", "date_selection", "xyz");
    log(
      "4. Random text does not leave date_selection",
      r.ok && r.conv?.state === "date_selection" && r.afterSr === 0,
      `state=${r.conv?.state} sr=${r.afterSr}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt("number", "date_selection", "99");
    log(
      "5. Random number is not a date menu choice",
      r.ok && r.conv?.state === "date_selection" && !r.conv?.context?.service_date,
      `state=${r.conv?.state} date=${r.conv?.context?.service_date ?? "none"}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt("emoji", "rate_card_confirmation", "😊", {
      service_date: futureDate,
      preferred_time_slot: "08:00-10:00",
      phase: "awaiting_rate_confirmation",
    });
    log(
      "6. Emoji only does not accept rate card",
      r.ok &&
        r.conv?.state === "rate_card_confirmation" &&
        r.conv?.state !== "worker_assignment" &&
        r.afterSr === r.beforeSr,
      `state=${r.conv?.state} sr=${r.afterSr}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt("other-field", "date_selection", "Palghar 401404");
    log(
      "7. Valid other-field location is captured without advancing date",
      r.ok &&
        String(r.after?.area ?? "").toLowerCase().includes("palghar") &&
        r.after?.pincode === "401404" &&
        !r.conv?.context?.service_date &&
        r.conv?.state !== "worker_assignment" &&
        r.conv?.state !== "rate_card_confirmation" &&
        (r.conv?.state === "date_selection" ||
          r.conv?.state === "address_collection" ||
          r.conv?.context?.phase === "confirm_captured_address"),
      `state=${r.conv?.state} area=${r.after?.area} pin=${r.after?.pincode}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt(
      "multi",
      "date_selection",
      "Tomorrow 8 to 10, Palghar 401404, Flat 404 Taklene",
    );
    log(
      "8. Multi-field message confirms address before skipping ahead",
      r.ok &&
        r.conv?.context?.phase === "confirm_captured_address" &&
        r.conv?.state !== "rate_card_confirmation" &&
        r.conv?.state !== "worker_assignment" &&
        r.afterSr === 0,
      `state=${r.conv?.state} phase=${r.conv?.context?.phase}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt("svc-change", "date_selection", "I actually need an electrician.");
    log(
      "9. Service change asks for confirmation",
      r.ok &&
        r.conv?.context?.phase === "confirm_service_change" &&
        r.conv?.context?.service_name === "Plumber" &&
        String(r.conv?.context?.pending_service_name ?? "").toLowerCase().includes("electric"),
      `phase=${r.conv?.context?.phase} pending=${r.conv?.context?.pending_service_name}`,
    );
    if (r.ok && r.conv?.context?.phase === "confirm_service_change") {
      await postWebhook(r.mobile, "1");
      const after = await getConversation(r.mobile);
      const customer = await getCustomer(r.mobile);
      log(
        "9b. Confirmed service change keeps location",
        String(after?.context?.service_name ?? "").toLowerCase().includes("electric") &&
          customer?.pincode === "401404" &&
          after?.state !== "language_selection",
        `service=${after?.context?.service_name} pin=${customer?.pincode} state=${after?.state}`,
      );
    }
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt("addr-correct", "address_collection", "2", {
      phase: "confirm_saved_address",
      saved_area: "Palghar",
      saved_pincode: "401404",
      saved_address_line: "Flat 404, Taklene",
    });
    log(
      "10. Address confirmation No starts edit, does not book",
      r.ok &&
        r.conv?.state === "address_collection" &&
        r.conv?.context?.phase !== "confirm_saved_address" &&
        r.afterSr === 0,
      `state=${r.conv?.state} phase=${r.conv?.context?.phase}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    await seedBooking(mobile, {
      state: "date_selection",
      context: { service_id: plumberId, service_name: "Plumber", service_menu: serviceMenu },
    });
    await postWebhook(mobile, "xyz");
    const first = await getConversation(mobile);
    await postWebhook(mobile, "asdf");
    const second = await getConversation(mobile);
    log(
      "11. Repeated irrelevant messages stay in date_selection",
      first?.state === "date_selection" &&
        second?.state === "date_selection" &&
        Number(second?.context?.nudge_count ?? 0) >= Number(first?.context?.nudge_count ?? 0),
      `nudge=${second?.context?.nudge_count} state=${second?.state}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const langMobile = nextMobile();
    await cleanupTestMobile(langMobile);
    const sb = supabaseClient();
    const { data: customer } = await sb
      .from("customers")
      .insert({
        name: langMobile,
        mobile: langMobile,
        area: "pending",
        pincode: "pending",
        address_line: "pending",
        preferred_language: "mr",
        is_whatsapp_verified: true,
        source: "whatsapp",
        status: "active",
        subscription_status: "free",
      })
      .select("*")
      .single();
    await sb.from("whatsapp_conversations").insert({
      whatsapp_mobile: langMobile,
      customer_id: customer.id,
      preferred_language: "mr",
      state: "language_selection",
      last_message_at: new Date().toISOString(),
      context: { whatsapp_onboarding_started: true },
    });
    await postWebhook(langMobile, "1");
    const afterLang = await getConversation(langMobile);
    const afterCustomer = await getCustomer(langMobile);
    log(
      "12. Numeric 1 at language selects Marathi, not a house number",
      afterLang?.state === "service_selection" && afterCustomer?.preferred_language === "mr",
      `state=${afterLang?.state} lang=${afterCustomer?.preferred_language}`,
    );
    await cleanupTestMobile(langMobile);

    const confirmMobile = nextMobile();
    await cleanupTestMobile(confirmMobile);
    await seedBooking(confirmMobile, {
      state: "address_collection",
      context: {
        service_id: plumberId,
        service_name: "Plumber",
        service_menu: serviceMenu,
        phase: "confirm_saved_address",
        saved_area: "Palghar",
        saved_pincode: "401404",
        saved_address_line: "Flat 404, Taklene",
      },
    });
    await postWebhook(confirmMobile, "1");
    const afterConfirm = await getConversation(confirmMobile);
    log(
      "12b. Numeric 1 at address confirmation is Yes, not a flat number",
      afterConfirm?.state === "date_selection" ||
        afterConfirm?.context?.previous_address_confirmed === true,
      `state=${afterConfirm?.state} phase=${afterConfirm?.context?.phase}`,
    );
    await cleanupTestMobile(confirmMobile);
  }

  {
    const r = await caseAt("no-booking", "date_selection", "lorem ipsum");
    log(
      "13. Irrelevant input must not create a booking / service request",
      r.ok && r.afterSr === 0 && r.conv?.state === "date_selection",
      `sr=${r.afterSr} state=${r.conv?.state}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt("no-match", "rate_card_confirmation", "xyz", {
      service_date: futureDate,
      preferred_time_slot: "08:00-10:00",
      phase: "awaiting_rate_confirmation",
    });
    log(
      "14. Irrelevant input must not start worker matching",
      r.ok && r.conv?.state === "rate_card_confirmation" && r.conv?.state !== "worker_assignment",
      `state=${r.conv?.state}`,
    );
    await cleanupTestMobile(r.mobile);
  }

  {
    const r = await caseAt("preserve", "date_selection", "xyz", {
      service_date: futureDate,
    });
    log(
      "15. Irrelevant input must not clear valid booking data",
      r.ok &&
        r.conv?.state === "date_selection" &&
        r.conv?.context?.service_name === "Plumber" &&
        r.conv?.context?.service_date === futureDate &&
        r.after?.pincode === "401404" &&
        r.after?.area === "Palghar",
      `service=${r.conv?.context?.service_name} date=${r.conv?.context?.service_date}`,
    );
    await cleanupTestMobile(r.mobile);
  }
}

async function run() {
  runUnitTests();
  await runLiveTests();
  console.log(`\n${passCount}/${tests.length} input-handling tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
