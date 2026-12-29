/**
 * Address-change state machine and stale out-of-service recovery tests.
 * Deterministic. No LLM. No HTTP.
 */

import { extractBookingIntent } from "../src/lib/whatsapp/intent-extract.ts";
import { parseWhatsAppWebhook } from "../src/lib/whatsapp/parser.ts";
import { isDelayedInboundText } from "../src/lib/whatsapp/conversation-inactivity.ts";
import {
  classifyCustomerIntent,
  classifyCustomerUtterance,
  looksLikeAddressNotYetProvided,
  looksLikeChangeAddress,
} from "../src/lib/whatsapp/booking-intent.ts";
import { looksLikeAddressChangeIntent } from "../src/lib/whatsapp/address-change-intent.ts";
import {
  currentLocationFromParts,
  mergeCurrentLocation,
  messageHasLocationPayload,
  nextLocationResponseKind,
  resolveServiceAreaStatus,
} from "../src/lib/whatsapp/location-correction.ts";
import { SERVICE_AREA_UNAVAILABLE } from "../src/lib/whatsapp/booking-messages.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function extract(text, extra = {}) {
  return extractBookingIntent(text, {
    state: extra.state ?? "address_collection",
    phase: extra.phase ?? "booking",
    knownArea: extra.knownArea ?? "Vasai",
    knownPincode: extra.knownPincode ?? "401201",
    collectingField: extra.collectingField ?? "pincode",
    awaitingNewLocation: extra.awaitingNewLocation ?? false,
  });
}

function intentOf(text, extracted = extract(text)) {
  return classifyCustomerIntent({
    text,
    extracted,
    state: "pincode_collection",
    phase: "booking",
    hasServiceContext: true,
  });
}

const oos = currentLocationFromParts({
  area: "Vasai",
  pincode: "401201",
});
const valid = currentLocationFromParts({
  area: "Palghar",
  pincode: "401404",
  addressLine: "Flat 403, Indiabulls Greens, Palghar, 401404",
  flatNumber: "403",
  buildingName: "Indiabulls Greens",
});

function step(text, current, awaiting = false) {
  const extracted = extract(text, {
    knownArea: current.area,
    knownPincode: current.pincode,
    awaitingNewLocation: awaiting,
  });
  const decision = nextLocationResponseKind({
    text,
    extracted,
    current,
    awaitingNewLocation: awaiting,
  });
  return { extracted, decision, intent: intentOf(text, extracted) };
}

function run() {
  console.log("WhatsApp address-change flow tests\n");

  const changePhrases = [
    "I want to change my address",
    "I gave the wrong address",
    "I want to enter my address",
    "Let me give my address",
    "I want to change the location",
    "I gave the wrong pincode",
    "I need to update my address",
    "Mla address change karaycha ahe",
    "माझा address बदलायचा आहे",
    "मला नवीन address द्यायचा आहे",
    "माझा पत्ता चुकीचा आहे",
    "मला पत्ता बदलायचा आहे",
    "मला location बदलायची आहे",
    "मी चुकीचा pincode दिला",
    "मला नवीन पत्ता द्यायचा आहे",
    "Mujhe address change karna hai",
    "Mera address galat hai",
    "address change karaycha ahe",
  ];
  for (const phrase of changePhrases) {
    const extracted = extract(phrase);
    log(
      `H: change-address intent: ${phrase}`,
      looksLikeChangeAddress(phrase) &&
        looksLikeAddressChangeIntent(phrase) &&
        intentOf(phrase, extracted) === "CHANGE_ADDRESS" &&
        !extracted.area &&
        !extracted.pincode,
      JSON.stringify({ intent: intentOf(phrase, extracted), extracted }),
    );
  }

  const notYetPhrases = [
    "I haven't given my address yet",
    "I didn't give my address",
    "I have not provided address",
    "Me mi ajun address dilach nahi",
    "मी अजून address दिलाच नाही",
    "मी अजून पत्ता दिला नाही",
    "मैंने अभी address नहीं दिया",
  ];
  for (const phrase of notYetPhrases) {
    const extracted = extract(phrase);
    log(
      `H/D: address-not-yet: ${phrase}`,
      looksLikeAddressNotYetProvided(phrase) &&
        intentOf(phrase, extracted) === "ADDRESS_NOT_YET_PROVIDED" &&
        !extracted.area &&
        extracted.area !== "Anhi" &&
        extracted.area !== "Nahi",
      JSON.stringify({ intent: intentOf(phrase, extracted), extracted }),
    );
  }

  const first = step("401404", oos, false);
  log(
    "A1: 401404 after OOS revalidates instead of trapping",
    first.decision.kind === "continue_booking" || first.decision.kind === "ask_area",
    JSON.stringify(first.decision),
  );
  log(
    "A1 status is not stale outside",
    first.decision.status !== "outside",
    first.decision.status,
  );

  const change = step("Mla address change karaycha ahe", oos, true);
  log(
    "A2: Mla address change karaycha ahe → ask new location",
    change.intent === "CHANGE_ADDRESS" &&
      change.decision.kind === "ask_new_location" &&
      !change.extracted.area,
    JSON.stringify({ intent: change.intent, kind: change.decision.kind, extracted: change.extracted }),
  );

  const notYet = step("Me mi ajun address dilach nahi", oos, true);
  log(
    "A3: dilach nahi is not area Anhi",
    notYet.intent === "ADDRESS_NOT_YET_PROVIDED" &&
      !notYet.extracted.area &&
      notYet.decision.kind === "ask_new_location",
    JSON.stringify({ intent: notYet.intent, extracted: notYet.extracted, kind: notYet.decision.kind }),
  );

  const palghar = step("Palghar", oos, true);
  log(
    "A4: Palghar updates area and clears stale OOS PIN",
    palghar.decision.next.area === "Palghar" &&
      !palghar.decision.next.pincode &&
      palghar.decision.status === "incomplete" &&
      palghar.decision.kind === "ask_pincode",
    JSON.stringify(palghar.decision),
  );

  const afterPalghar = currentLocationFromParts({
    area: "Palghar",
    pincode: null,
  });
  const pinAgain = step("401404", afterPalghar, false);
  log(
    "A5: Palghar 401404 fresh validation is in service",
    pinAgain.decision.status === "valid" &&
      pinAgain.decision.kind === "continue_booking" &&
      pinAgain.decision.next.pincode === "401404" &&
      pinAgain.decision.kind !== "out_of_service",
    JSON.stringify(pinAgain.decision),
  );

  const oosReply = SERVICE_AREA_UNAVAILABLE.en;
  log(
    "A6: stale OOS text is not the Palghar/401404 reply kind",
    palghar.decision.kind !== "out_of_service" &&
      pinAgain.decision.kind !== "out_of_service" &&
      oosReply.includes("not started our services"),
  );

  const bChange = step("I want to change my address", oos);
  const bLoc = step("Palghar 401404", oos, true);
  log(
    "B: OOS → address change → valid location",
    bChange.decision.kind === "ask_new_location" &&
      bLoc.decision.status === "valid" &&
      bLoc.decision.kind === "continue_booking" &&
      bLoc.decision.next.area === "Palghar" &&
      bLoc.decision.next.pincode === "401404",
    JSON.stringify({ change: bChange.decision.kind, loc: bLoc.decision }),
  );

  const cInvalid = step("400001", oos, true);
  const cValid = step("Palghar 401404", cInvalid.decision.next, true);
  log(
    "C: OOS → address change → invalid → valid",
    cInvalid.decision.kind === "out_of_service" &&
      cValid.decision.kind === "continue_booking" &&
      cValid.decision.status === "valid",
    JSON.stringify({ invalid: cInvalid.decision.kind, valid: cValid.decision.kind }),
  );

  const d = step("I haven't given my address yet", oos);
  const dAddr = step("Palghar 401404", oos, true);
  log(
    "D: OOS → I haven't given address yet → address",
    d.decision.kind === "ask_new_location" &&
      !d.extracted.area &&
      dAddr.decision.kind === "continue_booking",
    JSON.stringify({ d: d.decision, extracted: d.extracted }),
  );

  const hi = step("Hi", oos, false);
  log(
    "E: OOS → Hi → recovery, not stale OOS",
    hi.decision.kind === "oos_recovery" &&
      hi.decision.intent === "GREETING" &&
      hi.decision.kind !== "out_of_service",
    JSON.stringify(hi.decision),
  );

  const f = step("I want to change my address", valid);
  const fNext = step("Palghar 401404", valid, true);
  log(
    "F: valid → address change → same/different valid location",
    f.decision.kind === "ask_new_location" &&
      fNext.decision.status === "valid" &&
      fNext.decision.kind === "continue_booking",
    JSON.stringify({ f: f.decision.kind, next: fNext.decision }),
  );

  const g = step("I want to change my address", valid);
  const gOos = step("400001", valid, true);
  log(
    "G: valid → address change → out-of-service location",
    g.decision.kind === "ask_new_location" &&
      gOos.decision.kind === "out_of_service" &&
      gOos.decision.next.pincode === "400001",
    JSON.stringify(gOos.decision),
  );

  log(
    "H already covered by EN/HI/MR/transliterated phrase loops",
    changePhrases.length + notYetPhrases.length >= 20,
  );

  const random = step("what is the weather tomorrow", oos, true);
  log(
    "I: random message during address-change waits, does not save area",
    random.decision.kind === "keep_waiting" &&
      !random.extracted.area &&
      random.decision.next.area === "Vasai",
    JSON.stringify({ kind: random.decision.kind, extracted: random.extracted }),
  );

  const j1 = step("Mla address change karaycha ahe", oos);
  const j2 = step("I want to change my address", oos, true);
  const j3 = step("मला पत्ता बदलायचा आहे", oos, true);
  log(
    "J: repeated address-change messages stay in waiting",
    j1.decision.kind === "ask_new_location" &&
      j2.decision.kind === "ask_new_location" &&
      j3.decision.kind === "ask_new_location",
    JSON.stringify([j1.decision.kind, j2.decision.kind, j3.decision.kind]),
  );

  const merged = mergeCurrentLocation({
    current: oos,
    incoming: extract("Palghar"),
    text: "Palghar",
    isCorrection: true,
  });
  log(
    "revalidate: Palghar after OOS clears PIN and is not outside",
    merged.current.area === "Palghar" &&
      !merged.current.pincode &&
      merged.current.serviceAreaStatus === "incomplete" &&
      merged.outsideServiceArea === false,
    JSON.stringify(merged.current),
  );

  const revalidated = resolveServiceAreaStatus({
    area: "Palghar",
    pincode: "401404",
  });
  log("revalidate: Palghar 401404 is valid", revalidated === "valid", revalidated);

  const utterance = classifyCustomerUtterance({
    text: "Mla address change karaycha ahe",
    extracted: extract("Mla address change karaycha ahe"),
    state: "pincode_collection",
  });
  log(
    "utterance address_change for transliterated Marathi",
    utterance === "address_change",
    utterance,
  );

  const mazaPin = extract("Actually maza PIN 410501 aahe.", {
    knownArea: "Palghar",
    knownPincode: "401404",
    collectingField: "address_line",
  });
  const afterMaza = mergeCurrentLocation({
    current: currentLocationFromParts({
      area: "Palghar",
      pincode: "401404",
      flatNumber: "402",
      buildingName: "Sai Residency",
    }),
    incoming: mazaPin,
    text: "Actually maza PIN 410501 aahe.",
    isCorrection: true,
  });
  log(
    "maza PIN 410501 is not area Maza and stays out of service",
    mazaPin.pincode === "410501" &&
      String(mazaPin.area ?? "").toLowerCase() !== "maza" &&
      String(afterMaza.current.area ?? "").toLowerCase() !== "maza" &&
      resolveServiceAreaStatus({ pincode: "410501" }) === "outside",
    JSON.stringify({ extracted: mazaPin, next: afterMaza.current }),
  );

  const savedPalghar = currentLocationFromParts({
    area: "Palghar",
    pincode: "401404",
    addressLine: "Flat 403, Indiabulls Greens, Palghar, 401404",
    flatNumber: "403",
    buildingName: "Indiabulls Greens",
  });
  const icebreakers = [
    ["en", "Hello! I am interested in learning more about your business."],
    ["mr", "नमस्कार! मला तुमच्या business बद्दल अधिक जाणून घ्यायचे आहे."],
    ["hi", "Hello, mujhe aapke business ke baare mein jaanna hai"],
  ];
  for (const [lang, phrase] of icebreakers) {
    const extracted = extract(phrase, {
      state: "worker_assignment",
      phase: "worker_matching_pending",
      knownArea: "Palghar",
      knownPincode: "401404",
      collectingField: null,
    });
    const merged = mergeCurrentLocation({
      current: savedPalghar,
      incoming: { ...extracted, area: extracted.area ?? "Business" },
      text: phrase,
      isCorrection: true,
    });
    log(
      `${lang}: icebreaker does not become locality Business`,
      !extracted.area &&
        !extracted.pincode &&
        !extracted.isCorrection &&
        merged.changed === false &&
        merged.current.area === "Palghar" &&
        merged.current.pincode === "401404" &&
        merged.askFor == null,
      JSON.stringify({ extracted, area: merged.current.area, pin: merged.current.pincode, askFor: merged.askFor }),
    );
  }

  const alreadyPin = [
    ["en", "I already sent the pincode"],
    ["mr", "पिनकोड दिला आहे"],
    ["hi", "Dila ahe pincode"],
  ];
  for (const [lang, phrase] of alreadyPin) {
    const extracted = extract(phrase, {
      state: "pincode_collection",
      phase: "booking",
      knownArea: "Palghar",
      knownPincode: "401404",
      collectingField: "pincode",
    });
    const merged = mergeCurrentLocation({
      current: savedPalghar,
      incoming: extracted,
      text: phrase,
      isCorrection: false,
    });
    log(
      `${lang}: already-sent PIN keeps Palghar 401404`,
      !extracted.area &&
        !extracted.pincode &&
        !extracted.invalidPincode &&
        merged.changed === false &&
        merged.current.area === "Palghar" &&
        merged.current.pincode === "401404" &&
        merged.askFor == null,
      JSON.stringify({ extracted, pin: merged.current.pincode, askFor: merged.askFor }),
    );
  }

  const stillPalghar = extract("Palghar 401404", {
    state: "worker_assignment",
    knownArea: "Palghar",
    knownPincode: "401404",
  });
  log(
    "real Palghar 401404 is still a location",
    stillPalghar.area === "Palghar" && stillPalghar.pincode === "401404",
    JSON.stringify(stillPalghar),
  );

  const rateCardAcceptedAt = new Date(1797430254 * 1000);
  const icebreakerPayload = {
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
                  id: "wamid.TEST_ICEBREAKER",
                  timestamp: "1797359745",
                  type: "text",
                  text: {
                    body: "Hello! I am interested in learning more about your business.",
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  };
  const icebreakerMessage = parseWhatsAppWebhook(icebreakerPayload).messages[0];
  const bookingOpts = {
    state: "worker_assignment",
    phase: "worker_matching_pending",
    knownArea: "Palghar",
    knownPincode: "401404",
    collectingField: null,
  };
  const iceExtracted = extract(icebreakerMessage.textBody, bookingOpts);
  const iceMerged = mergeCurrentLocation({
    current: savedPalghar,
    incoming: iceExtracted,
    text: icebreakerMessage.textBody,
    isCorrection: Boolean(iceExtracted.isCorrection),
  });
  const alreadyExtracted = extract("Dila ahe pincode", {
    ...bookingOpts,
    state: "pincode_collection",
    collectingField: "pincode",
  });
  const alreadyMerged = mergeCurrentLocation({
    current: iceMerged.current,
    incoming: alreadyExtracted,
    text: "Dila ahe pincode",
    isCorrection: false,
  });
  log(
    "webhook sequence: late icebreaker then Dila ahe keeps Palghar 401404",
    icebreakerMessage.type === "text" &&
      icebreakerMessage.textBody ===
        "Hello! I am interested in learning more about your business." &&
      isDelayedInboundText(icebreakerMessage.timestamp, rateCardAcceptedAt) &&
      !messageHasLocationPayload(iceExtracted) &&
      !iceExtracted.area &&
      iceMerged.current.area === "Palghar" &&
      iceMerged.current.pincode === "401404" &&
      iceMerged.changed === false &&
      alreadyMerged.current.area === "Palghar" &&
      alreadyMerged.current.pincode === "401404" &&
      alreadyMerged.changed === false,
    JSON.stringify({
      type: icebreakerMessage.type,
      delayed: isDelayedInboundText(icebreakerMessage.timestamp, rateCardAcceptedAt),
      area: alreadyMerged.current.area,
      pin: alreadyMerged.current.pincode,
    }),
  );
  log(
    "live Hi is not treated as a delayed webhook",
    isDelayedInboundText("1797429908", new Date(1797429908 * 1000 - 5000)) === false,
  );

  const failed = tests.filter((t) => !t.ok);
  console.log(`\n${passCount}/${tests.length} passed`);
  if (failed.length) {
    console.log("Failures:");
    for (const item of failed) console.log(` - ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
    process.exitCode = 1;
  }
}

run();
