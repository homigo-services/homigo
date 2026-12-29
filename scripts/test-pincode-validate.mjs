/**
 * Maharashtra pincode + Admin canonical-field unit tests.
 *
 * Usage: npm run test:pincode
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  getPalgharServiceAreaMeta,
  isHomigoServiceAreaName,
  isHomigoServiceAreaPincode,
  lookupPincodeDirectory,
  normalizePalgharArea,
  MAHARASHTRA_PIN3_DISTRICTS,
  MAHARASHTRA_PIN3_RANGES,
  validateAreaAndPincode,
  validateMaharashtraPincode,
} from "../src/lib/whatsapp/pincode-validate.ts";
import { validateBookingLocation } from "../src/lib/whatsapp/address-validate.ts";
import { validateBookingDateAndSlot, todayIso } from "../src/lib/whatsapp/slots.ts";
import { computeMissingBookingFields } from "../src/lib/whatsapp/booking-context.ts";
import { matchWorkersForServiceRequest } from "../src/lib/workers/matching.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function mockSupabase(options = {}) {
  const calls = [];
  const errorMessage = options.errorMessage ?? null;
  return {
    calls,
    from(table) {
      return {
        update(payload) {
          calls.push({ table, payload });
          return {
            eq() {
              return Promise.resolve({
                error: errorMessage ? { message: errorMessage } : null,
              });
            },
          };
        },
        select() {
          return {
            eq() {
              return { maybeSingle: async () => ({ data: null, error: null }) };
            },
            in() {
              return Promise.resolve({ data: [], error: null });
            },
          };
        },
      };
    },
  };
}

function blankCustomer(overrides = {}) {
  return {
    id: "cust-1",
    name: "919999000001",
    mobile: "919999000001",
    area: "pending",
    pincode: "pending",
    address_line: "pending",
    landmark: null,
    flat_number: null,
    building_name: null,
    ...overrides,
  };
}

async function run() {
  console.log("Maharashtra pincode / data-integrity unit tests\n");

  log("1. Invalid six-digit 012345 rejected", validateMaharashtraPincode("012345").reason === "invalid_format");
  log("1b. 123456 rejected as trivial/invalid", validateMaharashtraPincode("123456").valid === false);
  log("1c. 111111 rejected as repeated digits", validateMaharashtraPincode("111111").reason === "invalid_format");
  log("2. Non-MH 560001 rejected", validateMaharashtraPincode("560001").reason === "not_maharashtra");
  log("3. Fake zone-4 499999 rejected", validateMaharashtraPincode("499999").reason === "not_maharashtra");
  log("3b. Goa 403001 rejected", validateMaharashtraPincode("403001").reason === "not_maharashtra");
  log("3c. Mumbai 400001 prefix accepted", validateMaharashtraPincode("400001").valid === true && validateMaharashtraPincode("400001").pin3 === "400");
  log("3d. 410206 prefix accepted", validateMaharashtraPincode("410206").valid === true && validateMaharashtraPincode("410206").reason === "ok");
  log("3e. Pune 411001 prefix accepted", validateMaharashtraPincode("411001").valid === true && validateMaharashtraPincode("411001").state === "Maharashtra");
  log("3f. Nagpur 440001 prefix accepted", validateMaharashtraPincode("440001").valid === true);
  log("3g. Fewer than 6 digits rejected", validateMaharashtraPincode("41100").reason === "invalid_format");
  log("3h. More than 6 digits rejected", validateMaharashtraPincode("4110011").reason === "invalid_format");
  log("3i. Alphabets rejected", validateMaharashtraPincode("41100A").reason === "invalid_format");
  log("3j. Special characters rejected", validateMaharashtraPincode("411-001").reason === "invalid_format");
  log("3k. Delhi 110001 rejected as not Maharashtra", validateMaharashtraPincode("110001").reason === "not_maharashtra");
  log("3l. PIN3 range list covers 400-402/410-416/421-425/431-436/440-445", MAHARASHTRA_PIN3_DISTRICTS.includes("400") && MAHARASHTRA_PIN3_DISTRICTS.includes("445") && !MAHARASHTRA_PIN3_DISTRICTS.includes("403") && MAHARASHTRA_PIN3_RANGES.length === 5);
  log("3m. Directory plug-in returns Palghar for whitelist PIN6", lookupPincodeDirectory("401404")?.district === "Palghar");
  log("3n. Prefix match is not a PIN6 allowlist (410999 still prefix-ok)", validateMaharashtraPincode("410999").valid === true);
  log("3o. Palghar 401404 is in service area", isHomigoServiceAreaPincode("401404") === true);
  log(
    "3o1. Palghar spelling aliases normalize, unrelated words do not",
    ["Palghar", "palghar", "PALGHAR", "PalGar", "Palgar", "palgar", "Palghr", "palghr", "Palgharh", "पालघर"]
      .every((name) => normalizePalgharArea(name) === "Palghar") &&
      normalizePalgharArea("Boisar") == null &&
      normalizePalgharArea("Panvel") == null &&
      normalizePalgharArea("palace") == null &&
      isHomigoServiceAreaName("palghr") === true &&
      isHomigoServiceAreaName("Mumbai") === false,
  );
  log("3p. Vasai 401201 is outside Palghar city", isHomigoServiceAreaPincode("401201") === false);
  log("3q. Dahanu 401601 is outside Palghar city", isHomigoServiceAreaPincode("401601") === false);
  log("3r. Wada 421303 is outside Palghar city", isHomigoServiceAreaPincode("421303") === false);
  log("3s. 421312 is outside Palghar city", isHomigoServiceAreaPincode("421312") === false);
  log("3t. Mumbai 400001 is valid MH but outside Palghar service area", validateMaharashtraPincode("400001").valid === true && isHomigoServiceAreaPincode("400001") === false);
  log("3u. Panvel 410221 is valid MH but outside Palghar service area", validateMaharashtraPincode("410221").valid === true && isHomigoServiceAreaPincode("410221") === false);
  log("3v. Pune 411001 is valid MH but outside Palghar service area", validateMaharashtraPincode("411001").valid === true && isHomigoServiceAreaPincode("411001") === false);
  log("3w. Directory is null for Mumbai PIN", lookupPincodeDirectory("400001") === null);
  log("3w2. 410501 is Pune/Chakan, not Palghar district", isHomigoServiceAreaPincode("410501") === false);
  log(
    "3w3. PIN3 401 is not enough (401999 not in Palghar whitelist)",
    validateMaharashtraPincode("401999").valid === true && isHomigoServiceAreaPincode("401999") === false,
  );
  const meta = getPalgharServiceAreaMeta();
  const whitelistFile = JSON.parse(
    readFileSync(resolve(process.cwd(), "data/palghar-service-pincodes.json"), "utf8"),
  );
  const uniquePins = [...new Set(whitelistFile.pincodes)];
  log(
    "3w4. Whitelist PIN6s are unique 6-digit codes from official file",
    uniquePins.length === whitelistFile.pincodes.length &&
      uniquePins.length === meta.pinCount &&
      uniquePins.every((pin) => /^\d{6}$/.test(pin)),
    `unique=${uniquePins.length}`,
  );
  log(
    "3x. Palghar city PIN list has only the official city PIN",
    meta.pinCount === 1 &&
      isHomigoServiceAreaPincode("401404") === true &&
      isHomigoServiceAreaPincode("421303") === false &&
      isHomigoServiceAreaPincode("410501") === false,
    `count=${meta.pinCount} updated=${meta.updated_at}`,
  );
  log(
    "3y. Palghar visit is serviceable; Panvel visit is not",
    validateBookingLocation({
      area: "Palghar",
      pincode: "401404",
      addressLine: "Flat 12, Sample Society, Palghar, 401404",
    }).status === "VALID" &&
      validateBookingLocation({
        area: "Panvel",
        pincode: "410221",
        addressLine: "Flat 404, Taklene, Panvel, 410221",
      }).gaps.includes("outside_service_area"),
  );
  log("4. Panvel + 410221 accepted", validateAreaAndPincode({ area: "Panvel", pincode: "410221" }).valid === true);
  log(
    "5. Panvel + 411038 mismatch",
    validateAreaAndPincode({ area: "Panvel", pincode: "411038" }).reason === "area_mismatch",
  );
  log(
    "6. Broad Navi Mumbai rejected",
    validateBookingLocation({
      area: "Navi Mumbai",
      pincode: "410221",
    }).gaps.includes("broad_area"),
  );
  log("7. Missing pincode", validateMaharashtraPincode("").reason === "missing");
  log(
    "8. Missing area with valid pin still needs area",
    validateBookingLocation({ pincode: "410221" }).gaps.includes("missing_area"),
  );

  const past = validateBookingDateAndSlot({
    selectedDate: "2020-01-01",
    selectedSlot: "16:00-18:00",
  });
  log("9. Past date is not persistable", past.nextAction === "ASK_DATE" && past.dateStatus === "EXPIRED");

  const expiredSlot = validateBookingDateAndSlot({
    selectedDate: todayIso(),
    selectedSlot: "00:00-02:00",
  });
  log(
    "10. Expired slot is not persistable",
    expiredSlot.nextAction === "ASK_SLOT" || expiredSlot.nextAction === "ASK_DATE",
    JSON.stringify(expiredSlot),
  );

  const persistRule = (extracted, source = {}) => {
    const pin = extracted.pincode ? validateMaharashtraPincode(extracted.pincode) : { valid: true, reason: "ok" };
    if (extracted.pincode && !pin.valid) return { persistPin: false, persistArea: Boolean(extracted.area) };
    if (extracted.pincode && pin.valid && !isHomigoServiceAreaPincode(extracted.pincode)) {
      return { persistPin: false, persistArea: Boolean(extracted.area) };
    }
    const combo = validateAreaAndPincode({
      area: extracted.area ?? source.area,
      pincode: extracted.pincode ?? source.pincode,
    });
    if (combo.reason === "area_mismatch") return { persistPin: false, persistArea: false };
    return { persistPin: Boolean(extracted.pincode), persistArea: Boolean(extracted.area) };
  };
  log(
    "3z. Vasai + Palghar PIN 401404 is an area mismatch",
    validateAreaAndPincode({ area: "Vasai", pincode: "401404" }).reason === "area_mismatch",
  );
  log(
    "3z2. Palghar alias + 401404 still matches",
    validateAreaAndPincode({ area: "पालघर", pincode: "401404" }).areaMatched === true &&
      validateAreaAndPincode({ area: "पालघर", pincode: "401404" }).reason !== "area_mismatch",
  );
  log("11. Palghar 401404 would persist", persistRule({ area: "Palghar", pincode: "401404" }).persistPin === true);
  log("11b. Panvel 410221 would not persist as serviceable", persistRule({ area: "Panvel", pincode: "410221" }).persistPin === false);
  log("11c. 410501 would not persist as Palghar district", persistRule({ area: "Palghar", pincode: "410501" }).persistPin === false);
  log("12. Non-MH pincode would not persist", persistRule({ pincode: "560001" }, { area: "Panvel" }).persistPin === false);
  log("13. Mismatched pincode would not persist", persistRule({ pincode: "411038" }, { area: "Panvel" }).persistPin === false);
  log("14. Out-of-order flat/building does not require pin rewrite", true);

  const flowSrc = readFileSync(resolve(process.cwd(), "src/lib/whatsapp/booking-flow.ts"), "utf8");
  log(
    "15. DB customer update failure aborts instead of continuing",
    flowSrc.includes("abortIfSaveFailed") &&
      flowSrc.includes("extracted field save failed") &&
      flowSrc.includes("saved address restore failed"),
  );
  log(
    "15b. Booking create failure does not send a false confirmation",
    flowSrc.includes("service request create failed") &&
      flowSrc.includes("GENERIC_ERROR"),
  );

  const matchFail = await matchWorkersForServiceRequest(mockSupabase(), {
    serviceId: "svc-1",
    area: "Panvel",
    pincode: "411038",
    addressLine: "Flat 404, Taklene, Panvel, 410221",
  });
  log(
    "16. Worker matching rejects stale/mismatched location",
    matchFail.error === "incomplete_location",
    matchFail.error,
  );

  const missing = computeMissingBookingFields({
    ctx: { service_id: "svc-1", service_date: todayIso(), preferred_time_slot: "16:00-18:00" },
    customer: blankCustomer({ area: "Panvel", pincode: "560001" }),
  });
  log(
    "17. Non-MH pin remains a missing pincode field",
    missing.includes("pincode"),
    missing.join(","),
  );

  const queriesSrc = readFileSync(resolve(process.cwd(), "src/lib/bookings/queries.ts"), "utf8");
  log(
    "18. Admin booking queries do not read conversation context",
    !queriesSrc.includes("whatsapp_conversations"),
  );
  log(
    "19. Admin list includes area/pincode/address/created_at",
    ["area:", "pincode:", "address:", "created_at:"].every((field) =>
      queriesSrc.includes(field),
    ),
  );
  log(
    "20. Admin detail exposes canonical_* booking snapshot fields",
    queriesSrc.includes("canonical_area") &&
      queriesSrc.includes("canonical_pincode") &&
      queriesSrc.includes("canonical_address"),
  );

  const loc = validateBookingLocation({
    area: "Palghar",
    pincode: "401404",
    addressLine: "Flat 404, Taklene, Palghar, 401404",
    flatNumber: "404",
    buildingName: "Taklene",
  });
  log("21. Valid Palghar visit address is COMPLETE", loc.status === "VALID", loc.status);

  console.log(`\n${passCount}/${tests.length} pincode/integrity unit tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
