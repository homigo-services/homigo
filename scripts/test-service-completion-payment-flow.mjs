/**
 * Phase 5 — service completion OTP → payment selection → payment pending.
 * Staging Palghar dummy workers via current offer/accept path.
 */

import { createHash } from "node:crypto";
import { setDefaultResultOrder } from "node:dns";
import {
  cleanupExactIds,
  collectFixtureIds,
  createPalgharAssignedBooking,
  createWorkerSessionCookie,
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

async function postWebhook(mobile, body, messageId = `wamid.p5.${Date.now()}.${Math.random()}`) {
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

async function setupConfirmedBooking(lang = "en") {
  const sb = stagingSupabase();
  const assigned = await createPalgharAssignedBooking(sb, {
    lang,
    customerName: "P5 Completion Test",
  });
  fixtureIds.push(assigned.ids);
  return {
    ids: assigned.ids,
    mobile: assigned.mobile,
    customer: assigned.customer,
    sr: assigned.sr,
    worker: assigned.worker,
    otherWorker: assigned.otherWorker,
    bookingId: assigned.bookingId,
    workerId: assigned.workerId,
  };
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
    if (lastRes.ok && lastJson.success) {
      return { res: lastRes, json: lastJson, ok: true };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { res: lastRes, json: lastJson, ok: false };
}

async function verifyOtpWorkerApi(bookingId, otp, sessionCookie, { retry = true } = {}) {
  let last = { res: null, json: {}, ok: false };
  const attempts = retry ? 5 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const res = await fetch(`${baseUrl}/api/worker/bookings/${bookingId}/verify-completion-otp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie,
      },
      body: JSON.stringify({ otp }),
    });
    const json = await res.json().catch(() => ({}));
    last = { res, json, ok: res.ok && json.ok };
    if (last.ok) return last;
    if (res.status >= 400 && res.status < 500) return last;
    await new Promise((r) => setTimeout(r, 250));
  }
  return last;
}

async function confirmCashWorkerApi(bookingId, sessionCookie) {
  const res = await fetch(`${baseUrl}/api/worker/bookings/${bookingId}/confirm-cash`, {
    method: "POST",
    headers: { Cookie: sessionCookie },
  });
  const json = await res.json().catch(() => ({}));
  return { res, json, ok: res.ok && json.ok };
}

async function run() {
  console.log(`Phase 5 service completion + payment tests at ${baseUrl}\n`);
  const restore = installProviderFetchGuard(providerHits);
  const sb = stagingSupabase();
  if (!sb) {
    console.error("Supabase not configured\n");
    process.exit(1);
  }

  try {
    const workers = await palgharDummyWorkers(sb, 2);
    if (!workers.length) throw new Error("No Palghar dummy workers");

    const scenario = await setupConfirmedBooking("en");

    const otpCall = await requestOtp(scenario.bookingId, scenario.workerId);
    const otpJson = otpCall.json;
    log(
      "A. Assigned booking can request OTP",
      otpCall.ok && otpJson.success && otpJson.message_sent,
      `sent=${otpJson.message_sent} err=${otpJson.error ?? "none"}`,
    );

    const { data: bookingAfterOtp } = await sb
      .from("booking")
      .select("*")
      .eq("id", scenario.bookingId)
      .maybeSingle();

    const other = scenario.otherWorker;
    const badWorkerCall = other
      ? await requestOtp(scenario.bookingId, other.id)
      : { ok: true, json: {} };
    const badWorkerJson = badWorkerCall.json;
    log(
      "B. Wrong worker cannot request OTP",
      Boolean(other) && !badWorkerCall.ok && badWorkerJson.error === "worker_not_assigned",
      badWorkerJson.error ?? "need second Palghar worker",
    );

    const rawInDb =
      bookingAfterOtp?.service_completion_otp != null &&
      String(bookingAfterOtp.service_completion_otp).length === 6;
    log(
      "C. OTP hash stored, raw OTP not stored",
      Boolean(bookingAfterOtp?.completion_otp_hash) &&
        !rawInDb &&
        !bookingAfterOtp?.completion_otp_hash?.includes(otpJson.dev_otp ?? "XXXXXX"),
      `hash=${bookingAfterOtp?.completion_otp_hash?.slice(0, 8)}…`,
    );

    const genAt = new Date(bookingAfterOtp.otp_generated_at).getTime();
    const expAt = new Date(bookingAfterOtp.otp_expires_at).getTime();
    const ttlMin = (expAt - genAt) / 60000;
    log("D. OTP expiry is set", ttlMin >= 9 && ttlMin <= 11, `ttl=${ttlMin.toFixed(1)}m`);

    const { data: convOtp } = await sb
      .from("whatsapp_conversations")
      .select("state, context")
      .eq("id", scenario.ids.conversationIds[0])
      .maybeSingle();
    log(
      "E. Customer receives mocked OTP message",
      convOtp?.state === "service_completion" &&
        convOtp?.context?.phase === "otp_pending" &&
        Boolean(convOtp?.context?.dev_completion_otp ?? otpJson.dev_otp),
      `dev_otp=${Boolean(otpJson.dev_otp)}`,
    );

    const devOtp = otpJson.dev_otp ?? convOtp?.context?.dev_completion_otp;
    const workerSession = await createWorkerSessionCookie(sb, scenario.workerId, scenario.ids);

    const prePay = await postWebhook(scenario.mobile, "1");
    const { data: bookingPrePay } = await sb
      .from("booking")
      .select("Payment_mode, otp_verified")
      .eq("id", scenario.bookingId)
      .maybeSingle();
    log(
      "K. Payment menu blocked before OTP verification",
      prePay.res.ok && !bookingPrePay?.Payment_mode && bookingPrePay?.otp_verified !== true,
      `mode=${bookingPrePay?.Payment_mode ?? "null"}`,
    );

    const customerOtpTry = await postWebhook(scenario.mobile, devOtp);
    const { data: bookingAfterCustomerOtp } = await sb
      .from("booking")
      .select("otp_verified")
      .eq("id", scenario.bookingId)
      .maybeSingle();
    log(
      "F0. Customer OTP entry does not verify",
      customerOtpTry.res.ok && bookingAfterCustomerOtp?.otp_verified !== true,
      `verified=${bookingAfterCustomerOtp?.otp_verified}`,
    );

    const verifyRes = await verifyOtpWorkerApi(scenario.bookingId, devOtp, workerSession);
    const { data: bookingVerified } = await sb
      .from("booking")
      .select("otp_verified, otp_verified_at, Payment_mode")
      .eq("id", scenario.bookingId)
      .maybeSingle();
    const { data: convVerified } = await sb
      .from("whatsapp_conversations")
      .select("state, context")
      .eq("id", scenario.ids.conversationIds[0])
      .maybeSingle();
    log(
      "F. Worker verifies OTP via authenticated API",
      verifyRes.ok &&
        bookingVerified?.otp_verified === true &&
        convVerified?.context?.phase === "payment_selection",
      `verified=${bookingVerified?.otp_verified} phase=${convVerified?.context?.phase ?? "none"} api=${verifyRes.json?.error ?? "ok"}`,
    );

    const cashRes = await postWebhook(scenario.mobile, "1");
    const { data: bookingCash } = await sb
      .from("booking")
      .select("Payment_mode, payment_status, payment_received_at, final_amount")
      .eq("id", scenario.bookingId)
      .maybeSingle();
    const { data: convCash } = await sb
      .from("whatsapp_conversations")
      .select("state, context")
      .eq("id", scenario.ids.conversationIds[0])
      .maybeSingle();
    log(
      "L. Cash selection stores Payment_mode=cash and final_amount=1000",
      cashRes.res.ok &&
        bookingCash?.Payment_mode === "cash" &&
        convCash?.state === "payment_pending" &&
        Number(bookingCash?.final_amount) === 1000,
      `mode=${bookingCash?.Payment_mode} amount=${bookingCash?.final_amount}`,
    );
    log("N. Payment remains pending", bookingCash?.payment_status === "pending", bookingCash?.payment_status);
    log("O. payment_received_at remains null", bookingCash?.payment_received_at == null, "null");

    const cashConfirm = await confirmCashWorkerApi(scenario.bookingId, workerSession);
    const { data: bookingCashDone } = await sb
      .from("booking")
      .select("payment_status, booking_status, payment_received_at, final_amount")
      .eq("id", scenario.bookingId)
      .maybeSingle();
    log(
      "L2. Worker cash confirm completes booking (₹1000)",
      cashConfirm.ok &&
        bookingCashDone?.payment_status === "completed" &&
        bookingCashDone?.booking_status === "completed" &&
        Number(bookingCashDone?.final_amount) === 1000,
      `status=${bookingCashDone?.payment_status}`,
    );

    const dupPayMsg = `wamid.p5.duppay.${Date.now()}`;
    await postWebhook(scenario.mobile, "2", dupPayMsg);
    await postWebhook(scenario.mobile, "2", dupPayMsg);
    const { data: bookingDupPay } = await sb
      .from("booking")
      .select("Payment_mode")
      .eq("id", scenario.bookingId)
      .maybeSingle();
    log(
      "Q. Duplicate payment selection handled safely",
      bookingDupPay?.Payment_mode === "cash",
      `mode=${bookingDupPay?.Payment_mode}`,
    );

    await cleanupScenario(scenario.ids);

    const wrongScenario = await setupConfirmedBooking("en");
    await requestOtp(wrongScenario.bookingId, wrongScenario.workerId);
    const wrongSession = await createWorkerSessionCookie(sb, wrongScenario.workerId, wrongScenario.ids);
    await verifyOtpWorkerApi(wrongScenario.bookingId, "000000", wrongSession, { retry: false });
    const { data: bookingWrong } = await sb
      .from("booking")
      .select("otp_attempts, otp_verified")
      .eq("id", wrongScenario.bookingId)
      .maybeSingle();
    log(
      "G. Wrong OTP increments attempts",
      bookingWrong?.otp_attempts === 1 && bookingWrong?.otp_verified !== true,
      `attempts=${bookingWrong?.otp_attempts}`,
    );
    await cleanupScenario(wrongScenario.ids);

    const expScenario = await setupConfirmedBooking("en");
    const expOtpRes = await requestOtp(expScenario.bookingId, expScenario.workerId);
    const expOtpJson = expOtpRes.json;
    const expSession = await createWorkerSessionCookie(sb, expScenario.workerId, expScenario.ids);
    const past = new Date(Date.now() - 60_000).toISOString();
    await sb.from("booking").update({ otp_expires_at: past }).eq("id", expScenario.bookingId);
    const expVerify = await verifyOtpWorkerApi(expScenario.bookingId, expOtpJson.dev_otp, expSession);
    const { data: bookingExp } = await sb
      .from("booking")
      .select("otp_verified")
      .eq("id", expScenario.bookingId)
      .maybeSingle();
    log(
      "H. Expired OTP rejected",
      !expVerify.ok && bookingExp?.otp_verified !== true,
      `verified=${bookingExp?.otp_verified}`,
    );
    await cleanupScenario(expScenario.ids);

    const limitScenario = await setupConfirmedBooking("en");
    await requestOtp(limitScenario.bookingId, limitScenario.workerId);
    const limitSession = await createWorkerSessionCookie(sb, limitScenario.workerId, limitScenario.ids);
    for (let i = 0; i < 5; i++) {
      await verifyOtpWorkerApi(limitScenario.bookingId, "111111", limitSession, { retry: false });
    }
    const { data: bookingLimit } = await sb
      .from("booking")
      .select("otp_attempts, otp_verified")
      .eq("id", limitScenario.bookingId)
      .maybeSingle();
    const limitVerify = await verifyOtpWorkerApi(limitScenario.bookingId, "222222", limitSession, {
      retry: false,
    });
    log(
      "I. Attempt limit enforced",
      bookingLimit?.otp_attempts >= 5 && bookingLimit?.otp_verified !== true && !limitVerify.ok,
      `attempts=${bookingLimit?.otp_attempts}`,
    );
    await cleanupScenario(limitScenario.ids);

    const idemScenario = await setupConfirmedBooking("en");
    const idemOtp = await requestOtp(idemScenario.bookingId, idemScenario.workerId);
    const idemOtpJson = idemOtp.json;
    const idemSession = await createWorkerSessionCookie(sb, idemScenario.workerId, idemScenario.ids);
    await verifyOtpWorkerApi(idemScenario.bookingId, idemOtpJson.dev_otp, idemSession);
    const idemAgain = await verifyOtpWorkerApi(idemScenario.bookingId, idemOtpJson.dev_otp, idemSession);
    const { data: bookingIdem } = await sb
      .from("booking")
      .select("otp_verified, otp_attempts")
      .eq("id", idemScenario.bookingId)
      .maybeSingle();
    log(
      "J. Duplicate worker OTP verify is idempotent",
      idemAgain.ok &&
        idemAgain.json.already_verified === true &&
        bookingIdem?.otp_verified === true &&
        (bookingIdem?.otp_attempts ?? 0) === 0,
      `verified=${bookingIdem?.otp_verified}`,
    );
    await cleanupScenario(idemScenario.ids);

    const upiScenario = await setupConfirmedBooking("en");
    const upiOtp = await requestOtp(upiScenario.bookingId, upiScenario.workerId);
    const upiOtpJson = upiOtp.json;
    const upiSession = await createWorkerSessionCookie(sb, upiScenario.workerId, upiScenario.ids);
    await verifyOtpWorkerApi(upiScenario.bookingId, upiOtpJson.dev_otp, upiSession);
    await postWebhook(upiScenario.mobile, "2");
    const { data: bookingUpi } = await sb
      .from("booking")
      .select("Payment_mode, payment_status, payment_received_at, final_amount, otp_verified")
      .eq("id", upiScenario.bookingId)
      .maybeSingle();
    log(
      "M. UPI selection stores Payment_mode=upi and final_amount=990",
      bookingUpi?.Payment_mode === "upi" &&
        bookingUpi?.payment_status === "pending" &&
        bookingUpi?.otp_verified === true &&
        Number(bookingUpi?.final_amount) === 990,
      `mode=${bookingUpi?.Payment_mode} amount=${bookingUpi?.final_amount}`,
    );
    log(
      "O2. payment_received_at null for UPI before webhook",
      bookingUpi?.payment_received_at == null,
      "null",
    );

    const upiPay = await fetch(
      `${baseUrl}/api/payments/razorpay/mock-pay?ref=${encodeURIComponent(upiScenario.bookingId)}`,
    );
    const upiPayJson = await upiPay.json().catch(() => ({}));
    const { data: bookingUpiDone } = await sb
      .from("booking")
      .select("payment_status, booking_status, final_amount")
      .eq("id", upiScenario.bookingId)
      .maybeSingle();
    log(
      "M2. UPI mock payment completes booking (₹990)",
      upiPay.ok &&
        upiPayJson.ok &&
        bookingUpiDone?.payment_status === "completed" &&
        bookingUpiDone?.booking_status === "completed" &&
        Number(bookingUpiDone?.final_amount) === 990,
      `status=${bookingUpiDone?.payment_status} err=${upiPayJson.error ?? "none"}`,
    );
    await cleanupScenario(upiScenario.ids);

    const invScenario = await setupConfirmedBooking("en");
    const invOtp = await requestOtp(invScenario.bookingId, invScenario.workerId);
    const invOtpJson = invOtp.json;
    const invSession = await createWorkerSessionCookie(sb, invScenario.workerId, invScenario.ids);
    await verifyOtpWorkerApi(invScenario.bookingId, invOtpJson.dev_otp, invSession);
    await postWebhook(invScenario.mobile, "9");
    const { data: bookingInv } = await sb
      .from("booking")
      .select("Payment_mode")
      .eq("id", invScenario.bookingId)
      .maybeSingle();
    const { data: convInv } = await sb
      .from("whatsapp_conversations")
      .select("state, context")
      .eq("id", invScenario.ids.conversationIds[0])
      .maybeSingle();
    log(
      "P. Invalid payment option handled",
      !bookingInv?.Payment_mode && convInv?.context?.phase === "payment_selection",
      `mode=${bookingInv?.Payment_mode ?? "null"}`,
    );
    await cleanupScenario(invScenario.ids);

    const reScenario = await setupConfirmedBooking("en");
    const reOtp = await requestOtp(reScenario.bookingId, reScenario.workerId);
    const reOtpJson = reOtp.json;
    const reSession = await createWorkerSessionCookie(sb, reScenario.workerId, reScenario.ids);
    await verifyOtpWorkerApi(reScenario.bookingId, reOtpJson.dev_otp, reSession);
    await verifyOtpWorkerApi(reScenario.bookingId, "999999", reSession, { retry: false });
    const { data: bookingRe } = await sb
      .from("booking")
      .select("otp_verified, otp_attempts")
      .eq("id", reScenario.bookingId)
      .maybeSingle();
    log(
      "R. Already verified OTP handled safely",
      bookingRe?.otp_verified === true && (bookingRe?.otp_attempts ?? 0) === 0,
      `attempts=${bookingRe?.otp_attempts}`,
    );

    const forbidScenario = await setupConfirmedBooking("en");
    const forbidOtpJson = (await requestOtp(forbidScenario.bookingId, forbidScenario.workerId)).json;
    const otherWorker = forbidScenario.otherWorker;
    const otherSession = otherWorker
      ? await createWorkerSessionCookie(sb, otherWorker.id, forbidScenario.ids)
      : "";
    const forbidVerify = otherWorker
      ? await verifyOtpWorkerApi(
          forbidScenario.bookingId,
          forbidOtpJson.dev_otp ?? "123456",
          otherSession,
        )
      : { res: { status: 0 }, json: {} };
    log(
      "B2. Wrong worker cannot verify OTP",
      Boolean(otherWorker) &&
        (forbidVerify.res.status === 403 ||
          forbidVerify.json.error === "forbidden" ||
          forbidVerify.json.error === "worker_mismatch"),
      forbidVerify.json.error ?? "need second Palghar worker",
    );
    await cleanupScenario(forbidScenario.ids);
    await cleanupScenario(reScenario.ids);

    const idemReq = await setupConfirmedBooking("en");
    const firstReq = await requestOtp(idemReq.bookingId, idemReq.workerId);
    const firstJson = firstReq.json;
    const secondReq = await requestOtp(idemReq.bookingId, idemReq.workerId);
    const secondJson = secondReq.json;
    const hashBefore = createHash("sha256").update(String(firstJson.dev_otp)).digest("hex");
    const { data: bookingIdemReq } = await sb
      .from("booking")
      .select("completion_otp_hash")
      .eq("id", idemReq.bookingId)
      .maybeSingle();
    log(
      "Idempotent OTP request (bonus)",
      secondJson.already_sent === true && bookingIdemReq?.completion_otp_hash === hashBefore,
      `already_sent=${secondJson.already_sent}`,
    );
    await cleanupScenario(idemReq.ids);

    log("zero Meta/Twilio/MSG91/Razorpay HTTP calls", providerHits.length === 0, String(providerHits.length));
  } finally {
    for (const ids of fixtureIds) {
      await cleanupScenario(ids).catch(() => {});
    }
    restore();
  }

  console.log(`\n${pass}/${tests.length} Phase 5 tests passed`);
  if (pass !== tests.length) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
