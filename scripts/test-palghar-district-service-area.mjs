/**
 * Palghar CITY service-area and language-copy tests.
 *
 * Usage: npm run test:palghar:district
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  getPalgharServiceAreaMeta,
  isHomigoServiceAreaPincode,
  lookupPincodeDirectory,
  validateMaharashtraPincode,
} from "../src/lib/whatsapp/pincode-validate.ts";
import { SERVICE_AREA_UNAVAILABLE } from "../src/lib/whatsapp/booking-messages.ts";
import { computeMissingBookingFields } from "../src/lib/whatsapp/booking-context.ts";
import { todayIso } from "../src/lib/whatsapp/slots.ts";
import {
  LANGUAGE_CONFIRMATION,
  LANGUAGE_SELECTION_PROMPT,
  ONBOARDING_WELCOME_WITH_LANGUAGE,
  parseLanguageSelection,
} from "../src/lib/whatsapp/messages.ts";
import { hasConfirmedLanguage } from "../src/lib/whatsapp/fsm-guards.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function persistRule(extracted) {
  const pin = extracted.pincode
    ? validateMaharashtraPincode(extracted.pincode)
    : { valid: true, reason: "ok" };
  if (extracted.pincode && !pin.valid) return { persistPin: false };
  if (extracted.pincode && pin.valid && !isHomigoServiceAreaPincode(extracted.pincode)) {
    return { persistPin: false };
  }
  return { persistPin: Boolean(extracted.pincode) };
}

function run() {
  console.log("Palghar city service-area and language tests\n");

  const file = JSON.parse(
    readFileSync(resolve(process.cwd(), "data/palghar-service-pincodes.json"), "utf8"),
  );
  const meta = getPalgharServiceAreaMeta();
  const uniquePins = [...new Set(file.pincodes)];

  log(
    "0. Dataset is Palghar city only, not district or 401 prefix",
    file.scope === "city" &&
      file.city === "Palghar" &&
      uniquePins.length === 1 &&
      uniquePins[0] === "401404" &&
      meta.pinCount === 1 &&
      !file.pincodes.includes("401201") &&
      !file.pincodes.includes("421303"),
    `count=${uniquePins.length}`,
  );

  log(
    "1. Valid Palghar-city PIN 401404 is accepted",
    isHomigoServiceAreaPincode("401404") === true &&
      lookupPincodeDirectory("401404")?.district === "Palghar" &&
      persistRule({ pincode: "401404" }).persistPin === true,
  );

  log(
    "2. Palghar district PIN outside the city is rejected",
    isHomigoServiceAreaPincode("401201") === false &&
      isHomigoServiceAreaPincode("421303") === false &&
      isHomigoServiceAreaPincode("401602") === false &&
      persistRule({ pincode: "401201" }).persistPin === false &&
      persistRule({ pincode: "421303" }).persistPin === false,
  );

  log(
    "3. Another Maharashtra city PIN is rejected",
    validateMaharashtraPincode("400001").valid === true &&
      isHomigoServiceAreaPincode("400001") === false &&
      persistRule({ pincode: "400001" }).persistPin === false,
  );

  log(
    "4. Non-Maharashtra PIN is rejected and not saved",
    validateMaharashtraPincode("560001").reason === "not_maharashtra" &&
      persistRule({ pincode: "560001" }).persistPin === false,
  );

  log(
    "5. Invalid or junk PIN is rejected and not saved",
    validateMaharashtraPincode("123456").reason === "invalid_format" &&
      validateMaharashtraPincode("41100").reason === "invalid_format" &&
      persistRule({ pincode: "123456" }).persistPin === false,
  );

  log(
    "6. Rejected PIN is not persisted",
    persistRule({ area: "Palghar", pincode: "410221" }).persistPin === false &&
      persistRule({ area: "Vasai", pincode: "401201" }).persistPin === false,
  );

  const missingAfterReject = computeMissingBookingFields({
    ctx: {
      service_id: "svc-1",
      service_name: "Plumber",
      service_date: todayIso(),
      preferred_time_slot: "16:00-18:00",
    },
    customer: {
      id: "cust-1",
      name: "919999000001",
      mobile: "919999000001",
      area: "Palghar",
      pincode: "401201",
      address_line: "pending",
      landmark: null,
      flat_number: null,
      building_name: null,
    },
  });
  log(
    "6b. Rejected PIN stays a missing pincode field; service stays selected",
    missingAfterReject.includes("pincode") && !missingAfterReject.includes("service"),
    missingAfterReject.join(","),
  );

  log(
    "7. English selected uses English out-of-service copy only",
    SERVICE_AREA_UNAVAILABLE.en ===
      "Sorry, we have not started our services in your area yet. We will be available soon. Thank you." &&
      !SERVICE_AREA_UNAVAILABLE.en.includes("😊") &&
      !/[अ-ह]/.test(SERVICE_AREA_UNAVAILABLE.en),
  );

  log(
    "8. Hindi selected uses Hindi out-of-service copy only",
    SERVICE_AREA_UNAVAILABLE.hi ===
      "क्षमा करें, हमने अभी आपके क्षेत्र में अपनी सेवाएं शुरू नहीं की हैं। हम जल्द ही उपलब्ध होंगे। धन्यवाद।" &&
      SERVICE_AREA_UNAVAILABLE.hi !== SERVICE_AREA_UNAVAILABLE.en,
  );

  log(
    "9. Marathi selected uses Marathi out-of-service copy only",
    SERVICE_AREA_UNAVAILABLE.mr ===
      "क्षमस्व, आम्ही अजून तुमच्या परिसरात सेवा सुरू केलेली नाही. आम्ही लवकरच सेवा सुरू करू. धन्यवाद." &&
      SERVICE_AREA_UNAVAILABLE.mr !== SERVICE_AREA_UNAVAILABLE.en,
  );

  log(
    "10. Language does not switch from PIN or address text",
    parseLanguageSelection("401404") === null &&
      parseLanguageSelection("Palghar") === null &&
      parseLanguageSelection("Plumber") === null &&
      parseLanguageSelection("3") === "en" &&
      parseLanguageSelection("1") === "mr" &&
      parseLanguageSelection("2") === "hi",
  );
  log(
    "10b. Confirmed language stays confirmed during booking states",
    hasConfirmedLanguage(
      { preferred_language: "hi", source: "whatsapp", area: "Palghar", pincode: "401404", address_line: "pending" },
      { state: "pincode_collection", preferred_language: "hi", context: { language_confirmed_at: "2026-01-01T00:00:00.000Z" } },
    ) === true &&
      hasConfirmedLanguage(
        { preferred_language: "en", source: "whatsapp", area: "pending", pincode: "pending", address_line: "pending" },
        { state: "language_selection", preferred_language: "en", context: {} },
      ) === false,
  );

  log(
    "11. Out-of-service response is only the configured language message",
    SERVICE_AREA_UNAVAILABLE.en.split("\n").length === 1 &&
      !SERVICE_AREA_UNAVAILABLE.en.toLowerCase().includes("plumber") &&
      !SERVICE_AREA_UNAVAILABLE.en.toLowerCase().includes("vasai") &&
      !SERVICE_AREA_UNAVAILABLE.hi.includes("😊") &&
      !SERVICE_AREA_UNAVAILABLE.mr.includes("😊"),
  );

  log(
    "12. First greeting is English and does not mix languages in the instruction",
    ONBOARDING_WELCOME_WITH_LANGUAGE.startsWith("Welcome to Homigo!") &&
      LANGUAGE_SELECTION_PROMPT.includes("Please select your preferred language") &&
      LANGUAGE_CONFIRMATION.en === "Your language is set to English." &&
      LANGUAGE_CONFIRMATION.hi === "आपकी भाषा हिंदी चुन ली गई है।" &&
      LANGUAGE_CONFIRMATION.mr === "तुमची भाषा मराठी निवडली आहे.",
  );

  const flowSrc = readFileSync(resolve(process.cwd(), "src/lib/whatsapp/booking-flow.ts"), "utf8");
  log(
    "13. Out-of-service pincode path sends SERVICE_AREA_UNAVAILABLE without a prefix",
    flowSrc.includes("async function sendCurrentOutOfService") &&
      flowSrc.includes("SERVICE_AREA_UNAVAILABLE[input.lang]") &&
      flowSrc.includes("if (mayValidateServiceArea && applied.outsideServiceArea)") &&
      flowSrc.includes("return sendCurrentOutOfService") &&
      !flowSrc.includes("joinAck(prefix, SERVICE_AREA_UNAVAILABLE") &&
      !flowSrc.includes("joinAck(applied.ack, SERVICE_AREA_UNAVAILABLE"),
  );

  console.log(`\n${passCount}/${tests.length} Palghar city / language tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run();
