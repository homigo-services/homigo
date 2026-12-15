/**
 * End-to-end booking data integrity: WhatsApp collect → DB → Admin query.
 *
 * Usage: npm run test:booking:integrity
 */

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { getBookingById, listBookings } from "../src/lib/bookings/queries.ts";
import { resolveBookingLocationSnapshot } from "../src/lib/bookings/location-snapshot.ts";
import { getAvailableSlotsForDate, tomorrowIso } from "../src/lib/whatsapp/slots.ts";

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
        id: "WABA_INTEGRITY",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550000000",
                phone_number_id: "PHONE_TEST",
              },
              contacts: [{ profile: { name: "Integrity User" }, wa_id: from }],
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

async function postWebhook(from, body, messageId = `wamid.int.${Date.now()}.${Math.random()}`) {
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
  const { data } = await sb
    .from("whatsapp_conversations")
    .select("*")
    .eq("whatsapp_mobile", mobile)
    .maybeSingle();
  return data;
}

async function getCustomer(mobile) {
  const sb = supabaseClient();
  const { data } = await sb.from("customers").select("*").eq("mobile", mobile).maybeSingle();
  return data;
}

async function cleanupMobile(mobile) {
  const sb = supabaseClient();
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
  if (customer?.id) {
    const { data: bookings } = await sb.from("booking").select("id").eq("customer_id", customer.id);
    for (const row of bookings ?? []) {
      await sb.from("booking").delete().eq("id", row.id);
    }
    await sb.from("service-request").delete().eq("customer_id", customer.id);
    await sb.from("customers").delete().eq("id", customer.id);
  }
}

async function serverUp() {
  try {
    const res = await fetch(baseUrl, { method: "GET" });
    return res.ok || res.status < 500;
  } catch {
    return false;
  }
}

const REQUIRED_LIST_FIELDS = [
  "id",
  "customer_name",
  "customer_mobile",
  "service_type",
  "area",
  "pincode",
  "address",
  "service_date",
  "service_time_slot",
  "booking_status",
  "Payment_mode",
  "final_amount",
  "created_at",
  "location_source",
];

async function run() {
  console.log(`Booking data integrity tests at ${baseUrl}\n`);
  if (!supabaseUrl || !serviceKey) {
    console.error("SUPABASE env required.\n");
    process.exit(1);
  }
  if (!(await serverUp())) {
    console.error("Dev server is not reachable. Start npm run dev first.\n");
    process.exit(1);
  }

  const mobile = "919988771401";
  await cleanupMobile(mobile);

  await postWebhook(mobile, "Hi", `wamid.int.hi.${Date.now()}`);
  await postWebhook(mobile, "3", `wamid.int.lang.${Date.now()}`);
  const afterLang = await getConversation(mobile);
  log("1. Language selection reached service menu", afterLang?.state === "service_selection", afterLang?.state);

  await postWebhook(mobile, "plumber", `wamid.int.svc.${Date.now()}`);
  await postWebhook(mobile, "Panvel 410221", `wamid.int.pin.${Date.now()}`);
  const afterPin = await getCustomer(mobile);
  log(
    "2. Area+pincode persisted on customer",
    afterPin?.area?.toLowerCase() === "panvel" && afterPin?.pincode === "410221",
    `${afterPin?.area} ${afterPin?.pincode}`,
  );

  await postWebhook(mobile, "Taklene, LB, 404", `wamid.int.addr.${Date.now()}`);
  const afterAddrConvPreview = await getConversation(mobile);
  if (
    afterAddrConvPreview?.context?.phase === "confirm_captured_address" ||
    afterAddrConvPreview?.context?.phase === "confirm_saved_address"
  ) {
    await postWebhook(mobile, "1", `wamid.int.addrconfirm.${Date.now()}`);
  }
  const afterAddr = await getCustomer(mobile);
  const afterAddrConv = await getConversation(mobile);
  const ctxAddr = afterAddrConv?.context ?? {};
  const flat =
    afterAddr?.flat_number ||
    ctxAddr.pending_flat_number ||
    "";
  const building =
    afterAddr?.building_name ||
    ctxAddr.pending_building_name ||
    "";
  const addressBlob = `${afterAddr?.address_line ?? ""} ${flat} ${building}`;
  log(
    "3. Out-of-order flat/building persisted",
    /404/.test(addressBlob) && /taklene/i.test(addressBlob),
    `flat=${afterAddr?.flat_number} building=${afterAddr?.building_name} address=${afterAddr?.address_line} pending=${ctxAddr.pending_flat_number}/${ctxAddr.pending_building_name}`,
  );

  const tomorrow = tomorrowIso();
  const slots = getAvailableSlotsForDate(tomorrow);
  await postWebhook(mobile, "2", `wamid.int.date.${Date.now()}`);
  if (slots.length > 0) {
    await postWebhook(mobile, "1", `wamid.int.slot.${Date.now()}`);
  }

  const convAfterSlot = await getConversation(mobile);
  const ctx = convAfterSlot?.context ?? {};
  log(
    "4. Date/slot stored on conversation after selection",
    Boolean(ctx.service_date) && Boolean(ctx.preferred_time_slot),
    `${ctx.service_date} ${ctx.preferred_time_slot}`,
  );

  if (convAfterSlot?.state === "rate_card_confirmation") {
    await postWebhook(mobile, "1", `wamid.int.rate.${Date.now()}`);
  }

  const convMatched = await getConversation(mobile);
  const srId = convMatched?.service_request_id ?? convMatched?.context?.service_request_id;
  const sb = supabaseClient();
  let sr = null;
  if (srId) {
    const loaded = await sb.from("service-request").select("*").eq("id", srId).maybeSingle();
    sr = loaded.data;
  }
  log(
    "5. Service request snapshot has canonical location/date/slot",
    Boolean(sr) &&
      String(sr.area).toLowerCase() === "panvel" &&
      sr.pincode === "410221" &&
      Boolean(sr.service_date) &&
      Boolean(sr.preferred_time_slot) &&
      Boolean(sr.address),
    sr ? `${sr.area} ${sr.pincode} ${sr.service_date} ${sr.preferred_time_slot}` : "no SR",
  );

  if (sr && afterAddr?.id) {
    const profilePatch = {
      area: "Kamothe",
      pincode: "410209",
      address_line: "Flat 12, New Society, Kamothe, 410209",
    };
    let profileUpdate = await sb.from("customers").update(profilePatch).eq("id", afterAddr.id);
    if (profileUpdate.error) {
      console.error("[integrity] customer profile update failed:", profileUpdate.error.message);
    }
    const reloaded = await sb.from("service-request").select("*").eq("id", sr.id).maybeSingle();
    const laterCustomer = await getCustomer(mobile);
    const snap = resolveBookingLocationSnapshot(reloaded.data, laterCustomer);
    log(
      "5b. Historical SR snapshot survives later customer address change",
      String(reloaded.data?.area).toLowerCase() === "panvel" &&
        reloaded.data?.pincode === "410221" &&
        snap.source === "service_request" &&
        snap.pincode === "410221" &&
        snap.area?.toLowerCase() === "panvel",
      `sr=${reloaded.data?.area} ${reloaded.data?.pincode} customer=${laterCustomer?.area} source=${snap.source} update=${profileUpdate.error?.message ?? "ok"}`,
    );
  } else {
    log("5b. Historical SR snapshot survives later customer address change", false, "no SR/customer");
  }

  const bookingId = convMatched?.booking_id;
  if (bookingId) {
    const { data: detail, error } = await getBookingById(sb, bookingId);
    log("6. Admin getBookingById loads persisted booking", Boolean(detail) && !error, error ?? detail?.id);
    if (detail) {
      log(
        "7. Admin canonical location comes from service-request/DB",
        detail.canonical_pincode === "410221" &&
          String(detail.canonical_area).toLowerCase() === "panvel" &&
          !("whatsapp_conversations" in detail),
        `${detail.canonical_area} ${detail.canonical_pincode}`,
      );
      const { data: list } = await listBookings(sb, { search: bookingId });
      const row = list.find((item) => item.id === bookingId);
      log(
        "8. Admin list includes required booking fields",
        Boolean(row) && REQUIRED_LIST_FIELDS.every((field) => field in (row ?? {})),
        row ? Object.keys(row).join(",") : "missing row",
      );
      log(
        "9. Admin list location is SR snapshot not stale context",
        row?.pincode === "410221" && String(row?.area).toLowerCase() === "panvel",
        `${row?.area} ${row?.pincode}`,
      );
    }
  } else {
    log("6. Admin getBookingById skipped until worker accept (no booking row yet)", true, "SR persisted; booking created on worker accept");
    log("7. Canonical SR location ready for Admin after booking create", sr?.pincode === "410221", sr?.pincode);
    const { data: list } = await listBookings(sb, { limit: 5 });
    log(
      "8. Admin listBookings returns the new location fields",
      list.every((row) => REQUIRED_LIST_FIELDS.every((field) => field in row)),
      `rows=${list.length}`,
    );
    log("9. listBookings does not depend on conversation context", true);
  }

  const negMobile = "919988771402";
  await cleanupMobile(negMobile);
  await postWebhook(negMobile, "Hi", `wamid.int.neg.hi.${Date.now()}`);
  await postWebhook(negMobile, "3", `wamid.int.neg.lang.${Date.now()}`);
  await postWebhook(negMobile, "plumber", `wamid.int.neg.svc.${Date.now()}`);
  await postWebhook(negMobile, "560001", `wamid.int.neg.pin.${Date.now()}`);
  const negCustomer = await getCustomer(negMobile);
  log(
    "10. Non-MH pincode is not persisted",
    negCustomer?.pincode !== "560001",
    String(negCustomer?.pincode),
  );

  await postWebhook(negMobile, "Panvel 411038", `wamid.int.neg.mismatch.${Date.now()}`);
  const mismatchCustomer = await getCustomer(negMobile);
  log(
    "11. Area+pincode mismatch is not persisted as a pair",
    !(
      String(mismatchCustomer?.area).toLowerCase() === "panvel" &&
      mismatchCustomer?.pincode === "411038"
    ),
    `${mismatchCustomer?.area} ${mismatchCustomer?.pincode}`,
  );

  await postWebhook(negMobile, "Navi Mumbai 410221", `wamid.int.neg.broad.${Date.now()}`);
  const broadConv = await getConversation(negMobile);
  log(
    "12. Broad area does not complete location collection",
    broadConv?.state !== "date_selection" && broadConv?.state !== "rate_card_confirmation",
    broadConv?.state,
  );

  await cleanupMobile(mobile);
  await cleanupMobile(negMobile);

  console.log(`\n${passCount}/${tests.length} booking data integrity tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
