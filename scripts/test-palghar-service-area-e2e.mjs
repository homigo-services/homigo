/**
 * Live Palghar service-area E2E against the WhatsApp webhook (mock send).
 *
 * Usage:
 *   WHATSAPP_MOCK_SEND=true npm run dev
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-palghar-service-area-e2e.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { SERVICE_AREA_UNAVAILABLE } from "../src/lib/whatsapp/booking-messages.ts";
import {
  isHomigoServiceAreaPincode,
  validateMaharashtraPincode,
} from "../src/lib/whatsapp/pincode-validate.ts";

const baseUrl = process.argv[2] ?? "http://localhost:3000";
const envPath = resolve(process.cwd(), ".env.local");
const UNAVAILABLE = "Sorry, we have not started our services in your area yet. We will be available soon. Thank you.";
const PALGHAR_PIN = "401404";
const OUTSIDE_PIN = "400001";
const PUNE_PIN = "410501";
const AREA = "Palghar";
const ADDRESS = "Flat 12, Sample Society, Palghar, 401404";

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
              contacts: [{ profile: { name: "Palghar E2E" }, wa_id: from }],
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
  const messageId = `wamid.palghar.${from}.${Date.now()}.${Math.random().toString(16).slice(2)}`;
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

async function run() {
  console.log(`Palghar service-area live E2E at ${baseUrl}\n`);

  const mock = await fetch(`${baseUrl}/api/dev/whatsapp/config`).then((r) => r.json()).catch(() => ({}));
  log("0. WhatsApp mock send is enabled on the server", mock.mockSend === true, JSON.stringify(mock));

  const flowSrc = readFileSync(resolve(process.cwd(), "src/lib/whatsapp/booking-flow.ts"), "utf8");
  const pincodeFieldSendsExact =
    /if \(field === "pincode"\)[\s\S]*?if \(!isHomigoServiceAreaPincode\(value\)\) \{\s*const send = await sendWhatsAppText\(customer\.mobile, SERVICE_AREA_UNAVAILABLE\[lang\]\);/.test(
      flowSrc,
    );
  log(
    "0b. Pincode-collection path sends SERVICE_AREA_UNAVAILABLE with no ack prefix",
    pincodeFieldSendsExact && SERVICE_AREA_UNAVAILABLE.en === UNAVAILABLE,
    SERVICE_AREA_UNAVAILABLE.en,
  );

  const pinOk = validateMaharashtraPincode(PALGHAR_PIN);
  const outside = validateMaharashtraPincode(OUTSIDE_PIN);
  log(
    "0c. 401404 is Palghar city; 410501 is not",
    pinOk.valid === true &&
      isHomigoServiceAreaPincode(PALGHAR_PIN) === true &&
      isHomigoServiceAreaPincode(PUNE_PIN) === false,
    `mh=${pinOk.valid} palghar=${isHomigoServiceAreaPincode(PALGHAR_PIN)} pune=${isHomigoServiceAreaPincode(PUNE_PIN)}`,
  );
  log(
    "0d. 400001 is valid Maharashtra and outside Palghar",
    outside.valid === true &&
      outside.state === "Maharashtra" &&
      isHomigoServiceAreaPincode(OUTSIDE_PIN) === false,
    `reason=${outside.reason} palghar=${isHomigoServiceAreaPincode(OUTSIDE_PIN)}`,
  );

  const mobile1 = `91971${String(Date.now()).slice(-7)}`;
  const mobile2 = `91972${String(Date.now()).slice(-7)}`;

  try {
    await cleanup(mobile1);
    let status = await startBooking(mobile1);
    log(
      "1.1 New booking reached location collection",
      status.conversation?.state === "address_collection" ||
        status.conversation?.context?.collecting_field === "area",
      `state=${status.conversation?.state} field=${status.conversation?.context?.collecting_field}`,
    );

    await postWebhook(mobile1, AREA);
    status = await getStatus(mobile1);
    log(
      "1.2 Palghar area accepted, pincode asked",
      /palghar/i.test(status.customer?.area ?? "") &&
        (status.conversation?.state === "pincode_collection" ||
          status.conversation?.context?.collecting_field === "pincode"),
      `area=${status.customer?.area} state=${status.conversation?.state} field=${status.conversation?.context?.collecting_field}`,
    );

    await postWebhook(mobile1, PALGHAR_PIN);
    status = await getStatus(mobile1);
    const pinSaved = status.customer?.pincode === PALGHAR_PIN;
    const continued =
      status.conversation?.state !== "pincode_collection" &&
      status.conversation?.state !== "language_selection" &&
      status.conversation?.state !== "service_selection";
    log(
      "1.3 PIN 401404 is accepted and treated as serviceable",
      pinSaved && continued,
      `pin=${status.customer?.pincode} state=${status.conversation?.state} field=${status.conversation?.context?.collecting_field}`,
    );
    log(
      "1.4 Booking did not stop with unavailable after Palghar PIN",
      pinSaved &&
        status.conversation?.state !== "pincode_collection" &&
        (status.conversation?.context?.collecting_field === "address_line" ||
          status.conversation?.state === "address_collection" ||
          status.conversation?.state === "date_selection"),
      `state=${status.conversation?.state} field=${status.conversation?.context?.collecting_field}`,
    );

    await postWebhook(mobile1, ADDRESS);
    status = await getStatus(mobile1);
    if (
      status.conversation?.context?.phase === "confirm_captured_address" ||
      status.conversation?.context?.phase === "confirm_saved_address"
    ) {
      await postWebhook(mobile1, "1");
      status = await getStatus(mobile1);
    }
    if (status.conversation?.state === "date_selection") {
      await postWebhook(mobile1, "2");
      status = await getStatus(mobile1);
    }
    if (status.conversation?.state === "slot_selection") {
      await postWebhook(mobile1, "3");
      status = await getStatus(mobile1);
    }
    log(
      "1.5 Booking continued past Palghar PIN into later booking steps",
      status.customer?.pincode === PALGHAR_PIN &&
        (status.conversation?.state === "date_selection" ||
          status.conversation?.state === "slot_selection" ||
          status.conversation?.state === "rate_card_confirmation" ||
          status.conversation?.state === "worker_assignment"),
      `state=${status.conversation?.state} pin=${status.customer?.pincode} sr=${status.serviceRequest ? "yes" : "no"}`,
    );

    await cleanup(mobile2);
    status = await startBooking(mobile2);
    await postWebhook(mobile2, AREA);
    status = await getStatus(mobile2);
    log(
      "2.1 Same booking flow asked for pincode after Palghar area",
      /palghar/i.test(status.customer?.area ?? "") &&
        (status.conversation?.state === "pincode_collection" ||
          status.conversation?.context?.collecting_field === "pincode"),
      `area=${status.customer?.area} pin=${status.customer?.pincode} state=${status.conversation?.state}`,
    );

    const pinBefore = status.customer?.pincode;
    await postWebhook(mobile2, OUTSIDE_PIN);
    status = await getStatus(mobile2);
    const pinAfter = status.customer?.pincode;
    const notPersisted =
      pinAfter !== OUTSIDE_PIN &&
      (pinAfter === pinBefore || pinAfter === "pending" || !pinAfter);
    log(
      "2.2 Outside-Palghar PIN 400001 is not persisted",
      notPersisted,
      `before=${pinBefore} after=${pinAfter}`,
    );
    log(
      "2.3 Booking stops in pincode collection instead of continuing",
      status.conversation?.state === "pincode_collection" &&
        status.conversation?.context?.collecting_field === "pincode" &&
        status.conversation?.state !== "date_selection" &&
        status.conversation?.state !== "worker_assignment" &&
        !status.serviceRequest &&
        !status.booking,
      `state=${status.conversation?.state} field=${status.conversation?.context?.collecting_field} sr=${status.serviceRequest ? "yes" : "no"}`,
    );
    log(
      "2.4 Dedicated pincode reply is exactly the unavailable English copy",
      SERVICE_AREA_UNAVAILABLE.en === UNAVAILABLE &&
        SERVICE_AREA_UNAVAILABLE.hi !== UNAVAILABLE &&
        SERVICE_AREA_UNAVAILABLE.mr !== UNAVAILABLE &&
        pincodeFieldSendsExact,
      SERVICE_AREA_UNAVAILABLE.en,
    );
  } finally {
    await cleanup(mobile1);
    await cleanup(mobile2);
  }

  console.log(`\n${passCount}/${tests.length} Palghar service-area E2E checks passed`);
  if (passCount !== tests.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
