/**
 * DB-free WhatsApp-first / MSG91-fallback checks.
 * Fetch is stubbed. No Meta, MSG91, Twilio, or database calls.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { notifyCustomerWhatsAppAndSms } from "../src/lib/customers/notify.ts";
import {
  sendCompletionOtpWhatsAppFirst,
  sendWorkerLoginWhatsAppFirst,
} from "../src/lib/notifications/whatsapp-first.ts";
import { SMS_TEMPLATE_ENV } from "../src/lib/sms/dlt-templates.ts";
import { decideDeliveryUpdate } from "../src/lib/whatsapp/delivery-status.ts";
import { parseWhatsAppWebhook } from "../src/lib/whatsapp/parser.ts";
import { sendWorkerLoginOtpWhatsApp } from "../src/lib/whatsapp/client.ts";
import { notifyWorkerOffer } from "../src/lib/workers/notify-offer.ts";
import { offerAcceptConfirmHtml } from "../src/lib/workers/offer-accept-page.ts";

const saved = { ...process.env };
const calls = [];
let failWhatsApp = false;

function memorySupabase() {
  const rows = [];
  return {
    rows,
    from() {
      const state = { filters: {}, pendingUpdate: null };
      const chain = {
        select() {
          return chain;
        },
        eq(key, value) {
          state.filters[key] = value;
          if (!state.pendingUpdate) return chain;
          const found = rows.find((row) =>
            Object.entries(state.filters).every(([k, v]) => row[k] === v),
          );
          if (found) Object.assign(found, state.pendingUpdate);
          state.pendingUpdate = null;
          return Promise.resolve({ error: null });
        },
        maybeSingle: async () => {
          const found = rows.find((row) =>
            Object.entries(state.filters).every(([k, v]) => row[k] === v),
          );
          return { data: found ?? null, error: null };
        },
        insert(row) {
          rows.push({ id: `row-${rows.length + 1}`, ...row });
          return Promise.resolve({ error: null });
        },
        update(row) {
          state.pendingUpdate = row;
          return chain;
        },
      };
      return chain;
    },
  };
}

function installFetch() {
  calls.length = 0;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ href, body });
    if (/graph\.facebook\.com/i.test(href)) {
      if (failWhatsApp) return new Response("no", { status: 500 });
      return new Response(JSON.stringify({ messages: [{ id: "wamid.test" }] }), { status: 200 });
    }
    if (/msg91\.com/i.test(href)) {
      return new Response(JSON.stringify({ type: "success" }), { status: 200 });
    }
    throw new Error(`blocked outbound request: ${href}`);
  };
}

function msg91Calls() {
  return calls.filter((call) => /msg91\.com/i.test(call.href));
}
function graphCalls() {
  return calls.filter((call) => /graph\.facebook\.com/i.test(call.href));
}
function twilioCalls() {
  return calls.filter((call) => /twilio\.com/i.test(call.href));
}
function sendsmsCalls() {
  return calls.filter((call) => /api\/v2\/sendsms/i.test(call.href));
}
function assertOneFlow(envName) {
  assert.equal(msg91Calls().length, 1);
  assert.match(msg91Calls()[0].href, /control\.msg91\.com\/api\/v5\/flow/);
  assert.equal(msg91Calls()[0].body.template_id, process.env[envName]);
  assert.equal(sendsmsCalls().length, 0);
  assert.equal(twilioCalls().length, 0);
}

function configureLiveProviders() {
  process.env.NODE_ENV = "development";
  process.env.WHATSAPP_MOCK_SEND = "false";
  process.env.SMS_MOCK_SEND = "false";
  process.env.SMS_PROVIDER = "msg91";
  process.env.SMS_MSG91_AUTH_KEY = "test-auth-key";
  process.env.SMS_MSG91_SENDER_ID = "HOMIGO";
  process.env.SMS_MSG91_OTP_TEMPLATE_ID = "test-otp-template";
  process.env.SMS_MSG91_COMPLETION_OTP_TEMPLATE_ID = "test-completion-template";
  process.env.SMS_MSG91_BOOKING_TEMPLATE_ID = "test-booking-template";
  process.env.SMS_MSG91_BOOKING_CANCELLED_TEMPLATE_ID = "test-booking-cancelled-template";
  process.env.SMS_MSG91_PAYMENT_TEMPLATE_ID = "test-payment-template";
  process.env.SMS_MSG91_PAYMENT_SUCCESS_TEMPLATE_ID = "test-payment-success-template";
  process.env.SMS_MSG91_WORKER_OFFER_TEMPLATE_ID = "test-offer-template";
  process.env.WHATSAPP_ACCESS_TOKEN = "test-token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "test-phone-id";
  process.env.WHATSAPP_WABA_ID = "test-waba-id";
  process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = "test-verify";
  process.env.WHATSAPP_WORKER_AUTH_TEMPLATE_NAME = "worker_login_otp";
  process.env.WHATSAPP_WORKER_AUTH_TEMPLATE_LANGUAGE = "en_US";
  delete process.env.HOMIGO_SMS_FALLBACK;
  delete process.env.SMS_TWILIO_ACCOUNT_SID;
  delete process.env.SMS_TWILIO_AUTH_TOKEN;
  delete process.env.SMS_TWILIO_FROM_NUMBER;
}

const offerContext = {
  serviceType: "Electrician",
  area: "Palghar",
  serviceDate: "21/12/2026",
  preferredTimeSlot: "09:00-12:00",
  bookingReference: "ABCD1234",
};

try {
  configureLiveProviders();
  installFetch();

  failWhatsApp = false;
  const template = await sendWorkerLoginOtpWhatsApp("919000000001", "123456");
  assert.equal(template.ok, true);
  assert.equal(graphCalls().length, 1);
  assert.equal(msg91Calls().length, 0);

  calls.length = 0;
  const loginOk = await sendWorkerLoginWhatsAppFirst("919000000001", "123456");
  assert.equal(loginOk.whatsapp.ok, true);
  assert.equal(loginOk.sms, null);
  assert.equal(msg91Calls().length, 0);
  assert.equal(twilioCalls().length, 0);

  calls.length = 0;
  failWhatsApp = true;
  const loginFail = await sendWorkerLoginWhatsAppFirst("919000000001", "123456");
  assert.equal(loginFail.whatsapp.ok, false);
  assert.equal(loginFail.sms, null);
  assert.equal(graphCalls().length, 1);
  assert.equal(msg91Calls().length, 0);
  assert.equal(sendsmsCalls().length, 0);
  assert.equal(twilioCalls().length, 0);

  calls.length = 0;
  failWhatsApp = false;
  const completionOk = await sendCompletionOtpWhatsAppFirst(
    "919000000001",
    "Homigo completion code 123456",
    "123456",
  );
  assert.equal(completionOk.whatsapp.ok, true);
  assert.equal(completionOk.sms, null);
  assert.equal(msg91Calls().length, 0);

  calls.length = 0;
  failWhatsApp = true;
  const completionFail = await sendCompletionOtpWhatsAppFirst(
    "919000000001",
    "Homigo completion code 123456",
    "123456",
  );
  assert.equal(completionFail.whatsapp.ok, false);
  assert.equal(completionFail.sms, null);
  assert.equal(msg91Calls().length, 0);
  assert.equal(sendsmsCalls().length, 0);

  const smsByType = {
    customer_booking_confirmed: {
      kind: "booking_confirmed",
      ref: "ABCD1234",
      service: "Electrician",
      date: "21/12/2026",
      slot: "09:00-12:00",
    },
    customer_booking_cancelled: { kind: "booking_cancelled", ref: "ABCD1234" },
    customer_payment_expired: { kind: "payment", status: "expired", ref: "ABCD1234" },
    customer_payment_success: { kind: "payment_success", ref: "ABCD1234" },
  };

  async function customerCase(type, fail) {
    calls.length = 0;
    failWhatsApp = fail;
    return notifyCustomerWhatsAppAndSms(memorySupabase(), {
      bookingId: `booking-${type}-${fail ? "fail" : "ok"}`,
      customerId: "customer-1",
      customerMobile: "919000000001",
      notificationType: type,
      whatsappBody: "booking update",
      sms: smsByType[type],
    });
  }

  const bookingOk = await customerCase("customer_booking_confirmed", false);
  assert.equal(bookingOk.whatsapp.notified, true);
  assert.equal(bookingOk.sms.skipped, true);
  assert.equal(msg91Calls().length, 0);

  const bookingFail = await customerCase("customer_booking_confirmed", true);
  assert.equal(bookingFail.whatsapp.failed, true);
  assert.equal(bookingFail.sms.skipped, true);
  assert.equal(bookingFail.sms.notified, false);
  assert.equal(msg91Calls().length, 0);

  const cancelFail = await customerCase("customer_booking_cancelled", true);
  assert.equal(cancelFail.whatsapp.failed, true);
  assert.equal(cancelFail.sms.notified, false);
  assert.equal(msg91Calls().length, 0);

  const paymentOk = await customerCase("customer_payment_success", false);
  assert.equal(paymentOk.sms.skipped, true);
  assert.equal(msg91Calls().length, 0);

  const paymentFail = await customerCase("customer_payment_expired", true);
  assert.equal(paymentFail.whatsapp.failed, true);
  assert.equal(paymentFail.sms.notified, false);
  assert.equal(msg91Calls().length, 0);

  const paidFail = await customerCase("customer_payment_success", true);
  assert.equal(paidFail.whatsapp.failed, true);
  assert.equal(paidFail.sms.notified, false);
  assert.equal(msg91Calls().length, 0);

  async function offerCase(id, fail) {
    calls.length = 0;
    failWhatsApp = fail;
    await notifyWorkerOffer(memorySupabase(), {
      offerId: id,
      workerId: "worker-1",
      serviceRequestId: "request-1",
      workerMobile: "919000000002",
      lang: "en",
      context: offerContext,
    });
  }

  await offerCase("offer-ok", false);
  assert.equal(graphCalls().length, 1);
  assert.equal(msg91Calls().length, 0);

  await offerCase("offer-fail", true);
  assert.equal(graphCalls().length, 1);
  assert.equal(msg91Calls().length, 0);
  assert.equal(sendsmsCalls().length, 0);

  process.env.HOMIGO_SMS_FALLBACK = "true";
  calls.length = 0;
  failWhatsApp = true;
  const fallbackCompletion = await sendCompletionOtpWhatsAppFirst("919000000001", "otp text", "123456");
  assert.equal(fallbackCompletion.sms?.ok, true);
  assertOneFlow(SMS_TEMPLATE_ENV.completionOtp);
  delete process.env.HOMIGO_SMS_FALLBACK;
  calls.length = 0;
  failWhatsApp = true;
  const pilotAgain = await sendCompletionOtpWhatsAppFirst("919000000001", "otp text", "123456");
  assert.equal(pilotAgain.sms, null);
  assert.equal(msg91Calls().length, 0);

  delete process.env.WHATSAPP_WORKER_AUTH_TEMPLATE_NAME;
  calls.length = 0;
  failWhatsApp = false;
  const missingTemplate = await sendWorkerLoginWhatsAppFirst("919000000001", "123456");
  assert.equal(missingTemplate.whatsapp.ok, false);
  assert.equal(missingTemplate.sms, null);
  assert.equal(graphCalls().length, 0);
  assert.equal(msg91Calls().length, 0);

  const statusOnly = parseWhatsAppWebhook({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ value: { statuses: [{ id: "wamid.test", status: "failed", errors: [{ code: 131026 }] }] } }] }],
  });
  const confirmHtml = offerAcceptConfirmHtml(`abc<script>"'`);
  assert.match(confirmHtml, /method="post"/);
  assert.match(confirmHtml, /does not accept the offer/);
  assert.doesNotMatch(confirmHtml, /<script>/);
  assert.equal(statusOnly.messages.length, 0);
  assert.equal(statusOnly.statuses.length, 1);

  const accepted = decideDeliveryUpdate(
    { status: "sent", errorMessage: null },
    { status: "sent", timestamp: "100" },
  );
  assert.equal(accepted?.status, "sent");
  assert.match(accepted?.errorMessage ?? "", /^meta:accepted:100$/);
  const delivered = decideDeliveryUpdate(
    { status: "sent", errorMessage: accepted?.errorMessage },
    { status: "delivered", timestamp: "200" },
  );
  assert.equal(delivered?.status, "sent");
  assert.match(delivered?.errorMessage ?? "", /^meta:delivered:200$/);
  const olderSent = decideDeliveryUpdate(
    { status: "sent", errorMessage: delivered?.errorMessage },
    { status: "sent", timestamp: "150" },
  );
  assert.equal(olderSent, null);
  const duplicateDelivered = decideDeliveryUpdate(
    { status: "sent", errorMessage: delivered?.errorMessage },
    { status: "delivered", timestamp: "200" },
  );
  assert.equal(duplicateDelivered, null);
  const failedAfterDelivered = decideDeliveryUpdate(
    { status: "sent", errorMessage: delivered?.errorMessage },
    { status: "failed", timestamp: "250", errorCode: "131026" },
  );
  assert.equal(failedAfterDelivered, null);
  const failedFromAccepted = decideDeliveryUpdate(
    { status: "sent", errorMessage: "meta:accepted:100" },
    { status: "failed", timestamp: "180", errorCode: "131026" },
  );
  assert.equal(failedFromAccepted?.status, "failed");
  assert.match(failedFromAccepted?.errorMessage ?? "", /^meta:failed:180:131026$/);
  const deliveredAfterFailed = decideDeliveryUpdate(
    { status: "failed", errorMessage: failedFromAccepted?.errorMessage },
    { status: "delivered", timestamp: "220" },
  );
  assert.equal(deliveredAfterFailed?.status, "sent");
  assert.match(deliveredAfterFailed?.errorMessage ?? "", /^meta:delivered:220$/);
  const mockIgnored = decideDeliveryUpdate(
    { status: "sent", errorMessage: "mocked" },
    { status: "delivered", timestamp: "300" },
  );
  assert.equal(mockIgnored, null);

  const [auth, offers, notify, completion, webhook, fallback, smsClient, packageJson] = await Promise.all([
    readFile(new URL("../src/lib/workers/auth.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/lib/workers/notify-offer.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/lib/customers/notify.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/lib/bookings/completion-otp-request.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/app/api/whatsapp/webhook/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/lib/notifications/whatsapp-first.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/lib/sms/client.ts", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(smsClient, /api\/v2\/sendsms/);
  assert.match(auth, /sendWorkerLoginWhatsAppFirst/);
  assert.doesNotMatch(auth, /sendWorkerLoginOtp\(/);
  assert.match(offers, /if \(!waResult\.ok && isSmsFallbackEnabled\(\)\)/);
  assert.match(notify, /whatsapp\.failed/);
  assert.match(completion, /sendCompletionOtpWhatsAppFirst/);
  assert.doesNotMatch(completion, /sendSmsText/);
  assert.match(fallback, /if \(whatsapp\.ok\) return/);
  assert.match(webhook, /recordWhatsAppDeliveryStatuses/);
  assert.match(webhook, /offline phone/);
  assert.doesNotMatch(webhook, /sendSmsText/);
  const scripts = JSON.parse(packageJson).scripts;
  assert.match(scripts["test:palghar:communication"], /test-palghar-communication-db-free\.mjs/);

  console.log("PASS WhatsApp success sends no SMS for login, completion, booking, payment, and worker offers");
  console.log("PASS Palghar pilot WhatsApp failure does not call MSG91; fallback flag still reaches the flow API");
  console.log("PASS Meta accepted-but-undelivered statuses are parsed and do not trigger SMS");
} finally {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
}
