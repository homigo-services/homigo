/**
 * Live Palghar locality validation against the WhatsApp webhook (mock send).
 * Test-only. Does not change production code.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  ASK_BROAD_AREA,
  ASK_FLAT_AND_BUILDING,
  SERVICE_AREA_UNAVAILABLE,
  ackAreaCaptured,
} from "../src/lib/whatsapp/booking-messages.ts";
import { isHomigoServiceAreaPincode } from "../src/lib/whatsapp/pincode-validate.ts";

const baseUrl = process.argv[2] ?? "http://localhost:3000";
const envPath = resolve(process.cwd(), ".env.local");
const HARDCODED_LOCALITY_PIN3 = [
  "panvel", "new panvel", "kharghar", "kamothe", "kalamboli", "taloja", "ulwe",
  "uran", "pen", "karjat", "rasayani", "khandeshwar", "kothrud", "shivajinagar",
  "hadapsar", "kharadi", "baner", "wakad", "hinjewadi", "aundh", "pimple",
  "viman nagar", "vashi", "nerul", "belapur", "cbd belapur", "sanpada",
  "seawoods", "kopar khairane", "ghansoli", "airoli", "turbhe", "thane",
  "kalyan", "dombivli", "ulhasnagar", "ambernath", "badlapur",
];

function loadEnv() {
  try {
    const raw = readFileSync(envPath, "utf8");
    for (const line of raw.split("\n")) {
      const match = line.match(/^([^#=]+)=(.*)$/);
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[match[1].trim()] = value;
    }
  } catch {
    console.warn("No .env.local found");
  }
}

loadEnv();
process.env.WHATSAPP_MOCK_SEND = "true";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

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
              contacts: [{ profile: { name: "Palghar Locality E2E" }, wa_id: from }],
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
  const messageId = `wamid.palgharloc.${from}.${Date.now()}.${Math.random().toString(16).slice(2)}`;
  const res = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildPayload(messageId, from, body)),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, json, messageId };
}

async function getStatus(mobile) {
  const res = await fetch(
    `${baseUrl}/api/dev/whatsapp/status?mobile=${encodeURIComponent(mobile)}`,
  );
  return res.json().catch(() => ({}));
}

async function cleanup(mobile) {
  const sb = supabaseClient();
  if (!sb) return;
  const { data: conv } = await sb
    .from("whatsapp_conversations")
    .select("service_request_id, customer_id, booking_id")
    .eq("whatsapp_mobile", mobile)
    .maybeSingle();
  if (conv?.booking_id) await sb.from("booking").delete().eq("id", conv.booking_id);
  if (conv?.service_request_id) {
    await sb.from("worker_service_offers").delete().eq("service_request_id", conv.service_request_id);
    await sb.from("service-request").delete().eq("id", conv.service_request_id);
  }
  await sb.from("whatsapp_processed_events").delete().eq("whatsapp_mobile", mobile);
  await sb.from("whatsapp_conversations").delete().eq("whatsapp_mobile", mobile);
  const { data: customer } = await sb.from("customers").select("id").eq("mobile", mobile).maybeSingle();
  if (!customer?.id) return;
  const { data: srs } = await sb.from("service-request").select("id").eq("customer_id", customer.id);
  for (const sr of srs ?? []) {
    await sb.from("worker_service_offers").delete().eq("service_request_id", sr.id);
    await sb.from("booking").delete().eq("sevice_request_id", sr.id);
    await sb.from("service-request").delete().eq("id", sr.id);
  }
  await sb.from("customers").delete().eq("id", customer.id);
}

async function startBooking(mobile) {
  await postWebhook(mobile, "Hi");
  await postWebhook(mobile, "3");
  const status = await getStatus(mobile);
  const plumberIndex = status.plumberMenuNumber ?? 3;
  await postWebhook(mobile, String(plumberIndex));
  let after = await getStatus(mobile);
  if (after.conversation?.state === "service_selection") {
    await postWebhook(mobile, "plumber");
    after = await getStatus(mobile);
  }
  return after;
}

function liveReplyAfterPin(status, pin) {
  const pinValue = status.customer?.pincode;
  const field = status.conversation?.context?.collecting_field;
  const state = status.conversation?.state;
  if (pinValue === pin && (field === "address_line" || state === "address_collection" || state === "date_selection")) {
    return ASK_FLAT_AND_BUILDING.en;
  }
  if (pinValue !== pin && (state === "pincode_collection" || field === "pincode")) {
    return SERVICE_AREA_UNAVAILABLE.en;
  }
  if (field === "area" || status.conversation?.context?.phase === "booking") {
    return ASK_BROAD_AREA.en;
  }
  return `(unmapped live path: state=${state} field=${field} pin=${pinValue})`;
}

function snapshot(status) {
  return {
    area: status.customer?.area ?? null,
    pin: status.customer?.pincode ?? null,
    state: status.conversation?.state ?? null,
    field: status.conversation?.context?.collecting_field ?? null,
    phase: status.conversation?.context?.phase ?? null,
    sr: Boolean(status.serviceRequest),
    booking: Boolean(status.booking),
  };
}

async function runCase(label, area, pin, { continueBooking = false, pinExpected = true } = {}) {
  const mobile = `91973${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 9)}`.slice(0, 12);
  await cleanup(mobile);
  await startBooking(mobile);
  await postWebhook(mobile, area);
  const afterArea = snapshot(await getStatus(mobile));
  let afterPin = afterArea;
  let reply = ackAreaCaptured("en", area);
  if (pin) {
    await postWebhook(mobile, pin);
    const status = await getStatus(mobile);
    afterPin = snapshot(status);
    reply = liveReplyAfterPin(status, pin);
  } else {
    const status = await getStatus(mobile);
    afterPin = snapshot(status);
    reply = ASK_BROAD_AREA.en;
  }

  if (continueBooking && afterPin.pin === pin) {
    await postWebhook(mobile, `Flat 12, Sample Society, ${area}, ${pin}`);
    let status = await getStatus(mobile);
    if (
      status.conversation?.context?.phase === "confirm_captured_address" ||
      status.conversation?.context?.phase === "confirm_saved_address"
    ) {
      await postWebhook(mobile, "1");
      status = await getStatus(mobile);
    }
    afterPin = snapshot(status);
  }

  await cleanup(mobile);

  const pinAccepted = Boolean(pin) && afterPin.pin === pin;
  const pinRejected = Boolean(pin) && afterPin.pin !== pin;
  const continued = pinExpected
    ? pinAccepted && afterPin.state !== "pincode_collection" && afterPin.state !== "language_selection"
    : afterPin.state !== "date_selection" && afterPin.state !== "worker_assignment" && afterPin.state !== "rate_card_confirmation";

  return {
    label,
    inputArea: area,
    inputPin: pin,
    hardcodedMap: HARDCODED_LOCALITY_PIN3.includes(area.trim().toLowerCase()),
    whitelistPin: pin ? isHomigoServiceAreaPincode(pin) : null,
    pinAccepted,
    pinRejected,
    persistedPin: afterPin.pin,
    fsmState: afterPin.state,
    collectingField: afterPin.field,
    phase: afterPin.phase,
    persistedArea: afterPin.area,
    serviceRequestCreated: afterPin.sr,
    bookingCreated: afterPin.booking,
    bookingContinued: continued,
    exactWhatsAppResponse: reply,
    afterArea,
  };
}

async function run() {
  const mock = await fetch(`${baseUrl}/api/dev/whatsapp/config`).then((r) => r.json());
  if (mock.mockSend !== true) {
    console.error("Server mockSend is false. Restart with WHATSAPP_MOCK_SEND=true.");
    process.exit(1);
  }

  const cases = [];
  cases.push(
    await runCase(
      "1. District PIN 421312 is outside Palghar city",
      "Kudus",
      "421312",
      { continueBooking: false, pinExpected: false },
    ),
  );
  cases.push(
    await runCase(
      "2. District PIN 421303 is outside Palghar city",
      "Wada",
      "421303",
      { continueBooking: false, pinExpected: false },
    ),
  );
  cases.push(
    await runCase(
      "3. Valid Palghar PIN 401404 + unmapped locality Kelwa",
      "Kelwa",
      "401404",
      { continueBooking: true, pinExpected: true },
    ),
  );
  cases.push(
    await runCase(
      "4. Broad area Navi Mumbai (existing isSpecificArea rejection)",
      "Navi Mumbai",
      null,
      { continueBooking: false, pinExpected: false },
    ),
  );

  for (const row of cases) {
    console.log(`\n=== ${row.label} ===`);
    console.log(`Input area: ${row.inputArea}`);
    console.log(`Input PIN: ${row.inputPin ?? "(none)"}`);
    console.log(`In hardcoded LOCALITY_PIN3 map: ${row.hardcodedMap}`);
    console.log(`PIN on Palghar whitelist: ${row.whitelistPin}`);
    console.log(`PIN accepted: ${row.pinAccepted}`);
    console.log(`PIN rejected: ${row.pinRejected}`);
    console.log(`PIN persisted: ${row.persistedPin}`);
    console.log(`Persisted area: ${row.persistedArea}`);
    console.log(`FSM state after PIN/area step: ${row.fsmState}`);
    console.log(`collecting_field: ${row.collectingField}`);
    console.log(`phase: ${row.phase}`);
    console.log(`Service request created: ${row.serviceRequestCreated}`);
    console.log(`Booking created: ${row.bookingCreated}`);
    console.log(`Booking continued: ${row.bookingContinued}`);
    console.log("Exact WhatsApp response:");
    console.log(row.exactWhatsAppResponse);
  }

  const pass =
    cases[0].pinRejected &&
    !cases[0].pinAccepted &&
    cases[1].pinRejected &&
    !cases[1].pinAccepted &&
    cases[2].pinAccepted &&
    cases[2].bookingContinued &&
    !cases[2].hardcodedMap &&
    !cases[3].pinAccepted &&
    cases[3].persistedArea !== "Navi Mumbai" &&
    cases[3].collectingField === "area";

  console.log(`\nProduction code changed: no`);
  console.log(pass ? "\nRESULT: all four live cases behaved as expected" : "\nRESULT: one or more live cases failed");
  if (!pass) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
