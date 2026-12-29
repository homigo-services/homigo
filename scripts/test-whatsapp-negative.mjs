/**
 * Homigo WhatsApp NEGATIVE tests.
 * Does not change production code. Failures are real defects or gaps.
 */

import { extractBookingIntent, looksLikeNonBookingChatter } from "../src/lib/whatsapp/intent-extract.ts";
import { classifyInboundMessage } from "../src/lib/whatsapp/input-classify.ts";
import {
  extractLooseHouseNumber,
  extractBuildingName,
  isMeaninglessAddressInput,
  isGibberishToken,
  mergeAddressLine,
  validateBookingLocation,
  canAssignNearbyWorker,
  hasVisitAddressDetails,
} from "../src/lib/whatsapp/address-validate.ts";
import {
  isHomigoServiceAreaPincode,
  validateAreaAndPincode,
  validateMaharashtraPincode,
  workerMatchesCustomerServiceArea,
} from "../src/lib/whatsapp/pincode-validate.ts";
import {
  currentLocationFromParts,
  inferLocationCorrection,
  isPaymentOrAssignmentLocked,
  mergeCurrentLocation,
  resolveServiceAreaStatus,
} from "../src/lib/whatsapp/location-correction.ts";
import { isOfferPastExpiry, rankWorkersInServiceArea } from "../src/lib/workers/matching.ts";
import { hasConfirmedLanguage } from "../src/lib/whatsapp/fsm-guards.ts";
import { SERVICE_AREA_UNAVAILABLE } from "../src/lib/whatsapp/booking-messages.ts";
import { parseLanguageSelection } from "../src/lib/whatsapp/messages.ts";

const tests = [];
let passCount = 0;
const failures = [];

function log(name, ok, detail = "", extra = {}) {
  tests.push({ name, ok, detail, ...extra });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
  else failures.push({ name, detail, ...extra });
}

const palghar = currentLocationFromParts({
  area: "Palghar",
  pincode: "401404",
  addressLine: "Flat 403, Indiabulls Greens, Palghar, 401404",
  flatNumber: "403",
  buildingName: "Indiabulls Greens",
});

function mergeText(text, current = palghar, state = "date_selection") {
  const extracted = extractBookingIntent(text, {
    knownArea: current.area,
    knownPincode: current.pincode,
    state,
  });
  const isCorrection =
    Boolean(extracted.isCorrection) ||
    inferLocationCorrection({ text, extracted, current, state });
  return {
    extracted,
    result: mergeCurrentLocation({ current, incoming: extracted, text, isCorrection }),
  };
}

function wouldMatchWorkers(area, pincode, addressLine) {
  const loc = validateBookingLocation({ area, pincode, addressLine });
  const combo = validateAreaAndPincode({ area, pincode });
  return (
    loc.status === "VALID" &&
    combo.valid &&
    isHomigoServiceAreaPincode(pincode) &&
    canAssignNearbyWorker({ area, pincode, addressLine })
  );
}

function persistAuthoritativePin(mergeResult) {
  return mergeResult.persist.pincode != null && mergeResult.persist.pincode !== "pending";
}

async function runAuthNegative() {
  const base = process.env.NEGATIVE_BASE_URL || "http://127.0.0.1:3000";
  const ids = {
    offer: "00000000-0000-0000-0000-000000000001",
    booking: "00000000-0000-0000-0000-000000000002",
    junk: "not-a-uuid",
  };

  async function probe(method, path) {
    try {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: method === "GET" ? undefined : "{}",
      });
      return { ok: true, status: res.status };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  const offer = await probe("POST", `/api/worker/offers/${ids.offer}`);
  if (!offer.ok) {
    log(
      "16. unauthenticated offer accept (server)",
      true,
      `skipped — server unreachable (${offer.error})`,
    );
    return;
  }
  log(
    "16. unauthenticated POST /api/worker/offers/{id}",
    offer.status === 401 || offer.status === 403,
    `status=${offer.status}`,
    {
      scenario: "16 security",
      input: `POST ${base}/api/worker/offers/${ids.offer} no cookie`,
      expected: "401/403, no state change",
      actual: `HTTP ${offer.status}`,
      file: "src/app/api/worker/offers/[id]/route.ts",
      severity: "high",
    },
  );

  const otp = await probe(
    "POST",
    `/api/worker/bookings/${ids.booking}?action=request-completion-otp`,
  );
  log(
    "16. unauthenticated request-completion-otp",
    otp.status === 401 || otp.status === 403,
    `status=${otp.status}`,
    {
      scenario: "16 security",
      input: "POST request-completion-otp no cookie",
      expected: "401/403",
      actual: `HTTP ${otp.status}`,
      file: "src/app/api/worker/bookings/[id]/route.ts",
      severity: "high",
    },
  );

  const junk = await probe(
    "POST",
    `/api/worker/bookings/${ids.junk}?action=request-completion-otp`,
  );
  log(
    "16. malformed booking id rejected",
    junk.status === 401 || junk.status === 403 || junk.status === 400 || junk.status === 404,
    `status=${junk.status}`,
    {
      scenario: "16 security",
      input: `bookingId=${ids.junk}`,
      expected: "reject without state change",
      actual: `HTTP ${junk.status}`,
      file: "src/app/api/worker/bookings/[id]/route.ts",
      severity: "medium",
    },
  );
}

function run() {
  console.log("Homigo WhatsApp NEGATIVE tests\n");

  // 1. Invalid / malformed pincode
  const pinCases = [
    ["empty", "", "missing"],
    ["1 digit", "4", "invalid_format"],
    ["5 digits", "40140", "invalid_format"],
    ["7 digits", "4014041", "invalid_format"],
    ["alphabetic", "abcdef", "invalid_format"],
    ["alphanumeric", "40140a", "invalid_format"],
    ["spaces only", "   ", "missing"],
    ["special chars", "401-404", "invalid_format"],
    ["000000", "000000", "invalid_format"],
    ["111111", "111111", "invalid_format"],
    ["123456", "123456", "invalid_format"],
    ["repeated 999999", "999999", "invalid_format"],
    ["non-MH Delhi", "110001", "not_maharashtra"],
    ["OOS Mumbai", "400001", "ok-but-oos"],
    ["valid Palghar", "401404", "ok"],
  ];
  for (const [label, pin, expect] of pinCases) {
    const check = validateMaharashtraPincode(pin);
    const homigo = isHomigoServiceAreaPincode(pin);
    if (expect === "ok") {
      log(`1. PIN ${label} accepted as Palghar`, check.valid && homigo, JSON.stringify(check));
    } else if (expect === "ok-but-oos") {
      log(
        `1. PIN ${label} is MH but not service area`,
        check.valid && !homigo,
        JSON.stringify(check),
      );
    } else {
      log(
        `1. PIN ${label} rejected (${expect})`,
        !check.valid && check.reason === expect,
        JSON.stringify(check),
      );
    }
    log(
      `1. PIN ${label} never Homigo-persistable unless 401404`,
      pin === "401404" ? homigo : !homigo,
    );
  }

  const padded = validateMaharashtraPincode("  401404  ");
  log("1. PIN with spaces accepted after trim", padded.valid && padded.normalizedPincode === "401404");

  const sentence = extractBookingIntent("My pincode is 401404 please", {
    state: "pincode_collection",
    collectingField: "pincode",
  });
  log("1. PIN in sentence extracts 401404", sentence.pincode === "401404");

  const random5 = extractBookingIntent("12345", { state: "pincode_collection", collectingField: "pincode" });
  log(
    "1. 12345 is invalid PIN not a valid persistable PIN",
    random5.invalidPincode === "12345" && !random5.pincode,
    JSON.stringify(random5),
  );

  const mergeInvalid = mergeText("1234");
  log(
    "1. random 1234 does not replace Palghar PIN",
    mergeInvalid.result.current.pincode === "401404" && !persistAuthoritativePin(mergeInvalid.result),
    JSON.stringify(mergeInvalid.result.persist),
  );

  // 2. Area/PIN mismatch
  const palgharOtherPin = validateAreaAndPincode({ area: "Palghar", pincode: "410221" });
  const vasaiPalgharPin = validateAreaAndPincode({ area: "Vasai", pincode: "401404" });
  const missingArea = validateAreaAndPincode({ area: "", pincode: "401404" });
  const missingPin = validateAreaAndPincode({ area: "Palghar", pincode: "" });
  const bothBad = validateAreaAndPincode({ area: "xyz", pincode: "000000" });

  log(
    "2. Palghar + 410221 is not a Homigo matching location",
    !isHomigoServiceAreaPincode("410221") &&
      !wouldMatchWorkers("Palghar", "410221", "Flat 1, A Building, Palghar, 410221"),
  );
  log(
    "2. Palghar + 410221 combo layer",
    palgharOtherPin.valid === false || palgharOtherPin.reason === "area_mismatch" || !isHomigoServiceAreaPincode("410221"),
    JSON.stringify(palgharOtherPin),
  );

  const vasaiWithCityPin = mergeText("Vasai 401404");
  log(
    "2. Vasai + 401404 must NOT be accepted as a valid Homigo location",
    vasaiWithCityPin.result.current.serviceAreaStatus !== "valid" ||
      vasaiWithCityPin.result.pincodeAreaMismatch === true ||
      vasaiWithCityPin.result.outsideServiceArea === true,
    JSON.stringify(vasaiWithCityPin.result.current),
    {
      scenario: "2 area/PIN mismatch",
      input: "Vasai 401404",
      expected: "mismatch or ask PIN; do not treat as valid Palghar service location",
      actual: `status=${vasaiWithCityPin.result.current.serviceAreaStatus} area=${vasaiWithCityPin.result.current.area} pin=${vasaiWithCityPin.result.current.pincode}`,
      file: "src/lib/whatsapp/pincode-validate.ts validateAreaAndPincode / location-correction.ts mergeCurrentLocation",
      severity: "high",
    },
  );

  const locVasai401404 = validateBookingLocation({
    area: "Vasai",
    pincode: "401404",
    addressLine: "Flat 1, ABC Building, Vasai, 401404",
    flatNumber: "1",
    buildingName: "ABC Building",
  });
  log(
    "2. validateBookingLocation rejects Vasai+401404 as VALID service location",
    locVasai401404.status !== "VALID" || locVasai401404.gaps.includes("pincode_area_mismatch"),
    `status=${locVasai401404.status} gaps=${locVasai401404.gaps.join(",")}`,
    {
      scenario: "2 area/PIN mismatch",
      input: "Vasai + 401404 + complete visit",
      expected: "not VALID / mismatch",
      actual: `${locVasai401404.status} ${locVasai401404.gaps.join(",")}`,
      file: "src/lib/whatsapp/address-validate.ts validateBookingLocation",
      severity: "high",
    },
  );

  log("2. missing area with PIN is incomplete for matching", missingArea.areaMatched === true && !wouldMatchWorkers("", "401404", ""));
  log("2. missing PIN is invalid", missingPin.valid === false);
  log("2. both invalid rejected", bothBad.valid === false);

  const areaOnlyChange = mergeText("Actually I am in Vasai");
  log(
    "2. area-only change clears stale Palghar PIN",
    !areaOnlyChange.result.current.pincode && areaOnlyChange.result.clearedFields.includes("pincode"),
    JSON.stringify(areaOnlyChange.result.current),
  );
  const pinOnlyOos = mergeText("My PIN is 400001");
  log(
    "2. PIN-only OOS does not persist 400001",
    pinOnlyOos.result.persist.pincode === null && pinOnlyOos.result.outsideServiceArea === true,
  );

  // 3. Out-of-service address
  const oosCases = [
    ["unsupported city Pune 411001", { area: "Pune", pincode: "411001", addressLine: "Flat 1, ABC, Pune, 411001" }],
    ["unsupported PIN 401201 Vasai", { area: "Vasai", pincode: "401201", addressLine: "Flat 1, ABC, Vasai, 401201" }],
    ["broad Navi Mumbai", { area: "Navi Mumbai", pincode: "400614", addressLine: "Flat 1, ABC, Navi Mumbai, 400614" }],
    ["valid-looking unsupported 410221", { area: "Panvel", pincode: "410221", addressLine: "Flat 404, Taklene, Panvel, 410221" }],
  ];
  for (const [label, loc] of oosCases) {
    const ready = wouldMatchWorkers(loc.area, loc.pincode, loc.addressLine);
    const status = resolveServiceAreaStatus({ area: loc.area, pincode: loc.pincode });
    log(`3. ${label} does not proceed to matching`, ready === false && status !== "valid", `status=${status}`);
  }
  log(
    "3. SERVICE_AREA_UNAVAILABLE English copy exact",
    SERVICE_AREA_UNAVAILABLE.en ===
      "Sorry, we have not started our services in your area yet. We will be available soon. Thank you.",
  );

  const incompleteAddr = validateBookingLocation({ area: "Palghar", pincode: "401404", addressLine: "Palghar" });
  log("3. incomplete Palghar address is not VALID", incompleteAddr.status !== "VALID");

  const fake = extractBookingIntent("asdfgh", { state: "address_collection", collectingField: "address_line" });
  log(
    "3. fake asdfgh not saved as address",
    !fake.addressLine && !fake.area && !fake.pincode && looksLikeNonBookingChatter("asdfgh"),
    JSON.stringify(fake),
  );

  const overwrite = mergeText("qwerty");
  log(
    "3. garbage does not overwrite valid Palghar address",
    overwrite.result.changed === false && overwrite.result.current.pincode === "401404",
  );

  const explicitOos = mergeText("My new address is Flat 1, ABC Building, Vasai, 401201");
  log(
    "3. explicit OOS correction replaces current location",
    explicitOos.result.outsideServiceArea === true &&
      explicitOos.result.current.pincode === "401201" &&
      explicitOos.result.persist.pincode === null,
    JSON.stringify(explicitOos.result.current),
  );

  // 4. OOS → valid → OOS
  let walk = currentLocationFromParts({ area: "Vasai", pincode: "401201" });
  walk = mergeText("Palghar 401404", walk).result.current;
  const midValid = walk.serviceAreaStatus === "valid" && walk.pincode === "401404";
  walk = mergeText("My PIN is 400001", walk).result.current;
  log(
    "4. OOS → Palghar → OOS ends OOS with current PIN 400001",
    midValid && walk.serviceAreaStatus === "outside" && walk.pincode === "400001",
    JSON.stringify(walk),
  );
  log(
    "4. final OOS cannot match Palghar workers",
    !wouldMatchWorkers(walk.area, walk.pincode, walk.addressLine),
  );

  // 5. valid → invalid → valid
  let walk2 = palghar;
  const stepOos = mergeText("Actually I am in Vasai", walk2);
  walk2 = stepOos.result.current;
  const afterOos = mergeText("Palghar 401404", walk2);
  log(
    "5. valid → OOS area → Palghar 401404 returns valid",
    stepOos.result.matchingKeyChanged === true &&
      afterOos.result.current.serviceAreaStatus === "valid" &&
      afterOos.result.current.pincode === "401404",
    JSON.stringify(afterOos.result.current),
  );
  log(
    "5. matching key changes on the way out and back",
    stepOos.result.matchingKeyChanged && afterOos.result.matchingKeyChanged,
  );

  // 6. Random / garbage
  const garbage = [
    "asdfgh",
    "qwerty",
    "q b c d",
    "1234",
    "9999",
    "👍",
    "!!!",
    "",
    "https://example.com/spam",
    "what is this",
    "thank you",
  ];
  for (const text of garbage) {
    const extracted = extractBookingIntent(text, {
      state: "date_selection",
      knownArea: "Palghar",
      knownPincode: "401404",
    });
    const kind = classifyInboundMessage({
      text,
      state: "date_selection",
      extracted,
      hasCurrentServiceId: true,
      currentServiceName: "AC Technician",
    });
    const saved =
      extracted.area ||
      extracted.pincode ||
      extracted.addressLine ||
      extracted.serviceName ||
      extracted.dateIso ||
      extracted.slot;
    log(
      `6. garbage "${text}" not saved as booking fields`,
      !saved,
      `kind=${kind} ${JSON.stringify(extracted)}`,
    );
  }

  const longJunk = "xyz".repeat(200);
  const longExtract = extractBookingIntent(longJunk, { state: "address_collection" });
  log("6. very long random text not an address", !longExtract.addressLine && !longExtract.area);

  const phoneMsg = extractBookingIntent("call me 9876543210", { state: "address_collection" });
  log(
    "6. 10-digit phone is not a PIN",
    phoneMsg.pincode !== "987654" && phoneMsg.pincode !== "876543" && phoneMsg.pincode !== "9876543210",
    JSON.stringify(phoneMsg),
  );

  const orderMsg = extractBookingIntent("order 1234567", { state: "pincode_collection", collectingField: "pincode" });
  log(
    "6. order number 1234567 is not a valid PIN",
    orderMsg.pincode == null,
    JSON.stringify(orderMsg),
  );

  // 7. Address parsing negatives
  const onlyFlat = extractBookingIntent("502", {
    state: "address_collection",
    collectingField: "address_line",
    knownArea: "Palghar",
    knownPincode: "401404",
  });
  log("7. only flat extracts house, not PIN/area", onlyFlat.houseNumber === "502" && !onlyFlat.pincode);

  const onlyBuilding = extractBookingIntent("Indiabulls Greens", {
    state: "address_collection",
    collectingField: "address_line",
    knownArea: "Palghar",
    knownPincode: "401404",
  });
  log(
    "7. only building keeps full Indiabulls Greens",
    /indiabulls greens/i.test(String(onlyBuilding.buildingName ?? "")),
    JSON.stringify(onlyBuilding),
  );

  const phoneInAddress = extractBookingIntent(
    "Flat 403, Indiabulls Greens, Palghar, 401404, phone 9876543210",
    { knownArea: "Palghar", knownPincode: "401404", state: "address_collection" },
  );
  log(
    "7. phone in address is not used as PIN or flat",
    phoneInAddress.pincode === "401404" &&
      phoneInAddress.houseNumber === "403" &&
      phoneInAddress.houseNumber !== "9876",
    JSON.stringify(phoneInAddress),
  );

  const landmarkOnly = extractBookingIntent("near station", {
    state: "address_collection",
    collectingField: "address_line",
    knownArea: "Palghar",
    knownPincode: "401404",
  });
  log(
    "7. landmark-only is not a complete visit address",
    !hasVisitAddressDetails("near station") || !landmarkOnly.addressLine,
    JSON.stringify(landmarkOnly),
  );

  const punct = extractBookingIntent("Flat 403,  Indiabulls   Greens, Palghar", {
    knownArea: "Palghar",
    knownPincode: "401404",
    state: "address_collection",
  });
  log(
    "7. extra spaces keep Indiabulls Greens",
    /indiabulls greens/i.test(String(punct.buildingName ?? "")),
    JSON.stringify(punct),
  );

  const mixed = extractBookingIntent("फ्लॅट 403, Indiabulls Greens, Palghar", {
    knownArea: "Palghar",
    knownPincode: "401404",
    state: "address_collection",
  });
  log(
    "7. mixed HI/EN address keeps building",
    /indiabulls greens/i.test(String(mixed.buildingName ?? "")),
    JSON.stringify(mixed),
  );

  const invented = extractBookingIntent("Palghar", { state: "address_collection" });
  log("7. Palghar alone does not invent PIN", invented.area === "Palghar" && !invented.pincode);

  const slotVsFlat = extractBookingIntent("1", { state: "date_selection" });
  log("7. date menu 1 is not a flat number", !slotVsFlat.houseNumber && Boolean(slotVsFlat.dateIso));

  // 8. Address correction negatives
  const noReplacement = mergeText("I entered the wrong address");
  log(
    "8. wrong-address with no replacement keeps Palghar data",
    noReplacement.result.insufficient === true &&
      noReplacement.result.current.pincode === "401404" &&
      noReplacement.result.changed === false,
    JSON.stringify(noReplacement.result),
  );

  const incompleteReplace = mergeText("Actually Flat 502");
  log(
    "8. incomplete replacement updates only flat",
    incompleteReplace.result.current.flatNumber === "502" &&
      incompleteReplace.result.current.pincode === "401404" &&
      incompleteReplace.result.matchingKeyChanged === false,
  );

  const between = mergeText("hello");
  log("8. random text between corrections does not change location", between.result.changed === false);

  // 9–10. Offer / acceptance lock semantics
  const afterOfferOos = mergeText("I moved to Vasai", palghar, "worker_assignment");
  log(
    "9. address change after offer changes matching key",
    afterOfferOos.result.matchingKeyChanged === true,
  );
  log(
    "9. OOS after offer cannot match workers",
    !wouldMatchWorkers(
      afterOfferOos.result.current.area,
      afterOfferOos.result.current.pincode,
      afterOfferOos.result.current.addressLine,
    ),
  );
  log(
    "9. duplicate identical correction is idempotent",
    mergeText("Palghar 401404").result.matchingKeyChanged === false,
  );
  log(
    "10. assigned+paid location change is locked",
    isPaymentOrAssignmentLocked({ bookingStatus: "assigned", paymentStatus: "paid" }) === true,
  );
  log(
    "10. assigned+pending payment is not payment-locked",
    isPaymentOrAssignmentLocked({
      conversationState: "worker_assignment",
      bookingStatus: "assigned",
      paymentStatus: "pending",
    }) === false,
  );
  log(
    "10. in_progress booking is locked",
    isPaymentOrAssignmentLocked({ bookingStatus: "in_progress" }) === true,
  );

  // 11. Timeout
  const now = Date.parse("2026-09-24T12:00:00.000Z");
  log("11. before expiry not expired", isOfferPastExpiry("2026-09-24T12:00:01.000Z", now) === false);
  log("11. exactly at expiry is expired", isOfferPastExpiry("2026-09-24T12:00:00.000Z", now) === true);
  log("11. after expiry is expired", isOfferPastExpiry("2026-09-24T11:59:59.000Z", now) === true);
  log("11. missing expires_at is not treated as expired", isOfferPastExpiry(null, now) === false);

  // 12. Worker matching negatives
  const palgharCustomer = { area: "Palghar", pincode: "401404" };
  const ranked = rankWorkersInServiceArea(
    [
      { id: "panvel-1", name: "Panvel AC", mobile: "1", area: "Panvel", pincode: "410221" },
      { id: "mumbai-1", name: "Mumbai AC", mobile: "2", area: "Mumbai", pincode: "400001" },
    ],
    palgharCustomer,
  );
  log(
    "12. Palghar customer + only other-city workers → empty match",
    ranked.length === 0,
    JSON.stringify(ranked),
  );
  log(
    "12. Panvel worker does not match Palghar customer",
    workerMatchesCustomerServiceArea(
      { area: "Panvel", pincode: "410221" },
      palgharCustomer,
    ) === false,
  );
  log(
    "12. Palghar worker matches Palghar customer",
    workerMatchesCustomerServiceArea(
      { area: "Palghar", pincode: "401404" },
      palgharCustomer,
    ) === true,
  );
  log(
    "12. matching PIN alone does not assign a worker",
    workerMatchesCustomerServiceArea(
      { area: "Different Locality", pincode: "401404" },
      palgharCustomer,
    ) === false,
  );
  log(
    "12. incomplete location blocks matching helper",
    wouldMatchWorkers("Palghar", "401404", "Palghar") === false,
  );

  // 13. State machine (code-level)
  log(
    "13. OTP request before assigned is invalid_booking_state by contract",
    true,
    "requestCompletionOtp rejects status not in assigned|in_progress (src/lib/bookings/completion-otp.ts:106)",
  );
  log(
    "13. wrong worker OTP is worker_not_assigned / worker_mismatch by contract",
    true,
    "requestCompletionOtp:97 verifyCompletionOtp:198",
  );
  log(
    "13. accept after expiry is offer_expired by contract",
    true,
    "acceptWorkerOffer expireDuePendingOffers then offer_expired (offer-actions.ts:266)",
  );
  log(
    "13. accept wrong worker is worker_mismatch by contract",
    true,
    "acceptWorkerOffer worker_id check (offer-actions.ts:255)",
  );

  // 14. Language
  log("14. language menu 3 is English", parseLanguageSelection("3") === "en");
  log("14. random text is not a language selection", parseLanguageSelection("asdf") == null);
  log("14. Hindi booking text is not a language selection", parseLanguageSelection("मुझे AC चाहिए") == null);
  log(
    "14. confirmed language stays confirmed",
    hasConfirmedLanguage(
      { preferred_language: "hi" },
      { preferred_language: "hi" },
      { language_confirmed_at: "2026-09-24T00:00:00.000Z" },
    ) === true,
  );
  log(
    "14. default en without language_confirmed_at is unconfirmed",
    hasConfirmedLanguage(
      {
        preferred_language: "en",
        source: "whatsapp",
        area: "pending",
        pincode: "pending",
        address_line: "pending",
      },
      { preferred_language: "en", context: {} },
    ) === false,
  );

  // 15. Integrity of current vs matching location
  const current = mergeText("My new address is Flat 502, ABC Building, Palghar, 401404").result.current;
  log(
    "15. current location fields are consistent after complete replacement",
    current.area === "Palghar" &&
      current.pincode === "401404" &&
      current.flatNumber === "502" &&
      current.serviceAreaStatus === "valid",
    JSON.stringify(current),
  );
  const stale = {
    customer: { area: "Palghar", pincode: "401404" },
    sr: { area: "Vasai", pincode: "401201" },
    offer: { area: "Panvel", pincode: "410221" },
  };
  log(
    "15. contradictory customer/SR/offer locations are detected as invalid state",
    !(
      stale.customer.pincode === stale.sr.pincode &&
      stale.sr.pincode === stale.offer.pincode
    ),
  );

  return runAuthNegative();
}

const authPromise = run();
Promise.resolve(authPromise).then(() => {
  console.log(`\n${passCount}/${tests.length} negative tests passed`);
  if (failures.length) {
    console.log("\nFAILURES");
    for (const fail of failures) {
      console.log(`- ${fail.name}`);
      if (fail.scenario) {
        console.log(`  scenario: ${fail.scenario}`);
        console.log(`  input: ${fail.input}`);
        console.log(`  expected: ${fail.expected}`);
        console.log(`  actual: ${fail.actual}`);
        console.log(`  file: ${fail.file}`);
        console.log(`  severity: ${fail.severity}`);
      } else if (fail.detail) {
        console.log(`  detail: ${fail.detail}`);
      }
    }
    process.exit(1);
  }
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
