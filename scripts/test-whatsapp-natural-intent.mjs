/**
 * Deterministic WhatsApp natural-language intent tests.
 * No LLM. Covers aliases, typos, short replies, multi-field sentences,
 * yes/no, chatter, and data-preservation rules.
 */

import { extractBookingIntent, extractYesNo, looksLikeNonBookingChatter } from "../src/lib/whatsapp/intent-extract.ts";
import { classifyCustomerUtterance } from "../src/lib/whatsapp/booking-intent.ts";
import { classifyInboundMessage } from "../src/lib/whatsapp/input-classify.ts";
import { mergeAddressLine } from "../src/lib/whatsapp/address-validate.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const menu = [
  { index: 1, name: "AC Technician", id: "ac" },
  { index: 2, name: "Electrician", id: "el" },
  { index: 3, name: "Plumber", id: "pl" },
  { index: 4, name: "Carpenter", id: "ca" },
  { index: 5, name: "Motor Technician", id: "mo" },
];

const serviceOpts = { menu, state: "service_selection" };
const areaOpts = { menu, state: "address_collection", collectingField: "area" };
const pinOpts = { menu, state: "pincode_collection", collectingField: "pincode" };
const addressOpts = {
  menu,
  state: "address_collection",
  collectingField: "address_line",
  knownArea: "Palghar",
  knownPincode: "401404",
};
const confirmOpts = { menu, state: "rate_card_confirmation", phase: "awaiting_rate_confirmation" };

function utterance(text, extracted, state, phase) {
  return classifyCustomerUtterance({ text, extracted, state, phase });
}

function inbound(text, extracted, state, phase = "") {
  return classifyInboundMessage({
    text,
    state,
    phase,
    extracted,
    hasCurrentServiceId: false,
  });
}

function run() {
  const acPhrases = [
    "I need an AC guy",
    "AC repair karwana hai",
    "Mere AC mein problem hai",
    "AC technician chahiye",
    "AC kharab hai",
    "Can someone come and check my AC?",
    "मुझे AC ठीक करवाना है",
    "एसी खराब है",
    "माझा AC खराब झाला आहे",
    "AC वाला पाहिजे",
    "ac wala",
    "AC",
  ];
  for (const phrase of acPhrases) {
    const extracted = extractBookingIntent(phrase, serviceOpts);
    log(
      `natural AC → service: ${phrase}`,
      extracted.serviceName === "AC Technician" && !extracted.pincode,
      JSON.stringify(extracted),
    );
    log(
      `natural AC intent: ${phrase}`,
      utterance(phrase, extracted, "service_selection") === "service_selection",
    );
  }

  const shortAc = extractBookingIntent("ac wala", serviceOpts);
  log("short reply ac wala is AC Technician", shortAc.serviceName === "AC Technician");

  const technicianOnly = extractBookingIntent("technician", serviceOpts);
  log(
    "standalone technician is not guessed",
    technicianOnly.serviceName == null,
    JSON.stringify(technicianOnly),
  );
  log(
    "standalone technician is unknown",
    utterance("technician", technicianOnly, "service_selection") === "unknown",
  );

  const repairOnly = extractBookingIntent("repair", serviceOpts);
  log("standalone repair is not guessed", repairOnly.serviceName == null, JSON.stringify(repairOnly));

  const palgharArea = extractBookingIntent("Palghar", areaOpts);
  log("short area Palghar", palgharArea.area?.toLowerCase() === "palghar" && !palgharArea.pincode);

  const palgharMr = extractBookingIntent("मी Palghar मध्ये आहे", areaOpts);
  log(
    "Marathi Palghar sentence",
    palgharMr.area?.toLowerCase() === "palghar" && !palgharMr.pincode,
    JSON.stringify(palgharMr),
  );

  const palgharCity = extractBookingIntent("Palghar city", areaOpts);
  log("Palghar city", palgharCity.area?.toLowerCase() === "palghar" && !palgharCity.pincode);

  const nearPalghar = extractBookingIntent("near Palghar", areaOpts);
  log("near Palghar", nearPalghar.area?.toLowerCase() === "palghar" && !nearPalghar.pincode);

  const palgar = extractBookingIntent("Palgar", areaOpts);
  log("typo Palgar → Palghar", palgar.area === "Palghar" && !palgar.pincode, JSON.stringify(palgar));

  const palgharh = extractBookingIntent("Palgharh", areaOpts);
  log("typo Palgharh → Palghar", palgharh.area === "Palghar" && !palgharh.pincode, JSON.stringify(palgharh));

  const palghr = extractBookingIntent("palghr", areaOpts);
  log("typo palghr → Palghar", palghr.area === "Palghar" && !palghr.pincode, JSON.stringify(palghr));

  const palgharCaps = extractBookingIntent("PALGHAR", areaOpts);
  log("PALGHAR → Palghar", palgharCaps.area === "Palghar" && !palgharCaps.pincode, JSON.stringify(palgharCaps));

  const palgharDevanagari = extractBookingIntent("पालघर", areaOpts);
  log("पालघर → Palghar", palgharDevanagari.area === "Palghar" && !palgharDevanagari.pincode, JSON.stringify(palgharDevanagari));

  const pinOnly = extractBookingIntent("401404", pinOpts);
  log("short pincode 401404", pinOnly.pincode === "401404" && !pinOnly.invalidPincode);

  const myPin = extractBookingIntent("my pin is 401404", pinOpts);
  log("my pin is 401404", myPin.pincode === "401404");

  const pinCodeSpaced = extractBookingIntent("my pin code is 401404", pinOpts);
  log("pin code spacing", pinCodeSpaced.pincode === "401404");

  const palgharPin = extractBookingIntent("Palghar 401404", pinOpts);
  log(
    "Palghar 401404 extracts both",
    palgharPin.area?.toLowerCase() === "palghar" && palgharPin.pincode === "401404",
  );

  const fiveDigits = extractBookingIntent("12345", pinOpts);
  log(
    "12345 is invalid PIN, not a saved area",
    fiveDigits.invalidPincode === "12345" && !fiveDigits.pincode && !fiveDigits.area,
    JSON.stringify(fiveDigits),
  );

  const leadingZeroPin = extractBookingIntent("012345", pinOpts);
  log(
    "leading-zero 012345 is not a valid Indian PIN",
    !leadingZeroPin.pincode && leadingZeroPin.invalidPincode === "012345",
    JSON.stringify(leadingZeroPin),
  );

  const stay = extractBookingIntent("I stay at Indiabulls Greens, 403", addressOpts);
  log(
    "I stay at Indiabulls Greens, 403",
    stay.houseNumber === "403" && /indiabulls greens/i.test(stay.buildingName ?? ""),
    JSON.stringify(stay),
  );

  const labeled = extractBookingIntent("Flat 403, Indiabulls Greens, Palghar", addressOpts);
  log(
    "Flat 403, Indiabulls Greens, Palghar",
    labeled.houseNumber === "403" && /indiabulls greens/i.test(labeled.buildingName ?? ""),
    JSON.stringify(labeled),
  );

  const loose = extractBookingIntent("403 Indiabulls Greens Palghar", addressOpts);
  log(
    "403 Indiabulls Greens Palghar",
    loose.houseNumber === "403" && /indiabulls greens/i.test(loose.buildingName ?? ""),
    JSON.stringify(loose),
  );

  const reversed = extractBookingIntent("Indiabulls Greens, flat 403", addressOpts);
  log(
    "Indiabulls Greens, flat 403",
    reversed.houseNumber === "403" && /indiabulls greens/i.test(reversed.buildingName ?? ""),
    JSON.stringify(reversed),
  );

  const multi = extractBookingIntent("AC repair karwana hai, main Palghar mein rehti hoon", serviceOpts);
  log(
    "multi-field service + area",
    multi.serviceName === "AC Technician" && multi.area?.toLowerCase() === "palghar" && !multi.pincode,
    JSON.stringify(multi),
  );
  log(
    "multi-field service + area intent",
    utterance(multi.serviceName ? "AC repair karwana hai, main Palghar mein rehti hoon" : "", multi, "service_selection") ===
      "service_selection",
  );

  const multiPin = extractBookingIntent("AC technician chahiye, mera pin 401404 hai", serviceOpts);
  log(
    "multi-field service + PIN",
    multiPin.serviceName === "AC Technician" && multiPin.pincode === "401404",
    JSON.stringify(multiPin),
  );

  const oneShot = extractBookingIntent("Flat 403, Indiabulls Greens, Palghar, 401404", addressOpts);
  log(
    "one-shot address + area + PIN",
    oneShot.houseNumber === "403" &&
      /indiabulls greens/i.test(oneShot.buildingName ?? "") &&
      oneShot.area?.toLowerCase() === "palghar" &&
      oneShot.pincode === "401404",
    JSON.stringify(oneShot),
  );
  const merged = mergeAddressLine(null, `Flat ${oneShot.houseNumber}, ${oneShot.buildingName}`, {
    area: oneShot.area,
    pincode: oneShot.pincode,
  });
  log(
    "one-shot building name preserved in merged line",
    /indiabulls greens/i.test(merged) && /401404/.test(merged) && /403/.test(merged),
    merged,
  );

  const technican = extractBookingIntent("AC technican chahiye", serviceOpts);
  log("typo technican still maps to AC", technican.serviceName === "AC Technician");

  const yesVariants = ["yes", "yeah", "yep", "ha", "haa", "han", "हाँ", "हो", "होय", "yes please", "that's fine"];
  for (const word of yesVariants) {
    log(`yes: ${word}`, extractYesNo(word) === "yes");
  }

  log("ok is not yes by default", extractYesNo("ok") == null);
  log("okay is not yes by default", extractYesNo("okay") == null);
  log("sure is not yes by default", extractYesNo("sure") == null);
  log("ok is yes only on confirm", extractYesNo("ok", { preferConfirm: true }) === "yes");
  log("okay is yes only on confirm", extractYesNo("okay", { preferConfirm: true }) === "yes");
  log("sure is yes only on confirm", extractYesNo("sure", { preferConfirm: true }) === "yes");

  const okIdle = extractBookingIntent("ok", { state: "address_collection" });
  log("ok outside confirm is not yes", okIdle.yesNo == null);
  const okConfirm = extractBookingIntent("ok", confirmOpts);
  log("ok during rate-card confirm is yes", okConfirm.yesNo === "yes");

  const noVariants = ["no", "nope", "nah", "nahi", "नहीं", "नको", "नाही", "not now"];
  for (const word of noVariants) {
    log(`no: ${word}`, extractYesNo(word) === "no");
  }

  const chatter = [
    "hello how are you",
    "what is this",
    "I don't understand",
    "asdfgh",
    "qwerty",
    "thank you",
    "good morning",
  ];
  for (const phrase of chatter) {
    const extracted = extractBookingIntent(phrase, addressOpts);
    log(
      `chatter not saved as booking data: ${phrase}`,
      !extracted.area &&
        !extracted.pincode &&
        !extracted.addressLine &&
        !extracted.buildingName &&
        !extracted.serviceName &&
        !extracted.dateIso &&
        !extracted.slot,
      JSON.stringify(extracted),
    );
  }

  log("hello how are you is chatter", looksLikeNonBookingChatter("hello how are you"));
  log("good morning is chatter", looksLikeNonBookingChatter("good morning"));
  log("asdfgh is chatter", looksLikeNonBookingChatter("asdfgh"));

  const helloExtracted = extractBookingIntent("hello how are you", addressOpts);
  log(
    "hello how are you inbound is greeting/smalltalk/irrelevant",
    ["greeting", "smalltalk", "irrelevant", "help", "question"].includes(
      inbound("hello how are you", helloExtracted, "address_collection"),
    ),
  );
  log(
    "hello how are you utterance is greeting/unknown",
    ["greeting", "unknown"].includes(utterance("hello how are you", helloExtracted, "address_collection")),
  );

  const helpExtracted = extractBookingIntent("I don't understand", addressOpts);
  log(
    "I don't understand is help",
    utterance("I don't understand", helpExtracted, "address_collection") === "help" &&
      inbound("I don't understand", helpExtracted, "address_collection") === "help",
  );

  const questionExtracted = extractBookingIntent("what is this", addressOpts);
  log(
    "what is this stays a question, not an area",
    inbound("what is this", questionExtracted, "address_collection") === "question" &&
      !questionExtracted.area,
  );

  const knownAreaPreserved = extractBookingIntent("thank you", {
    ...addressOpts,
    knownArea: "Palghar",
    knownPincode: "401404",
  });
  log(
    "thank you does not replace known Palghar/401404",
    !knownAreaPreserved.area && !knownAreaPreserved.pincode,
  );

  const noInventedPin = extractBookingIntent("Palghar", areaOpts);
  log("area name never invents PIN", noInventedPin.area === "Palghar" && !noInventedPin.pincode);

  const ambiguous = extractBookingIntent("technician", serviceOpts);
  log(
    "ambiguous technician does not overwrite service",
    !ambiguous.serviceName && utterance("technician", ambiguous, "service_selection") === "unknown",
  );

  const cancel = extractBookingIntent("cancel the booking", { state: "date_selection" });
  log(
    "cancellation intent",
    utterance("cancel the booking", cancel, "date_selection") === "cancellation",
  );

  const reschedule = extractBookingIntent("reschedule", { state: "slot_selection" });
  log("reschedule intent", utterance("reschedule", reschedule, "slot_selection") === "reschedule");

  const payment = extractBookingIntent("payment", { state: "worker_assignment" });
  log("payment intent", utterance("payment", payment, "worker_assignment") === "payment");

  const bookingStatus = extractBookingIntent("where is my booking", { state: "worker_assignment" });
  log(
    "booking_status intent",
    utterance("where is my booking", bookingStatus, "worker_assignment") === "booking_status",
  );

  const plumber = extractBookingIntent("I need a plumber tomorrow morning", {
    menu,
    state: "service_selection",
  });
  log(
    "existing plumber + schedule still extracts",
    plumber.serviceName === "Plumber" && Boolean(plumber.dateIso) && Boolean(plumber.slot),
    JSON.stringify(plumber),
  );

  const menuOne = extractBookingIntent("1", serviceOpts);
  log("existing menu 1 still selects first service", menuOne.serviceName === "AC Technician");

  console.log(`\n${passCount}/${tests.length} natural-intent tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run();
