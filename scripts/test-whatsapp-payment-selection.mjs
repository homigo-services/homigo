/**
 * Natural-language payment-mode selection tests.
 * Offline. Does not mark payments paid. No Razorpay/WhatsApp network.
 */

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { parsePaymentModeSelection, paymentModeMenu } from "../src/lib/whatsapp/payment-mode.ts";
import { paymentModeMenu as completionPaymentMenu } from "../src/lib/whatsapp/completion-messages.ts";
import { rateCardQuoteMessage } from "../src/lib/whatsapp/booking-messages.ts";
import { understandCustomerMessage } from "../src/lib/whatsapp/understand-message.ts";
import { verifyRazorpayWebhookSignature } from "../src/lib/payments/razorpay.ts";
import { initiateUpiPaymentForBooking } from "../src/lib/payments/upi-payment.ts";
import { createRazorpayOrder, createRazorpayPaymentLink } from "../src/lib/payments/razorpay.ts";
import { bookingConfirmationMessage } from "../src/lib/whatsapp/booking-confirmation.ts";
import { customerPaymentExpiredMessage } from "../src/lib/customers/messages.ts";
import { isCashOnlyPilotEnabled } from "../src/lib/env/runtime.ts";
import { isCollectedPaymentStatus } from "../src/lib/bookings/queries.ts";
import { verifyCronSecret } from "../src/lib/cron/auth.ts";
import { secretsEqual } from "../src/lib/auth/secret-compare.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

async function run() {
  console.log("WhatsApp payment-mode selection tests\n");

  // Parser cases below prove the dormant UPI mapping. The pilot default is cash-only.
  process.env.HOMIGO_CASH_ONLY_PILOT = "false";
  process.env.NODE_ENV = "development";

  log("1. Online payment karaycha ahe → upi", parsePaymentModeSelection("Online payment karaycha ahe") === "upi");
  log("2. Pay online → upi", parsePaymentModeSelection("Pay online") === "upi");
  log("3. UPI → upi", parsePaymentModeSelection("UPI") === "upi");
  log("4. Google Pay → upi", parsePaymentModeSelection("Google Pay") === "upi");
  log("5. Cash payment → cash", parsePaymentModeSelection("Cash payment") === "cash");
  log("6. Cash ne dein → cash", parsePaymentModeSelection("Cash ne dein") === "cash");
  log("7. menu 1 → upi when online is preferred", parsePaymentModeSelection("1") === "upi");
  log("8. menu 2 → cash when online is preferred", parsePaymentModeSelection("2") === "cash");

  log(
    "9. Payment kasa karaycha? is not a selection",
    parsePaymentModeSelection("Payment kasa karaycha?") === null,
  );
  log(
    "10. how to pay is not a selection",
    parsePaymentModeSelection("how to pay") === null,
  );
  log(
    "11. payment kaise karu is not a selection",
    parsePaymentModeSelection("payment kaise karu") === null,
  );

  const aiPaid = await understandCustomerMessage({
    text: "I already paid online",
    state: "address_collection",
    hasServiceContext: true,
    aiClient: async () => ({
      intent: "PAYMENT_CONFIRMATION",
      entities: {
        service: null, area: null, pincode: null, full_address: null,
        date: null, time: null, slot: null, language: null, yes_no: null,
        booking_reference: null, phone_number: null, question: "paid",
      },
      confidence: 0.95,
      is_correction: false,
      is_out_of_order: false,
      is_unrelated_to_step: true,
      has_multiple_entities: false,
      language: "en",
    }),
  });
  log(
    "12. AI PAYMENT_CONFIRMATION is FAQ, not paid",
    aiPaid.intent === "PAYMENT_QUERY" &&
      !Object.hasOwn(aiPaid, "payment_status") &&
      parsePaymentModeSelection("I already paid online") === null,
    aiPaid.intent,
  );

  const body = '{"event":"payment.captured"}';
  const secret = "test_webhook_secret";
  const { createHmac } = await import("node:crypto");
  const good = createHmac("sha256", secret).update(body).digest("hex");
  log(
    "13. Razorpay signature helper still verifies HMAC",
    verifyRazorpayWebhookSignature(body, good, secret) === true &&
      verifyRazorpayWebhookSignature(body, "deadbeef", secret) === false,
  );

  const razorpayRoute = readFileSync(
    resolve(process.cwd(), "src/app/api/payments/razorpay/webhook/route.ts"),
    "utf8",
  );
  log(
    "14. Razorpay webhook still verifies signature and dedupes events",
    razorpayRoute.includes("verifyRazorpayWebhookSignature") &&
      razorpayRoute.includes("markBookingPaymentCompleted") &&
      razorpayRoute.includes("payment_webhook_events") &&
      razorpayRoute.includes("23505"),
  );

  const waRoute = readFileSync(
    resolve(process.cwd(), "src/app/api/whatsapp/webhook/route.ts"),
    "utf8",
  );
  log(
    "15. WhatsApp webhook still claims events and skips duplicates",
    waRoute.includes("tryClaimWebhookEvent") && waRoute.includes("claim.duplicate"),
  );

  const savedCashOnly = process.env.HOMIGO_CASH_ONLY_PILOT;
  const savedNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  delete process.env.HOMIGO_CASH_ONLY_PILOT;
  const defaultMenu = completionPaymentMenu("en");
  const defaultRate = rateCardQuoteMessage("en", "Electrician", "2026-12-21", "09:00-12:00", {});
  log(
    "16. Staging default is cash-only ₹1000 (UPI hidden when the flag is unset)",
    isCashOnlyPilotEnabled() &&
      parsePaymentModeSelection("2") === null &&
      parsePaymentModeSelection("UPI") === null &&
      defaultMenu.includes("₹1000") &&
      !defaultMenu.includes("₹990") &&
      defaultRate.includes("Cash — ₹1,000") &&
      !defaultRate.includes("UPI — ₹990"),
  );

  process.env.HOMIGO_CASH_ONLY_PILOT = "true";
  const cashMenu = completionPaymentMenu("en");
  const cashSimple = paymentModeMenu("en");
  const cashRate = rateCardQuoteMessage("en", "Electrician", "2026-12-21", "09:00-12:00", {});
  const upiBlocked = await initiateUpiPaymentForBooking(
    { from() { throw new Error("database touched"); } },
    { bookingId: "00000000-0000-0000-0000-000000000000", customerMobile: "9000000000" },
  );
  log(
    "17. Cash-only flag hides UPI and refuses a payment link",
    isCashOnlyPilotEnabled() &&
      parsePaymentModeSelection("2") === null &&
      parsePaymentModeSelection("UPI") === null &&
      parsePaymentModeSelection("Google Pay") === null &&
      parsePaymentModeSelection("1") === "cash" &&
      parsePaymentModeSelection("Cash payment") === "cash" &&
      !cashMenu.includes("UPI") &&
      !cashSimple.includes("UPI") &&
      cashMenu.includes("₹1000") &&
      !cashRate.includes("UPI") &&
      cashRate.includes("Cash — ₹1,000") &&
      upiBlocked.ok === false &&
      upiBlocked.error === "cash_only_pilot" &&
      upiBlocked.paymentLinkUrl == null,
  );
  process.env.NODE_ENV = "production";
  delete process.env.HOMIGO_CASH_ONLY_PILOT;
  const productionMenu = completionPaymentMenu("en");
  const productionBlocked = await initiateUpiPaymentForBooking(
    { from() { throw new Error("database touched"); } },
    { bookingId: "00000000-0000-0000-0000-000000000000", customerMobile: "9000000000" },
  );
  const linkBlocked = await createRazorpayPaymentLink({
    amountInr: 990,
    description: "test",
    customerMobile: "9000000000",
    referenceId: "booking-1",
  });
  const orderBlocked = await createRazorpayOrder({ amountInr: 990, receipt: "booking-1" });
  const confirmation = bookingConfirmationMessage("en", {
    bookingId: "00000000-0000-0000-0000-000000000001",
    bookingRef: "ABCD1234",
    workerName: "Worker",
    workerArea: "Palghar",
    serviceType: "Electrician",
    serviceDate: "2026-12-21",
    timeSlot: "09:00-12:00",
    finalAmount: 1000,
    paymentMode: "upi",
  });
  const expiredCopy = customerPaymentExpiredMessage("en", { bookingRef: "ABCD1234", amount: 1000 });
  log(
    "17b. Production is cash-only even when the flag is missing",
    isCashOnlyPilotEnabled() &&
      parsePaymentModeSelection("2") === null &&
      !productionMenu.includes("UPI") &&
      productionBlocked.ok === false &&
      productionBlocked.error === "cash_only_pilot" &&
      linkBlocked.ok === false &&
      linkBlocked.error === "cash_only_pilot" &&
      linkBlocked.url == null &&
      orderBlocked.ok === false &&
      orderBlocked.error === "cash_only_pilot" &&
      confirmation.includes("₹1000") &&
      !confirmation.includes("discount") &&
      !confirmation.includes("UPI") &&
      !expiredCopy.includes("UPI") &&
      !expiredCopy.includes("Reply 2"),
  );
  if (savedNodeEnv == null) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedNodeEnv;
  if (savedCashOnly == null) delete process.env.HOMIGO_CASH_ONLY_PILOT;
  else process.env.HOMIGO_CASH_ONLY_PILOT = savedCashOnly;

  const cronRoute = readFileSync(
    resolve(process.cwd(), "src/app/api/cron/expire-pending-payments/route.ts"),
    "utf8",
  );
  const lifecycle = readFileSync(
    resolve(process.cwd(), "src/lib/payments/lifecycle.ts"),
    "utf8",
  );
  const vercel = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8"));
  const paymentCron = vercel.crons?.find((c) => c.path === "/api/cron/expire-pending-payments");
  const offerCron = vercel.crons?.find((c) => c.path === "/api/cron/expire-worker-offers");
  const savedCron = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  const missingSecret = verifyCronSecret(new Request("http://local/cron"));
  process.env.CRON_SECRET = "cron-test-secret";
  const wrongSecret = verifyCronSecret(
    new Request("http://local/cron", { headers: { authorization: "Bearer wrong-secret" } }),
  );
  const rightSecret = verifyCronSecret(
    new Request("http://local/cron", { headers: { authorization: "Bearer cron-test-secret" } }),
  );
  if (savedCron == null) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = savedCron;
  log(
    "18. Payment expiry cron is scheduled and CRON_SECRET fails closed",
    paymentCron?.schedule === "*/5 * * * *" &&
      offerCron?.schedule === "*/5 * * * *" &&
      cronRoute.includes("export async function GET") &&
      cronRoute.includes("return POST(request)") &&
      cronRoute.includes("verifyCronSecret") &&
      cronRoute.includes("expireDueOnlinePayments") &&
      lifecycle.includes('eq("payment_status", "pending")') &&
      lifecycle.includes("isOnlinePaymentExpired") &&
      lifecycle.includes("already: true") &&
      missingSecret === false &&
      wrongSecret === false &&
      rightSecret === true &&
      secretsEqual("cron-test-secret", "cron-test-secret") &&
      secretsEqual("cron-test-secret", "other") === false,
  );

  const requiredDummy = {
    NODE_ENV: "production",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "dummy",
    SUPABASE_SERVICE_ROLE_KEY: "dummy",
    NEXT_PUBLIC_APP_URL: "https://pilot.example",
    WHATSAPP_ACCESS_TOKEN: "dummy",
    WHATSAPP_PHONE_NUMBER_ID: "dummy",
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: "dummy",
    WHATSAPP_APP_SECRET: "dummy",
    CRON_SECRET: "dummy",
    WORKERS_IMPORT_SECRET: "dummy",
    ADMIN_API_SECRET: "dummy",
    SMS_PROVIDER: "msg91",
    SMS_MSG91_AUTH_KEY: "dummy",
    SMS_MSG91_SENDER_ID: "HOMIGO",
    SMS_MSG91_OTP_TEMPLATE_ID: "dummy",
    SMS_MSG91_COMPLETION_OTP_TEMPLATE_ID: "dummy-completion",
    SMS_MSG91_BOOKING_TEMPLATE_ID: "dummy-booking",
    SMS_MSG91_BOOKING_CANCELLED_TEMPLATE_ID: "dummy-booking-cancelled",
    SMS_MSG91_PAYMENT_TEMPLATE_ID: "dummy-payment",
    SMS_MSG91_PAYMENT_SUCCESS_TEMPLATE_ID: "dummy-payment-success",
    SMS_MSG91_WORKER_OFFER_TEMPLATE_ID: "dummy-offer",
    WHATSAPP_WORKER_AUTH_TEMPLATE_NAME: "worker_login_otp",
    WHATSAPP_WORKER_AUTH_TEMPLATE_LANGUAGE: "en_US",
    WHATSAPP_WORKER_OFFER_TEMPLATE_NAME: "worker_offer",
    WHATSAPP_WORKER_OFFER_TEMPLATE_LANGUAGE: "en_US",
    WHATSAPP_COMPLETION_OTP_TEMPLATE_NAME: "completion_otp",
    WHATSAPP_COMPLETION_OTP_TEMPLATE_LANGUAGE: "en_US",
  };
  const validator = resolve(process.cwd(), "scripts/validate-production-env.mjs");
  const baseEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    PATHEXT: process.env.PATHEXT,
    ComSpec: process.env.ComSpec,
  };
  const cashOnly = spawnSync(process.execPath, [validator], {
    env: { ...baseEnv, ...requiredDummy, HOMIGO_CASH_ONLY_PILOT: "true" },
    encoding: "utf8",
  });
  const needsRazorpay = spawnSync(process.execPath, [validator], {
    env: { ...baseEnv, ...requiredDummy },
    encoding: "utf8",
  });
  const twilioProvider = spawnSync(process.execPath, [validator], {
    env: {
      ...baseEnv,
      ...requiredDummy,
      HOMIGO_CASH_ONLY_PILOT: "true",
      SMS_PROVIDER: "twilio",
      SMS_TWILIO_ACCOUNT_SID: "dummy",
    },
    encoding: "utf8",
  });
  log(
    "19. Production env requires cash-only WhatsApp templates and rejects SMS fallback",
    cashOnly.status === 0 &&
      needsRazorpay.status === 1 &&
      String(needsRazorpay.stderr).includes("HOMIGO_CASH_ONLY_PILOT") &&
      !String(needsRazorpay.stderr).includes("RAZORPAY_KEY_ID") &&
      twilioProvider.status === 1 &&
      String(twilioProvider.stderr).includes("SMS_PROVIDER=twilio") &&
      isCollectedPaymentStatus("completed") &&
      isCollectedPaymentStatus("paid") &&
      !isCollectedPaymentStatus("pending"),
  );

  const failed = tests.filter((t) => !t.ok);
  console.log(`\n${passCount}/${tests.length} passed`);
  if (failed.length) {
    console.log("Failures:");
    for (const item of failed) console.log(` - ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
    process.exitCode = 1;
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
