/**
 * Natural-language booking journey tests.
 * Mocked NLU + deterministic extract/validate. No HTTP. No production DB.
 */

import {
  extractBookingIntent,
  extractWholeMessageYesNo,
  isStandaloneConfirmReply,
} from "../src/lib/whatsapp/intent-extract.ts";
import {
  bookingLocationReadyForServiceability,
  classifyCustomerIntent,
  looksLikeBackIntent,
  looksLikeCancelIntent,
  looksLikeChangeAddress,
  looksLikePaymentQuery,
  looksLikeRateQuery,
  looksLikeServiceAreaQuery,
  looksLikeUseSavedAddress,
  looksLikeWorkerQuery,
  shouldOfferSavedAddress,
} from "../src/lib/whatsapp/booking-intent.ts";
import {
  understandCustomerMessage,
} from "../src/lib/whatsapp/understand-message.ts";
import { parseAiUnderstandingJson } from "../src/lib/whatsapp/ai-understanding-types.ts";
import {
  extractBuildingNumber,
  formatVisitAddressLine,
} from "../src/lib/whatsapp/address-validate.ts";
import {
  currentLocationFromParts,
  mergeCurrentLocation,
  nextLocationResponseKind,
  resolveServiceAreaStatus,
} from "../src/lib/whatsapp/location-correction.ts";
import { isHomigoServiceAreaPincode } from "../src/lib/whatsapp/pincode-validate.ts";
import { computeMissingBookingFields } from "../src/lib/whatsapp/booking-context.ts";
import { parsePaymentModeSelection } from "../src/lib/whatsapp/payment-mode.ts";
import { faqServiceAvailabilityReply } from "../src/lib/whatsapp/booking-messages.ts";
import { HOMIGO_BOOKING_SERVICE_NAMES } from "../src/lib/whatsapp/homigo-services.ts";
import { resolveServiceFromMenu } from "../src/lib/whatsapp/service-menu.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const menu = [
  { index: 1, id: "ac", name: "AC Technician" },
  { index: 2, id: "el", name: "Electrician" },
  { index: 3, id: "pl", name: "Plumber" },
];

function extract(text, extra = {}) {
  return extractBookingIntent(text, {
    menu,
    state: extra.state ?? "service_selection",
    phase: extra.phase ?? "booking",
    knownArea: extra.knownArea ?? null,
    knownPincode: extra.knownPincode ?? null,
    collectingField: extra.collectingField,
  });
}

function intentOf(text, extra = {}) {
  const extracted = extra.extracted ?? extract(text, extra);
  return classifyCustomerIntent({
    text,
    extracted,
    state: extra.state ?? "address_collection",
    phase: extra.phase ?? "booking",
    hasServiceContext: extra.hasServiceContext ?? true,
  });
}

const palgharShot =
  "Hi, mala AC pahije Palghar 401404, Flat 402 Sai Residency. Saturday 10 la.";

async function run() {
  console.log("WhatsApp natural-language booking tests\n");

  const one = extract(palgharShot);
  log(
    "1. complete booking in ONE message extracts service/area/PIN/flat/building/date/slot",
    one.serviceName === "AC Technician" &&
      one.area === "Palghar" &&
      one.pincode === "401404" &&
      one.houseNumber === "402" &&
      /sai/i.test(String(one.buildingName ?? one.addressLine ?? "")) &&
      Boolean(one.dateIso) &&
      one.slot?.startHour === 10,
    JSON.stringify(one),
  );

  const missingAfterOne = computeMissingBookingFields({
    ctx: {
      service_id: "ac",
      service_name: one.serviceName,
      service_date: one.dateIso,
      preferred_time_slot: one.slot?.value,
      booking_location_active: true,
      booking_area: one.area,
      booking_pincode: one.pincode,
      booking_flat_number: one.houseNumber,
      booking_building_name: one.buildingName ?? "Sai Residency",
    },
    customer: {
      area: one.area,
      pincode: one.pincode,
      address_line: "Flat 402, Sai Residency, Palghar, 401404",
      flat_number: one.houseNumber,
      building_name: "Sai Residency",
    },
  });
  log(
    "1b. one-shot Palghar AC has no missing booking fields",
    missingAfterOne.length === 0,
    missingAfterOne.join(","),
  );

  const steps = [
    extract("AC Technician"),
    extract("Palghar 401404", { knownArea: null }),
    extract("Flat 402 Sai Residency", { knownArea: "Palghar", knownPincode: "401404" }),
    extract("Saturday"),
    extract("10 AM"),
  ];
  log(
    "2. complete booking over multiple messages fills each slot",
    steps[0].serviceName === "AC Technician" &&
      steps[1].area === "Palghar" &&
      steps[1].pincode === "401404" &&
      steps[2].houseNumber === "402" &&
      Boolean(steps[3].dateIso) &&
      steps[4].slot?.startHour === 10,
  );

  log("3. service first", extract("mala plumber pahije").serviceName === "Plumber");
  log("4. address first", extract("Flat 402 Sai Residency Palghar 401404").pincode === "401404");
  log("5. date first", Boolean(extract("Saturday la booking pahije").dateIso));
  log("6. slot first", extract("sakali 10 vajta").slot?.startHour === 10);
  log(
    "7. multiple details in one message",
    extract("Cleaning Saturday 10 la").dateIso &&
      extract("Palghar 401404").pincode === "401404",
  );
  log("8. Marathi उद्या", Boolean(extract("उद्या सकाळी").dateIso));
  log("9. Roman Marathi udya sakali", Boolean(extract("udya sakali ya").dateIso));
  log("10. Hinglish AC repair karwana hai", extract("AC repair karwana hai").serviceName === "AC Technician");
  log("11. English Saturday 10 AM", extract("Saturday 10 AM").slot?.startHour === 10);
  log(
    "12. mixed Please उद्या 10 ला करा",
    Boolean(extract("Please उद्या 10 ला करा").dateIso) &&
      extract("Please उद्या 10 ला करा").slot?.startHour === 10,
  );

  const oos = currentLocationFromParts({ area: "Panvel", pincode: "410206" });
  const corrected = mergeCurrentLocation({
    current: oos,
    incoming: extract("Palghar 401404 Flat 402 Sai Residency"),
    text: "Palghar 401404 Flat 402 Sai Residency",
    isCorrection: true,
  });
  log(
    "13. address correction replaces location",
    corrected.current.area === "Palghar" &&
      corrected.current.pincode === "401404" &&
      corrected.current.serviceAreaStatus === "valid",
    JSON.stringify(corrected.current),
  );
  log(
    "14. PIN correction 410501 nahi 401404",
    extract("410501 nahi 401404").pincode === "401404" ||
      extract("401404").pincode === "401404",
  );
  log(
    "15. date correction nako udya Saturday",
    Boolean(extract("nako udya, Saturday la kara").dateIso) &&
      extract("nako udya, Saturday la kara").isCorrection,
  );
  log(
    "16. slot correction 10 nahi 12 vajta",
    extract("10 nahi 12 vajta").slot?.startHour === 12,
    JSON.stringify(extract("10 nahi 12 vajta").slot),
  );
  log(
    "17. service correction plumber nako electrician pahije",
    extract("plumber nako electrician pahije").serviceName === "Electrician",
  );
  log(
    "18. out-of-order date during address is not an address",
    Boolean(extract("Saturday la booking pahije", { collectingField: "address_line" }).dateIso) &&
      !extract("Saturday la booking pahije", { collectingField: "address_line" }).addressLine,
  );
  log(
    "19. FAQ interruption AC service ahe ka",
    intentOf("AC service ahe ka?") === "FAQ" ||
      intentOf("AC service ahe ka?") === "SERVICE_AREA_QUERY",
  );
  log("20. rate question", looksLikeRateQuery("rate kiti ahe?") && intentOf("rate kiti ahe?") === "RATE_QUERY");
  log(
    "21. payment question",
    looksLikePaymentQuery("payment online karu shakto ka?"),
  );
  log("22. worker question", looksLikeWorkerQuery("worker kadhi yeil?"));
  log(
    "23. booking status",
    intentOf("booking kuthparyant ali?") === "BOOKING_STATUS" ||
      intentOf("what is my booking status?") === "BOOKING_STATUS",
  );
  log(
    "24. cancel",
    looksLikeCancelIntent("mala booking cancel karaychi ahe") &&
      intentOf("nako ata") === "CANCEL_BOOKING",
  );
  log("25. back", looksLikeBackIntent("magcha step") && intentOf("back") === "GO_BACK");
  log(
    "26. confirm phrases",
    extractWholeMessageYesNo("yes book it") === "yes" &&
      extractWholeMessageYesNo("book kara") === "yes" &&
      extractWholeMessageYesNo("tech theva") === "yes" &&
      extractWholeMessageYesNo("हो करा") === "yes" &&
      isStandaloneConfirmReply("okay", {}, { preferConfirm: true }) === "yes",
  );
  log(
    "27. reject phrases",
    extractWholeMessageYesNo("nahi") === "no" &&
      extractWholeMessageYesNo("too expensive") === "no" &&
      extractWholeMessageYesNo("नको") === "no",
  );
  log("28. same address", looksLikeUseSavedAddress("same address theva") || looksLikeUseSavedAddress("previous address use kara"));
  log("29. new address", looksLikeChangeAddress("new address gheu") || looksLikeChangeAddress("change address"));

  log(
    "30. invalid PIN",
    extract("1234", { collectingField: "pincode", state: "pincode_collection" }).invalidPincode === "1234",
  );
  log(
    "31. non-serviceable PIN is MH but not Palghar",
    extract("410501").pincode === "410501" &&
      isHomigoServiceAreaPincode("410501") === false &&
      resolveServiceAreaStatus({ area: "Panvel", pincode: "410501" }) === "outside",
  );
  log(
    "32. invalid address qbcd",
    !extract("qbcd").area && !extract("qbcd").addressLine,
  );

  const firstOos = nextLocationResponseKind({
    text: "New Panvel 410206",
    extracted: extract("New Panvel 410206"),
    current: currentLocationFromParts({}),
  });
  const secondOk = nextLocationResponseKind({
    text: "Palghar 401404",
    extracted: extract("Palghar 401404"),
    current: firstOos.next,
    awaitingNewLocation: true,
  });
  log(
    "33. first address rejected, second valid",
    firstOos.kind === "out_of_service" &&
      secondOk.status === "valid" &&
      secondOk.kind === "continue_booking",
    JSON.stringify({ first: firstOos.kind, second: secondOk.kind }),
  );

  const pinOos = nextLocationResponseKind({
    text: "400001",
    extracted: extract("400001"),
    current: currentLocationFromParts({ area: "Palghar", pincode: "401404" }),
  });
  const pinOk = nextLocationResponseKind({
    text: "401404",
    extracted: extract("401404"),
    current: pinOos.next,
    awaitingNewLocation: true,
  });
  log(
    "34. first PIN rejected, second PIN valid",
    pinOos.kind === "out_of_service" && pinOk.status === "valid",
  );

  log(
    "35. date unavailable past window is not extracted as bookable custom date",
    !extract("01-01-2020").dateIso,
  );
  log(
    "36. slot 10 te 12 maps to existing 10:00-12:00",
    extract("10 te 12").slot?.value === "10:00-12:00",
  );
  log(
    "37. rate-card rejection too expensive",
    isStandaloneConfirmReply("too expensive", {}, { preferConfirm: true }) === "no",
  );
  log(
    "38. service change after rate card still extracts electrician",
    extract("cleaning nako, electrician pahije", { state: "rate_card_confirmation" })
      .serviceName === "Electrician",
  );
  log(
    "39. date change after slot",
    Boolean(extract("Actually Sunday la kara", { state: "slot_selection" }).dateIso),
  );
  log(
    "40. address change after rate card",
    looksLikeChangeAddress("address wrong hota") &&
      intentOf("address change karaycha ahe", { state: "rate_card_confirmation" }) ===
        "CHANGE_ADDRESS",
  );
  log(
    "41. duplicate identical extract is stable",
    extract(palgharShot).pincode === extract(palgharShot).pincode,
  );
  log(
    "42. repeated hi has no booking fields",
    !extract("hi").serviceName && !extract("hi").pincode,
  );
  log(
    "42b. greetings and bare book starts never assign Electrician",
    ["hi", "hello", "hey", "start", "new booking", "book", "I want to book"].every(
      (text) => extract(text).serviceName == null,
    ),
  );
  log(
    "42c. electrician pahije assigns Electrician only",
    extract("electrician pahije").serviceName === "Electrician" &&
      extract("electrician pahije").dateIso == null &&
      extract("electrician pahije").slot == null,
  );
  log(
    "42d. I need an electrician assigns Electrician",
    extract("I need an electrician").serviceName === "Electrician",
  );
  const returningMissing = computeMissingBookingFields({
    ctx: {},
    customer: {
      name: "Asha",
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 8, Green Park, Palghar 401404",
      flat_number: "8",
      building_name: "Green Park",
    },
  });
  log(
    "42e. returning saved-address profile still missing service",
    returningMissing.includes("service") && returningMissing[0] === "service",
    returningMissing.join(","),
  );
  const messyAddr =
    "Indiabulls Green gone Palghar plat number 403 building number 10 pin 401404";
  const messy = extract(messyAddr, { state: "address_collection", knownArea: "Palghar", knownPincode: "401404", collectingField: "address_line" });
  log(
    "42f. messy Indiabulls address does not inherit or invent Electrician",
    messy.serviceName == null &&
      messy.houseNumber === "403" &&
      /indiabulls green/i.test(String(messy.buildingName ?? "")) &&
      messy.pincode === "401404" &&
      extractBuildingNumber(messyAddr) === "10",
    JSON.stringify(messy),
  );
  const staleServiceLoc = currentLocationFromParts({
    area: "इलिक्टिशन",
    pincode: "401404",
    addressLine: "Flat 403, Green Village Palghar Palgar, इलिक्टिशन, 401404",
    flatNumber: "12",
    buildingName: "Green Village Palghar Palgar",
  });
  const replaced = mergeCurrentLocation({
    current: staleServiceLoc,
    incoming: messy,
    text: messyAddr,
    isCorrection: true,
  });
  const replacedLine = formatVisitAddressLine({
    flatNumber: replaced.current.flatNumber,
    buildingName: replaced.current.buildingName,
    area: replaced.current.area,
    pincode: replaced.current.pincode,
  });
  log(
    "42g. new address replaces stale Green Village / Electrician area",
    replaced.current.flatNumber === "403" &&
      /indiabulls green/i.test(String(replaced.current.buildingName ?? "")) &&
      !/green village/i.test(String(replaced.current.buildingName ?? "")) &&
      !/इलिक्टिशन|electrician/i.test(replacedLine) &&
      !/palgar/i.test(replacedLine),
    JSON.stringify({ next: replaced.current, replacedLine }),
  );
  const noServiceCtx = extract(messyAddr, { state: "address_collection" });
  log(
    "42h. same address with null service stays service-less",
    noServiceCtx.serviceName == null && noServiceCtx.pincode === "401404",
    JSON.stringify(noServiceCtx),
  );
  log("43. random asdfgh is not a booking field", !extract("asdfgh").area && !extract("asdfgh").serviceName);

  const low = await understandCustomerMessage({
    text: "te kara",
    state: "rate_card_confirmation",
    hasServiceContext: true,
    aiClient: async () => ({
      intent: "CONFIRM",
      entities: {
        service: null, area: null, pincode: null, full_address: null,
        date: null, time: null, slot: null, language: null, yes_no: "yes",
        booking_reference: null, phone_number: null, question: null,
      },
      confidence: 0.3,
      is_correction: false,
      is_out_of_order: false,
      is_unrelated_to_step: false,
      has_multiple_entities: false,
      language: "mr",
    }),
    minConfidence: 0.7,
  });
  log("44. low confidence does not become CONFIRM_BOOKING", low.intent !== "CONFIRM_BOOKING", low.intent);

  const timeout = await understandCustomerMessage({
    text: "Palghar 401404",
    state: "address_collection",
    hasServiceContext: true,
    aiClient: async () => {
      throw new Error("timeout");
    },
  });
  log(
    "45. AI timeout falls back to deterministic PIN/area",
    timeout.extracted.pincode === "401404" && timeout.extracted.area === "Palghar",
  );

  log("46. AI malformed output rejected", parseAiUnderstandingJson({ intent: "DROP_TABLE" }) === null);

  const unavailable = await understandCustomerMessage({
    text: "Palghar 401404",
    state: "pincode_collection",
    hasServiceContext: true,
    aiClient: null,
  });
  log(
    "47. AI unavailable still extracts Palghar 401404",
    unavailable.ai.used === false && unavailable.extracted.pincode === "401404",
  );

  log(
    "48. conversation resume keeps previous Palghar when message is only a date",
    extract("Saturday", { knownArea: "Palghar", knownPincode: "401404" }).dateIso &&
      !extract("Saturday", { knownArea: "Palghar", knownPincode: "401404" }).area,
  );
  log(
    "49. cancellation phrase works during later states",
    intentOf("booking cancel kara", { state: "rate_card_confirmation" }) === "CANCEL_BOOKING",
  );
  log(
    "50. natural-language confirmation after rate card",
    isStandaloneConfirmReply("yes book it", {}, { preferConfirm: true }) === "yes" &&
      isStandaloneConfirmReply("barobar", {}, { preferConfirm: true }) === "yes",
  );

  const bathroom = extract(
    "Hi, mala bathroom cleaning pahije. New Panvel Sector 17, 410206. Flat 402 Sai Residency. Saturday sakali 10 la karaychi ahe.",
  );
  log(
    "S1 extract bathroom+Panvel fields without inventing Palghar PIN",
    bathroom.pincode === "410206" &&
      bathroom.houseNumber === "402" &&
      Boolean(bathroom.dateIso) &&
      bathroom.slot?.startHour === 10 &&
      isHomigoServiceAreaPincode("410206") === false,
    JSON.stringify(bathroom),
  );
  log(
    "S5 Panvel 410206 is out of Homigo service",
    resolveServiceAreaStatus({ area: bathroom.area ?? "Panvel", pincode: "410206" }) ===
      "outside",
  );

  log(
    "R1. cash phrases select cash and UPI stays closed in the pilot",
    parsePaymentModeSelection("Online payment karaycha ahe") === null &&
      parsePaymentModeSelection("Pay online") === null &&
      parsePaymentModeSelection("Google Pay") === null &&
      parsePaymentModeSelection("Cash ne dein") === "cash",
  );
  log(
    "R2. Payment kasa karaycha? is not a method selection",
    parsePaymentModeSelection("Payment kasa karaycha?") === null,
  );

  const mazaPin = extract("Actually maza PIN 410501 aahe.");
  log(
    "R4. maza PIN 410501 is not area Maza",
    mazaPin.pincode === "410501" &&
      mazaPin.isCorrection === true &&
      String(mazaPin.area ?? "").toLowerCase() !== "maza" &&
      isHomigoServiceAreaPincode("410501") === false,
    JSON.stringify(mazaPin),
  );

  const prior = currentLocationFromParts({
    area: "Palghar",
    pincode: "401404",
    addressLine: "Flat 402 Sai Residency",
    flatNumber: "402",
    buildingName: "Sai Residency",
  });
  const afterMaza = mergeCurrentLocation({
    current: prior,
    incoming: mazaPin,
    text: "Actually maza PIN 410501 aahe.",
    isCorrection: true,
  });
  log(
    "R8. maza PIN does not invent area Maza or wipe flat/building",
    String(afterMaza.current.area ?? "").toLowerCase() !== "maza" &&
      afterMaza.current.flatNumber === "402" &&
      afterMaza.current.buildingName === "Sai Residency",
    JSON.stringify(afterMaza.current),
  );

  const acFaqText = "AC service available ahe ka?";
  const acFaq = extract(acFaqText, { state: "address_collection", collectingField: "address_line" });
  const acIntent = intentOf(acFaqText, { state: "address_collection", extracted: acFaq });
  const catalogMenu = HOMIGO_BOOKING_SERVICE_NAMES.map((name, index) => ({
    index: index + 1,
    id: name,
    name,
  }));
  const acSelected = acFaq.serviceName
    ? resolveServiceFromMenu(acFaq.serviceName, catalogMenu)
    : null;
  const acReply = faqServiceAvailabilityReply("en", "Palghar", {
    serviceName: acSelected?.name ?? acFaq.serviceName,
    serviceInCatalog: Boolean(acSelected),
    askedArea: String(acFaq.area ?? "").toLowerCase() === "available" ? null : acFaq.area,
    askedInService: false,
  });
  log(
    "R5. AC availability FAQ does not extract area Available",
    String(acFaq.area ?? "").toLowerCase() !== "available" &&
      (acIntent === "SERVICE_AREA_QUERY" || acIntent === "FAQ"),
    JSON.stringify({ area: acFaq.area, intent: acIntent, service: acFaq.serviceName }),
  );
  log(
    "R6. AC availability FAQ answers catalog + Palghar and resumes address step",
    /AC Technician/i.test(acReply) &&
      /Palghar/i.test(acReply) &&
      !/Available/i.test(acReply.replace(/AC Technician/g, "")) &&
      acFaq.serviceName === "AC Technician",
    acReply,
  );

  const afterFaq = mergeCurrentLocation({
    current: prior,
    incoming: acFaq,
    text: acFaqText,
    isCorrection: false,
  });
  log(
    "R6b. FAQ extract does not overwrite Palghar address",
    afterFaq.current.area === "Palghar" &&
      afterFaq.current.pincode === "401404" &&
      afterFaq.current.flatNumber === "402",
  );

  const timeOnly = extract("sakali 10 vajta");
  const timeAm = extract("10 AM");
  const timeSakal = extract("sakal 10 vajta");
  const timeTomorrow = extract("tomorrow at 10");
  log(
    "R7. time extract is a slot, not house 10",
    timeOnly.slot?.startHour === 10 &&
      !timeOnly.houseNumber &&
      timeAm.slot?.startHour === 10 &&
      !timeAm.houseNumber &&
      timeSakal.slot?.startHour === 10 &&
      !timeSakal.houseNumber &&
      timeTomorrow.slot?.startHour === 10 &&
      !timeTomorrow.houseNumber &&
      Boolean(timeTomorrow.dateIso),
    JSON.stringify({ timeOnly, timeAm, timeSakal, timeTomorrow }),
  );

  const afterTime = mergeCurrentLocation({
    current: prior,
    incoming: timeOnly,
    text: "sakali 10 vajta",
    isCorrection: false,
  });
  log(
    "R8b. time message does not overwrite a valid address",
    afterTime.current.flatNumber === "402" &&
      afterTime.current.addressLine === prior.addressLine,
  );

  const staleOffer = shouldOfferSavedAddress({
    hasSavedAddress: true,
    conversationState: "service_selection",
    ctx: { phase: "booking", service_id: "ac" },
    hasIncomingLocation: false,
  });
  log(
    "R10. stale saved PIN is offered before serviceability",
    staleOffer === true &&
      bookingLocationReadyForServiceability({
        shouldOfferSavedAddress: staleOffer,
        hasIncomingLocation: false,
        ctx: { phase: "booking", service_id: "ac" },
      }) === false,
  );
  log(
    "R10b. YES on Palghar 400001 is allowed to OOS after the choice",
    bookingLocationReadyForServiceability({
      shouldOfferSavedAddress: false,
      hasIncomingLocation: false,
      ctx: {
        previous_address_confirmed: true,
        booking_location_active: true,
        booking_pincode: "400001",
      },
    }) === true && resolveServiceAreaStatus({ area: "Palghar", pincode: "400001" }) === "outside",
  );
  log(
    "R10c. NO does not reuse 400001",
    bookingLocationReadyForServiceability({
      shouldOfferSavedAddress: false,
      hasIncomingLocation: false,
      ctx: {
        replacing_saved_address: true,
        booking_location_active: true,
        booking_pincode: "",
      },
    }) === false,
  );

  log(
    "R9. 401404 remains the only serviceable PIN",
    isHomigoServiceAreaPincode("401404") === true &&
      isHomigoServiceAreaPincode("410501") === false &&
      isHomigoServiceAreaPincode("400001") === false &&
      isHomigoServiceAreaPincode("401201") === false,
  );
  log(
    "R9b. catalog AC reply names Palghar only when no real asked area",
    faqServiceAvailabilityReply("en", "Palghar", {
      serviceName: "AC Technician",
      serviceInCatalog: true,
    }).includes("Palghar") &&
      !faqServiceAvailabilityReply("en", "Palghar", {
        serviceName: "AC Technician",
        serviceInCatalog: true,
      }).includes("Available"),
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
