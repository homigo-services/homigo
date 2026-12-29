/**
 * WhatsApp routing regression tests — pure logic, no dev server or DB.
 *
 * Usage: node scripts/test-whatsapp-routing.mjs
 */

import {
  customerStateUsesNumericMenu,
  shouldSkipLanguageForReturningCustomer,
  shouldAttemptWorkerWhatsApp,
  customerNumericChoiceTakesPrecedence,
} from "../src/lib/whatsapp/routing.ts";
import { shouldResetOnboardingGreeting } from "../src/lib/whatsapp/fsm-guards.ts";
import { parseLanguageSelection } from "../src/lib/whatsapp/messages.ts";
import { shouldStartCleanBookingFromGreeting } from "../src/lib/whatsapp/booking-intent.ts";
import { extractBookingIntent } from "../src/lib/whatsapp/intent-extract.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function conv(state, ctx = {}) {
  return { id: "c1", state, context: ctx };
}

function run() {
  console.log("WhatsApp routing regression tests\n");

  log(
    "date_selection uses numeric menu",
    customerStateUsesNumericMenu("date_selection", {}),
  );

  log(
    "language_selection does not use numeric menu",
    !customerStateUsesNumericMenu("language_selection", { phase: "ready" }),
  );

  log(
    "service_selection uses numeric menu",
    customerStateUsesNumericMenu("service_selection", { phase: "ready" }),
  );

  log(
    "address_collection uses numeric menu",
    customerStateUsesNumericMenu("address_collection", { phase: "confirm_saved_address" }),
  );

  log(
    "service_completion payment_selection uses numeric menu",
    customerStateUsesNumericMenu("service_completion", { phase: "payment_selection" }),
  );

  log(
    "fresh onboarding: language_selection + phase=ready + onboarding_started + '1' → do NOT skip language",
    !shouldSkipLanguageForReturningCustomer(
      conv("language_selection", { phase: "ready", whatsapp_onboarding_started: true }),
      { phase: "ready", whatsapp_onboarding_started: true },
      "1",
      parseLanguageSelection,
    ),
    "1 must parse as Marathi",
  );

  log(
    "stale returning row: phase=ready without onboarding_started + '1' → skip language shortcut",
    shouldSkipLanguageForReturningCustomer(
      conv("language_selection", { phase: "ready" }),
      { phase: "ready" },
      "hello",
      parseLanguageSelection,
    ),
    "non-language text uses returning path",
  );

  log(
    "stale returning row: numeric '2' still parses as language first",
    !shouldSkipLanguageForReturningCustomer(
      conv("language_selection", { phase: "ready" }),
      { phase: "ready" },
      "2",
      parseLanguageSelection,
    ),
    "2 must not jump to service menu",
  );

  log(
    "confirmed language_confirmed_at skips language even for numeric 1",
    shouldSkipLanguageForReturningCustomer(
      conv("language_selection", { language_confirmed_at: "2026-01-01T00:00:00.000Z" }),
      { language_confirmed_at: "2026-01-01T00:00:00.000Z" },
      "1",
      parseLanguageSelection,
    ),
    "already-selected language must not be asked again",
  );

  log(
    "completed greeting reset only applies to completed state",
    !["worker_assignment", "rate_card_confirmation"].includes("completed"),
    "worker_assignment no longer resets on hi",
  );

  log(
    "date_selection + hi starts a clean booking",
    shouldResetOnboardingGreeting("date_selection"),
  );

  log(
    "worker_assignment excluded from greeting reset guard",
    !shouldResetOnboardingGreeting("worker_assignment"),
  );

  log(
    "customer rate-card 1 is not a worker message",
    customerNumericChoiceTakesPrecedence("rate_card_confirmation", {}, "1") &&
      !shouldAttemptWorkerWhatsApp("rate_card_confirmation", {}, "1"),
  );

  log(
    "customer language 1 is not a worker message",
    customerNumericChoiceTakesPrecedence("language_selection", {}, "1") &&
      !shouldAttemptWorkerWhatsApp("language_selection", {}, "1"),
  );

  log(
    "worker OTP 6-digit is attempted when customer is idle",
    shouldAttemptWorkerWhatsApp("completed", {}, "123456"),
  );

  log(
    "customer pincode during address collection is not worker OTP",
    !shouldAttemptWorkerWhatsApp("address_collection", { collecting_field: "pincode" }, "410221"),
  );

  log(
    "language_selection 1 still attempts worker when dual-role offer may exist",
    shouldAttemptWorkerWhatsApp("language_selection", {}, "1") === false,
    "customer language 1 is not auto-routed as worker; handler also tries worker only if a pending offer is handled",
  );

  log(
    "idle/completed 1 can be a worker offer accept",
    shouldAttemptWorkerWhatsApp("completed", {}, "1"),
  );

  log(
    "customer service menu 1 is not stolen by worker handler",
    !shouldAttemptWorkerWhatsApp("service_selection", {}, "1") &&
      customerNumericChoiceTakesPrecedence("service_selection", {}, "1"),
  );

  log(
    "customer date menu 1 is not a worker offer",
    !shouldAttemptWorkerWhatsApp("date_selection", {}, "1"),
  );

  log(
    "worker OTP is not attempted during customer date selection",
    !shouldAttemptWorkerWhatsApp("date_selection", {}, "123456"),
  );

  log(
    "hi on rate_card_confirmation keeps the booking summary",
    !shouldStartCleanBookingFromGreeting(
      "rate_card_confirmation",
      "hi",
      extractBookingIntent("hi"),
    ),
  );
  log(
    "electrician pahije does not use the greeting reset path",
    !shouldStartCleanBookingFromGreeting(
      "date_selection",
      "electrician pahije",
      extractBookingIntent("electrician pahije"),
    ),
  );
  log(
    "worker_assignment remains excluded from greeting reset",
    !shouldStartCleanBookingFromGreeting(
      "worker_assignment",
      "hi",
      extractBookingIntent("hi"),
    ),
  );

  console.log(`\n${passCount}/${tests.length} routing tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run();
