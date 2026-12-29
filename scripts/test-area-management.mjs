/**
 * Dynamic area catalog, pending verification, and exact worker matching.
 * Offline only. No hosted Supabase writes and no WhatsApp send.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-area-management.mjs
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  assignmentHoldReason,
  bookingAreaAllowed,
} from "../src/lib/locations/booking-area.ts";
import {
  addArea,
  approveWorkerArea,
  findApprovedArea,
  listAreaAudit,
  listMainAreas,
  listPendingAreaRequests,
  PALGHAR_LOCALITIES,
  resetLocationCatalog,
  resolvePincode,
  reviewAreaRequest,
  snapshotCatalog,
  submitAreaVerification,
} from "../src/lib/locations/catalog.ts";
import { workerEligibleForBookingArea } from "../src/lib/locations/matching.ts";
import { mainAreaMenu } from "../src/lib/locations/messages.ts";
import { presentKnownMenu } from "../src/lib/whatsapp/menu-presentation.ts";
import { nextAddressStep } from "../src/lib/whatsapp/option-menus.ts";
import { workerMatchesCustomerServiceArea } from "../src/lib/whatsapp/pincode-validate.ts";
import { rankWorkersInServiceArea } from "../src/lib/workers/matching.ts";

const AGREED_LOCALITIES = [
  "Palghar West",
  "Palghar East",
  "Alyali",
  "Tembhode",
  "Vevur / Vevoor",
  "Navli / Navali",
  "Lokmanya Nagar",
  "Gothanpur",
  "Gholvira",
];

const tests = [];
let pass = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) pass += 1;
}

resetLocationCatalog();

const seed = snapshotCatalog();
log(
  "1. seed contains Palghar city, PIN 401404, and the nine agreed localities",
  seed.cities.length === 1 &&
    seed.cities[0].cityName === "Palghar" &&
    seed.pincodes.length === 1 &&
    seed.pincodes[0].pincode === "401404" &&
    seed.pincodes[0].cityId === seed.cities[0].id &&
    seed.areas.length === 9 &&
    AGREED_LOCALITIES.every((name) =>
      seed.areas.some(
        (area) =>
          area.name === name &&
          area.pincodes.includes("401404") &&
          area.verificationStatus === "approved",
      ),
    ),
  JSON.stringify({
    cities: seed.cities.length,
    pins: seed.pincodes.map((row) => row.pincode),
    areas: seed.areas.map((area) => area.name),
  }),
);

for (const name of AGREED_LOCALITIES) {
  const area = seed.areas.find((row) => row.name === name);
  log(
    `1b. seed record exists for ${name}`,
    Boolean(area) &&
      area.cityId === "city-palghar" &&
      area.pincodes.includes("401404") &&
      area.isActive &&
      area.isServiceable,
    area ? area.id : "missing",
  );
}

log(
  "2. PIN 401404 resolves to Palghar and invalid PIN does not",
  resolvePincode("401404")?.city.cityName === "Palghar" &&
    resolvePincode("421303") === null,
);

const seededMenu = mainAreaMenu(
  "en",
  "Palghar",
  "401404",
  listMainAreas("401404"),
);
const seededMenuMr = mainAreaMenu(
  "mr",
  "Palghar",
  "401404",
  listMainAreas("401404"),
);
const seededMenuHi = mainAreaMenu(
  "hi",
  "Palghar",
  "401404",
  listMainAreas("401404"),
);
const presented = presentKnownMenu(seededMenu);
log(
  "3. WhatsApp area menu lists all nine localities plus Other Area",
  listMainAreas("401404").length === 9 &&
    AGREED_LOCALITIES.every((name) => seededMenu.includes(name)) &&
    seededMenu.includes("Other Area") &&
    seededMenuMr.includes("इतर परिसर") &&
    seededMenuHi.includes("अन्य इलाका") &&
    presented?.mode === "list" &&
    presented.rows.length === 10 &&
    presented.rows.every((row) => row.title.length <= 24) &&
    presented.rows[0]?.title !== "Yes" &&
    presented.rows[9]?.id === "field:10",
);

log(
  "4. existing Palghar area remains accepted and Wada is rejected",
  bookingAreaAllowed("Palghar", "401404", "Palghar") &&
    bookingAreaAllowed("Tembhode", "401404", "Palghar") &&
    bookingAreaAllowed("Kacheri Pada", "401404", "Palghar") &&
    bookingAreaAllowed("Vevoor", "401404", "Palghar") &&
    bookingAreaAllowed("Navali", "401404", "Palghar") &&
    !bookingAreaAllowed("Wada", "401404", "Palghar"),
);

log(
  "4b. aliases resolve to the seeded approved locality",
  findApprovedArea("401404", "Vevur")?.name === "Vevur / Vevoor" &&
    findApprovedArea("401404", "Vevoor")?.id === "area-vevur" &&
    findApprovedArea("401404", "Navli")?.id === "area-navli" &&
    findApprovedArea("401404", "Navali")?.name === "Navli / Navali" &&
    PALGHAR_LOCALITIES.length === 9,
);

const pending = submitAreaVerification({
  customerId: "cust-1",
  pincode: "401404",
  enteredName: "New Colony",
});
log(
  "5. Other Area creates a pending verification request",
  pending.status === "pending" &&
    listPendingAreaRequests().some((row) => row.id === pending.id) &&
    assignmentHoldReason("New Colony", "401404", "pending") ===
      "pending_verification",
);

log(
  "6. pending area does not match any worker",
  workerEligibleForBookingArea(
    { id: "w1", area: "New Colony", pincode: "401404" },
    { area: "New Colony", pincode: "401404" },
  ) === false &&
    rankWorkersInServiceArea(
      [
        {
          id: "w1",
          name: "W",
          mobile: "1",
          area: "New Colony",
          pincode: "401404",
        },
      ],
      { area: "New Colony", pincode: "401404" },
    ).length === 0,
);

const palgharWorker = { id: "palghar-pin", area: "Palghar", pincode: "401404" };
const pinOnlyWorker = {
  id: "pin-only",
  area: "Other Palghar Locality",
  pincode: "401404",
};
log(
  "7. PIN-only fallback is refused and exact PIN+area still matches",
  workerMatchesCustomerServiceArea(palgharWorker, {
    area: "Palghar",
    pincode: "401404",
  }) === true &&
    workerMatchesCustomerServiceArea(pinOnlyWorker, {
      area: "Palghar",
      pincode: "401404",
    }) === false,
);

const approved = reviewAreaRequest({
  requestId: pending.id,
  decision: "approved",
  actor: "admin",
  serviceable: true,
});
log(
  "8. admin approval adds the area and writes an audit row",
  approved?.status === "approved" &&
    Boolean(findApprovedArea("401404", "New Colony")) &&
    listAreaAudit(pending.id).some((row) => row.action === "submitted") &&
    listAreaAudit(pending.id).some(
      (row) => row.action === "approved" && row.actor === "admin",
    ),
);

const rejectedRequest = submitAreaVerification({
  customerId: "cust-2",
  pincode: "401404",
  enteredName: "Unknown Pada",
});
const rejected = reviewAreaRequest({
  requestId: rejectedRequest.id,
  decision: "rejected",
  actor: "admin",
  reason: "Outside current service coverage",
});
log(
  "9. admin rejection stores the reason and audit",
  rejected?.status === "rejected" &&
    rejected.rejectionReason === "Outside current service coverage" &&
    listAreaAudit(rejectedRequest.id).some(
      (row) => row.action === "rejected" && row.reason,
    ),
);

const area = addArea({
  cityId: "city-palghar",
  name: "Approved Nagar",
  pincode: "401404",
  serviceable: true,
});
approveWorkerArea("approved-worker", area.id);
log(
  "10. once worker-area approvals exist, only approved workers match",
  workerEligibleForBookingArea(
    { id: "approved-worker", area: "Elsewhere", pincode: "400001" },
    { area: "Approved Nagar", pincode: "401404" },
  ) === true &&
    workerEligibleForBookingArea(
      { id: "other-worker", area: "Approved Nagar", pincode: "401404" },
      { area: "Approved Nagar", pincode: "401404" },
    ) === false,
);

log(
  "11. sequential address now asks landmark after building",
  nextAddressStep("building") === "landmark" &&
    nextAddressStep("landmark") === "confirm",
);

const migration = readFileSync(
  resolve(
    process.cwd(),
    "supabase/migrations/034_location_catalog_and_area_verification.sql",
  ),
  "utf8",
);
log(
  "12. migration 034 seeds Palghar, 401404, and the nine localities without deleting business rows",
  migration.includes("VALUES ('Maharashtra', 'Palghar', true)") &&
    migration.includes("'401404'") &&
    /INSERT INTO public\.location_areas/i.test(migration) &&
    AGREED_LOCALITIES.every((name) => migration.includes(`('${name}')`)) &&
    migration.includes("NOT EXISTS") &&
    !/\bDELETE FROM\b/i.test(migration) &&
    !/\bDROP TABLE\b/i.test(migration) &&
    !/\bUPDATE public\.customers\b/i.test(migration) &&
    !/\bUPDATE public\.booking\b/i.test(migration),
);

log(
  "13. exact PIN and area matching still holds for a seeded locality",
  workerEligibleForBookingArea(
    { id: "tembhode-worker", area: "Tembhode", pincode: "401404" },
    { area: "Tembhode", pincode: "401404" },
  ) === true &&
    workerEligibleForBookingArea(
      { id: "west-worker", area: "Palghar West", pincode: "401404" },
      { area: "Tembhode", pincode: "401404" },
    ) === false &&
    workerEligibleForBookingArea(
      { id: "pin-only", area: "Tembhode", pincode: "401201" },
      { area: "Tembhode", pincode: "401404" },
    ) === false,
);

log(
  "13b. Palghar city worker covers approved Gholvira on PIN 401404",
  workerEligibleForBookingArea(
    { id: "city-worker", area: "palghar", pincode: "401404" },
    { area: "Gholvira", pincode: "401404" },
  ) === true &&
    workerEligibleForBookingArea(
      { id: "west-worker", area: "Palghar West", pincode: "401404" },
      { area: "Gholvira", pincode: "401404" },
    ) === false &&
    workerEligibleForBookingArea(
      { id: "city-worker", area: "palghar", pincode: "401201" },
      { area: "Gholvira", pincode: "401404" },
    ) === false &&
    assignmentHoldReason("Gholvira", "401404", "approved") === null,
);

const beforeReset = snapshotCatalog().areas.map((area) => area.name).sort();
resetLocationCatalog();
const afterReset = snapshotCatalog();
log(
  "14. reseeding does not drop the nine locality records",
  afterReset.areas.length === 9 &&
    AGREED_LOCALITIES.every((name) =>
      afterReset.areas.some((area) => area.name === name),
    ) &&
    beforeReset.length >= 9,
);

const bookingFlow = readFileSync(
  resolve(process.cwd(), "src/lib/whatsapp/booking-flow.ts"),
  "utf8",
);
log(
  "15. unlisted locality stays allowed, Other Area stays available, and pending blocks assignment",
  bookingAreaAllowed("New Pada", "401404", "Palghar") &&
    seededMenu.includes("10. Other Area") &&
    bookingFlow.includes("submitOtherArea") &&
    bookingFlow.includes('verificationStatus = "pending"') &&
    assignmentHoldReason("New Pada", "401404", "pending") ===
      "pending_verification",
);

const noWorkersBlock = bookingFlow.match(
  /if \(matching\.noMoreWorkers \|\| matching\.batch\.status === "no_workers"\) \{[\s\S]*?return \{ handled: true, replied: send\.ok \};/,
)?.[0] ?? "";
log(
  "15b. no-workers reply does not claim the area is pending verification",
  noWorkersBlock.includes("WORKER_NOT_FOUND_CUSTOMER") &&
    !noWorkersBlock.includes("AREA_VERIFICATION_PENDING") &&
    bookingFlow.includes("AREA_VERIFICATION_PENDING"),
);

const db = new PGlite();
await db.exec(`
  CREATE TABLE public."service-request" (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid()
  );
`);
await db.exec(migration);
await db.exec(`
  INSERT INTO public.location_areas (
    city_id, parent_area_id, area_name, area_kind, is_active, is_serviceable, verification_status
  )
  SELECT id, NULL, 'Existing Local Area', 'main', true, true, 'approved'
  FROM public.location_cities
  WHERE city_name = 'Palghar';
`);
await db.exec(migration);
const seededSql = await db.query(`
  SELECT a.area_name, p.pincode, c.city_name
  FROM public.location_areas a
  JOIN public.location_cities c ON c.id = a.city_id
  JOIN public.location_area_pincodes ap ON ap.area_id = a.id
  JOIN public.location_pincodes p ON p.id = ap.pincode_id
  WHERE c.city_name = 'Palghar'
  ORDER BY a.area_name
`);
const sqlNames = seededSql.rows.map((row) => row.area_name);
const preserved = await db.query(`
  SELECT area_name FROM public.location_areas WHERE area_name = 'Existing Local Area'
`);
log(
  "16. local SQL seed contains all nine Palghar localities mapped to 401404",
  AGREED_LOCALITIES.every((name) =>
    seededSql.rows.some(
      (row) =>
        row.area_name === name &&
        row.pincode === "401404" &&
        row.city_name === "Palghar",
    ),
  ) &&
    AGREED_LOCALITIES.every((name) => sqlNames.includes(name)),
  JSON.stringify(sqlNames),
);
log(
  "17. reapplying migration 034 locally does not delete an existing area row",
  preserved.rows.length === 1 &&
    sqlNames.filter((name) => AGREED_LOCALITIES.includes(name)).length === 9,
);

resetLocationCatalog();

console.log(`\n${pass}/${tests.length} area management tests passed`);
if (pass !== tests.length) process.exit(1);
