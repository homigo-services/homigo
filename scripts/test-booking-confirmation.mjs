/**
 * Phase 4C — post-assignment booking confirmation tests.
 * Staging Palghar dummy workers via current offer/accept path.
 */

import { setDefaultResultOrder } from "node:dns";
import { acceptWorkerOffer } from "../src/lib/workers/offer-actions.ts";
import {
  cleanupExactIds,
  collectFixtureIds,
  createPalgharAssignedBooking,
  installProviderFetchGuard,
  loadStagingEnv,
  palgharDummyWorkers,
  stagingSupabase,
} from "./lib/staging-offer-fixtures.mjs";

setDefaultResultOrder("ipv4first");

const baseUrl = process.argv[2] ?? "http://localhost:3000";
loadStagingEnv();

const tests = [];
let pass = 0;
const providerHits = [];
const fixtureIds = [];

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) pass += 1;
}

function buildWebhookPayload(messageId, from, body) {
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

async function run() {
  console.log(`Phase 4C booking confirmation tests at ${baseUrl}\n`);
  const restore = installProviderFetchGuard(providerHits);
  const sb = stagingSupabase();
  if (!sb) {
    console.error("Supabase not configured\n");
    process.exit(1);
  }

  try {
    const workers = await palgharDummyWorkers(sb, 2);
    if (!workers.length) {
      console.error("No Palghar dummy workers found.\n");
      process.exit(1);
    }

    const assigned = await createPalgharAssignedBooking(sb, { customerName: "P4C Confirm Test" });
    fixtureIds.push(assigned.ids);
    const { sr, customer, mobile, bookingId, workerId, offer, ids } = assigned;

    log(
      "A. Worker accept creates assigned booking",
      Boolean(assigned.acceptResult.ok && bookingId),
      `booking=${bookingId?.slice(0, 8)}`,
    );

    const { data: booking } = await sb.from("booking").select("*").eq("id", bookingId).maybeSingle();

    log(
      "B. Booking status assigned + worker linked",
      booking?.booking_status === "assigned" && booking?.worker_id === workerId,
      `status=${booking?.booking_status}`,
    );

    const { data: srAfter } = await sb.from("service-request").select("status").eq("id", sr.id).maybeSingle();
    log("C. Service-request status assigned", srAfter?.status === "assigned", `status=${srAfter?.status}`);

    const { data: workerAfter } = await sb
      .from("workers")
      .select("is_available")
      .eq("id", workerId)
      .maybeSingle();
    log(
      "D. Worker unavailable after accept",
      workerAfter?.is_available === false,
      `available=${workerAfter?.is_available}`,
    );

    const { data: offers } = await sb
      .from("worker_service_offers")
      .select("status, worker_id")
      .eq("service_request_id", sr.id);
    const winners = (offers ?? []).filter((o) => o.status === "accepted");
    const losers = (offers ?? []).filter((o) => o.status === "cancelled");
    log(
      "E. One accepted offer, others cancelled",
      winners.length === 1 && losers.length === (offers?.length ?? 0) - 1,
      `accepted=${winners.length} cancelled=${losers.length}`,
    );

    const { data: conv } = await sb
      .from("whatsapp_conversations")
      .select("state, booking_id, context")
      .eq("id", ids.conversationIds[0])
      .maybeSingle();

    log(
      "F. Conversation booking_confirmed + confirmation sent",
      conv?.state === "booking_confirmed" &&
        conv?.booking_id === bookingId &&
        conv?.context?.confirmation_sent_at,
      `state=${conv?.state}`,
    );

    log(
      "G. Correct final_amount on booking",
      Number(booking?.final_amount) === 1000,
      `amount=${booking?.final_amount}`,
    );

    const sentAtBefore = conv?.context?.confirmation_sent_at;

    const dup = await acceptWorkerOffer(sb, {
      offerId: offer.id,
      workerId,
      channel: "app",
    });

    const { count: bookingCount } = await sb
      .from("booking")
      .select("id", { count: "exact", head: true })
      .eq("sevice_request_id", sr.id);

    const { data: convAfterDup } = await sb
      .from("whatsapp_conversations")
      .select("context")
      .eq("id", ids.conversationIds[0])
      .maybeSingle();

    log(
      "H. Duplicate accept is rejected or idempotent",
      (dup.ok === true && dup.bookingId === bookingId) ||
        dup.error === "already_accepted" ||
        dup.error === "worker_already_assigned",
      `ok=${dup.ok} error=${dup.error ?? ""}`,
    );
    log("I. No duplicate booking", bookingCount === 1, `count=${bookingCount}`);
    log(
      "J. confirmation_sent_at unchanged on duplicate",
      convAfterDup?.context?.confirmation_sent_at === sentAtBefore,
      "idempotent",
    );

    const msgId = `wamid.p4c.${Date.now()}`;
    const whRes = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildWebhookPayload(msgId, mobile, "hi")),
    });
    const whJson = await whRes.json().catch(() => ({}));

    const { data: convAfterHi } = await sb
      .from("whatsapp_conversations")
      .select("state, context")
      .eq("id", ids.conversationIds[0])
      .maybeSingle();

    log(
      "K. Post-confirm webhook stays booking_confirmed",
      whRes.ok &&
        whJson.success !== false &&
        convAfterHi?.state === "booking_confirmed" &&
        convAfterHi?.state !== "language_selection",
      `state=${convAfterHi?.state}`,
    );

    const badRes = await fetch(`${baseUrl}/api/workers/offers/invalid-token-p4c`, { method: "POST" });
    log("L. Invalid token rejected", badRes.status === 400, `status=${badRes.status}`);

    await collectFixtureIds(sb, ids);
    await cleanupExactIds(sb, ids);
    log("zero Meta/Twilio/MSG91/Razorpay HTTP calls", providerHits.length === 0, String(providerHits.length));
  } finally {
    for (const ids of fixtureIds) {
      await collectFixtureIds(sb, ids).catch(() => {});
      await cleanupExactIds(sb, ids).catch(() => {});
    }
    restore();
  }

  console.log(`\n${pass}/${tests.length} Phase 4C tests passed`);
  if (pass !== tests.length) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
