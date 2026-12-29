/**
 * Deterministic location-correction matrix. No LLM. No HTTP.
 */

import { extractBookingIntent } from "../src/lib/whatsapp/intent-extract.ts";
import { parseWhatsAppWebhook } from "../src/lib/whatsapp/parser.ts";
import { isDelayedInboundText } from "../src/lib/whatsapp/conversation-inactivity.ts";
import { classifyCustomerIntent, looksLikeChangeAddress } from "../src/lib/whatsapp/booking-intent.ts";
import {
  currentLocationFromParts,
  inferLocationCorrection,
  isPaymentOrAssignmentLocked,
  locationFingerprint,
  looksLikeLocationCorrection,
  matchingLocationKey,
  mergeCurrentLocation,
  messageHasLocationPayload,
  nextLocationResponseKind,
  resolveServiceAreaStatus,
} from "../src/lib/whatsapp/location-correction.ts";
import {
  isHomigoServiceAreaPincode,
  normalizePalgharArea,
} from "../src/lib/whatsapp/pincode-validate.ts";
import { SERVICE_AREA_UNAVAILABLE } from "../src/lib/whatsapp/booking-messages.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const palghar = currentLocationFromParts({
  area: "Palghar",
  pincode: "401404",
  addressLine: "Flat 403, Indiabulls Greens, Palghar, 401404",
  flatNumber: "403",
  buildingName: "Indiabulls Greens",
});

function mergeFrom(text, current = palghar, extra = {}) {
  const extracted = extractBookingIntent(text, {
    knownArea: current.area,
    knownPincode: current.pincode,
    state: extra.state ?? "date_selection",
    collectingField: extra.collectingField,
  });
  const isCorrection =
    Boolean(extracted.isCorrection) ||
    inferLocationCorrection({
      text,
      extracted,
      current,
      collectingField: extra.collectingField,
      state: extra.state ?? "date_selection",
    });
  return {
    extracted,
    isCorrection,
    result: mergeCurrentLocation({ current, incoming: extracted, text, isCorrection }),
  };
}

function run() {
  console.log("WhatsApp location-correction tests\n");

  const phrases = [
    "I entered the wrong address",
    "Actually my address is Flat 502, ABC Building, Palghar, 401404",
    "Change my address",
    "Update my address",
    "No, that's not my address",
    "Sorry, I gave the wrong pin",
    "My pincode is actually 401404",
    "I moved to Palghar",
    "I am currently in Palghar",
    "Use this address instead",
    "The address I gave earlier was wrong",
    "Let me give you the correct address",
    "Actually I stay in Palghar",
    "I meant Palghar, not Vasai",
    "पत्ता बदला",
    "गलत पता दिया",
    "पिनकोड बदला",
  ];
  for (const phrase of phrases) {
    log(`detects correction: ${phrase}`, looksLikeLocationCorrection(phrase));
  }

  log("hello is not a location correction", !looksLikeLocationCorrection("hello"));
  log("ok is not a location correction", !looksLikeLocationCorrection("ok"));
  log("asdf is not a location correction", !looksLikeLocationCorrection("asdf"));
  log("thank you is not a location correction", !looksLikeLocationCorrection("thank you"));

  const invalid = currentLocationFromParts({ area: "Vasai", pincode: "401201" });
  const invalidToValid = mergeFrom("Palghar 401404", invalid);
  log(
    "invalid → valid replaces location",
    invalidToValid.result.current.area === "Palghar" &&
      invalidToValid.result.current.pincode === "401404" &&
      invalidToValid.result.current.serviceAreaStatus === "valid" &&
      invalidToValid.result.outsideServiceArea === false,
    JSON.stringify(invalidToValid.result.current),
  );

  const validToInvalid = mergeFrom("My PIN is 400001");
  log(
    "valid → invalid marks outside and does not persist PIN",
    validToInvalid.result.outsideServiceArea === true &&
      validToInvalid.result.persist.pincode === null &&
      validToInvalid.result.current.pincode === "400001",
    JSON.stringify(validToInvalid.result),
  );

  const invalidToInvalid = mergeFrom("400002", invalid);
  log(
    "invalid → invalid uses the new PIN",
    invalidToInvalid.result.current.pincode === "400002" &&
      invalidToInvalid.result.outsideServiceArea === true &&
      invalidToInvalid.result.persist.pincode === null,
    JSON.stringify(invalidToInvalid.result.current),
  );

  const validToValid = mergeFrom("Palghar 401404");
  log(
    "valid → valid identical is stable",
    validToValid.result.changed === false &&
      validToValid.result.matchingKeyChanged === false &&
      locationFingerprint(validToValid.result.current) === locationFingerprint(palghar),
  );

  const areaOnly = mergeFrom("Area is Palghar");
  log(
    "area-only same city keeps PIN",
    areaOnly.result.current.area === "Palghar" &&
      areaOnly.result.current.pincode === "401404" &&
      areaOnly.result.matchingKeyChanged === false,
    JSON.stringify(areaOnly.result.current),
  );

  const areaChange = mergeFrom("Actually I am in Vasai");
  log(
    "area-only different city clears stale PIN",
    areaChange.result.current.area?.toLowerCase() === "vasai" &&
      !areaChange.result.current.pincode &&
      areaChange.result.clearedFields.includes("pincode") &&
      areaChange.result.matchingKeyChanged === true,
    JSON.stringify(areaChange.result),
  );

  const pinOnly = mergeFrom("PIN is 401404");
  log(
    "pincode-only same PIN is stable",
    pinOnly.result.current.pincode === "401404" && pinOnly.result.matchingKeyChanged === false,
  );

  const buildingOnly = mergeFrom("Actually building is Indiabulls Heights");
  log(
    "building-only change keeps area/PIN",
    /indiabulls heights/i.test(String(buildingOnly.result.current.buildingName ?? "")) &&
      buildingOnly.result.current.area === "Palghar" &&
      buildingOnly.result.current.pincode === "401404" &&
      buildingOnly.result.matchingKeyChanged === false,
    JSON.stringify(buildingOnly.result.current),
  );

  const flatOnly = mergeFrom("Flat 502");
  log(
    "flat-number-only change keeps area/PIN",
    flatOnly.result.current.flatNumber === "502" &&
      flatOnly.result.current.area === "Palghar" &&
      flatOnly.result.current.pincode === "401404" &&
      flatOnly.result.matchingKeyChanged === false,
    JSON.stringify(flatOnly.result.current),
  );

  const complete = mergeFrom("My new address is Flat 502, ABC Building, Palghar, 401404");
  log(
    "complete address replacement",
    complete.result.current.flatNumber === "502" &&
      /abc/i.test(String(complete.result.current.buildingName ?? complete.result.current.addressLine ?? "")) &&
      complete.result.current.area === "Palghar" &&
      complete.result.current.pincode === "401404" &&
      complete.result.outsideServiceArea === false,
    JSON.stringify(complete.result.current),
  );

  const conflict = mergeFrom("My PIN is 410221");
  log(
    "conflicting area/pincode does not persist invalid PIN",
    conflict.result.persist.pincode === null &&
      (conflict.result.outsideServiceArea || conflict.result.pincodeAreaMismatch),
    JSON.stringify(conflict.result),
  );

  const incomplete = mergeFrom("I entered the wrong address");
  log(
    "incomplete correction asks for address",
    incomplete.result.insufficient === true && incomplete.result.askFor === "address_line",
    JSON.stringify(incomplete.result),
  );

  for (const state of [
    "service_selection",
    "address_collection",
    "pincode_collection",
    "date_selection",
    "slot_selection",
    "rate_card_confirmation",
    "worker_assignment",
  ]) {
    const step = mergeFrom("Actually Palghar 401404", palghar, { state });
    log(
      `correction during ${state} keeps Palghar 401404`,
      step.result.current.area === "Palghar" && step.result.current.pincode === "401404",
    );
  }

  const beforeMatch = mergeFrom("Actually I stay in Palghar", invalid, {
    state: "rate_card_confirmation",
  });
  log(
    "correction before worker matching can become valid",
    beforeMatch.result.current.area === "Palghar" &&
      beforeMatch.result.clearedFields.includes("pincode"),
  );

  const afterOffer = mergeFrom("I moved to Vasai", palghar, { state: "worker_assignment" });
  log(
    "correction after worker offer changes matching key",
    afterOffer.result.matchingKeyChanged === true &&
      afterOffer.result.current.area?.toLowerCase() === "vasai",
  );

  log(
    "saved-address phrase is a change-address intent",
    classifyCustomerIntent({
      text: "change address",
      extracted: {},
      state: "slot_selection",
      hasServiceContext: true,
    }) === "CHANGE_ADDRESS",
  );
  const savedPayload = extractBookingIntent("My new address is Flat 502, ABC Building, Palghar, 401404", {
    knownArea: "Palghar",
    knownPincode: "401404",
    state: "date_selection",
  });
  log(
    "saved-address correction with payload continues booking",
    looksLikeChangeAddress("My new address is Flat 502, ABC Building, Palghar, 401404") &&
      messageHasLocationPayload(savedPayload) &&
      classifyCustomerIntent({
        text: "My new address is Flat 502, ABC Building, Palghar, 401404",
        extracted: savedPayload,
        state: "date_selection",
        hasServiceContext: true,
      }) !== "CHANGE_ADDRESS",
  );

  const first = mergeFrom("Actually Palghar 401404");
  const second = mergeCurrentLocation({
    current: first.result.current,
    incoming: extractBookingIntent("Palghar 401404", {
      knownArea: "Palghar",
      knownPincode: "401404",
      state: "date_selection",
    }),
    text: "Palghar 401404",
    isCorrection: true,
  });
  log(
    "repeated identical correction is idempotent",
    second.changed === false &&
      second.matchingKeyChanged === false &&
      matchingLocationKey(second.current) === matchingLocationKey(first.result.current),
  );

  const chatter = mergeFrom("hello");
  log(
    "random hello does not overwrite location",
    chatter.result.changed === false &&
      locationFingerprint(chatter.result.current) === locationFingerprint(palghar),
  );
  const asdf = mergeFrom("asdf");
  log(
    "random asdf does not overwrite location",
    asdf.result.changed === false && asdf.result.current.area === "Palghar",
  );
  const shortNum = mergeFrom("1234");
  log(
    "random 1234 does not become a PIN",
    shortNum.result.current.pincode === "401404" && shortNum.result.persist.pincode !== "1234",
  );

  log(
    "language/service are not location fields",
    !("service" in (flatOnly.result.persist ?? {})) && flatOnly.result.current.area === "Palghar",
  );

  log(
    "date/slot are not cleared by merge",
    matchingLocationKey(flatOnly.result.current) === matchingLocationKey(palghar),
  );

  log(
    "stale matching key changes after area correction",
    afterOffer.result.matchingKeyChanged === true,
  );

  log(
    "payment pending locks location changes",
    isPaymentOrAssignmentLocked({ conversationState: "payment_pending" }) === true,
  );
  log(
    "paid booking locks location changes",
    isPaymentOrAssignmentLocked({ paymentStatus: "paid", bookingStatus: "assigned" }) === true,
  );
  log(
    "in-progress booking locks location changes",
    isPaymentOrAssignmentLocked({ bookingStatus: "in_progress" }) === true,
  );
  log(
    "pre-assignment date selection is not locked",
    isPaymentOrAssignmentLocked({ conversationState: "date_selection" }) === false,
  );

  log(
    "401404 is valid Palghar service status",
    resolveServiceAreaStatus({ area: "Palghar", pincode: "401404" }) === "valid",
  );
  log(
    "400001 is outside service status",
    resolveServiceAreaStatus({ area: "Palghar", pincode: "400001" }) === "outside",
  );
  log(
    "missing PIN is incomplete",
    resolveServiceAreaStatus({ area: "Vasai" }) === "incomplete",
  );

  const hiPin = extractBookingIntent("मेरा पिनकोड actually 401404 है", {
    knownArea: "Palghar",
    knownPincode: "401404",
  });
  log(
    "Hindi pincode correction extracts PIN",
    hiPin.pincode === "401404" && hiPin.isCorrection === true,
    JSON.stringify(hiPin),
  );

  const oldAddr = currentLocationFromParts({
    area: "Palghar",
    pincode: "401404",
    addressLine: "Indiabulls Green, Flat 403, PIN 401404",
    flatNumber: "403",
    buildingName: "Indiabulls Green",
  });
  const changed = mergeFrom(
    "Sai Residency Palghar plat number 501 building number 8 pin 401404",
    oldAddr,
    { state: "address_collection", collectingField: "address_line" },
  );
  log(
    "address change replaces old Indiabulls flat/building",
    changed.result.current.flatNumber === "501" &&
      /sai residency/i.test(String(changed.result.current.buildingName ?? "")) &&
      !/indiabulls/i.test(String(changed.result.current.buildingName ?? "")) &&
      changed.result.current.flatNumber !== "403",
    JSON.stringify(changed.result.current),
  );

  const emptyLoc = currentLocationFromParts({});
  const jayNoPin = mergeFrom("Jay Gajanan building, 501, palghar", emptyLoc, {
    state: "address_collection",
    collectingField: "address_line",
  });
  const jayNoPinKind = nextLocationResponseKind({
    text: "Jay Gajanan building, 501, palghar",
    extracted: jayNoPin.extracted,
    current: emptyLoc,
  });
  log(
    "Jay Gajanan + Palghar without PIN asks for PIN, not OOS",
    jayNoPin.extracted.area === "Palghar" &&
      jayNoPin.extracted.houseNumber === "501" &&
      /jay gajanan/i.test(String(jayNoPin.extracted.buildingName ?? "")) &&
      !jayNoPin.extracted.pincode &&
      jayNoPin.result.outsideServiceArea === false &&
      jayNoPin.result.current.serviceAreaStatus === "incomplete" &&
      jayNoPinKind.kind === "ask_pincode" &&
      jayNoPinKind.kind !== "out_of_service",
    JSON.stringify({ extracted: jayNoPin.extracted, next: jayNoPin.result.current, kind: jayNoPinKind.kind }),
  );

  const staleOos = currentLocationFromParts({
    area: "Palghar",
    pincode: "400001",
  });
  const jayClearsStale = mergeFrom("Jay Gajanan building, 501, palghar", staleOos, {
    state: "address_collection",
    collectingField: "address_line",
  });
  log(
    "Palghar restated without PIN clears stale non-whitelist PIN",
    jayClearsStale.result.current.area === "Palghar" &&
      jayClearsStale.result.current.pincode == null &&
      jayClearsStale.result.outsideServiceArea === false &&
      jayClearsStale.result.current.serviceAreaStatus === "incomplete",
    JSON.stringify(jayClearsStale.result.current),
  );

  for (const [label, text] of [
    ["Palghar", "Jay Gajanan building, 501, Palghar 401404"],
    ["palgar", "Jay Gajanan building, 501, palgar 401404"],
    ["palghr", "Jay Gajanan building, 501, palghr 401404"],
    ["पालघर", "Jay Gajanan building, 501, पालघर 401404"],
    ["PALGHAR", "Jay Gajanan building, 501, PALGHAR 401404"],
  ]) {
    const hit = mergeFrom(text, emptyLoc, {
      state: "address_collection",
      collectingField: "address_line",
    });
    const kind = nextLocationResponseKind({
      text,
      extracted: hit.extracted,
      current: emptyLoc,
    });
    log(
      `${label} + 401404 is serviceable when PIN is on whitelist`,
      hit.extracted.area === "Palghar" &&
        hit.extracted.pincode === "401404" &&
        isHomigoServiceAreaPincode("401404") &&
        hit.result.current.serviceAreaStatus === "valid" &&
        hit.result.outsideServiceArea === false &&
        kind.kind === "continue_booking",
      JSON.stringify({ extracted: hit.extracted, status: hit.result.current.serviceAreaStatus, kind: kind.kind }),
    );
  }

  const palgharOutsidePin = mergeFrom("Jay Gajanan building, 501, palghar 400001", emptyLoc);
  log(
    "Palghar + non-whitelist PIN is out of service",
    palgharOutsidePin.extracted.area === "Palghar" &&
      palgharOutsidePin.extracted.pincode === "400001" &&
      palgharOutsidePin.result.outsideServiceArea === true &&
      palgharOutsidePin.result.current.serviceAreaStatus === "outside",
    JSON.stringify(palgharOutsidePin.result.current),
  );

  const randomArea = extractBookingIntent("Boisar 401404");
  log(
    "unknown area + Palghar PIN does not rewrite area to Palghar",
    randomArea.pincode === "401404" &&
      randomArea.area !== "Palghar" &&
      normalizePalgharArea(randomArea.area) == null,
    JSON.stringify(randomArea),
  );

  const pinOnlyArea = extractBookingIntent("401404");
  log(
    "PIN-only does not invent Palghar area",
    pinOnlyArea.pincode === "401404" && pinOnlyArea.area == null,
    JSON.stringify(pinOnlyArea),
  );

  const electricianCtx = extractBookingIntent("Jay Gajanan building, 501, palghar 401404");
  log(
    "address does not invent or embed Electrician",
    electricianCtx.serviceName == null &&
      !/electrician|इलिक्टिशन/i.test(JSON.stringify(electricianCtx)),
    JSON.stringify(electricianCtx),
  );

  log(
    "OOS copy is not used for missing-PIN Palghar",
    !SERVICE_AREA_UNAVAILABLE.mr.includes("401404"),
  );

  const pinFirst = currentLocationFromParts({ pincode: "401404" });
  const afterArea = mergeFrom("Palghar", pinFirst, {
    state: "address_collection",
    collectingField: "area",
  });
  const afterVisit = mergeFrom("Indiabulls, Flat 403", afterArea.result.current, {
    state: "address_collection",
    collectingField: "address_line",
  });
  log(
    "PIN first, then Palghar, then flat and building keeps 401404",
    pinFirst.pincode === "401404" &&
      !pinFirst.area &&
      afterArea.result.current.area === "Palghar" &&
      afterArea.result.current.pincode === "401404" &&
      afterArea.result.persist.pincode === "401404" &&
      !afterArea.result.clearedFields.includes("pincode") &&
      afterArea.result.askFor === "address_line" &&
      afterVisit.result.current.pincode === "401404" &&
      afterVisit.result.current.area === "Palghar" &&
      afterVisit.result.current.flatNumber === "403" &&
      /indiabulls/i.test(String(afterVisit.result.current.buildingName ?? "")) &&
      afterVisit.result.askFor !== "pincode" &&
      !afterVisit.result.clearedFields.includes("pincode"),
    JSON.stringify({
      afterArea: afterArea.result.current,
      areaExtract: afterArea.extracted,
      afterVisit: afterVisit.result.current,
      visitExtract: afterVisit.extracted,
      askFor: afterVisit.result.askFor,
    }),
  );

  const areaFirst = mergeFrom("पालघर", currentLocationFromParts({}), {
    state: "address_collection",
    collectingField: "area",
  });
  const areaThenPin = mergeFrom("401404", areaFirst.result.current, {
    state: "pincode_collection",
    collectingField: "pincode",
  });
  const areaThenVisit = mergeFrom("flat 403 indiabulls", areaThenPin.result.current, {
    state: "address_collection",
    collectingField: "address_line",
  });
  log(
    "area first, then PIN, then visit details keeps 401404",
    areaFirst.result.current.area === "Palghar" &&
      !areaFirst.result.current.pincode &&
      areaThenPin.result.current.pincode === "401404" &&
      areaThenVisit.result.current.pincode === "401404" &&
      areaThenVisit.result.current.flatNumber === "403" &&
      /indiabulls/i.test(String(areaThenVisit.result.current.buildingName ?? "")),
    JSON.stringify({
      area: areaFirst.result.current,
      pin: areaThenPin.result.current,
      visit: areaThenVisit.result.current,
      visitExtract: areaThenVisit.extracted,
    }),
  );

  const oneMessage = mergeFrom(
    "Indiabulls Greens, Flat 403, Palghar 401404",
    currentLocationFromParts({}),
    { state: "address_collection", collectingField: "address_line" },
  );
  log(
    "full address and PIN in one message stays Palghar 401404",
    oneMessage.result.current.area === "Palghar" &&
      oneMessage.result.current.pincode === "401404" &&
      oneMessage.result.current.flatNumber === "403" &&
      /indiabulls/i.test(String(oneMessage.result.current.buildingName ?? "")) &&
      oneMessage.result.persist.pincode !== null,
    JSON.stringify(oneMessage.result.current),
  );

  const correctedPin = mergeFrom("PIN is 401201", afterVisit.result.current, {
    state: "address_collection",
    collectingField: "address_line",
  });
  log(
    "explicit PIN correction replaces 401404",
    correctedPin.result.current.pincode === "401201" &&
      correctedPin.result.current.pincode !== "401404" &&
      correctedPin.result.replacedFields.includes("pincode"),
    JSON.stringify(correctedPin.result.current),
  );

  const alreadySent = mergeFrom("Dila ahe pincode", afterVisit.result.current, {
    state: "address_collection",
    collectingField: "address_line",
  });
  const alreadySentMr = mergeFrom("पिनकोड दिला आहे", afterVisit.result.current);
  const alreadySentHi = mergeFrom("maine pincode de diya", afterVisit.result.current);
  log(
    "already-sent PIN phrases do not ask for or clear 401404",
    alreadySent.result.changed === false &&
      alreadySent.result.current.pincode === "401404" &&
      alreadySentMr.result.current.pincode === "401404" &&
      alreadySentHi.result.current.pincode === "401404" &&
      alreadySent.result.askFor == null,
  );

  const savedBooking = afterVisit.result.current;
  const lateIcebreaker = {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              messages: [
                {
                  from: "910000000000",
                  id: "wamid.TEST_PIN_SEQUENCE",
                  timestamp: "1797359745",
                  type: "text",
                  text: { body: "Hello! I am interested in learning more about your business." },
                },
              ],
            },
          },
        ],
      },
    ],
  };
  const lateParsed = parseWhatsAppWebhook(lateIcebreaker).messages[0];
  const duplicateParsed = parseWhatsAppWebhook(lateIcebreaker).messages[0];
  const lateExtracted = extractBookingIntent(lateParsed.textBody, {
    state: "address_collection",
    collectingField: "address_line",
    knownArea: savedBooking.area,
    knownPincode: savedBooking.pincode,
  });
  const lateMerged = mergeCurrentLocation({
    current: savedBooking,
    incoming: lateExtracted,
    text: lateParsed.textBody,
    isCorrection: false,
  });
  log(
    "duplicate and delayed webhook does not clear the saved PIN",
    lateParsed.messageId === duplicateParsed.messageId &&
      isDelayedInboundText(lateParsed.timestamp, new Date(1797430254 * 1000)) &&
      !isDelayedInboundText(String(Math.floor(Date.now() / 1000)), new Date(Date.now() - 5000)) &&
      lateMerged.current.pincode === "401404" &&
      lateMerged.current.area === "Palghar" &&
      lateMerged.changed === false,
    JSON.stringify({ id: lateParsed.messageId, pin: lateMerged.current.pincode }),
  );

  console.log(`\n${passCount}/${tests.length} location-correction tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run();
