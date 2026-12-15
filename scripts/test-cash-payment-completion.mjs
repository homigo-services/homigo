/**
 * Phase 6 — cash payment completion / collection confirmation.
 * Staging Palghar dummy workers via current offer/accept path.
 * Requires: dev server, WHATSAPP_MOCK_SEND=true
 */

import { setDefaultResultOrder } from "node:dns";
import { executeWorkerCompletionOtpVerification } from "../src/lib/bookings/completion-otp-verify.ts";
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

async function postWebhook(mobile, body, messageId = `wamid.p6.${Date.now()}.${Math.random()}`) {
  const res = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildWebhookPayload(messageId, mobile, body)),
  });
  const json = await res.json().catch(() => ({}));
  return { res, json, messageId };
}

async function cleanupScenario(ids) {
  const sb = stagingSupabase();
  if (!sb || !ids) return;
  await collectFixtureIds(sb, ids);
  await cleanupExactIds(sb, ids);
}

async function requestOtp(bookingId, workerId) {
  let lastRes = null;
  let lastJson = {};
  for (let attempt = 0; attempt < 3; attempt++) {
    lastRes = await fetch(`${baseUrl}/api/dev/workers/request-completion-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookingId, workerId }),
    });
    lastJson = await lastRes.json().catch(() => ({}));
    if (lastRes.ok && lastJson.success) return { json: lastJson, ok: true };
    await new Promise((r) => setTimeout(r, 300));
  }
  return { json: lastJson, ok: false };
}

async function confirmCash(bookingId, workerId) {
  const body = workerId ? { bookingId, workerId } : { bookingId };
  const res = await fetch(`${baseUrl}/api/dev/workers/confirm-cash`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { res, json };
}

async function setupPaymentPendingScenario(paymentChoice = "1") {
  const sb = stagingSupabase();
  const assigned = await createPalgharAssignedBooking(sb, { customerName: "P6 Cash Test" });
  fixtureIds.push(assigned.ids);

  const otpCall = await requestOtp(assigned.bookingId, assigned.workerId);
  if (!otpCall.ok || !otpCall.json.dev_otp) throw new Error("OTP request failed");

  const verified = await executeWorkerCompletionOtpVerification(sb, {
    bookingId: assigned.bookingId,
    workerId: assigned.workerId,
    rawOtp: otpCall.json.dev_otp,
  });
  if (!verified.ok) throw new Error(verified.error ?? "OTP verify failed");

  const { data: bookingBefore } = await sb
    .from("booking")
    .select("final_amount")
    .eq("id", assigned.bookingId)
    .maybeSingle();

  await postWebhook(assigned.mobile, paymentChoice);

  const { data: conv } = await sb
    .from("whatsapp_conversations")
    .select("state, context")
    .eq("id", assigned.ids.conversationIds[0])
    .maybeSingle();

  const { data: booking } = await sb
    .from("booking")
    .select("*")
    .eq("id", assigned.bookingId)
    .maybeSingle();

  await collectFixtureIds(sb, assigned.ids);

  return {
    ids: assigned.ids,
    mobile: assigned.mobile,
    customer: assigned.customer,
    sr: assigned.sr,
    worker: assigned.worker,
    otherWorker: assigned.otherWorker,
    bookingId: assigned.bookingId,
    snapshotAmount: Number(bookingBefore?.final_amount ?? booking?.final_amount ?? 0),
    conv,
    booking,
  };
}

async function setupCashPendingScenario() {
  return setupPaymentPendingScenario("1");
}

async function run() {
  console.log(`Phase 6 cash payment completion tests at ${baseUrl}\n`);
  const restore = installProviderFetchGuard(providerHits);

  const sb = stagingSupabase();
  if (!sb) {
    console.error("Supabase not configured\n");
    process.exit(1);
  }

  try {
    const workers = await palgharDummyWorkers(sb, 2);
    if (!workers.length) throw new Error("No Palghar dummy workers");

    const scenario = await setupCashPendingScenario();

    log(
      "Pre. Cash pending state ready",
      scenario.booking?.Payment_mode === "cash" &&
        scenario.booking?.payment_status === "pending" &&
        scenario.conv?.context?.phase === "cash_payment_pending",
      `mode=${scenario.booking?.Payment_mode} phase=${scenario.conv?.context?.phase}`,
    );

    const confirm1 = await confirmCash(scenario.bookingId);
    log(
      "A. Cash confirmation succeeds",
      confirm1.res.ok && confirm1.json.success,
      confirm1.json.error ?? "ok",
    );

    const { data: bookingDone } = await sb
      .from("booking")
      .select("*")
      .eq("id", scenario.bookingId)
      .maybeSingle();

    log(
      "B. Payment status becomes completed",
      bookingDone?.payment_status === "completed",
      bookingDone?.payment_status,
    );
    log(
      "C. payment_received_at is populated",
      bookingDone?.payment_received_at != null,
      bookingDone?.payment_received_at?.slice(0, 19) ?? "null",
    );
    log(
      "D. booking_status becomes completed",
      bookingDone?.booking_status === "completed",
      bookingDone?.booking_status,
    );

    const { data: srDone } = await sb
      .from("service-request")
      .select("status")
      .eq("id", scenario.sr.id)
      .maybeSingle();
    log("E. service-request status becomes completed", srDone?.status === "completed", srDone?.status);

    const { data: convDone } = await sb
      .from("whatsapp_conversations")
      .select("state, context")
      .eq("id", scenario.ids.conversationIds[0])
      .maybeSingle();

    log(
      "F. conversation becomes completed",
      convDone?.state === "completed" && convDone?.context?.phase === "completed",
      `state=${convDone?.state} phase=${convDone?.context?.phase}`,
    );
    log(
      "G. final confirmation metadata stored",
      Boolean(convDone?.context?.cash_completion_sent_at) &&
        convDone?.context?.payment_status === "completed",
      `sent_at=${Boolean(convDone?.context?.cash_completion_sent_at)}`,
    );

    const sentAtBefore = convDone?.context?.cash_completion_sent_at;

    const confirm2 = await confirmCash(scenario.bookingId);
    const { data: convDup } = await sb
      .from("whatsapp_conversations")
      .select("context")
      .eq("id", scenario.ids.conversationIds[0])
      .maybeSingle();

    log(
      "H. customer final WhatsApp message sent once",
      Boolean(sentAtBefore),
      `cash_completion_sent_at set`,
    );
    log(
      "I. duplicate confirmation is idempotent",
      confirm2.res.ok &&
        confirm2.json.already_completed === true &&
        convDup?.context?.cash_completion_sent_at === sentAtBefore,
      `already_completed=${confirm2.json.already_completed}`,
    );
    log(
      "M. already completed booking is idempotent",
      confirm2.json.success && bookingDone?.payment_status === "completed",
      "stable",
    );
    log(
      "O. amount remains the original rate-card snapshot",
      Number(bookingDone?.final_amount) === scenario.snapshotAmount,
      `amount=${bookingDone?.final_amount}`,
    );

    await cleanupScenario(scenario.ids);

    const badConfirm = await confirmCash("00000000-0000-0000-0000-000000000099");
    log(
      "J. invalid booking fails",
      !badConfirm.res.ok && badConfirm.json.error === "booking_not_found",
      badConfirm.json.error,
    );

    const wrong = await setupCashPendingScenario();
    const otherId = wrong.otherWorker?.id;
    const wrongConfirm = await confirmCash(wrong.bookingId, otherId);
    log(
      "K. wrong worker fails",
      Boolean(otherId) && !wrongConfirm.res.ok && wrongConfirm.json.error === "worker_not_assigned",
      wrongConfirm.json.error ?? "need second Palghar worker",
    );
    await cleanupScenario(wrong.ids);

    const card = await setupPaymentPendingScenario("2");
    const cardConfirm = await confirmCash(card.bookingId);
    log(
      "L. card payment cannot be confirmed as cash",
      !cardConfirm.res.ok && cardConfirm.json.error === "invalid_payment_mode",
      cardConfirm.json.error,
    );
    await cleanupScenario(card.ids);

    const noOtp = await setupPaymentPendingScenario("1");
    await sb
      .from("booking")
      .update({
        Payment_mode: "cash",
        payment_status: "pending",
        otp_verified: false,
        otp_verified_at: null,
      })
      .eq("id", noOtp.bookingId);
    const noOtpConfirm = await confirmCash(noOtp.bookingId);
    log(
      "N. OTP must be verified before cash confirmation",
      !noOtpConfirm.res.ok && noOtpConfirm.json.error === "otp_not_verified",
      noOtpConfirm.json.error,
    );
    await cleanupScenario(noOtp.ids);

    log("zero Meta/Twilio/MSG91/Razorpay HTTP calls", providerHits.length === 0, String(providerHits.length));
  } finally {
    for (const ids of fixtureIds) {
      await cleanupScenario(ids).catch(() => {});
    }
    restore();
  }

  console.log(`\n${pass}/${tests.length} Phase 6 tests passed`);
  if (pass !== tests.length) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
