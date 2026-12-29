/**
 * WhatsApp FSM hardening + negative tests.
 *
 * Usage: npm run test:whatsapp:hardening
 */

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  extractBookingIntent,
  extractWholeMessageYesNo,
  extractYesNo,
  isStandaloneConfirmReply,
} from "../src/lib/whatsapp/intent-extract.ts";
import { parseLanguageSelection } from "../src/lib/whatsapp/messages.ts";
import {
  parseBookingDateSelection,
  parseSlotSelection,
  todayIso,
  tomorrowIso,
} from "../src/lib/whatsapp/slots.ts";
import { validateMaharashtraPincode } from "../src/lib/whatsapp/pincode-validate.ts";
import {
  hasVisitAddressDetails,
  isMeaninglessAddressInput,
  isSpecificArea,
} from "../src/lib/whatsapp/address-validate.ts";

const baseUrl = process.argv[2] ?? "http://localhost:3000";
const envPath = resolve(process.cwd(), ".env.local");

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

function runUnitTests() {
  console.log("Hardening unit tests\n");

  log("sure is not Yes", extractYesNo("sure") == null);
  log("ok is not Yes", extractYesNo("ok") == null);
  log("fine is not Yes", extractYesNo("fine") == null);
  log("yes maybe is not Yes", extractYesNo("yes maybe") == null);
  log("yes please is Yes", extractYesNo("yes please") === "yes");
  log("right is Yes", extractYesNo("right") === "yes");
  log("wrong is No", extractYesNo("wrong") === "no");
  log("edit is No", extractYesNo("edit") === "no");

  const mixed = extractBookingIntent("Flat 404 Taklene Panvel 410221 yes");
  log(
    "address+yes is not standalone confirm",
    isStandaloneConfirmReply("Flat 404 Taklene Panvel 410221 yes", mixed) == null,
  );
  log("1. is standalone yes", isStandaloneConfirmReply("1.") === "yes");
  log("हो 👍 is standalone yes", isStandaloneConfirmReply("हो 👍") === "yes");

  log("language 0 is invalid", parseLanguageSelection("0") == null);
  log("language 4 is invalid", parseLanguageSelection("4") == null);
  log("language 10 is invalid", parseLanguageSelection("10") == null);
  log("language 01 is invalid", parseLanguageSelection("01") == null);
  log("language 1. is Marathi", parseLanguageSelection("1.") === "mr");
  log("language Option 3 is English", parseLanguageSelection("Option 3") === "en");
  log("language yes is invalid", parseLanguageSelection("yes") == null);

  log("date 01 is invalid menu", parseBookingDateSelection("01") === null);
  log(
    "date 1. is the first open date",
    parseBookingDateSelection("1.") === todayIso() ||
      parseBookingDateSelection("1.") === tomorrowIso(),
  );
  log("date 32/09/2026 rejected", parseBookingDateSelection("32/09/2026") === null);
  log("date 31/02/2026 rejected or out of window", !parseBookingDateSelection("31/02/2026") || parseBookingDateSelection("31/02/2026") < todayIso());
  log("slot 01 rejected", parseSlotSelection("01") === null);
  log("slot 7 rejected", parseSlotSelection("7") === null);
  log("slot 1. accepted", parseSlotSelection("1.")?.index === 1);

  log("000000 not Maharashtra valid", !validateMaharashtraPincode("000000").valid);
  log("111111 not Maharashtra valid", !validateMaharashtraPincode("111111").valid);
  log("123456 not Maharashtra valid", !validateMaharashtraPincode("123456").valid);
  log("xyz is meaningless address", isMeaninglessAddressInput("xyz"));
  log("home is not a complete visit address", !hasVisitAddressDetails("home"));
  log("home is not a specific area", !isSpecificArea("home"));
  log("fine is not a specific area", !isSpecificArea("fine"));
  log("yes is not a specific area", !isSpecificArea("yes"));
  log("Flat 404 alone is incomplete visit", !hasVisitAddressDetails("Flat 404"));
  log("whole-message yes is yes", extractWholeMessageYesNo("yes") === "yes");
  log("address + yes is not whole-message yes", extractWholeMessageYesNo("Flat 404 Taklene yes") == null);
  const yesKnown = extractBookingIntent("yes", { knownArea: "Panvel", knownPincode: "410221" });
  log(
    "yes with known location is confirm only",
    yesKnown.yesNo === "yes" && !yesKnown.area && !yesKnown.buildingName && isStandaloneConfirmReply("yes", yesKnown) === "yes",
  );
  const fineKnown = extractBookingIntent("fine", { knownArea: "Panvel", knownPincode: "410221" });
  log("fine is not leftover building", !fineKnown.buildingName && !fineKnown.area);
  const addrDateYes = extractBookingIntent(
    "Tomorrow 8 to 10, Flat 404 Taklene Panvel 410221 yes",
    { state: "date_selection", knownArea: "Panvel", knownPincode: "410221" },
  );
  log(
    "address+date+yes extracts visit without confirm-word building",
    addrDateYes.houseNumber === "404" &&
      /taklene/i.test(addrDateYes.buildingName ?? "") &&
      !/yes/i.test(addrDateYes.buildingName ?? "") &&
      isStandaloneConfirmReply(
        "Tomorrow 8 to 10, Flat 404 Taklene Panvel 410221 yes",
        addrDateYes,
      ) == null,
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
              contacts: [{ profile: { name: "Hardening" }, wa_id: from }],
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
  const messageId = `wamid.hard.${Date.now()}.${Math.random().toString(16).slice(2)}`;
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
  const { data } = await sb.from("whatsapp_conversations").select("*").eq("whatsapp_mobile", mobile).maybeSingle();
  return data;
}

async function getCustomer(mobile) {
  const sb = supabaseClient();
  const { data } = await sb.from("customers").select("*").eq("mobile", mobile).maybeSingle();
  return data;
}

async function countServiceRequests(customerId) {
  const sb = supabaseClient();
  const { count } = await sb
    .from("service-request")
    .select("id", { count: "exact", head: true })
    .eq("customer_id", customerId);
  return count ?? 0;
}

async function countBookings(customerId) {
  const sb = supabaseClient();
  const { count } = await sb
    .from("booking")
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

async function fetchServices() {
  const sb = supabaseClient();
  const { data } = await sb.from("services").select("id, name").eq("is_active", true);
  return (data ?? []).map((row, index) => ({ id: row.id, name: row.name, index: index + 1 }));
}

async function seedBooking(mobile, { state, context = {}, customerPatch = {}, omitService = false }) {
  const sb = supabaseClient();
  const menu = await fetchServices();
  const plumber = menu.find((s) => /plumber/i.test(s.name)) ?? menu[0];
  const serviceId = plumber?.id ?? "00000000-0000-0000-0000-000000000101";
  const serviceName = plumber?.name ?? "Plumber";
  const { data: customer, error } = await sb
    .from("customers")
    .insert({
      name: mobile,
      mobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 404, Taklene",
      preferred_language: "en",
      is_whatsapp_verified: true,
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
      ...customerPatch,
    })
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const { error: convError } = await sb.from("whatsapp_conversations").insert({
    whatsapp_mobile: mobile,
    customer_id: customer.id,
    preferred_language: "en",
    state,
    last_message_at: nowIso,
    context: {
      phase: "booking",
      language_confirmed_at: nowIso,
      whatsapp_onboarding_started: true,
      customer_last_activity_at: nowIso,
      customer_expires_at: expiresIso,
      ...(omitService
        ? { service_menu: menu }
        : {
            service_id: serviceId,
            service_name: serviceName,
            service_menu: menu,
          }),
      ...context,
    },
  });
  if (convError) throw new Error(convError.message);
  return customer;
}

async function runLiveTests() {
  console.log("\nLive hardening cases\n");
  const ping = await fetch(`${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=skip&hub.challenge=x`).catch(
    () => null,
  );
  if (!ping) {
    console.error(`Dev server not reachable at ${baseUrl}.\n`);
    process.exit(1);
  }
  if (!supabaseUrl || !serviceKey) {
    console.error("Supabase env required.\n");
    process.exit(1);
  }

  const stamp = String(Date.now()).slice(-6);
  let n = 0;
  const nextMobile = () => {
    n += 1;
    return `9188${stamp}${String(n).padStart(2, "0")}`;
  };

  const chatter = ["   ", "xyz", "qbcd", "👍", "hi", "hello", "ok", "okay", "thanks", "?", "????", "a".repeat(400)];

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    await postWebhook(mobile, "hi");
    for (const msg of ["0", "4", "10", "yes", "ok", "👍", "xyz"]) {
      await postWebhook(mobile, msg);
    }
    const conv = await getConversation(mobile);
    const customer = await getCustomer(mobile);
    log(
      "language negatives stay on language_selection",
      conv?.state === "language_selection" && !conv?.context?.language_confirmed_at,
      `state=${conv?.state} lang=${customer?.preferred_language}`,
    );
    await postWebhook(mobile, "1.");
    const after = await getConversation(mobile);
    log("language 1. selects Marathi", after?.state === "service_selection", `state=${after?.state}`);
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, { state: "service_selection", omitService: true });
    const before = await countServiceRequests(customer.id);
    for (const msg of ["0", "10", "yes", "ok", "How much?", "Palghar 401404", "tomorrow", ...chatter]) {
      await postWebhook(mobile, msg);
    }
    const conv = await getConversation(mobile);
    const after = await countServiceRequests(customer.id);
    log(
      "service negatives do not skip service or create SR",
      conv?.state === "service_selection" &&
        !conv?.context?.service_id &&
        after === before &&
        !conv?.context?.service_request_id,
      `state=${conv?.state} service=${conv?.context?.service_id ?? "none"} sr=${after}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, {
      state: "address_collection",
      context: { collecting_field: "address_line" },
      customerPatch: { area: "pending", pincode: "pending", address_line: "pending" },
    });
    const beforeArea = (await getCustomer(mobile))?.area;
    for (const msg of ["xyz", "abcd", "home", "1234", "Navi Mumbai", "Mumbai", "only Panvel"]) {
      await postWebhook(mobile, msg);
    }
    const after = await getCustomer(mobile);
    const conv = await getConversation(mobile);
    const sr = await countServiceRequests(customer.id);
    log(
      "invalid/incomplete address does not confirm or create SR",
      sr === 0 &&
        conv?.context?.phase !== "confirm_captured_address" &&
        (after?.pincode === "pending" || after?.pincode !== "401404" || after?.area === beforeArea || after?.area === "pending"),
      `phase=${conv?.context?.phase} sr=${sr} area=${after?.area}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, {
      state: "date_selection",
      context: { previous_address_confirmed: false },
      customerPatch: { area: "pending", pincode: "pending", address_line: "pending" },
    });
    await postWebhook(mobile, "Flat 404, Taklene, Palghar, 401404");
    let conv = await getConversation(mobile);
    const afterAddr = await countServiceRequests(customer.id);
    log(
      "A. valid address shows confirmation",
      (conv?.context?.phase === "confirm_captured_address" ||
        conv?.context?.phase === "confirm_saved_address") &&
        conv?.context?.previous_address_confirmed !== true &&
        afterAddr === 0,
      `phase=${conv?.context?.phase} sr=${afterAddr}`,
    );

    await postWebhook(mobile, "tomorrow");
    await postWebhook(mobile, tomorrowIso());
    conv = await getConversation(mobile);
    log(
      "B. date during unconfirmed address does not skip confirm",
      (conv?.context?.phase === "confirm_captured_address" ||
        conv?.context?.phase === "confirm_saved_address") &&
        conv?.context?.previous_address_confirmed !== true &&
        conv?.state !== "rate_card_confirmation" &&
        (await countServiceRequests(customer.id)) === 0,
      `phase=${conv?.context?.phase} state=${conv?.state} date=${conv?.context?.service_date}`,
    );

    await postWebhook(mobile, "yes");
    conv = await getConversation(mobile);
    log(
      "standalone yes after prompt confirms",
      conv?.context?.previous_address_confirmed === true || conv?.state === "date_selection",
      `confirmed=${conv?.context?.previous_address_confirmed} state=${conv?.state}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, { state: "date_selection" });
    await postWebhook(mobile, "Tomorrow 8 to 10, Flat 404 Taklene Palghar 401404 yes");
    const conv = await getConversation(mobile);
    const sr = await countServiceRequests(customer.id);
    log(
      "D. address+yes in one message does not auto-confirm unseen address",
      conv?.context?.previous_address_confirmed !== true &&
        sr === 0 &&
        conv?.state !== "rate_card_confirmation" &&
        conv?.state !== "worker_assignment" &&
        !conv?.context?.service_request_id,
      `phase=${conv?.context?.phase} state=${conv?.state} confirmed=${conv?.context?.previous_address_confirmed} sr=${sr}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, {
      state: "date_selection",
      customerPatch: { area: "pending", pincode: "pending", address_line: "pending" },
    });
    await postWebhook(mobile, "Flat 404, Taklene, Palghar, 401404");
    await postWebhook(mobile, "Flat 405, Taklene, Palghar, 401404");
    const conv = await getConversation(mobile);
    const customerRow = await getCustomer(mobile);
    log(
      "E. new address after confirm prompt requires fresh confirmation",
      (conv?.context?.phase === "confirm_captured_address" ||
        conv?.context?.phase === "confirm_saved_address") &&
        conv?.context?.previous_address_confirmed !== true &&
        /405/.test(customerRow?.address_line ?? customerRow?.flat_number ?? "") &&
        (await countServiceRequests(customer.id)) === 0,
      `phase=${conv?.context?.phase} addr=${customerRow?.address_line}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, {
      state: "address_collection",
      context: { phase: "confirm_saved_address", saved_area: "Palghar", saved_pincode: "401404", saved_address_line: "Flat 404, Taklene" },
    });
    await postWebhook(mobile, "How are you?");
    let conv = await getConversation(mobile);
    log(
      "G/saved confirm: question does not confirm",
      conv?.context?.phase === "confirm_saved_address" && (await countServiceRequests(customer.id)) === 0,
      `phase=${conv?.context?.phase}`,
    );
    await postWebhook(mobile, "ok");
    conv = await getConversation(mobile);
    log("saved confirm: ok is not Yes", conv?.context?.previous_address_confirmed !== true, `confirmed=${conv?.context?.previous_address_confirmed}`);
    await postWebhook(mobile, "1");
    conv = await getConversation(mobile);
    log(
      "saved confirm: 1 confirms and can proceed",
      conv?.context?.previous_address_confirmed === true || conv?.state === "date_selection",
      `state=${conv?.state} confirmed=${conv?.context?.previous_address_confirmed}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, {
      state: "date_selection",
      context: { previous_address_confirmed: true },
    });
    const before = { ...(await getConversation(mobile))?.context };
    for (const msg of ["yesterday", "32/09/2026", "31/02/2026", "anytime", "8-10", "99"]) {
      await postWebhook(mobile, msg);
    }
    const conv = await getConversation(mobile);
    log(
      "invalid dates/slots do not reach matching",
      conv?.state === "date_selection" &&
        conv?.state !== "worker_assignment" &&
        (await countServiceRequests(customer.id)) === 0 &&
        conv?.context?.service_name === before.service_name,
      `state=${conv?.state} date=${conv?.context?.service_date}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, {
      state: "rate_card_confirmation",
      context: {
        phase: "awaiting_rate_confirmation",
        service_date: tomorrowIso(),
        preferred_time_slot: "16:00-18:00",
        previous_address_confirmed: false,
      },
    });
    const beforeSr = await countServiceRequests(customer.id);
    await postWebhook(mobile, "1");
    const conv = await getConversation(mobile);
    log(
      "C. rate-card 1 cannot bypass unconfirmed address",
      conv?.context?.phase === "confirm_captured_address" &&
        conv?.state !== "worker_assignment" &&
        (await countServiceRequests(customer.id)) === beforeSr &&
        (await countBookings(customer.id)) === 0,
      `phase=${conv?.context?.phase} state=${conv?.state} confirmed=${conv?.context?.previous_address_confirmed}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, {
      state: "rate_card_confirmation",
      context: {
        phase: "awaiting_rate_confirmation",
        service_date: tomorrowIso(),
        preferred_time_slot: "16:00-18:00",
        previous_address_confirmed: true,
      },
    });
    const beforeSr = await countServiceRequests(customer.id);
    await postWebhook(mobile, "404");
    await postWebhook(mobile, "Flat 404");
    await postWebhook(mobile, "xyz");
    let conv = await getConversation(mobile);
    log(
      "rate-card invalid replies do not start matching",
      conv?.state === "rate_card_confirmation" &&
        conv?.state !== "worker_assignment" &&
        (await countServiceRequests(customer.id)) === beforeSr,
      `state=${conv?.state}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    const customer = await seedBooking(mobile, {
      state: "date_selection",
      context: { previous_address_confirmed: true, service_date: tomorrowIso() },
    });
    const before = await getConversation(mobile);
    await postWebhook(mobile, "hi");
    const afterHi = await getConversation(mobile);
    const customerRow = await getCustomer(mobile);
    log(
      "14. hi on stale date_selection clears service/date and asks service",
      afterHi?.state === "service_selection" &&
        !afterHi?.context?.service_id &&
        !afterHi?.context?.service_name &&
        !afterHi?.context?.service_date &&
        afterHi?.state !== "language_selection" &&
        customerRow?.pincode === "401404" &&
        (await countServiceRequests(customer.id)) === 0,
      `state=${afterHi?.state} service=${afterHi?.context?.service_name ?? "none"} before=${before?.context?.service_name}`,
    );
    await postWebhook(mobile, "thanks");
    await postWebhook(mobile, "okay");
    const afterChatter = await getConversation(mobile);
    log(
      "14b. later chatter stays on service selection without assigning a service",
      afterChatter?.state === "service_selection" &&
        !afterChatter?.context?.service_id &&
        (await countServiceRequests(customer.id)) === 0,
      `state=${afterChatter?.state}`,
    );
    await cleanupTestMobile(mobile);
  }

  {
    const mobile = nextMobile();
    await cleanupTestMobile(mobile);
    await postWebhook(mobile, "hello");
    await postWebhook(mobile, "3");
    await postWebhook(mobile, "plumber");
    await postWebhook(mobile, "Palghar 401404, Flat 404 Taklene");
    let conv = await getConversation(mobile);
    const customer = await getCustomer(mobile);
    const srBeforeConfirm = await countServiceRequests(customer.id);
    log(
      "live A. full address asks confirmation before SR",
      conv?.context?.phase === "confirm_captured_address" && srBeforeConfirm === 0,
      `phase=${conv?.context?.phase} sr=${srBeforeConfirm}`,
    );
    await postWebhook(mobile, "tomorrow");
    await postWebhook(mobile, "ok");
    await postWebhook(mobile, "404");
    conv = await getConversation(mobile);
    log(
      "live negative: date/ok/404 do not bypass address confirmation",
      conv?.context?.phase === "confirm_captured_address" &&
        conv?.context?.previous_address_confirmed !== true &&
        (await countServiceRequests(customer.id)) === 0 &&
        (await countBookings(customer.id)) === 0,
      `phase=${conv?.context?.phase} confirmed=${conv?.context?.previous_address_confirmed} state=${conv?.state}`,
    );
    await postWebhook(mobile, "yes");
    conv = await getConversation(mobile);
    log(
      "live confirm then continue",
      conv?.context?.previous_address_confirmed === true || conv?.state === "date_selection" || conv?.state === "slot_selection",
      `state=${conv?.state} confirmed=${conv?.context?.previous_address_confirmed}`,
    );
    await cleanupTestMobile(mobile);
  }
}

async function run() {
  runUnitTests();
  await runLiveTests();
  console.log(`\n${passCount}/${tests.length} hardening tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
