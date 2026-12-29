/**
 * Google Form worker-import field mapping. No database, form submit, or import.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-worker-import-fields.mjs
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

import { buildExistingGoogleFormWorkerProfileUpdate } from "../src/lib/workers/google-form-existing-update.ts";
import { documentUrlsFromImportInput } from "../src/lib/workers/documents.ts";
import {
  canonicalGoogleFormFieldKey,
  canonicalGoogleFormServiceName,
  googleFormPayloadToImportInput,
} from "../src/lib/workers/import-fields.ts";
import { validateImportWorkerInput } from "../src/lib/workers/import-validation.ts";
import { normalizeIndianMobile } from "../src/lib/workers/mobile-normalize.ts";
import { HOMIGO_WHATSAPP_MENU_DISPLAY_NAMES } from "../src/lib/whatsapp/homigo-services.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function basePayload(overrides = {}) {
  return {
    "Mobile Number": "9000000001",
    Gender: "Male",
    "Service Type": "Carpenter",
    Qualification: "Diploma",
    "Experience Years": "2",
    Area: "palghar",
    Pincode: "401404",
    preferred_timing: "Full Day",
    "Full Address": "palghar, vada",
    ...overrides,
  };
}

function mappedName(payload) {
  return googleFormPayloadToImportInput(payload).fullName;
}

log(
  "Full Name maps to the worker name",
  mappedName(basePayload({ "Full Name": "Ada Worker" })) === "Ada Worker",
);

log(
  "Full Name with a trailing newline maps to the worker name",
  mappedName(basePayload({ "Full Name\n": "Ada Worker" })) === "Ada Worker",
);

log(
  "Full Name with trailing spaces maps to the worker name",
  mappedName(basePayload({ "Full Name  ": "Ada Worker" })) === "Ada Worker",
);

log(
  "existing alias Full name still maps",
  mappedName(basePayload({ "Full name": "Ada Worker" })) === "Ada Worker",
);

log(
  "existing alias full_name still maps",
  mappedName(basePayload({ full_name: "Ada Worker" })) === "Ada Worker",
);

log(
  "existing alias Name still maps",
  mappedName(basePayload({ Name: "Ada Worker" })) === "Ada Worker",
);

log(
  "older y b key maps only to the worker name",
  mappedName(basePayload({ "y b": "Ada Worker" })) === "Ada Worker" &&
    googleFormPayloadToImportInput(basePayload({ "y b": "Ada Worker" })).area ===
      "palghar",
);

log(
  "y b with a trailing newline still maps to the worker name",
  mappedName(basePayload({ "y b\n": "Ada Worker" })) === "Ada Worker",
);

log(
  "an unrelated key is not treated as the worker name",
  mappedName(basePayload({ "y b notes": "Ada Worker", Area: "palghar" })) === "",
);

const missing = googleFormPayloadToImportInput(basePayload());
const missingValidation = validateImportWorkerInput(missing);
log(
  "missing full name stays empty and keeps the existing validation message",
  missing.fullName === "" &&
    missingValidation.ok === false &&
    missingValidation.message === "Required — enter full name.",
);

const canonicalWins = mappedName(
  basePayload({
    "Full Name": "Canonical Name",
    "Full Name\n": "Newline Name",
  }),
);
log(
  "an exact Full Name value wins over the newline variant",
  canonicalWins === "Canonical Name",
);

const mappedLocation = googleFormPayloadToImportInput(
  basePayload({
    "Full Name": "Ada Worker",
    Area: "palghar",
    Pincode: "401404",
    "Full Address": "palghar, vada",
  }),
);
log(
  "Pincode 401404 maps from the Google Form payload",
  mappedLocation.pincode === "401404",
);
log(
  "Area palghar and Full Address map from the Google Form payload",
  mappedLocation.area === "palghar" &&
    mappedLocation.address === "palghar, vada",
);

const newlinePincode = googleFormPayloadToImportInput(
  basePayload({
    "Full Name": "Ada Worker",
    "Pincode\n": "401404",
  }),
);
log(
  "Pincode with a trailing newline still maps to 401404",
  newlinePincode.pincode === "401404",
);

const numericPincode = googleFormPayloadToImportInput(
  basePayload({
    "Full Name": "Ada Worker",
    Pincode: 401404,
  }),
);
log(
  "a numeric Pincode maps to 401404",
  numericPincode.pincode === "401404",
);

const validPincode = validateImportWorkerInput(mappedLocation);
log(
  "Pincode 401404 passes existing import validation",
  validPincode.ok === true,
);

const invalidPincode = validateImportWorkerInput(
  googleFormPayloadToImportInput(
    basePayload({
      "Full Name": "Ada Worker",
      Pincode: "40140",
    }),
  ),
);
log(
  "an invalid pincode keeps the existing validation message",
  invalidPincode.ok === false &&
    invalidPincode.message === "Pincode must be exactly 6 digits.",
);

const locationUpdate = buildExistingGoogleFormWorkerProfileUpdate(mappedLocation);
log(
  "existing-worker profile update saves pincode, area, and address",
  locationUpdate.pincode === "401404" &&
    locationUpdate.area === "palghar" &&
    locationUpdate.address_line === "palghar, vada",
);

log(
  "canonical key mapping trims newlines and ignores capitalization",
  canonicalGoogleFormFieldKey("Full Name\n") === "Full Name" &&
    canonicalGoogleFormFieldKey(" address proof upload ") ===
      "Address Proof Upload" &&
    canonicalGoogleFormFieldKey("PREFERRED_TIMING") === "Preferred Timing",
);

const liveShape = googleFormPayloadToImportInput({
  "Full Name\n": "shra yog bhotkar",
  "Mobile Number": "9000000001",
  Gender: "Male",
  "Service Type": "Carpenter",
  Qualification: "Diploma",
  "Experience Years": "2",
  Area: "palghar",
  Pincode: "401404",
  preferred_timing: "Full Day",
  "Full Address": "palghar, vada",
  "Address proof upload": "https://drive.google.com/file/d/example-proof/view",
});
log(
  "saved-style payload maps name, timing, and address proof",
  liveShape.fullName === "shra yog bhotkar" &&
    liveShape.preferredTimings.includes("Full Day") &&
    liveShape.addressProofUrl ===
      "https://drive.google.com/file/d/example-proof/view",
);
log(
  "saved-style payload now passes existing import validation",
  validateImportWorkerInput(liveShape).ok === true,
);
log(
  "address proof upload becomes a new-worker address_proof document",
  documentUrlsFromImportInput(liveShape).some(
    (row) =>
      row.documentType === "address_proof" &&
      row.fileUrl === "https://drive.google.com/file/d/example-proof/view",
  ),
);

const mixedCaseDocs = googleFormPayloadToImportInput(
  basePayload({
    "Full Name": "Ada Worker",
    "aadhaar upload": "https://drive.google.com/file/d/aadhaar/view",
    "PHOTO UPLOAD": "https://drive.google.com/file/d/photo/view",
    "police verification upload":
      "https://drive.google.com/file/d/police/view",
    "certificate document upload":
      "https://drive.google.com/file/d/certificate/view",
  }),
);
log(
  "document upload aliases map across capitalization differences",
  mixedCaseDocs.aadhaarUrl === "https://drive.google.com/file/d/aadhaar/view" &&
    mixedCaseDocs.photoUrl === "https://drive.google.com/file/d/photo/view" &&
    mixedCaseDocs.policeVerificationUrl ===
      "https://drive.google.com/file/d/police/view" &&
    mixedCaseDocs.certificateUrl ===
      "https://drive.google.com/file/d/certificate/view",
);

log(
  "AC Installation/ Repair maps to AC Technician",
  canonicalGoogleFormServiceName("AC Installation/ Repair") ===
    "AC Technician" &&
    googleFormPayloadToImportInput(
      basePayload({
        "Full Name": "Ada Worker",
        "Service Type": "AC Installation/ Repair, Carpenter",
      }),
    ).services.join(",") === "Ac Technician,Carpenter",
);

log(
  "Geyser Service & Repair stays a separate catalog service and is not mapped to Plumber",
  canonicalGoogleFormServiceName("Geyser Service & Repair") ===
    "Geyser Service & Repair" &&
    googleFormPayloadToImportInput(
      basePayload({
        "Full Name": "Ada Worker",
        "Service Type": "Geyser Service & Repair",
      }),
    ).services.join(",") === "Geyser Service & Repair",
);

log(
  "all six existing catalog services keep their names",
  googleFormPayloadToImportInput(
    basePayload({
      "Full Name": "Ada Worker",
      "Service Type":
        "Electrician, Plumber, AC Technician, House Cleaning, Carpenter, Motor Technician",
    }),
  ).services.join(",") ===
    "Electrician,Plumber,Ac Technician,House Cleaning,Carpenter,Motor Technician",
);

log(
  "AC Installation spacing variants still map to AC Technician",
  canonicalGoogleFormServiceName("AC Installation/Repair") === "AC Technician" &&
    canonicalGoogleFormServiceName("AC Installation / Repair") ===
      "AC Technician",
);

const numericArea = validateImportWorkerInput(
  googleFormPayloadToImportInput(
    basePayload({
      "Full Name": "Ada Worker",
      Area: "4",
    }),
  ),
);
log(
  "numeric-only Area values such as 4 are rejected",
  numericArea.ok === false &&
    numericArea.message === "Area must be a place name, not only numbers.",
);

const textArea = validateImportWorkerInput(
  googleFormPayloadToImportInput(
    basePayload({
      "Full Name": "Ada Worker",
      Area: "palghar",
    }),
  ),
);
log("text Area palghar is accepted", textArea.ok === true);

const plus91Mapped = googleFormPayloadToImportInput(
  basePayload({
    "Full Name": "Ada Worker",
    "Mobile Number": "+91 90000-00001",
  }),
);
log(
  "Google Form mobile +91 90000-00001 normalizes to 10 digits",
  plus91Mapped.mobile === "9000000001" &&
    validateImportWorkerInput(plus91Mapped).ok === true &&
    normalizeIndianMobile("91 9000000001") === "9000000001",
);

log(
  "WhatsApp customer booking menu matches the six Google Form options",
  HOMIGO_WHATSAPP_MENU_DISPLAY_NAMES.join(",") ===
    "Plumber,Electrician,AC Installation / Repair,Carpenter,Geyser Service & Repair,Other" &&
    !HOMIGO_WHATSAPP_MENU_DISPLAY_NAMES.includes("Motor Technician"),
);

log(
  "unrelated y b notes key is still not treated as the worker name",
  mappedName(basePayload({ "y b notes": "Ada Worker" })) === "",
);

const script = readFileSync(
  resolve("scripts/google-form-worker-import.gs"),
  "utf8",
);
const sandbox = {
  FormApp: { ItemType: { FILE_UPLOAD: "FILE_UPLOAD" } },
  Logger: { log() {} },
};
vm.createContext(sandbox);
vm.runInContext(script, sandbox);

function formResponse(title, value) {
  return {
    getItemResponses() {
      return [
        {
          getItem() {
            return {
              getTitle() {
                return title;
              },
              getType() {
                return "TEXT";
              },
            };
          },
          getResponse() {
            return value;
          },
        },
      ];
    },
  };
}

const newlinePayload = sandbox.buildPayloadFromResponse_(
  formResponse("Full Name\n", "Ada Worker"),
);
log(
  "Apps Script trims a newline title before FORM_FIELD_KEYS lookup",
  newlinePayload["Full Name"] === "Ada Worker" &&
    newlinePayload["Full Name\n"] === undefined,
);

const legacyPayload = sandbox.buildPayloadFromResponse_(
  formResponse("y b", "Legacy Worker"),
);
log(
  "Apps Script maps the older y b title to Full Name",
  legacyPayload["Full Name"] === "Legacy Worker" &&
    legacyPayload["y b"] === undefined,
);

const sheetPayload = sandbox.buildPayloadFromEvent_({
  namedValues: {
    "Full Name\n": ["Sheet Worker"],
    "Mobile Number": ["9000000001"],
  },
});
log(
  "spreadsheet submit trims the title before FORM_FIELD_KEYS lookup",
  sheetPayload["Full Name"] === "Sheet Worker" &&
    sheetPayload["Full Name\n"] === undefined,
);

const addressProofPayload = sandbox.buildPayloadFromResponse_(
  formResponse("Address proof upload", "https://drive.google.com/file/d/proof/view"),
);
log(
  "Apps Script maps Address proof upload to Address Proof Upload",
  addressProofPayload["Address Proof Upload"] ===
    "https://drive.google.com/file/d/proof/view" &&
    addressProofPayload["Address proof upload"] === undefined,
);

const mixedCaseTitlePayload = sandbox.buildPayloadFromResponse_(
  formResponse("full name", "Ada Worker"),
);
log(
  "Apps Script maps a lowercase Full Name title",
  mixedCaseTitlePayload["Full Name"] === "Ada Worker",
);

const timingPayload = sandbox.buildPayloadFromResponse_(
  formResponse("preferred_timing", "Full Day"),
);
log(
  "Apps Script maps preferred_timing to Preferred Timing",
  timingPayload["Preferred Timing"] === "Full Day" &&
    timingPayload.preferred_timing === undefined,
);

const timestampPayload = sandbox.buildPayloadFromEvent_({
  namedValues: {
    Timestamp: ["2026-12-24 23:49:38"],
    "Full Name\n": ["Sheet Worker"],
    "Address proof upload": ["https://drive.google.com/file/d/proof/view"],
    preferred_timing: ["Full Day"],
    "Service Type": ["AC Installation/ Repair, Carpenter"],
  },
});
log(
  "spreadsheet submit skips Timestamp and maps live titles",
  timestampPayload.Timestamp === undefined &&
    timestampPayload["Full Name"] === "Sheet Worker" &&
    timestampPayload["Address Proof Upload"] ===
      "https://drive.google.com/file/d/proof/view" &&
    timestampPayload["Preferred Timing"] === "Full Day" &&
    timestampPayload["Service Type"] === "AC Technician, Carpenter",
);

function multiFormResponse(entries) {
  return {
    getItemResponses() {
      return entries.map(function (entry) {
        return {
          getItem() {
            return {
              getTitle() {
                return entry.title;
              },
              getType() {
                return entry.type || "TEXT";
              },
            };
          },
          getResponse() {
            return entry.value;
          },
        };
      });
    },
  };
}

const newWorkerScriptPayload = sandbox.buildPayloadFromResponse_(
  multiFormResponse([
    { title: "Full Name\n", value: "New Worker" },
    { title: "Mobile Number", value: "9000000002" },
    { title: "Gender", value: "Male" },
    { title: "Service Type", value: ["Electrician", "AC Installation/ Repair"] },
    { title: "Qualification", value: ["ITI"] },
    { title: "Experience Years", value: "3" },
    { title: "Area", value: "palghar" },
    { title: "Pincode", value: "401404" },
    { title: "preferred_timing", value: ["Full Day"] },
    { title: "Full Address", value: "palghar, vada" },
    {
      title: "Aadhaar upload",
      type: "FILE_UPLOAD",
      value: "aadhaar-id",
    },
    {
      title: "Address proof upload",
      type: "FILE_UPLOAD",
      value: "proof-id",
    },
    { title: "Photo upload", type: "FILE_UPLOAD", value: "photo-id" },
    {
      title: "Police verification upload",
      type: "FILE_UPLOAD",
      value: "police-id",
    },
    {
      title: "Certificate document upload",
      type: "FILE_UPLOAD",
      value: "certificate-id",
    },
  ]),
);
const newWorkerMapped = googleFormPayloadToImportInput(newWorkerScriptPayload);
log(
  "new-worker Apps Script payload maps every required field and document",
  newWorkerMapped.fullName === "New Worker" &&
    newWorkerMapped.mobile === "9000000002" &&
    newWorkerMapped.services.join(",") === "Electrician,Ac Technician" &&
    newWorkerMapped.preferredTimings.includes("Full Day") &&
    newWorkerMapped.address === "palghar, vada" &&
    newWorkerMapped.aadhaarUrl ===
      "https://drive.google.com/file/d/aadhaar-id/view" &&
    newWorkerMapped.addressProofUrl ===
      "https://drive.google.com/file/d/proof-id/view" &&
    newWorkerMapped.photoUrl ===
      "https://drive.google.com/file/d/photo-id/view" &&
    newWorkerMapped.policeVerificationUrl ===
      "https://drive.google.com/file/d/police-id/view" &&
    newWorkerMapped.certificateUrl ===
      "https://drive.google.com/file/d/certificate-id/view" &&
    validateImportWorkerInput(newWorkerMapped).ok === true,
);

const failed = tests.filter((test) => !test.ok).length;
console.log(`${passCount}/${tests.length} passed`);
if (failed > 0) process.exit(1);
