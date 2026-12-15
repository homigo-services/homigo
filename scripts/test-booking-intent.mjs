/**
 * Smart booking intent classification tests (no HTTP / no DB).
 * Entity extraction is covered by scripts/test-whatsapp-booking-flow.mjs SMART-* cases.
 *
 * Usage: node --experimental-strip-types scripts/test-booking-intent.mjs
 */

import { classifyCustomerIntent } from "../src/lib/whatsapp/booking-intent.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function run() {
  console.log("Smart booking intent classification tests\n");

  log(
    "CANCEL_BOOKING",
    classifyCustomerIntent({
      text: "booking cancel kara",
      extracted: {},
      state: "date_selection",
      hasServiceContext: true,
    }) === "CANCEL_BOOKING",
  );

  log(
    "HELP",
    classifyCustomerIntent({
      text: "help",
      extracted: {},
      state: "service_selection",
      hasServiceContext: false,
    }) === "HELP",
  );

  log(
    "USE_SAVED_ADDRESS",
    classifyCustomerIntent({
      text: "same address",
      extracted: { yesNo: "yes" },
      state: "address_collection",
      hasServiceContext: true,
    }) === "USE_SAVED_ADDRESS",
  );

  log(
    "CHANGE_ADDRESS",
    classifyCustomerIntent({
      text: "address badla",
      extracted: {},
      state: "slot_selection",
      hasServiceContext: true,
    }) === "CHANGE_ADDRESS",
  );

  log(
    "EDIT_BOOKING",
    classifyCustomerIntent({
      text: "change",
      extracted: {},
      state: "rate_card_confirmation",
      phase: "awaiting_rate_confirmation",
      hasServiceContext: true,
    }) === "EDIT_BOOKING",
  );

  log(
    "CONFIRM_BOOKING from ho",
    classifyCustomerIntent({
      text: "ho",
      extracted: { yesNo: "yes" },
      state: "rate_card_confirmation",
      phase: "awaiting_rate_confirmation",
      hasServiceContext: true,
    }) === "CONFIRM_BOOKING",
  );

  log(
    "CONFIRM_BOOKING from haan",
    classifyCustomerIntent({
      text: "haan",
      extracted: { yesNo: "yes" },
      state: "rate_card_confirmation",
      phase: "awaiting_rate_confirmation",
      hasServiceContext: true,
    }) === "CONFIRM_BOOKING",
  );

  log(
    "NEW_BOOKING from multi-field extract",
    classifyCustomerIntent({
      text: "Electrician tomorrow Kharghar",
      extracted: { serviceName: "Electrician", dateIso: "2026-09-03", area: "Kharghar" },
      state: "service_selection",
      hasServiceContext: false,
    }) === "NEW_BOOKING",
  );

  log(
    "UNKNOWN",
    classifyCustomerIntent({
      text: "asdfzxcv",
      extracted: {},
      state: "service_selection",
      hasServiceContext: false,
    }) === "UNKNOWN",
  );

  console.log(`\n${passCount}/${tests.length} intent tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run();
