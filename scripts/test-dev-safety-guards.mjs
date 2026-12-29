/**
 * Phase 0.5 — local startup / remote-Supabase guards.
 * Offline only. No provider HTTP. No Supabase writes.
 *
 * Usage: npm run test:dev:safety
 */

import {
  assertLocalDevSafety,
  assertNonProductionMocksEnabled,
  assertNonProductionSupabaseUrlSafe,
} from "../src/lib/env/dev-safety.ts";

const tests = [];
let passCount = 0;
const savedEnv = { ...process.env };
const providerHits = [];

const HOSTED_SUPABASE = "https://example-project.supabase.co";
const LOCAL_SUPABASE = "http://localhost:54321";

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
}

function setEnv(overrides) {
  restoreEnv();
  Object.assign(process.env, overrides);
}

function installFetchGuard() {
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    providerHits.push(url);
    throw new Error(`unexpected provider HTTP: ${url}`);
  };
  return () => {
    globalThis.fetch = original;
  };
}

function errorMessage(fn) {
  try {
    fn();
    return { threw: false, message: "" };
  } catch (err) {
    return { threw: true, message: err instanceof Error ? err.message : String(err) };
  }
}

function messageIsSafe(message) {
  return (
    !/example-project/i.test(message) &&
    !/supabase\.co/i.test(message) &&
    !/54321/.test(message) &&
    !/service_role/i.test(message)
  );
}

async function run() {
  console.log("Local development safety guard tests\n");
  const restoreFetch = installFetchGuard();

  setEnv({
    NODE_ENV: "development",
    WHATSAPP_MOCK_SEND: "false",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "true",
    NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
  });
  const wa = errorMessage(() => assertNonProductionMocksEnabled());
  log(
    "non-production WhatsApp mock=false blocks startup",
    wa.threw === true && messageIsSafe(wa.message),
  );

  setEnv({
    NODE_ENV: "development",
    WHATSAPP_MOCK_SEND: "true",
    SMS_MOCK_SEND: "false",
    RAZORPAY_MOCK_MODE: "true",
    NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
  });
  const sms = errorMessage(() => assertNonProductionMocksEnabled());
  log(
    "non-production SMS mock=false blocks startup",
    sms.threw === true && messageIsSafe(sms.message),
  );

  setEnv({
    NODE_ENV: "development",
    WHATSAPP_MOCK_SEND: "true",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "false",
    NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
  });
  const rz = errorMessage(() => assertNonProductionMocksEnabled());
  log(
    "non-production Razorpay mock=false blocks startup",
    rz.threw === true && messageIsSafe(rz.message),
  );

  setEnv({
    NODE_ENV: "development",
    WHATSAPP_MOCK_SEND: "true",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "true",
    NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
    ALLOW_REMOTE_SUPABASE: "false",
  });
  const mocksOk = errorMessage(() => assertNonProductionMocksEnabled());
  const bootOk = errorMessage(() => assertLocalDevSafety());
  log(
    "non-production all mocks=true allows startup",
    mocksOk.threw === false && bootOk.threw === false,
  );

  setEnv({
    NODE_ENV: "development",
    HOMIGO_LIVE_WHATSAPP_TEST: "true",
    WHATSAPP_MOCK_SEND: "false",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "true",
    HOMIGO_SMS_FALLBACK: "false",
    SMS_PROVIDER: "none",
    NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
  });
  const live = errorMessage(() => assertNonProductionMocksEnabled());
  log(
    "live WhatsApp test allows startup when SMS and Razorpay stay mocked",
    live.threw === false && messageIsSafe(live.message),
  );

  setEnv({
    NODE_ENV: "development",
    HOMIGO_LIVE_WHATSAPP_TEST: "true",
    WHATSAPP_MOCK_SEND: "false",
    SMS_MOCK_SEND: "false",
    RAZORPAY_MOCK_MODE: "true",
    SMS_PROVIDER: "none",
  });
  const liveSms = errorMessage(() => assertNonProductionMocksEnabled());
  log(
    "live WhatsApp test blocks startup when SMS mock is off",
    liveSms.threw === true && messageIsSafe(liveSms.message),
  );

  setEnv({
    NODE_ENV: "development",
    HOMIGO_LIVE_WHATSAPP_TEST: "true",
    WHATSAPP_MOCK_SEND: "false",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "false",
    SMS_PROVIDER: "none",
  });
  const liveRazorpay = errorMessage(() => assertNonProductionMocksEnabled());
  log(
    "live WhatsApp test blocks startup when Razorpay mock is off",
    liveRazorpay.threw === true && messageIsSafe(liveRazorpay.message),
  );

  setEnv({
    NODE_ENV: "development",
    HOMIGO_LIVE_WHATSAPP_TEST: "true",
    WHATSAPP_MOCK_SEND: "false",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "true",
    SMS_PROVIDER: "msg91",
  });
  const liveMsg91 = errorMessage(() => assertNonProductionMocksEnabled());
  log(
    "live WhatsApp test blocks MSG91",
    liveMsg91.threw === true && messageIsSafe(liveMsg91.message),
  );

  setEnv({
    NODE_ENV: "development",
    HOMIGO_LIVE_WHATSAPP_TEST: "true",
    WHATSAPP_MOCK_SEND: "false",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "true",
    HOMIGO_SMS_FALLBACK: "true",
    SMS_PROVIDER: "twilio",
  });
  const liveTwilio = errorMessage(() => assertNonProductionMocksEnabled());
  log(
    "live WhatsApp test blocks Twilio and SMS fallback",
    liveTwilio.threw === true && messageIsSafe(liveTwilio.message),
  );

  setEnv({
    NODE_ENV: "production",
    WHATSAPP_MOCK_SEND: "false",
    SMS_MOCK_SEND: "false",
    RAZORPAY_MOCK_MODE: "false",
    NEXT_PUBLIC_SUPABASE_URL: HOSTED_SUPABASE,
  });
  const prodMocks = errorMessage(() => assertNonProductionMocksEnabled());
  const prodBoot = errorMessage(() => assertLocalDevSafety());
  log(
    "production is not blocked when mock flags are false",
    prodMocks.threw === false && prodBoot.threw === false,
  );

  setEnv({
    NODE_ENV: "development",
    WHATSAPP_MOCK_SEND: "true",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "true",
    ALLOW_REMOTE_SUPABASE: "false",
  });
  const hosted = errorMessage(() => assertNonProductionSupabaseUrlSafe(HOSTED_SUPABASE));
  log(
    "non-production hosted *.supabase.co is blocked",
    hosted.threw === true && messageIsSafe(hosted.message),
  );

  const local = errorMessage(() => assertNonProductionSupabaseUrlSafe(LOCAL_SUPABASE));
  log("non-production localhost Supabase is allowed", local.threw === false);

  setEnv({
    NODE_ENV: "development",
    WHATSAPP_MOCK_SEND: "true",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "true",
    ALLOW_REMOTE_SUPABASE: "true",
    NEXT_PUBLIC_SUPABASE_URL: HOSTED_SUPABASE,
  });
  const override = errorMessage(() => assertNonProductionSupabaseUrlSafe(HOSTED_SUPABASE));
  log(
    "non-production ALLOW_REMOTE_SUPABASE=true allows remote Supabase",
    override.threw === false,
  );

  setEnv({
    NODE_ENV: "production",
    WHATSAPP_MOCK_SEND: "false",
    SMS_MOCK_SEND: "false",
    RAZORPAY_MOCK_MODE: "false",
    ALLOW_REMOTE_SUPABASE: "false",
    NEXT_PUBLIC_SUPABASE_URL: HOSTED_SUPABASE,
  });
  const prodHosted = errorMessage(() => assertNonProductionSupabaseUrlSafe(HOSTED_SUPABASE));
  log("production hosted Supabase is not blocked", prodHosted.threw === false);

  log("no provider HTTP calls were made", providerHits.length === 0, String(providerHits.length));

  restoreFetch();
  restoreEnv();
  const failed = tests.filter((t) => !t.ok);
  console.log(`\n${passCount}/${tests.length} passed`);
  if (failed.length) {
    console.log("Failures:");
    for (const item of failed) console.log(` - ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
    process.exitCode = 1;
  }
}

run().catch((error) => {
  restoreEnv();
  console.error(error);
  process.exitCode = 1;
});
