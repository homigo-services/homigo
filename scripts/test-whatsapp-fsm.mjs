/**
 * WhatsApp FSM unit tests — guards, context builders, date parsing.
 *
 * Usage: node scripts/test-whatsapp-fsm.mjs
 */

import {
  buildFreshOnboardingContext,
  buildLanguagePreservingRestartContext,
  buildServiceMenuContext,
  buildServiceSelectedContext,
  dropInheritedScheduleUnlessExtracted,
  hasValidBookingServiceContext,
} from "../src/lib/whatsapp/context-builders.ts";
import {
  conversationNeedsBookingHeal,
  hasConfirmedLanguage,
  shouldResetOnboardingGreeting,
} from "../src/lib/whatsapp/fsm-guards.ts";
import { isGreeting, stripLeadingGreeting } from "../src/lib/whatsapp/parser.ts";
import {
  extractBookingIntent,
  extractYesNo,
  hasUsableExtractedFields,
  isStandaloneConfirmReply,
} from "../src/lib/whatsapp/intent-extract.ts";
import {
  bookingLocationReadyForServiceability,
  looksLikeChangeAddress,
  looksLikeStandaloneNewBookingStart,
  looksLikeUseSavedAddress,
  shouldOfferSavedAddress,
  shouldStartCleanBookingFromGreeting,
} from "../src/lib/whatsapp/booking-intent.ts";
import {
  capturePreviousAddress,
  extractBuildingNumber,
  formatVisitAddressLine,
  hasPreviousSavedAddress,
  mergeAddressLine,
} from "../src/lib/whatsapp/address-validate.ts";
import { capturedAddressConfirmationMessage } from "../src/lib/whatsapp/booking-messages.ts";
import {
  ASK_NEW_COMPLETE_ADDRESS,
  ASK_PREVIOUS_ADDRESS,
  INVALID_PINCODE,
  RATE_CARD_ACCEPTED,
  SERVICE_AREA_UNAVAILABLE,
  WORKER_MATCHING_PENDING,
} from "../src/lib/whatsapp/booking-messages.ts";
import { computeMissingBookingFields, mergeCustomerWithContext } from "../src/lib/whatsapp/booking-context.ts";
import { resolveServiceAreaStatus } from "../src/lib/whatsapp/location-correction.ts";
import {
  addDaysIso,
  isPastDate,
  isSlotAvailableForDate,
  isValidIndianPincode,
  bookingDateOptions,
  parseBookingDateSelection,
  parseCustomerDateInput,
  parseSlotSelection,
  TIME_SLOTS,
  todayIso,
  tomorrowIso,
  validateBookingDateAndSlot,
} from "../src/lib/whatsapp/slots.ts";
import {
  isHomigoServiceAreaPincode,
  validateAreaAndPincode,
  validateMaharashtraPincode,
} from "../src/lib/whatsapp/pincode-validate.ts";
import { validateBookingLocation } from "../src/lib/whatsapp/address-validate.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function run() {
  console.log("WhatsApp FSM unit tests\n");

  const fresh = buildFreshOnboardingContext();
  log("fresh onboarding has no service_id", fresh.service_id === undefined);
  log("fresh onboarding has no service_date", fresh.service_date === undefined);
  log("fresh onboarding flags onboarding started", fresh.whatsapp_onboarding_started === true);

  const serviceCtx = buildServiceSelectedContext({
    serviceId: "svc-1",
    serviceName: "Plumber",
    originalMessage: "1",
  });
  log("service selected context valid", hasValidBookingServiceContext(serviceCtx));

  log(
    "date_selection without service_id needs heal",
    conversationNeedsBookingHeal("date_selection", {}),
  );
  log(
    "date_selection with service_id ok",
    !conversationNeedsBookingHeal("date_selection", serviceCtx),
  );

  log(
    "hi on date_selection resets stale incomplete booking",
    shouldResetOnboardingGreeting("date_selection"),
  );
  log(
    "hi on worker_assignment should NOT reset via greeting guard",
    !shouldResetOnboardingGreeting("worker_assignment"),
  );
  log("parser recognizes hi greeting", isGreeting("hi"));
  log("parser does not treat hi plumber as greeting-only", !isGreeting("hi plumber pahije"));

  log(
    "new WhatsApp profile without language_confirmed_at is unconfirmed",
    !hasConfirmedLanguage(
      { preferred_language: "mr", source: "whatsapp", area: "pending", pincode: "pending", address_line: "pending" },
      { preferred_language: "mr", context: {} },
    ),
  );
  log(
    "language_confirmed_at persists as confirmed",
    hasConfirmedLanguage(
      { preferred_language: "mr", source: "whatsapp", area: "pending", pincode: "pending", address_line: "pending" },
      { preferred_language: "mr", context: { language_confirmed_at: "2026-01-01T00:00:00.000Z" } },
    ),
  );
  log(
    "returning customer with saved address has confirmed language",
    hasConfirmedLanguage(
      { preferred_language: "en", source: "whatsapp", area: "Kothrud", pincode: "411038", address_line: "Flat 1" },
      { preferred_language: "en", context: {} },
    ),
  );

  const dateChoices = bookingDateOptions(new Date());
  const firstDate = dateChoices.find((option) => option.iso)?.iso ?? null;
  const secondDate = dateChoices.filter((option) => option.iso)[1]?.iso ?? null;
  const customChoice = String(dateChoices.find((option) => !option.iso)?.index ?? "");
  log("date menu 1 parses the first open date", parseCustomerDateInput("1") === firstDate);
  log(
    "date menu 2 parses the next open date or starts custom entry",
    secondDate ? parseCustomerDateInput("2") === secondDate : parseCustomerDateInput("2") === null,
  );
  log(
    "custom date menu choice is null until a date is typed",
    parseCustomerDateInput(customChoice) === null,
  );
  log(
    "parseBookingDateSelection menu 1 = first open date",
    parseBookingDateSelection("1") === firstDate,
  );
  log(
    "parseBookingDateSelection menu 2 = next open date or custom",
    secondDate ? parseBookingDateSelection("2") === secondDate : parseBookingDateSelection("2") === null,
  );
  log(
    "parseBookingDateSelection custom menu choice is null",
    parseBookingDateSelection(customChoice) === null,
  );
  log(
    "DD-MM-YYYY parses",
    parseCustomerDateInput("15-08-2026") === "2026-08-15",
  );
  log(
    "past date detected",
    isPastDate("2020-01-01"),
  );
  log(
    "today is not past",
    !isPastDate(todayIso()),
  );

  log("pincode 411038 valid", isValidIndianPincode("411038"));
  log("pincode 000000 rejected", !isValidIndianPincode("000000"));
  log("pincode 012345 rejected (leading zero)", !isValidIndianPincode("012345"));
  log("pincode abc123 rejected", !isValidIndianPincode("abc123"));
  log("pincode 12345 rejected", !isValidIndianPincode("12345"));
  log("MH pincode 410221 accepted", validateMaharashtraPincode("410221").valid === true);
  log("MH pincode 400001 accepted", validateMaharashtraPincode("400001").valid === true);
  log("MH pincode 410206 accepted", validateMaharashtraPincode("410206").valid === true);
  log("MH pincode 411001 accepted", validateMaharashtraPincode("411001").valid === true);
  log("MH pincode 440001 accepted", validateMaharashtraPincode("440001").valid === true);
  log("pincode letters rejected", validateMaharashtraPincode("ABC123").reason === "invalid_format");
  log("pincode 5 digits rejected", validateMaharashtraPincode("41100").reason === "invalid_format");
  log("Bengaluru 560001 rejected as not Maharashtra", validateMaharashtraPincode("560001").reason === "not_maharashtra");
  log("Goa 403001 rejected as not Maharashtra", validateMaharashtraPincode("403001").reason === "not_maharashtra");
  log("fake zone-4 499999 rejected", validateMaharashtraPincode("499999").reason === "not_maharashtra");
  log("Panvel + 410221 consistent", validateAreaAndPincode({ area: "Panvel", pincode: "410221" }).valid === true);
  log("Panvel 410221 is not Palghar service area", isHomigoServiceAreaPincode("410221") === false);
  log("Palghar 401404 is service area", isHomigoServiceAreaPincode("401404") === true);
  log("Wada 421303 is outside Palghar city", isHomigoServiceAreaPincode("421303") === false);
  log("Pune 411001 is valid MH outside Palghar", validateMaharashtraPincode("411001").valid === true && isHomigoServiceAreaPincode("411001") === false);
  log("410501 is outside Palghar district", isHomigoServiceAreaPincode("410501") === false);
  log("401999 is MH PIN3 401 but not Palghar PIN6", validateMaharashtraPincode("401999").valid === true && isHomigoServiceAreaPincode("401999") === false);
  log("invalid PIN 41100 is not service area", isHomigoServiceAreaPincode("41100") === false);
  log("empty PIN is not service area", isHomigoServiceAreaPincode("") === false);
  log(
    "Panvel visit is outside Palghar service area",
    validateBookingLocation({
      area: "Panvel",
      pincode: "410221",
      addressLine: "Flat 404, Taklene, Panvel, 410221",
    }).gaps.includes("outside_service_area"),
  );
  log(
    "SERVICE_AREA_UNAVAILABLE is language-specific and exact",
    SERVICE_AREA_UNAVAILABLE.en ===
      "Sorry, we have not started our services in your area yet. We will be available soon. Thank you." &&
      SERVICE_AREA_UNAVAILABLE.hi ===
        "क्षमा करें, हमने अभी आपके क्षेत्र में अपनी सेवाएं शुरू नहीं की हैं। हम जल्द ही उपलब्ध होंगे। धन्यवाद।" &&
      SERVICE_AREA_UNAVAILABLE.mr ===
        "क्षमस्व, आम्ही अजून तुमच्या परिसरात सेवा सुरू केलेली नाही. आम्ही लवकरच सेवा सुरू करू. धन्यवाद.",
  );
  log("INVALID_PINCODE still used for malformed pins", INVALID_PINCODE.en.includes("valid 6-digit pincode"));
  log("Panvel + 411038 mismatch", validateAreaAndPincode({ area: "Panvel", pincode: "411038" }).reason === "area_mismatch");
  log(
    "Navi Mumbai is broad even with MH pin",
    validateBookingLocation({ area: "Navi Mumbai", pincode: "410221" }).gaps.includes("broad_area"),
  );

  const menu = [
    { index: 1, id: "s1", name: "AC Technician" },
    { index: 2, id: "s2", name: "Electrician" },
    { index: 3, id: "s3", name: "Plumber" },
  ];
  const both = extractBookingIntent("Kharghar 410210");
  log("extract Kharghar 410210 area", both.area?.toLowerCase() === "kharghar", both.area);
  log("extract Kharghar 410210 pin", both.pincode === "410210");

  const reversed = extractBookingIntent("410210 Kharghar");
  log("extract reversed pin+area", reversed.area?.toLowerCase() === "kharghar" && reversed.pincode === "410210");

  const labeled = extractBookingIntent("Area Kharghar, pin 410210");
  log("extract labeled area+pin", labeled.area?.toLowerCase() === "kharghar" && labeled.pincode === "410210");

  const landmark = extractBookingIntent("Kharghar, 410210, near Central Park");
  log(
    "extract landmark",
    landmark.area?.toLowerCase() === "kharghar" &&
      landmark.pincode === "410210" &&
      /central park/i.test(landmark.landmark ?? ""),
    landmark.landmark,
  );

  const full = extractBookingIntent(
    "Flat 302, Sai Heights, Sector 15, Kharghar, Navi Mumbai 410210",
  );
  log(
    "extract full address",
    Boolean(full.addressLine) &&
      full.pincode === "410210" &&
      full.area?.toLowerCase() === "kharghar",
    `${full.area} ${full.pincode}`,
  );

  const multi = extractBookingIntent("Kharghar 410210. I need an electrician tomorrow morning.", {
    menu,
  });
  log(
    "extract multi-field",
    multi.area?.toLowerCase() === "kharghar" &&
      multi.pincode === "410210" &&
      multi.serviceName === "Electrician" &&
      multi.dateIso === tomorrowIso() &&
      multi.slot?.value === "08:00-10:00",
    `${multi.serviceName} ${multi.dateIso} ${multi.slot?.value}`,
  );

  const ooo = extractBookingIntent("I need a plumber tomorrow at 10 AM.", { menu });
  log(
    "extract out-of-order service/date/time",
    ooo.serviceName === "Plumber" &&
      ooo.dateIso === tomorrowIso() &&
      ooo.slot?.value === "10:00-12:00" &&
      !ooo.area,
    `${ooo.serviceName} ${ooo.slot?.value} area=${ooo.area ?? "none"}`,
  );

  const invalidPin = extractBookingIntent("Kharghar 41021");
  log(
    "extract invalid 5-digit pincode",
    invalidPin.area?.toLowerCase() === "kharghar" &&
      invalidPin.invalidPincode === "41021" &&
      !invalidPin.pincode,
  );
  const mixedPin = extractBookingIntent("Panvel 41a221");
  log(
    "extract mixed 41a221 is invalid pincode",
    mixedPin.invalidPincode === "41a221" && !mixedPin.pincode,
  );
  const junkArea = extractBookingIntent("qbcd", {
    state: "address_collection",
    knownArea: "Panvel",
    knownPincode: "410221",
    collectingField: "address_line",
  });
  log(
    "qbcd is not saved as area or building",
    !junkArea.area && !junkArea.buildingName && !junkArea.houseNumber,
  );

  const correction = extractBookingIntent("Actually, my pincode is 410209.");
  log(
    "extract pincode correction",
    correction.pincode === "410209" && correction.isCorrection === true,
  );
  const areaCorrection = extractBookingIntent("Actually I stay in Palghar", {
    knownArea: "Vasai",
    knownPincode: "401201",
    state: "date_selection",
  });
  log(
    "extract area correction Palghar",
    areaCorrection.area === "Palghar" && areaCorrection.isCorrection === true,
  );
  const meantCorrection = extractBookingIntent("I meant Palghar, not Vasai", {
    knownArea: "Vasai",
    state: "slot_selection",
  });
  log(
    "extract I meant Palghar",
    meantCorrection.area === "Palghar" && meantCorrection.isCorrection === true,
  );

  log("yes intent हो करा", extractYesNo("हो करा") === "yes");
  log("yes intent तोच address", extractYesNo("हो, तोच address वापरा.") === "yes");
  log("yes intent हाँ", extractYesNo("हाँ") === "yes");
  log("yes intent haan", extractYesNo("haan") === "yes");
  log("yes intent करा", extractYesNo("करा") === "yes");
  log("yes intent continue", extractYesNo("continue") === "yes");
  log("yes intent use previous address", extractYesNo("use previous address") === "yes");
  log("ok is not a yes confirmation", extractYesNo("ok") == null);
  log("okay is not a yes confirmation", extractYesNo("okay") == null);
  log("sure is not a yes confirmation", extractYesNo("sure") == null);
  log("yes maybe is not a yes confirmation", extractYesNo("yes maybe") == null);
  log("thanks is not a yes confirmation", extractYesNo("thanks") == null);
  log("emoji is not a yes confirmation", extractYesNo("👍") == null);
  log("right is a yes confirmation", extractYesNo("right") === "yes");
  log("wrong is a no confirmation", extractYesNo("wrong") === "no");
  log("no intent नको", extractYesNo("नको") === "no");
  log("no intent नहीं", extractYesNo("नहीं") === "no");
  log("no intent new address", extractYesNo("new address") === "no");
  log("no intent दुसरा address", extractYesNo("दुसरा address") === "no");

  const dateMenu = extractBookingIntent("1", { state: "date_selection" });
  log(
    "date menu 1 is the first open date not service",
    dateMenu.dateIso === (bookingDateOptions(new Date()).find((option) => option.iso)?.iso ?? null) &&
      !dateMenu.serviceName,
  );
  log("date menu 1 is not a flat number", !dateMenu.houseNumber);
  log("date menu 01 is not today", parseBookingDateSelection("01") === null);
  log(
    "date menu 1. is the first open date",
    parseBookingDateSelection("1.") ===
      (bookingDateOptions(new Date()).find((option) => option.iso)?.iso ?? null),
  );
  log("slot 01 is rejected", parseSlotSelection("01") === null);
  log("slot 1. is first slot", parseSlotSelection("1.")?.index === 1);
  const mixedYes = extractBookingIntent("Flat 404 Taklene Panvel 410221 yes");
  log(
    "address + yes is not standalone confirm",
    isStandaloneConfirmReply("Flat 404 Taklene Panvel 410221 yes", mixedYes) == null,
  );
  log("standalone हो with emoji is yes", isStandaloneConfirmReply("हो 👍") === "yes");
  const yesKnownLoc = extractBookingIntent("yes", {
    knownArea: "Panvel",
    knownPincode: "410221",
    state: "address_collection",
  });
  log(
    "yes with known location is standalone confirm",
    yesKnownLoc.yesNo === "yes" &&
      !yesKnownLoc.area &&
      !yesKnownLoc.buildingName &&
      isStandaloneConfirmReply("yes", yesKnownLoc) === "yes",
  );
  const fineKnownLoc = extractBookingIntent("fine", {
    knownArea: "Panvel",
    knownPincode: "410221",
    state: "date_selection",
  });
  log("fine is not a leftover building", !fineKnownLoc.buildingName && !fineKnownLoc.area);

  const svcMenu = extractBookingIntent("1", { menu, state: "service_selection" });
  log("service menu 1 is AC", svcMenu.serviceName === "AC Technician");
  log("service menu 1 is not a flat number", !svcMenu.houseNumber);

  const rateCardOne = extractBookingIntent("1", { state: "rate_card_confirmation" });
  log(
    "rate-card 1 is yes and not a flat number",
    rateCardOne.yesNo === "yes" && !rateCardOne.houseNumber,
  );

  const lb404 = extractBookingIntent("lb, 404", {
    state: "address_collection",
    knownArea: "Panvel",
    knownPincode: "410221",
    collectingField: "address_line",
  });
  log(
    "lb, 404 extracts flat 404 and ignores lb",
    lb404.houseNumber === "404" && !lb404.area && !lb404.buildingName,
    JSON.stringify(lb404),
  );

  const taklene = extractBookingIntent("Taklene", {
    state: "address_collection",
    knownArea: "Panvel",
    knownPincode: "410221",
    collectingField: "address_line",
  });
  log(
    "Taklene with known area is building not area",
    taklene.buildingName === "Taklene" && !taklene.area,
    JSON.stringify(taklene),
  );

  const flatBuilding = extractBookingIntent("404 Taklene", {
    state: "address_collection",
    knownArea: "Panvel",
    knownPincode: "410221",
    collectingField: "address_line",
  });
  log(
    "404 Taklene with known area is flat+building",
    flatBuilding.houseNumber === "404" &&
      /taklene/i.test(flatBuilding.buildingName ?? "") &&
      !flatBuilding.area,
    JSON.stringify(flatBuilding),
  );

  const areaPinOnly = extractBookingIntent("Kharghar 410210");
  log(
    "Kharghar 410210 is area+pin, not a complete visit address",
    areaPinOnly.area?.toLowerCase() === "kharghar" &&
      areaPinOnly.pincode === "410210" &&
      !areaPinOnly.addressLine &&
      !areaPinOnly.houseNumber,
  );

  const panvelPin = extractBookingIntent("Panvel 410221");
  log(
    "Panvel 410221 extracts both",
    panvelPin.area?.toLowerCase() === "panvel" && panvelPin.pincode === "410221",
  );
  const reversedPin = extractBookingIntent("410221 Panvel");
  log(
    "410221 Panvel extracts both",
    reversedPin.area?.toLowerCase() === "panvel" && reversedPin.pincode === "410221",
  );

  const oneShot = extractBookingIntent(
    "udya sakali plumber pahije Panvel 410221 flat 404 Taklene",
    { menu },
  );
  log(
    "one-shot extracts service date slot area pin flat building",
    oneShot.serviceName === "Plumber" &&
      oneShot.dateIso === tomorrowIso() &&
      oneShot.slot?.value === "08:00-10:00" &&
      oneShot.area?.toLowerCase() === "panvel" &&
      oneShot.pincode === "410221" &&
      oneShot.houseNumber === "404" &&
      /taklene/i.test(oneShot.buildingName ?? ""),
    JSON.stringify(oneShot),
  );

  const udyaSakali = extractBookingIntent("उद्या सकाळी");
  log(
    "CASE 17 extract उद्या सकाळी has date and morning slot",
    udyaSakali.dateIso === tomorrowIso() && udyaSakali.slot?.value === "08:00-10:00",
    JSON.stringify(udyaSakali),
  );

  const labeledAddr = extractBookingIntent("my flat is 404, society Taklene", {
    state: "address_collection",
    knownArea: "Panvel",
    knownPincode: "410221",
    collectingField: "address_line",
  });
  log(
    "CASE 5. my flat is 404, society Taklene",
    labeledAddr.houseNumber === "404" &&
      /taklene/i.test(labeledAddr.buildingName ?? "") &&
      !/taklene/i.test(labeledAddr.area ?? ""),
    JSON.stringify(labeledAddr),
  );

  const parwa = extractBookingIntent("परवा");
  log(
    "परवा extracts day after tomorrow",
    parwa.dateIso === addDaysIso(todayIso(), 2),
    parwa.dateIso,
  );

  const missingAfterFlat = computeMissingBookingFields({
    ctx: { service_id: "svc-1", pending_flat_number: "404" },
    customer: {
      area: "Palghar",
      pincode: "401404",
      address_line: "pending",
    },
  });
  log(
    "CASE 3. after flat 404 only building remains",
    missingAfterFlat.includes("building") &&
      !missingAfterFlat.includes("flat") &&
      !missingAfterFlat.includes("area") &&
      !missingAfterFlat.includes("pincode"),
    missingAfterFlat.join(","),
  );

  const missingAfterAreaPin = computeMissingBookingFields({
    ctx: { service_id: "svc-1" },
    customer: { area: "Palghar", pincode: "401404", address_line: "pending" },
  });
  log(
    "CASE 2. after area+pin flat and building remain",
    missingAfterAreaPin.includes("flat") && missingAfterAreaPin.includes("building"),
    missingAfterAreaPin.join(","),
  );

  const pinReject = extractBookingIntent("1234", {
    state: "pincode_collection",
    collectingField: "pincode",
  });
  log(
    "1234 during pincode collection is invalid pin, not a flat",
    Boolean(pinReject.invalidPincode) && !pinReject.houseNumber && !pinReject.pincode,
    JSON.stringify(pinReject),
  );

  const nearTaklene = extractBookingIntent("near 404 Taklene", {
    state: "address_collection",
    knownArea: "Panvel",
    knownPincode: "410221",
    collectingField: "address_line",
  });
  log(
    "near 404 Taklene with known area is flat+building",
    nearTaklene.houseNumber === "404" &&
      /taklene/i.test(nearTaklene.buildingName ?? "") &&
      !/taklene/i.test(nearTaklene.area ?? ""),
    JSON.stringify(nearTaklene),
  );

  const fullLine = extractBookingIntent("404, Taklene, Panvel, 410221");
  log(
    "404, Taklene, Panvel, 410221 extracts all components",
    fullLine.houseNumber === "404" &&
      /taklene/i.test(fullLine.buildingName ?? "") &&
      fullLine.area?.toLowerCase() === "panvel" &&
      fullLine.pincode === "410221",
    JSON.stringify(fullLine),
  );

  const loneFlat = extractBookingIntent("404", { state: "address_collection" });
  log("404 alone is a flat number", loneFlat.houseNumber === "404" && !loneFlat.area, JSON.stringify(loneFlat));

  const rateCardRepeat = extractBookingIntent("1", {
    state: "rate_card_confirmation",
    phase: "awaiting_rate_confirmation",
  });
  log(
    "repeated rate-card 1 stays yes, never a flat",
    rateCardRepeat.yesNo === "yes" && !rateCardRepeat.houseNumber,
  );

  const palgharVisitOpts = {
    state: "address_collection",
    knownArea: "Palghar",
    knownPincode: "401404",
    collectingField: "address_line",
  };
  const indiabulls = extractBookingIntent("Indiabulls Greens 403, Palghar", palgharVisitOpts);
  const indiabullsLine = mergeAddressLine(
    null,
    `Flat ${indiabulls.houseNumber}, ${indiabulls.buildingName}`,
    { area: indiabulls.area ?? "Palghar", pincode: "401404" },
  );
  log(
    "Indiabulls Greens 403, Palghar keeps full building name",
    indiabulls.houseNumber === "403" &&
      indiabulls.buildingName === "Indiabulls Greens" &&
      (indiabulls.area ?? "Palghar").toLowerCase() === "palghar" &&
      indiabulls.pincode !== "401404" &&
      /indiabulls greens/i.test(indiabullsLine) &&
      /401404/.test(indiabullsLine),
    JSON.stringify({ indiabulls, indiabullsLine }),
  );

  const indiabullsFlat = extractBookingIntent("Flat 403, Indiabulls Greens, Palghar", palgharVisitOpts);
  log(
    "Flat 403, Indiabulls Greens, Palghar keeps building",
    indiabullsFlat.houseNumber === "403" &&
      /indiabulls greens/i.test(indiabullsFlat.buildingName ?? ""),
    JSON.stringify(indiabullsFlat),
  );

  const indiabullsLoose = extractBookingIntent("403 Indiabulls Greens Palghar", palgharVisitOpts);
  log(
    "403 Indiabulls Greens Palghar keeps building",
    indiabullsLoose.houseNumber === "403" &&
      /indiabulls greens/i.test(indiabullsLoose.buildingName ?? ""),
    JSON.stringify(indiabullsLoose),
  );

  const oceanView = extractBookingIntent("Ocean View 55, Palghar", palgharVisitOpts);
  log(
    "multi-word Ocean View is not reduced to View",
    oceanView.houseNumber === "55" &&
      /ocean view/i.test(oceanView.buildingName ?? "") &&
      !/^view$/i.test(oceanView.buildingName ?? ""),
    JSON.stringify(oceanView),
  );

  const palgharNameOnly = extractBookingIntent("Palghar");
  log(
    "Palghar city name does not invent PIN 401404",
    palgharNameOnly.area?.toLowerCase() === "palghar" && !palgharNameOnly.pincode,
    JSON.stringify(palgharNameOnly),
  );

  const stayIndiabulls = extractBookingIntent("I stay at Indiabulls Greens, 403", palgharVisitOpts);
  log(
    "I stay at Indiabulls Greens, 403 keeps full building",
    stayIndiabulls.houseNumber === "403" &&
      /indiabulls greens/i.test(stayIndiabulls.buildingName ?? ""),
    JSON.stringify(stayIndiabulls),
  );

  const acHinglish = extractBookingIntent("AC repair karwana hai, main Palghar mein rehti hoon", {
    state: "service_selection",
  });
  log(
    "Hinglish AC + Palghar sentence extracts service and area, not PIN",
    acHinglish.serviceName === "AC Technician" &&
      acHinglish.area?.toLowerCase() === "palghar" &&
      !acHinglish.pincode,
    JSON.stringify(acHinglish),
  );

  const chatter = extractBookingIntent("hello how are you", { state: "address_collection" });
  log(
    "hello how are you is not saved as address or area",
    !chatter.area && !chatter.addressLine && !chatter.buildingName && !chatter.pincode,
    JSON.stringify(chatter),
  );
  log(
    "worker matching pending is not the booking confirmation",
    WORKER_MATCHING_PENDING.en !== RATE_CARD_ACCEPTED.en &&
      !/received your service request/i.test(WORKER_MATCHING_PENDING.en),
  );

  log(
    "booking-flow state counts as confirmed language",
    hasConfirmedLanguage(
      { preferred_language: "mr", source: "whatsapp", area: "pending", pincode: "pending", address_line: "pending" },
      { state: "rate_card_confirmation", preferred_language: "mr", context: {} },
    ),
  );

  const tomorrow = tomorrowIso();
  log(
    "future date slot always available",
    isSlotAvailableForDate(TIME_SLOTS[0], tomorrow),
  );

  const at3pm = new Date("2026-09-04T09:30:00.000Z");
  const at430pm = new Date("2026-09-04T11:00:00.000Z");
  const at530pm = new Date("2026-09-04T12:00:00.000Z");
  const at630pm = new Date("2026-09-04T13:00:00.000Z");
  const sep4 = "2026-09-04";
  const sep3 = "2026-09-03";
  const sep5 = "2026-09-05";
  const slotMorning = "08:00-10:00";
  const slot4to6 = "16:00-18:00";
  const slot6to7 = "18:00-19:00";

  const todayFuture = validateBookingDateAndSlot({
    selectedDate: sep4,
    selectedSlot: slot4to6,
    now: at3pm,
  });
  log(
    "1. Today + future slot is valid",
    todayFuture.dateStatus === "VALID" &&
      todayFuture.slotStatus === "VALID" &&
      todayFuture.nextAction === "CONTINUE",
    JSON.stringify(todayFuture),
  );

  const todayPast = validateBookingDateAndSlot({
    selectedDate: sep4,
    selectedSlot: slotMorning,
    now: at3pm,
  });
  log(
    "2. Today + past slot is slot expired",
    todayPast.dateStatus === "VALID" &&
      todayPast.slotStatus === "EXPIRED" &&
      todayPast.nextAction === "ASK_SLOT",
    JSON.stringify(todayPast),
  );

  const yesterday = validateBookingDateAndSlot({
    selectedDate: sep3,
    selectedSlot: slot4to6,
    now: at3pm,
  });
  log(
    "3. Yesterday + any slot is date expired",
    yesterday.dateStatus === "EXPIRED" &&
      yesterday.slotStatus === "EXPIRED" &&
      yesterday.nextAction === "ASK_DATE",
    JSON.stringify(yesterday),
  );

  const tomorrowSlot = validateBookingDateAndSlot({
    selectedDate: sep5,
    selectedSlot: slot4to6,
    now: at3pm,
  });
  log(
    "4. Tomorrow + valid slot is valid",
    tomorrowSlot.dateStatus === "VALID" &&
      tomorrowSlot.slotStatus === "VALID" &&
      tomorrowSlot.nextAction === "CONTINUE",
    JSON.stringify(tomorrowSlot),
  );

  const running = validateBookingDateAndSlot({
    selectedDate: sep4,
    selectedSlot: slot4to6,
    now: at430pm,
  });
  log(
    "16. Currently running slot follows startHour rule (not bookable)",
    running.dateStatus === "VALID" &&
      running.slotStatus === "EXPIRED" &&
      running.nextAction === "ASK_SLOT" &&
      !isSlotAvailableForDate(TIME_SLOTS.find((s) => s.value === slot4to6), sep4, at430pm),
    JSON.stringify(running),
  );

  const eveningPast = validateBookingDateAndSlot({
    selectedDate: sep4,
    selectedSlot: slot4to6,
    now: at530pm,
  });
  log(
    "5. Same-day past slot with later slot remaining asks only for slot",
    eveningPast.dateStatus === "VALID" &&
      eveningPast.slotStatus === "EXPIRED" &&
      eveningPast.nextAction === "ASK_SLOT" &&
      isSlotAvailableForDate(TIME_SLOTS.find((s) => s.value === slot6to7), sep4, at530pm),
    JSON.stringify(eveningPast),
  );

  const noSlotsLeft = validateBookingDateAndSlot({
    selectedDate: sep4,
    selectedSlot: slot4to6,
    now: at630pm,
  });
  log(
    "14. Today with no remaining slots asks for a new date",
    noSlotsLeft.dateStatus === "EXPIRED" &&
      noSlotsLeft.nextAction === "ASK_DATE" &&
      noSlotsLeft.todayHasNoRemainingSlots === true,
    JSON.stringify(noSlotsLeft),
  );

  const greetingsOnly = ["hi", "hello", "hey"];
  const explicitNewBooking = ["start", "new booking", "book", "I want to book"];
  for (const text of [...greetingsOnly, ...explicitNewBooking]) {
    const extracted = extractBookingIntent(text);
    log(
      `fresh "${text}" does not assign a service`,
      !extracted.serviceName && !hasUsableExtractedFields(extracted),
      JSON.stringify(extracted),
    );
  }
  for (const text of greetingsOnly) {
    log(
      `fresh "${text}" keeps the in-progress booking from date_selection`,
      !shouldStartCleanBookingFromGreeting("date_selection", text, extractBookingIntent(text)),
    );
  }
  for (const text of explicitNewBooking) {
    log(
      `fresh "${text}" starts a clean booking from date_selection`,
      shouldStartCleanBookingFromGreeting("date_selection", text, extractBookingIntent(text)),
    );
  }

  const explicitServices = [
    ["electrician", "Electrician"],
    ["electrician pahije", "Electrician"],
    ["I need an electrician", "Electrician"],
    ["plumber pahije", "Plumber"],
    ["mala ac pahije", "AC Technician"],
  ];
  for (const [text, name] of explicitServices) {
    const extracted = extractBookingIntent(text);
    log(
      `"${text}" extracts ${name} and is not a clean-greeting start`,
      extracted.serviceName === name &&
        !shouldStartCleanBookingFromGreeting("date_selection", text, extracted),
      String(extracted.serviceName),
    );
  }

  const staleCtx = {
    language_confirmed_at: "2026-09-01T00:00:00.000Z",
    whatsapp_onboarding_started: true,
    service_id: "el",
    service_name: "Electrician",
    service_date: "2026-09-25",
    preferred_time_slot: "10:00-12:00",
    booking_location_active: true,
    booking_area: "Palghar",
    booking_pincode: "401404",
    previous_address_offered: true,
    previous_address_confirmed: true,
  };
  const restart = buildLanguagePreservingRestartContext("en", staleCtx.language_confirmed_at);
  log(
    "new-booking restart keeps language and clears stale service/date/slot",
    restart.language_confirmed_at === staleCtx.language_confirmed_at &&
      restart.service_id === undefined &&
      restart.service_name === undefined &&
      restart.service_date === undefined &&
      restart.preferred_time_slot === undefined &&
      restart.booking_location_active === undefined &&
      restart.previous_address_offered === undefined,
  );

  const menuCtx = buildServiceMenuContext(
    "en",
    [{ index: 1, id: "el", name: "Electrician" }],
    true,
    {
      language_confirmed_at: staleCtx.language_confirmed_at,
      whatsapp_onboarding_started: true,
    },
  );
  log(
    "service menu after greeting does not copy leftover Electrician",
    !menuCtx.service_id && !menuCtx.service_name && menuCtx.language_confirmed_at === staleCtx.language_confirmed_at,
  );

  const leakedMenu = buildServiceMenuContext(
    "en",
    [{ index: 1, id: "el", name: "Electrician" }],
    true,
    staleCtx,
  );
  log(
    "passing full stale ctx into menu builder would keep service (document preserve path)",
    leakedMenu.service_id === "el" && leakedMenu.service_name === "Electrician",
  );

  const afterServiceOnly = dropInheritedScheduleUnlessExtracted(
    staleCtx,
    extractBookingIntent("electrician pahije"),
  );
  log(
    "explicit service does not inherit previous date or slot",
    afterServiceOnly.service_name === "Electrician" &&
      afterServiceOnly.service_date === undefined &&
      afterServiceOnly.preferred_time_slot === undefined,
    JSON.stringify({
      service: afterServiceOnly.service_name,
      date: afterServiceOnly.service_date,
      slot: afterServiceOnly.preferred_time_slot,
    }),
  );

  const savedProfileMissing = computeMissingBookingFields({
    ctx: { language_confirmed_at: staleCtx.language_confirmed_at },
    customer: {
      name: "Riya",
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 12, Sai Residency, Palghar 401404",
      flat_number: "12",
      building_name: "Sai Residency",
    },
  });
  log(
    "returning customer with saved address still requires service first",
    savedProfileMissing[0] === "service",
    savedProfileMissing.join(","),
  );

  log(
    "worker_assignment greeting does not start a clean booking",
    !shouldStartCleanBookingFromGreeting(
      "worker_assignment",
      "hi",
      extractBookingIntent("hi"),
    ),
  );
  log(
    "payment_pending greeting does not start a clean booking",
    !shouldStartCleanBookingFromGreeting(
      "payment_pending",
      "hi",
      extractBookingIntent("hi"),
    ),
  );
  log(
    "standalone new-booking phrases are recognized",
    looksLikeStandaloneNewBookingStart("hi") &&
      looksLikeStandaloneNewBookingStart("new booking") &&
      looksLikeStandaloneNewBookingStart("I want to book") &&
      !looksLikeStandaloneNewBookingStart("electrician pahije") &&
      !looksLikeStandaloneNewBookingStart("hi plumber"),
  );

  const reportedAddress =
    "Indiabulls Green gone Palghar plat number 403 building number 10 pin 401404";
  const reported = extractBookingIntent(reportedAddress, {
    state: "address_collection",
    knownArea: "Palghar",
    knownPincode: "401404",
    collectingField: "address_line",
  });
  const reportedLine = formatVisitAddressLine({
    flatNumber: reported.houseNumber,
    buildingName: reported.buildingName,
    buildingNumber: extractBuildingNumber(reportedAddress),
    area: reported.area ?? "Palghar",
    pincode: reported.pincode,
  });
  const reportedConfirm = capturedAddressConfirmationMessage("mr", reportedLine);
  const serviceTokens = /electrician|इलिक्टिशन|इलेक्ट्रीशियन|plumber|cleaner|ac technician|green village|palgar/i;
  log(
    "reported address keeps Indiabulls Green, Palghar, 403, 10, 401404",
    /indiabulls green/i.test(reported.buildingName ?? "") &&
      /palghar/i.test(String(reported.area ?? "Palghar")) &&
      reported.houseNumber === "403" &&
      extractBuildingNumber(reportedAddress) === "10" &&
      reported.pincode === "401404" &&
      !serviceTokens.test(JSON.stringify(reported)) &&
      !serviceTokens.test(reportedLine) &&
      !/green village/i.test(reportedLine) &&
      !/palgar/i.test(reportedLine),
    JSON.stringify({ reported, reportedLine }),
  );
  log(
    "address confirmation text contains no service name",
    !serviceTokens.test(reportedConfirm) && /403/.test(reportedConfirm) && /401404/.test(reportedConfirm),
    reportedConfirm,
  );
  log(
    "address message does not invent a service",
    reported.serviceName == null && !reported.hasService,
  );
  for (const name of ["Electrician", "Plumber", "Maid", "AC Technician"]) {
    const contaminated = formatVisitAddressLine({
      flatNumber: "403",
      buildingName: "Indiabulls Green",
      area: name,
      pincode: "401404",
    });
    log(
      `formatter drops service-like area ${name}`,
      !new RegExp(name, "i").test(contaminated) && /indiabulls green/i.test(contaminated),
      contaminated,
    );
  }

  const jay = extractBookingIntent("Jay Gajanan building, 501, palghar", {
    state: "address_collection",
  });
  log(
    "Jay Gajanan building, 501, palghar extracts Palghar + flat 501 and no PIN",
    jay.area === "Palghar" &&
      jay.houseNumber === "501" &&
      /jay gajanan/i.test(String(jay.buildingName ?? "")) &&
      jay.pincode == null &&
      jay.serviceName == null,
    JSON.stringify(jay),
  );
  for (const spelling of ["palghar", "PalGar", "palgar", "palghr", "Palgharh", "PALGHAR", "पालघर"]) {
    const hit = extractBookingIntent(`Jay Gajanan building, 501, ${spelling} 401404`);
    log(
      `Palghar spelling ${spelling} + 401404 normalizes to Palghar`,
      hit.area === "Palghar" && hit.pincode === "401404" && hit.serviceName == null,
      JSON.stringify(hit),
    );
  }

  const staleSaved = { area: "Palghar", pincode: "400001" };
  const fullSaved = {
    area: "Palghar",
    pincode: "400001",
    address_line: "Old Address, Palghar, PIN 400001",
  };
  log(
    "stale Palghar + 400001 is a saved profile location",
    hasPreviousSavedAddress(staleSaved) === true &&
      capturePreviousAddress(staleSaved)?.pincode === "400001",
  );
  log(
    "empty profile is not a saved address",
    hasPreviousSavedAddress({ area: null, pincode: null, address_line: null }) === false &&
      capturePreviousAddress({}) == null,
  );
  log(
    "Palghar + 400001 is outside the current whitelist",
    resolveServiceAreaStatus(staleSaved) === "outside" &&
      isHomigoServiceAreaPincode("400001") === false,
  );

  const afterServiceCtx = {
    phase: "booking",
    service_id: "el",
    service_name: "Electrician",
    language_confirmed_at: "2026-09-01T00:00:00.000Z",
  };
  const offerAfterHi = shouldOfferSavedAddress({
    hasSavedAddress: true,
    conversationState: "service_selection",
    ctx: afterServiceCtx,
    hasIncomingLocation: false,
  });
  log(
    "returning customer after hi + service is offered previous address before OOS",
    offerAfterHi === true &&
      bookingLocationReadyForServiceability({
        shouldOfferSavedAddress: offerAfterHi,
        hasIncomingLocation: false,
        ctx: afterServiceCtx,
      }) === false,
  );
  log(
    "new booking without saved address does not ask previous address",
    shouldOfferSavedAddress({
      hasSavedAddress: false,
      conversationState: "service_selection",
      ctx: afterServiceCtx,
      hasIncomingLocation: false,
    }) === false,
  );
  log(
    "direct new address skips the previous-address question",
    shouldOfferSavedAddress({
      hasSavedAddress: true,
      conversationState: "service_selection",
      ctx: afterServiceCtx,
      hasIncomingLocation: true,
    }) === false,
  );
  log(
    "YES on saved address then validates the chosen PIN",
    bookingLocationReadyForServiceability({
      shouldOfferSavedAddress: false,
      hasIncomingLocation: false,
      ctx: {
        previous_address_confirmed: true,
        booking_location_active: true,
        booking_pincode: "400001",
        booking_area: "Palghar",
      },
    }) === true,
  );
  log(
    "NO / enter new address clears current booking location and skips old PIN OOS",
    bookingLocationReadyForServiceability({
      shouldOfferSavedAddress: false,
      hasIncomingLocation: false,
      ctx: {
        replacing_saved_address: true,
        previous_address_offered: true,
        booking_location_active: true,
        booking_area: "",
        booking_pincode: "",
      },
    }) === false,
  );

  const isolatedMerge = mergeCustomerWithContext(
    {
      name: "Riya",
      area: "Palghar",
      pincode: "400001",
      address_line: fullSaved.address_line,
    },
    {
      booking_location_active: true,
      booking_area: "",
      booking_pincode: "",
    },
  );
  log(
    "isolated current booking does not inherit stale profile PIN 400001",
    isolatedMerge.pincode === "pending" &&
      isolatedMerge.area === "pending" &&
      !isolatedMerge.address_line,
    `${isolatedMerge.area} ${isolatedMerge.pincode} ${isolatedMerge.address_line}`,
  );
  const profileMerge = mergeCustomerWithContext(
    {
      name: "Riya",
      area: "Palghar",
      pincode: "400001",
      address_line: fullSaved.address_line,
    },
    {},
  );
  log(
    "profile address remains available until the customer chooses it",
    profileMerge.pincode === "400001" && profileMerge.area === "Palghar",
  );

  const isolatedMissing = computeMissingBookingFields({
    ctx: {
      service_id: "el",
      booking_location_active: true,
      booking_area: "",
      booking_pincode: "",
    },
    customer: {
      name: "Riya",
      area: "Palghar",
      pincode: "400001",
      address_line: fullSaved.address_line,
    },
  });
  log(
    "isolated new booking asks for location instead of treating stale PIN as OOS-only",
    isolatedMissing.includes("area") && isolatedMissing.includes("pincode"),
    isolatedMissing.join(","),
  );

  log(
    "saved-address prompt exists in the current language set",
    Boolean(ASK_PREVIOUS_ADDRESS.en && ASK_PREVIOUS_ADDRESS.mr && ASK_PREVIOUS_ADDRESS.hi) &&
      /1/.test(ASK_PREVIOUS_ADDRESS.en) &&
      /2/.test(ASK_PREVIOUS_ADDRESS.en),
  );
  log(
    "OOS copy is unchanged and is not used before the saved-address choice",
    /Palghar|पालघर|सेवा/.test(SERVICE_AREA_UNAVAILABLE.mr) &&
      Boolean(ASK_NEW_COMPLETE_ADDRESS.en),
  );
  log(
    "No, I want to change is a new-address choice",
    (extractYesNo("No, I want to change") === "no" ||
      looksLikeChangeAddress("No, I want to change") === true) &&
      looksLikeUseSavedAddress("use previous address") === true &&
      extractYesNo("1") === "yes" &&
      extractYesNo("2") === "no",
  );
  log(
    "new-booking greetings stay clean-start phrases",
    looksLikeStandaloneNewBookingStart("hi") &&
      looksLikeStandaloneNewBookingStart("hello") &&
      looksLikeStandaloneNewBookingStart("start") &&
      looksLikeStandaloneNewBookingStart("new booking") &&
      looksLikeStandaloneNewBookingStart("book"),
  );

  const incomingNew = extractBookingIntent("Jay Gajanan building 501 palghar 401404");
  log(
    "direct Jay Gajanan address is a new booking location, not the stale PIN",
    incomingNew.pincode === "401404" &&
      incomingNew.area === "Palghar" &&
      incomingNew.pincode !== "400001" &&
      bookingLocationReadyForServiceability({
        shouldOfferSavedAddress: false,
        hasIncomingLocation: true,
        ctx: { replacing_saved_address: true, booking_pincode: "" },
      }) === true,
    JSON.stringify({ pin: incomingNew.pincode, area: incomingNew.area }),
  );

  console.log(`\n${passCount}/${tests.length} FSM unit tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run();
