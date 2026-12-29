/**
 * In-memory history bounds. Does not touch Supabase or WhatsApp.
 */

import { selectRecentMessages } from "../src/lib/whatsapp/message-log.ts";
import { normalizeWhatsAppMobile } from "../src/lib/whatsapp/parser.ts";
import {
  looksLikeAnotherBooking,
  looksLikeBookingStatusQuery,
} from "../src/lib/whatsapp/booking-intent.ts";

const tests = [];
function log(name, ok, detail = "") {
  tests.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

log(
  "mobile normalizes to the same identity",
  normalizeWhatsAppMobile("919876543210") === normalizeWhatsAppMobile("+91 98765 43210") &&
    normalizeWhatsAppMobile("9876543210") === "919876543210",
);
log(
  "a second booking is not a status question",
  looksLikeAnotherBooking("Mala dusri booking karaychi aahe") &&
    !looksLikeBookingStatusQuery("Mala dusri booking karaychi aahe"),
);
log(
  "a previous booking question is not a new booking",
  looksLikeBookingStatusQuery("Magchi booking kay zali") &&
    looksLikeBookingStatusQuery("Majhi booking kuthe pohchli") &&
    !looksLikeAnotherBooking("Magchi booking kay zali"),
);

const customers = 1000;
const perCustomer = 200;
const rows = [];
for (let customer = 0; customer < customers; customer += 1) {
  for (let index = 0; index < perCustomer; index += 1) {
    rows.push({
      customerId: `customer-${customer}`,
      createdAt: new Date(Date.UTC(2024, 0, 1, 0, 0, index)).toISOString(),
      body: `message-${index}`,
    });
  }
}

const started = performance.now();
const recent = selectRecentMessages(rows, "customer-42", 20);
const elapsedMs = performance.now() - started;
const isolated =
  recent.length === 20 &&
  recent.every((row) => row.customerId === "customer-42") &&
  recent[0].body === "message-199";

log(
  "200000 generated messages return 20 rows for one customer",
  isolated && elapsedMs < 1000,
  `elapsedMs=${elapsedMs.toFixed(1)} rows=${rows.length} returned=${recent.length}`,
);

const failed = tests.filter((ok) => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} history scale tests passed`);
if (failed > 0) process.exit(1);
