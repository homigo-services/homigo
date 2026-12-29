/**
 * Palghar-city worker matching: no cross-city `other` fallback.
 * Usage: npm run test:worker:service-area
 */

import {
  rankWorkersInServiceArea,
} from "../src/lib/workers/matching.ts";
import { workerMatchesCustomerServiceArea } from "../src/lib/whatsapp/pincode-validate.ts";

const tests = [];
let pass = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) pass += 1;
}

const palgharPin = {
  id: "palghar-pin",
  name: "Dev Palghar AC Technician 01",
  mobile: "919876543080",
  area: "Palghar",
  pincode: "401404",
};
const palgharAreaOnly = {
  id: "palghar-area",
  name: "Dev Palghar Area-Rank AC",
  mobile: "919876543089",
  area: "Palghar",
  pincode: "400001",
};
const panvel = {
  id: "panvel",
  name: "Dev AC Technician 01",
  mobile: "919876543010",
  area: "Panvel",
  pincode: "410221",
};
const mumbai = {
  id: "mumbai",
  name: "Mumbai AC",
  mobile: "919876543070",
  area: "Mumbai",
  pincode: "411001",
};
const kothrud = {
  id: "kothrud",
  name: "Kothrud AC",
  mobile: "919876543071",
  area: "Kothrud",
  pincode: "411038",
};

const allCities = [palgharPin, palgharAreaOnly, panvel, mumbai, kothrud];
const palgharCustomer = { area: "Palghar", pincode: "401404" };

const palgharMatch = rankWorkersInServiceArea(allCities, palgharCustomer);
log(
  "1. Palghar booking offers Palghar workers only",
  palgharMatch.length >= 1 &&
    palgharMatch.every((w) => w.area?.toLowerCase() === "palghar") &&
    palgharMatch.some((w) => w.id === palgharPin.id) &&
    !palgharMatch.some((w) => w.id === panvel.id),
  palgharMatch.map((w) => `${w.id}:${w.rank}`).join(","),
);

const unavailable = rankWorkersInServiceArea(
  [panvel, mumbai, kothrud],
  palgharCustomer,
);
log(
  "2. Palghar worker unavailable does not fall back to other cities",
  unavailable.length === 0,
  `count=${unavailable.length}`,
);

const panvelStillAvailable = rankWorkersInServiceArea(
  [palgharPin, panvel, mumbai, kothrud],
  palgharCustomer,
);
log(
  "3. Available Panvel/Mumbai/Kothrud workers are not offered for Palghar",
  panvelStillAvailable.every((w) => w.id === palgharPin.id) &&
    !panvelStillAvailable.some((w) => ["panvel", "mumbai", "kothrud"].includes(w.id)),
  panvelStillAvailable.map((w) => w.id).join(","),
);

const pinPriority = rankWorkersInServiceArea(
  [palgharAreaOnly, panvel, palgharPin],
  palgharCustomer,
);
log(
  "4. Same area with a different PIN is not assigned",
  pinPriority.length === 1 &&
    pinPriority[0]?.id === palgharPin.id &&
    !pinPriority.some((w) => w.id === palgharAreaOnly.id),
  pinPriority.map((w) => `${w.id}:${w.rank}`).join(","),
);

const otherCities = rankWorkersInServiceArea(
  [panvel, mumbai, kothrud],
  palgharCustomer,
);
log(
  "5. Other-city workers never selected for Palghar",
  otherCities.length === 0 &&
    !workerMatchesCustomerServiceArea(panvel, palgharCustomer) &&
    !workerMatchesCustomerServiceArea(mumbai, palgharCustomer) &&
    !workerMatchesCustomerServiceArea(kothrud, palgharCustomer),
);

const panvelBooking = rankWorkersInServiceArea(allCities, {
  area: "Panvel",
  pincode: "410221",
});
log(
  "Panvel booking still matches Panvel workers, not Palghar/Mumbai/Kothrud",
  panvelBooking.length === 1 &&
    panvelBooking[0].id === panvel.id &&
    panvelBooking[0].rank === "pincode",
  panvelBooking.map((w) => `${w.id}:${w.rank}`).join(","),
);

log(
  "other never means any worker in the database",
  !palgharMatch.some((w) => w.rank === "other" && w.area?.toLowerCase() !== "palghar"),
);

const gholviraCustomer = { area: "Gholvira", pincode: "401404" };
const gholviraMatch = rankWorkersInServiceArea(allCities, gholviraCustomer);
log(
  "6. Palghar city worker covers approved Gholvira on the same PIN",
  gholviraMatch.length === 1 &&
    gholviraMatch[0]?.id === palgharPin.id &&
    workerMatchesCustomerServiceArea(palgharPin, gholviraCustomer) &&
    !workerMatchesCustomerServiceArea(palgharAreaOnly, gholviraCustomer) &&
    !workerMatchesCustomerServiceArea(panvel, gholviraCustomer),
  gholviraMatch.map((w) => `${w.id}:${w.rank}`).join(","),
);

console.log(`\n${pass}/${tests.length} worker service-area matching tests passed`);
if (pass !== tests.length) process.exit(1);
