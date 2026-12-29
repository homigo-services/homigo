/**
 * Phase 0 — local mock safety. No cloud DB. No live Meta/Twilio/MSG91.
 *
 * Usage: npm run test:notification:mock-safety
 */

import {
  MOCK_NOTIFICATION_MARKER,
  MOCK_SMS_PROVIDER_MESSAGE_ID,
  MOCK_WHATSAPP_PROVIDER_MESSAGE_ID,
  getProductionMockMisconfigWarnings,
  isMockProviderMessageId,
  isSmsMockSendEnabled,
  isWhatsappMockSendEnabled,
  shouldRunLocalOfferExpiryTicker,
} from "../src/lib/env/runtime.ts";
import { getSmsProvider, sendSmsTemplate, sendSmsText, sendWorkerLoginOtp } from "../src/lib/sms/client.ts";
import { sendWhatsAppText } from "../src/lib/whatsapp/client.ts";
import {
  isMockNotificationRecord,
  notificationStoreFieldsFromSend,
} from "../src/lib/workers/notify-offer.ts";

const tests = [];
let passCount = 0;
const savedEnv = { ...process.env };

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
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    throw new Error(`unexpected provider HTTP: ${url}`);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

function isProviderUrl(url) {
  return (
    /graph\.facebook\.com/i.test(url) ||
    /api\.twilio\.com/i.test(url) ||
    /api\.msg91\.com/i.test(url)
  );
}

async function run() {
  console.log("Notification mock-safety unit tests\n");

  setEnv({
    NODE_ENV: "development",
    WHATSAPP_MOCK_SEND: "true",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "true",
    SMS_PROVIDER: "twilio",
    SMS_TWILIO_ACCOUNT_SID: "sid",
    SMS_TWILIO_AUTH_TOKEN: "token",
    SMS_TWILIO_FROM_NUMBER: "+10000000000",
    WHATSAPP_ACCESS_TOKEN: "token",
    WHATSAPP_PHONE_NUMBER_ID: "123",
    WHATSAPP_BUSINESS_ACCOUNT_ID: "waba",
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify",
  });

  log(
    "dev mock flags enable WhatsApp and SMS mock",
    isWhatsappMockSendEnabled() === true && isSmsMockSendEnabled() === true,
  );
  log("dev SMS_PROVIDER=twilio still resolves to mock", getSmsProvider() === "mock");
  log(
    "local expiry ticker allowed only when both mocks are on",
    shouldRunLocalOfferExpiryTicker() === true,
  );

  const guard = installFetchGuard();
  const wa = await sendWhatsAppText("919999888877", "offer body for tests");
  const sms = await sendSmsText("919999888877", "sms body for tests");
  const providerHits = guard.calls.filter(isProviderUrl);
  guard.restore();

  log("WhatsApp mock returns mocked=true and mock id", wa.ok === true && wa.mocked === true && wa.messageId === MOCK_WHATSAPP_PROVIDER_MESSAGE_ID);
  log("SMS mock returns mocked=true and mock id", sms.ok === true && sms.mocked === true && sms.messageId === MOCK_SMS_PROVIDER_MESSAGE_ID);
  log("dev mock makes zero Meta/Twilio/MSG91 HTTP calls", providerHits.length === 0, String(providerHits.length));

  const waStore = notificationStoreFieldsFromSend(wa);
  const smsStore = notificationStoreFieldsFromSend(sms);
  log(
    "mock WhatsApp record is not treated as live delivery",
    waStore.mocked === true &&
      waStore.errorMessage === MOCK_NOTIFICATION_MARKER &&
      isMockProviderMessageId(waStore.providerMessageId) &&
      isMockNotificationRecord({
        provider_message_id: waStore.providerMessageId,
        error_message: waStore.errorMessage,
        sent_at: null,
      }),
  );
  log(
    "mock SMS record is not treated as live delivery",
    smsStore.mocked === true &&
      smsStore.errorMessage === MOCK_NOTIFICATION_MARKER &&
      isMockProviderMessageId(smsStore.providerMessageId),
  );
  log(
    "live send record is not mocked",
    notificationStoreFieldsFromSend({ ok: true, messageId: "wamid.ABC" }).mocked === false &&
      notificationStoreFieldsFromSend({ ok: true, messageId: "wamid.ABC" }).errorMessage === undefined,
  );

  setEnv({
    NODE_ENV: "development",
    WHATSAPP_MOCK_SEND: "false",
    SMS_MOCK_SEND: "true",
  });
  log(
    "ticker off when WhatsApp mock is off",
    shouldRunLocalOfferExpiryTicker() === false && isWhatsappMockSendEnabled() === false,
  );

  setEnv({
    NODE_ENV: "production",
    WHATSAPP_MOCK_SEND: "true",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "true",
    SMS_PROVIDER: "twilio",
  });
  const prodWarnings = getProductionMockMisconfigWarnings();
  log("production ignores WhatsApp mock flag", isWhatsappMockSendEnabled() === false);
  log("production ignores SMS mock flag", isSmsMockSendEnabled() === false);
  log("production SMS_PROVIDER=twilio is rejected", getSmsProvider() === "none");
  setEnv({
    NODE_ENV: "production",
    SMS_PROVIDER: "mock",
    SMS_MOCK_SEND: "true",
  });
  log(
    "production SMS_PROVIDER=mock does not enable mock send",
    getSmsProvider() === "none" && isSmsMockSendEnabled() === false,
  );
  setEnv({
    NODE_ENV: "production",
    WHATSAPP_MOCK_SEND: "true",
    SMS_MOCK_SEND: "true",
    RAZORPAY_MOCK_MODE: "true",
    SMS_PROVIDER: "twilio",
  });
  log("production ticker never runs", shouldRunLocalOfferExpiryTicker() === false);
  log(
    "production mock flags emit misconfig warnings and do not enable mock",
    prodWarnings.length === 3 &&
      prodWarnings.some((w) => w.includes("WHATSAPP_MOCK_SEND")) &&
      prodWarnings.some((w) => w.includes("SMS_MOCK_SEND")),
  );

  const prodGuard = installFetchGuard();
  const prodWa = await sendWhatsAppText("919999888877", "must not mock");
  prodGuard.restore();
  log(
    "production send is not mocked even if WHATSAPP_MOCK_SEND=true",
    prodWa.mocked !== true,
    JSON.stringify({ mocked: prodWa.mocked, ok: prodWa.ok }),
  );

  const prodSmsGuard = installFetchGuard();
  setEnv({
    NODE_ENV: "production",
    SMS_MOCK_SEND: "true",
    SMS_PROVIDER: "msg91",
    SMS_MSG91_AUTH_KEY: "key",
    SMS_MSG91_BOOKING_TEMPLATE_ID: "booking-template",
  });
  let prodSms = { ok: false, mocked: undefined };
  let prodTemplate = { ok: false, mocked: undefined };
  try {
    prodSms = await sendSmsText("919999888877", "must not mock");
    prodTemplate = await sendSmsTemplate("919999888877", "SMS_MSG91_BOOKING_TEMPLATE_ID", {
      ref: "ABCD1234",
    });
  } catch {
    prodTemplate = { ok: false, mocked: undefined };
  }
  const freeTextHits = prodSmsGuard.calls.filter((url) => /api\/v2\/sendsms/i.test(url));
  const flowHits = prodSmsGuard.calls.filter((url) => /control\.msg91\.com\/api\/v5\/flow/i.test(url));
  prodSmsGuard.restore();
  log(
    "production SMS mock flag does not skip MSG91 template HTTP",
    prodSms.ok === false &&
      prodSms.mocked !== true &&
      freeTextHits.length === 0 &&
      prodTemplate.mocked !== true &&
      flowHits.length === 1,
    JSON.stringify({ freeText: freeTextHits.length, flow: flowHits.length }),
  );

  const twilioGuard = installFetchGuard();
  setEnv({
    NODE_ENV: "production",
    SMS_PROVIDER: "twilio",
    SMS_TWILIO_ACCOUNT_SID: "sid",
    SMS_TWILIO_AUTH_TOKEN: "token",
    SMS_TWILIO_FROM_NUMBER: "+10000000000",
    SMS_MSG91_AUTH_KEY: "key",
    SMS_MSG91_OTP_TEMPLATE_ID: "template",
  });
  const twilioNotice = await sendSmsText("919999888877", "offer notice");
  let loginOtp = { ok: false, mocked: undefined };
  try {
    loginOtp = await sendWorkerLoginOtp("919999888877", "123456");
  } catch {
    loginOtp = { ok: false, mocked: undefined };
  }
  const twilioHits = twilioGuard.calls.filter((url) => /api\.twilio\.com/i.test(url));
  const otpHits = twilioGuard.calls.filter((url) => /control\.msg91\.com\/api\/v5\/otp/i.test(url));
  twilioGuard.restore();
  log(
    "production Twilio cannot send notification SMS",
    twilioNotice.ok === false && twilioHits.length === 0,
  );
  log(
    "worker login OTP uses MSG91 even if Twilio is configured",
    loginOtp.mocked !== true && twilioHits.length === 0 && otpHits.length === 1,
    JSON.stringify({ ok: loginOtp.ok, twilio: twilioHits.length, otp: otpHits.length }),
  );

  const completionSource = (await import("node:fs")).readFileSync(
    new URL("../src/lib/bookings/completion-otp-request.ts", import.meta.url),
    "utf8",
  );
  log(
    "completion OTP uses SMS only after WhatsApp failure",
    completionSource.includes("sendCompletionOtpWhatsAppFirst") &&
      !completionSource.includes("sendSmsText") &&
      !completionSource.includes("sendWorkerLoginOtp"),
  );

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
