/**
 * Booking location snapshot must not follow later customer-profile edits.
 * Usage: node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-location-snapshot.mjs
 */

import { resolveBookingLocationSnapshot } from "../src/lib/bookings/location-snapshot.ts";
import { isBroadLocation, validateBookingLocation } from "../src/lib/whatsapp/address-validate.ts";
import {
  validateAreaAndPincode,
  validateMaharashtraPincode,
} from "../src/lib/whatsapp/pincode-validate.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const bookingA = {
  area: "Panvel",
  pincode: "410221",
  address: "Flat 404, ABC Society, Panvel, 410221",
};
const laterCustomer = {
  area: "Kamothe",
  pincode: "410209",
  address_line: "Flat 12, New Society, Kamothe, 410209",
  flat_number: "12",
  building_name: "New Society",
};

const snapshot = resolveBookingLocationSnapshot(bookingA, laterCustomer);
log("TEST 2. Snapshot area stays Panvel after profile change", snapshot.area === "Panvel");
log("TEST 2. Snapshot pincode stays 410221", snapshot.pincode === "410221");
log("TEST 2. Snapshot address stays ABC Society", /ABC Society/i.test(snapshot.address ?? ""));
log("TEST 2. Source is service_request", snapshot.source === "service_request");
log(
  "TEST 2. Flat parsed from snapshot address, not later profile",
  snapshot.flat_number === "404" && snapshot.building_name !== "New Society",
  `${snapshot.flat_number} ${snapshot.building_name}`,
);

const noSr = resolveBookingLocationSnapshot(null, laterCustomer);
log("Legacy fallback uses customer only when SR snapshot is missing", noSr.source === "customer_profile_fallback" && noSr.area === "Kamothe");

log("TEST 4. Panvel + 410221 accepted", validateAreaAndPincode({ area: "Panvel", pincode: "410221" }).valid === true);
log("TEST 4. Panvel + 411038 rejected", validateAreaAndPincode({ area: "Panvel", pincode: "411038" }).reason === "area_mismatch");
log("TEST 4. Navi Mumbai is broad", isBroadLocation("Navi Mumbai") === true);
log("TEST 4. 123456 rejected", validateMaharashtraPincode("123456").valid === false);
log("TEST 4. 000000 rejected", validateMaharashtraPincode("000000").reason === "invalid_format");
log("TEST 4. 111111 rejected", validateMaharashtraPincode("111111").reason === "invalid_format");

log(
  "TEST 5. qbcd is not a valid visit location",
  validateBookingLocation({ area: "qbcd", addressLine: "qbcd" }).status !== "VALID",
);
log(
  "TEST 5. 1234 is not a valid visit location",
  validateBookingLocation({ addressLine: "1234" }).status !== "VALID",
);

console.log(`\n${passCount}/${tests.length} location snapshot / pincode tests passed`);
if (passCount !== tests.length) process.exit(1);
