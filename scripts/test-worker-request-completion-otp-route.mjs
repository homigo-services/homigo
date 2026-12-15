/**
 * Worker completion-OTP HTTP route tests against a fresh staging fixture.
 * Usage: npm run test:worker:completion-otp-route
 */
import { verifyCompletionOtp } from "../src/lib/bookings/completion-otp.ts";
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

function otpRequestPath(bookingId) {
  return `/api/worker/bookings/${bookingId}/request-completion-otp`;
}

function otpVerifyPath(bookingId) {
  return `/api/worker/bookings/${bookingId}/verify-completion-otp`;
}

async function postJson(path, { cookie, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers,
    body: body != null ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { res, json };
}

async function cleanupScenario(ids) {
  const sb = stagingSupabase();
  if (!sb || !ids) return;
  await collectFixtureIds(sb, ids);
  await cleanupExactIds(sb, ids);
}

async function run() {
  console.log(`Worker completion-OTP route tests at ${baseUrl}\n`);
  const restore = installProviderFetchGuard(providerHits);
  const sb = stagingSupabase();
  if (!sb) {
    console.error("Supabase not configured\n");
    process.exit(1);
  }

  try {
    const workers = await palgharDummyWorkers(sb, 2);
    if (!workers.length) throw new Error("No Palghar dummy workers");

    const unauth = await fetch(`${baseUrl}${otpRequestPath("00000000-0000-0000-0000-000000000001")}`, {
      method: "POST",
    });
    const unauthBody = await unauth.text();
    log(
      "A. unauthenticated request → 401",
      unauth.status === 401 && /not_authenticated|session_expired/.test(unauthBody),
      `status=${unauth.status}`,
    );

    const assigned = await createPalgharAssignedBooking(sb, { customerName: "OTP Route Dummy" });
    fixtureIds.push(assigned.ids);
    const cookie = await createWorkerSessionCookie(sb, assigned.workerId, assigned.ids);

    const requested = await postJson(otpRequestPath(assigned.bookingId), { cookie });
    log(
      "Assigned worker OTP request succeeds",
      requested.res.ok && requested.json.ok === true && requested.json.booking_id === assigned.bookingId,
      JSON.stringify({ ok: requested.json.ok, error: requested.json.error }),
    );
    const rawOtp = requested.json.dev_otp;
    log("Dev OTP exposed under mock send", Boolean(rawOtp) && String(rawOtp).length === 6, rawOtp ? "set" : "missing");

    const { data: afterRequest } = await sb
      .from("booking")
      .select("completion_otp_hash, booking_status, otp_verified")
      .eq("id", assigned.bookingId)
      .maybeSingle();
    log(
      "completion_otp_hash is persisted after a successful request",
      Boolean(afterRequest?.completion_otp_hash) && afterRequest?.booking_status === "in_progress",
      `status=${afterRequest?.booking_status ?? "missing"} hash=${afterRequest?.completion_otp_hash ? "set" : "null"}`,
    );

    const wrong = await postJson(otpVerifyPath(assigned.bookingId), {
      cookie,
      body: { otp: "000000" },
    });
    const { data: afterWrong } = await sb
      .from("booking")
      .select("otp_verified, otp_attempts, booking_status")
      .eq("id", assigned.bookingId)
      .maybeSingle();
    log(
      "C. wrong OTP → rejected",
      !wrong.res.ok &&
        wrong.json.error === "invalid_otp" &&
        afterWrong?.otp_verified !== true &&
        afterWrong?.booking_status !== "completed",
      `error=${wrong.json.error} verified=${afterWrong?.otp_verified}`,
    );

    const valid = await postJson(otpVerifyPath(assigned.bookingId), {
      cookie,
      body: { otp: rawOtp },
    });
    const { data: afterValid } = await sb
      .from("booking")
      .select("otp_verified, booking_status")
      .eq("id", assigned.bookingId)
      .maybeSingle();
    log(
      "B. valid worker + assigned booking + valid OTP → success",
      valid.res.ok &&
        valid.json.ok === true &&
        afterValid?.otp_verified === true &&
        afterValid?.booking_status !== "completed",
      `verified=${afterValid?.otp_verified} booking=${afterValid?.booking_status} err=${valid.json.error ?? "ok"}`,
    );

    const again = await postJson(otpVerifyPath(assigned.bookingId), {
      cookie,
      body: { otp: rawOtp },
    });
    log(
      "D. repeated valid OTP → idempotent alreadyVerified",
      again.res.ok && again.json.ok === true && again.json.already_verified === true,
      `already_verified=${again.json.already_verified}`,
    );

    await cleanupScenario(assigned.ids);

    const cancelled = await createPalgharAssignedBooking(sb, { customerName: "OTP Cancel Dummy" });
    fixtureIds.push(cancelled.ids);
    const cancelCookie = await createWorkerSessionCookie(sb, cancelled.workerId, cancelled.ids);
    const cancelReq = await postJson(otpRequestPath(cancelled.bookingId), { cookie: cancelCookie });
    await sb.from("booking").update({ booking_status: "cancelled" }).eq("id", cancelled.bookingId);
    const cancelVerify = await postJson(otpVerifyPath(cancelled.bookingId), {
      cookie: cancelCookie,
      body: { otp: cancelReq.json.dev_otp ?? "123456" },
    });
    log(
      "E. cancelled booking → rejected",
      !cancelVerify.res.ok &&
        (cancelVerify.json.error === "invalid_booking_state" || cancelVerify.json.error === "forbidden"),
      `error=${cancelVerify.json.error}`,
    );
    await cleanupScenario(cancelled.ids);

    const mismatch = await createPalgharAssignedBooking(sb, { customerName: "OTP Mismatch Dummy" });
    fixtureIds.push(mismatch.ids);
    const winnerCookie = await createWorkerSessionCookie(sb, mismatch.workerId, mismatch.ids);
    const mismatchReq = await postJson(otpRequestPath(mismatch.bookingId), { cookie: winnerCookie });
    const other = mismatch.otherWorker;
    const otherCookie = other ? await createWorkerSessionCookie(sb, other.id, mismatch.ids) : "";
    const httpMismatch = other
      ? await postJson(otpVerifyPath(mismatch.bookingId), {
          cookie: otherCookie,
          body: { otp: mismatchReq.json.dev_otp ?? "123456" },
        })
      : { res: { status: 0 }, json: {} };
    const libMismatch = other
      ? await verifyCompletionOtp(sb, {
          bookingId: mismatch.bookingId,
          workerId: other.id,
          rawOtp: mismatchReq.json.dev_otp ?? "123456",
        })
      : { ok: true };
    log(
      "F. unrelated worker → worker_mismatch",
      Boolean(other) &&
        (httpMismatch.res.status === 403 ||
          httpMismatch.json.error === "forbidden" ||
          httpMismatch.json.error === "worker_mismatch") &&
        libMismatch.ok === false &&
        libMismatch.error === "worker_mismatch",
      `http=${httpMismatch.json.error ?? httpMismatch.res.status} lib=${libMismatch.error ?? "ok"}`,
    );
    await cleanupScenario(mismatch.ids);

    log("zero Meta/Twilio/MSG91/Razorpay HTTP calls", providerHits.length === 0, String(providerHits.length));
  } finally {
    for (const ids of fixtureIds) {
      await cleanupScenario(ids).catch(() => {});
    }
    restore();
  }

  console.log(`\n${pass}/${tests.length} worker completion-OTP route tests passed`);
  if (pass !== tests.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
