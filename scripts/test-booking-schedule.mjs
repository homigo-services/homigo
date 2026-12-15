/**
 * Time-sensitive booking date/slot validation (independent of 24h inactivity).
 *
 * Requires: dev server, Supabase service role, seeded services.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-booking-schedule.mjs
 */

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { CONVERSATION_INACTIVITY_MS } from "../src/lib/whatsapp/conversation-inactivity.ts";
import {
  addDaysIso,
  getAvailableSlotsForDate,
  TIME_SLOTS,
  todayIso,
  tomorrowIso,
} from "../src/lib/whatsapp/slots.ts";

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

function isoMsAgo(ms) {
  return new Date(Date.now() - ms).toISOString();
}

function yesterdayIso() {
  return addDaysIso(todayIso(), -1);
}

function buildPayload(messageId, from, body) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA_SCHED",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550000000",
                phone_number_id: "PHONE_TEST",
              },
              contacts: [{ profile: { name: "Sched Test" }, wa_id: from }],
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

async function postWebhook(from, body, messageId = `wamid.sched.${Date.now()}.${Math.random()}`) {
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
    await sb.from("service-request").delete().eq("customer_id", customer.id);
    await sb.from("customers").delete().eq("id", customer.id);
  }
}

async function ensureCustomerAndConversation(mobile) {
  await postWebhook(mobile, "hi", `wamid.sched.boot.${mobile}.${Date.now()}`);
  await postWebhook(mobile, "3", `wamid.sched.lang.${mobile}.${Date.now()}`);
  const sb = supabaseClient();
  await sb
    .from("customers")
    .update({
      area: "Kothrud",
      pincode: "411038",
      address_line: "Flat 12, Test Residency",
      flat_number: "12",
      building_name: "Test Residency",
    })
    .eq("mobile", mobile);
  return getConversation(mobile);
}

async function patchConversation(mobile, patch) {
  const sb = supabaseClient();
  const next = { ...patch };
  if (next.last_message_at && next.last_activity_at === undefined) {
    next.last_activity_at = next.last_message_at;
    next.expires_at = new Date(new Date(next.last_message_at).getTime() + CONVERSATION_INACTIVITY_MS).toISOString();
  }
  if (next.context && next.last_activity_at) {
    next.context = {
      ...next.context,
      customer_last_activity_at: next.last_activity_at,
      customer_expires_at:
        next.expires_at ??
        new Date(new Date(next.last_activity_at).getTime() + CONVERSATION_INACTIVITY_MS).toISOString(),
    };
  }
  const { data, error } = await sb
    .from("whatsapp_conversations")
    .update({ ...next, updated_at: new Date().toISOString() })
    .eq("whatsapp_mobile", mobile)
    .select("*")
    .maybeSingle();
  if (!error) return data;
  const { last_activity_at, expires_at, ...rest } = next;
  const context = {
    ...(rest.context ?? {}),
    ...(last_activity_at ? { customer_last_activity_at: last_activity_at } : {}),
    ...(expires_at ? { customer_expires_at: expires_at } : {}),
  };
  const retry = await sb
    .from("whatsapp_conversations")
    .update({ ...rest, context, updated_at: new Date().toISOString() })
    .eq("whatsapp_mobile", mobile)
    .select("*")
    .maybeSingle();
  return retry.data;
}

async function fetchFirstService() {
  const sb = supabaseClient();
  const primary = await sb.from("services").select("id, name").eq("is_active", true).order("name").limit(1);
  if (!primary.error && primary.data?.[0]) return primary.data[0];

  const fallback = await sb
    .from("services")
    .select("id, service_name")
    .eq("is_active", true)
    .order("service_name")
    .limit(1);
  if (fallback.data?.[0]) {
    return { id: fallback.data[0].id, name: fallback.data[0].service_name };
  }

  const any = await sb.from("services").select("id, name, service_name").limit(1).maybeSingle();
  if (any.data) {
    return { id: any.data.id, name: any.data.name ?? any.data.service_name };
  }
  return null;
}

function bookingContext(service, extra = {}) {
  return {
    phase: extra.phase ?? "booking",
    whatsapp_onboarding_started: true,
    language_confirmed_at: new Date().toISOString(),
    service_id: service.id,
    service_name: service.name,
    saved_area: "Kothrud",
    saved_pincode: "411038",
    saved_address_line: "Flat 12, Test Residency",
    pending_flat_number: "12",
    pending_building_name: "Test Residency",
    previous_address_confirmed: true,
    ...extra,
  };
}

function preservedLocation(conv) {
  return (
    conv?.context?.service_id &&
    (conv?.context?.saved_area === "Kothrud" || conv?.context?.pending_flat_number === "12")
  );
}

async function run() {
  console.log(`Booking date/slot schedule tests at ${baseUrl}\n`);
  if (!supabaseUrl || !serviceKey) {
    console.error("SUPABASE env required.\n");
    process.exit(1);
  }

  const service = await fetchFirstService();
  if (!service?.id) {
    console.error("No active service — run seed first.\n");
    process.exit(1);
  }

  const today = todayIso();
  const tomorrow = tomorrowIso();
  const yesterday = yesterdayIso();
  const remainingToday = getAvailableSlotsForDate(today);
  const pastToday = TIME_SLOTS.find((s) => !remainingToday.some((a) => a.value === s.value));
  const futureSlot = remainingToday[0] ?? TIME_SLOTS[TIME_SLOTS.length - 1];
  const mobileBase = "919988770";

  {
    const mobile = `${mobileBase}001`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "rate_card_confirmation",
      last_message_at: isoMsAgo(10 * 60 * 1000),
      context: bookingContext(service, {
        phase: "awaiting_rate_confirmation",
        service_date: tomorrow,
        preferred_time_slot: "16:00-18:00",
      }),
    });
    await postWebhook(mobile, "Hi", `wamid.sched.future.${Date.now()}`);
    const conv = await getConversation(mobile);
    log(
      "13. Future date/slot continues (no schedule recovery)",
      conv?.state === "rate_card_confirmation" &&
        conv?.context?.service_date === tomorrow &&
        conv?.context?.preferred_time_slot === "16:00-18:00",
      `state=${conv?.state} date=${conv?.context?.service_date}`,
    );
  }

  {
    const mobile = `${mobileBase}002`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "rate_card_confirmation",
      last_message_at: isoMsAgo(10 * 60 * 1000),
      context: bookingContext(service, {
        phase: "awaiting_rate_confirmation",
        service_date: yesterday,
        preferred_time_slot: "16:00-18:00",
      }),
    });
    await postWebhook(mobile, "Hi", `wamid.sched.date.${Date.now()}`);
    const conv = await getConversation(mobile);
    log(
      "6. Active conversation + expired date recovers only date",
      conv?.state === "date_selection" &&
        !conv?.context?.service_date &&
        !conv?.context?.preferred_time_slot &&
        conv?.context?.service_id === service.id &&
        preservedLocation(conv) &&
        conv?.state !== "language_selection",
      `state=${conv?.state} service=${conv?.context?.service_id ? "kept" : "lost"} date=${conv?.context?.service_date ?? "none"}`,
    );
  }

  if (pastToday) {
    const mobile = `${mobileBase}003`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "rate_card_confirmation",
      last_message_at: isoMsAgo(10 * 60 * 1000),
      context: bookingContext(service, {
        phase: "awaiting_rate_confirmation",
        service_date: today,
        preferred_time_slot: pastToday.value,
      }),
    });
    await postWebhook(mobile, "Hi", `wamid.sched.slot.${Date.now()}`);
    const conv = await getConversation(mobile);
    const expectSlot = remainingToday.length > 0 ? "slot_selection" : "date_selection";
    log(
      "5. Active conversation + expired slot recovers schedule only",
      conv?.state === expectSlot &&
        !conv?.context?.preferred_time_slot &&
        conv?.context?.service_id === service.id &&
        (expectSlot === "date_selection" || conv?.context?.service_date === today) &&
        preservedLocation(conv),
      `state=${conv?.state} date=${conv?.context?.service_date ?? "none"} slot=${conv?.context?.preferred_time_slot ?? "none"}`,
    );
  } else {
    log("5. Active conversation + expired slot recovers schedule only", true, "skipped — no past slot at this hour");
  }

  {
    const mobile = `${mobileBase}004`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "rate_card_confirmation",
      last_message_at: isoMsAgo(CONVERSATION_INACTIVITY_MS + 120_000),
      context: bookingContext(service, {
        phase: "awaiting_rate_confirmation",
        service_date: yesterday,
        preferred_time_slot: "16:00-18:00",
      }),
    });
    await postWebhook(mobile, "Hi", `wamid.sched.inact.${Date.now()}`);
    const conv = await getConversation(mobile);
    log(
      "7. Expired conversation still uses 24h inactivity reset",
      conv?.state === "service_selection" &&
        !conv?.context?.service_id &&
        !conv?.context?.service_date &&
        conv?.state !== "date_selection" &&
        conv?.state !== "worker_assignment",
      `state=${conv?.state} service=${conv?.context?.service_id ?? "none"}`,
    );
  }

  {
    const mobile = `${mobileBase}005`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "rate_card_confirmation",
      last_message_at: isoMsAgo(10 * 60 * 1000),
      context: bookingContext(service, {
        phase: "awaiting_rate_confirmation",
        service_date: yesterday,
        preferred_time_slot: "16:00-18:00",
        service_request_id: "00000000-0000-0000-0000-000000000091",
      }),
    });
    await postWebhook(mobile, "1", `wamid.sched.rc.date.${Date.now()}`);
    const conv = await getConversation(mobile);
    log(
      "9. Rate card 1 with expired date does not confirm",
      conv?.state === "date_selection" &&
        conv?.state !== "worker_assignment" &&
        !conv?.context?.preferred_time_slot &&
        conv?.context?.service_id === service.id,
      `state=${conv?.state}`,
    );
  }

  if (pastToday) {
    const mobile = `${mobileBase}006`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "rate_card_confirmation",
      last_message_at: isoMsAgo(10 * 60 * 1000),
      context: bookingContext(service, {
        phase: "awaiting_rate_confirmation",
        service_date: today,
        preferred_time_slot: pastToday.value,
      }),
    });
    await postWebhook(mobile, "1", `wamid.sched.rc.slot.${Date.now()}`);
    const conv = await getConversation(mobile);
    const expectSlot = remainingToday.length > 0 ? "slot_selection" : "date_selection";
    log(
      "8. Rate card 1 with expired slot does not confirm",
      conv?.state === expectSlot && conv?.state !== "worker_assignment" && !conv?.context?.preferred_time_slot,
      `state=${conv?.state}`,
    );
  } else {
    log("8. Rate card 1 with expired slot does not confirm", true, "skipped — no past slot at this hour");
  }

  {
    const mobile = `${mobileBase}007`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "worker_assignment",
      last_message_at: isoMsAgo(5 * 60 * 1000),
      context: bookingContext(service, {
        phase: "worker_matching_pending",
        service_date: tomorrow,
        preferred_time_slot: "16:00-18:00",
      }),
    });
    await postWebhook(mobile, "Hi", `wamid.sched.wa.valid.${Date.now()}`);
    const conv = await getConversation(mobile);
    log(
      "10. Worker assignment + valid date/slot stays matching",
      conv?.state === "worker_assignment" &&
        !conv?.context?.inactivity_reset_at &&
        conv?.context?.service_date === tomorrow,
      `state=${conv?.state}`,
    );
  }

  {
    const mobile = `${mobileBase}008`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "worker_assignment",
      last_message_at: isoMsAgo(5 * 60 * 1000),
      context: bookingContext(service, {
        phase: "worker_matching_pending",
        service_date: yesterday,
        preferred_time_slot: "16:00-18:00",
      }),
    });
    await postWebhook(mobile, "Hi", `wamid.sched.wa.date.${Date.now()}`);
    const conv = await getConversation(mobile);
    log(
      "12. Worker assignment + expired date recovers date",
      conv?.state === "date_selection" &&
        conv?.state !== "worker_assignment" &&
        !conv?.context?.service_date &&
        conv?.context?.service_id === service.id,
      `state=${conv?.state}`,
    );
  }

  if (pastToday) {
    const mobile = `${mobileBase}009`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "worker_assignment",
      last_message_at: isoMsAgo(5 * 60 * 1000),
      context: bookingContext(service, {
        phase: "worker_matching_pending",
        service_date: today,
        preferred_time_slot: pastToday.value,
      }),
    });
    await postWebhook(mobile, "Hi", `wamid.sched.wa.slot.${Date.now()}`);
    const conv = await getConversation(mobile);
    const expectSlot = remainingToday.length > 0 ? "slot_selection" : "date_selection";
    log(
      "11. Worker assignment + expired slot recovers slot",
      conv?.state === expectSlot && conv?.state !== "worker_assignment" && !conv?.context?.preferred_time_slot,
      `state=${conv?.state}`,
    );
  } else {
    log("11. Worker assignment + expired slot recovers slot", true, "skipped — no past slot at this hour");
  }

  {
    const mobile = `${mobileBase}010`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "rate_card_confirmation",
      last_message_at: isoMsAgo(10 * 60 * 1000),
      context: bookingContext(service, {
        phase: "awaiting_rate_confirmation",
        service_date: yesterday,
        preferred_time_slot: "16:00-18:00",
      }),
    });
    const messageId = `wamid.sched.dup.${Date.now()}`;
    await postWebhook(mobile, "Hi", messageId);
    const first = await getConversation(mobile);
    await new Promise((r) => setTimeout(r, 800));
    await postWebhook(mobile, "Hi", messageId);
    const dup = await getConversation(mobile);
    log(
      "15. Duplicate webhook does not mutate booking twice",
      first?.state === dup?.state &&
        first?.context?.service_id === dup?.context?.service_id &&
        first?.updated_at === dup?.updated_at,
      `state=${dup?.state}`,
    );
  }

  {
    const mobile = `${mobileBase}011`;
    await cleanupMobile(mobile);
    await ensureCustomerAndConversation(mobile);
    await patchConversation(mobile, {
      state: "slot_selection",
      last_message_at: isoMsAgo(10 * 60 * 1000),
      context: bookingContext(service, {
        phase: "slot_selection",
        service_date: yesterday,
        preferred_time_slot: "16:00-18:00",
      }),
    });
    await postWebhook(mobile, "Hi", `wamid.sched.keep.${Date.now()}`);
    const conv = await getConversation(mobile);
    log(
      "17. Service/location/address preserved during date recovery",
      conv?.context?.service_id === service.id &&
        conv?.context?.service_name === service.name &&
        preservedLocation(conv) &&
        conv?.state === "date_selection",
      `service=${conv?.context?.service_name} state=${conv?.state}`,
    );
  }

  void futureSlot;

  console.log(`\n${passCount}/${tests.length} booking schedule tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
