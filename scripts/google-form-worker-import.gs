/**
 * Homigo — Google Form → POST /api/workers/import
 *
 * Script Properties (Project Settings):
 *   HOMIGO_API_URL       = https://YOUR_PUBLIC_DOMAIN/api/workers/import
 *   HOMIGO_IMPORT_SECRET = same value as WORKERS_IMPORT_SECRET in .env.local / Vercel
 *
 * IMPORTANT: HOMIGO_API_URL must be publicly reachable.
 * Google Apps Script CANNOT call http://localhost — use ngrok or your deployed URL.
 *
 * Setup:
 *   1. Paste as Code.gs in the Form's Script editor
 *   2. Set Script Properties above
 *   3. Run setupHomigoTrigger once
 *   4. Run testHomigoImport to verify
 *
 * Live update rule: replace Code.gs only. Do not edit Script Properties,
 * do not run setupHomigoTrigger, and do not run testHomigoImport unless
 * a later approved live check asks for those actions.
 */

/** Exact Google Form question titles → API payload keys */
var FORM_FIELD_KEYS = {
  // Legacy label on the 2026-12-24 worker response submitted before the live
  // form question was corrected from "y b" to "Full Name".
  "y b": "Full Name",
  "Full Name": "Full Name",
  "Full name": "Full Name",
  full_name: "Full Name",
  Name: "Full Name",
  Gender: "Gender",
  "Mobile Number": "Mobile Number",
  "Mobile number": "Mobile Number",
  mobile_number: "Mobile Number",
  Mobile: "Mobile Number",
  Qualification: "Qualification",
  Area: "Area",
  Pincode: "Pincode",
  "Preferred Timing": "Preferred Timing",
  "Preferred timing": "Preferred Timing",
  preferred_timing: "Preferred Timing",
  "Full Address": "Full Address",
  "Full address": "Full Address",
  "Address line": "Full Address",
  address_line: "Full Address",
  Address: "Full Address",
  "Preferred Language": "Preferred language",
  "Alternate Mobile": "Alternate mobile",
  "Alternate mobile": "Alternate mobile",
  alternatr_mobile: "Alternate mobile",
  "Service Type": "Service Type",
  "Service type": "Service Type",
  Services: "Service Type",
  "Experience Years": "Experience Years",
  "Experience years": "Experience Years",
  experience_years: "Experience Years",
  Experience: "Experience Years",
  "Aadhaar Upload": "Aadhaar Upload",
  "Aadhaar upload": "Aadhaar Upload",
  "Aadhaar Upload URL": "Aadhaar Upload",
  "Aadhaar URL": "Aadhaar Upload",
  "Aadhar URL": "Aadhaar Upload",
  "Address Proof Upload": "Address Proof Upload",
  "Address proof upload": "Address Proof Upload",
  "Address Proof Upload URL": "Address Proof Upload",
  "Address Proof URL": "Address Proof Upload",
  "Photo Upload": "Photo Upload",
  "Photo upload": "Photo Upload",
  "Photo Upload URL": "Photo Upload",
  "Photo URL": "Photo Upload",
  Photo: "Photo Upload",
  "Police Verification Upload": "Police Verification Upload",
  "Police verification upload": "Police Verification Upload",
  "Police Verification Upload URL": "Police Verification Upload",
  "Police Verification URL": "Police Verification Upload",
  "Certificate Document Upload": "Certificate Document Upload",
  "Certificate document upload": "Certificate Document Upload",
  "Certificate Document Upload URL": "Certificate Document Upload",
  "Certificate Upload URL": "Certificate Document Upload",
  "Certificate URL": "Certificate Document Upload",
};

var SKIP_FORM_TITLES = {
  timestamp: true,
};

function mapFormFieldKey_(rawTitle) {
  var title = String(rawTitle || "").trim();
  if (!title) {
    return title;
  }
  if (SKIP_FORM_TITLES[title.toLowerCase()]) {
    return "";
  }
  if (FORM_FIELD_KEYS[title]) {
    return FORM_FIELD_KEYS[title];
  }
  var lower = title.toLowerCase();
  for (var key in FORM_FIELD_KEYS) {
    if (
      Object.prototype.hasOwnProperty.call(FORM_FIELD_KEYS, key) &&
      String(key).toLowerCase() === lower
    ) {
      return FORM_FIELD_KEYS[key];
    }
  }
  return title;
}

function mapServiceTypeValue_(value) {
  var text = String(value || "").trim();
  if (!text) {
    return text;
  }
  return text
    .split(/[,;|]/)
    .map(function (part) {
      var compact = part.trim().toLowerCase().replace(/\s+/g, " ");
      if (
        compact === "ac installation/ repair" ||
        compact === "ac installation/repair" ||
        compact === "ac installation / repair"
      ) {
        return "AC Technician";
      }
      return part.trim();
    })
    .filter(function (part) {
      return part !== "";
    })
    .join(", ");
}

function assignMappedValue_(payload, mappedKey, value) {
  if (!mappedKey) {
    return;
  }
  if (mappedKey === "Service Type") {
    value = mapServiceTypeValue_(value);
  }
  if (value !== null && value !== undefined && String(value).trim() !== "") {
    payload[mappedKey] = String(value).trim();
  }
}

function getHomigoConfig_() {
  var props = PropertiesService.getScriptProperties();
  var apiUrl = props.getProperty("HOMIGO_API_URL");
  var importSecret = props.getProperty("HOMIGO_IMPORT_SECRET");

  if (!apiUrl || !importSecret) {
    throw new Error(
      "Missing Script Properties. Set HOMIGO_API_URL and HOMIGO_IMPORT_SECRET.",
    );
  }

  if (/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(apiUrl)) {
    throw new Error(
      "HOMIGO_API_URL cannot be localhost. Google Apps Script runs on Google's servers and cannot reach your local machine. Use your deployed URL (e.g. https://your-app.vercel.app/api/workers/import) or an ngrok tunnel.",
    );
  }

  return { apiUrl: apiUrl, importSecret: importSecret };
}

/** Run once after setting Script Properties. Do not run during a mapping-only update. */
function setupHomigoTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "onFormSubmit") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }

  ScriptApp.newTrigger("onFormSubmit")
    .forForm(FormApp.getActiveForm())
    .onFormSubmit()
    .create();

  Logger.log("Homigo form submit trigger installed.");
}

function onFormSubmit(e) {
  try {
    var payload = buildPayloadFromEvent_(e);
    Logger.log("Homigo payload: " + JSON.stringify(payload));
    postToHomigo_(payload);
  } catch (err) {
    console.error("Homigo import failed:", err);
    throw err;
  }
}

/** Accept both Form-bound and spreadsheet-bound installable trigger events. */
function buildPayloadFromEvent_(e) {
  if (e && e.response && typeof e.response.getItemResponses === "function") {
    return buildPayloadFromResponse_(e.response);
  }

  // A spreadsheet "On form submit" trigger supplies namedValues, where each
  // answer is an array. File upload answers are already Drive URLs here.
  if (e && e.namedValues && typeof e.namedValues === "object") {
    var payload = {};
    Object.keys(e.namedValues).forEach(function (rawTitle) {
      var mappedKey = mapFormFieldKey_(rawTitle);
      var value = e.namedValues[rawTitle];
      if (Array.isArray(value)) {
        value = value.join(", ");
      }
      assignMappedValue_(payload, mappedKey, value);
    });
    return payload;
  }

  throw new Error("Unsupported form submit event: expected response or namedValues.");
}

function buildPayloadFromResponse_(response) {
  var payload = {};
  var itemResponses = response.getItemResponses();

  for (var i = 0; i < itemResponses.length; i++) {
    var itemResponse = itemResponses[i];
    var item = itemResponse.getItem();
    var mappedKey = mapFormFieldKey_(item.getTitle());

    if (item.getType() === FormApp.ItemType.FILE_UPLOAD) {
      var fileUrl = fileUploadToDriveUrl_(itemResponse);
      if (fileUrl) {
        assignMappedValue_(payload, mappedKey, fileUrl);
      }
      continue;
    }

    var value = itemResponse.getResponse();
    if (value === null || value === undefined) {
      continue;
    }

    if (Array.isArray(value)) {
      if (value.length > 0) {
        assignMappedValue_(payload, mappedKey, value.join(", "));
      }
      continue;
    }

    assignMappedValue_(payload, mappedKey, value);
  }

  return payload;
}

/** Convert Google Form file-upload response → public Drive view URL */
function fileUploadToDriveUrl_(itemResponse) {
  var response = itemResponse.getResponse();
  if (!response) {
    return null;
  }

  var fileIds = Array.isArray(response) ? response : [String(response)];
  if (fileIds.length === 0) {
    return null;
  }

  var fileId = String(fileIds[0]).trim();
  if (!fileId) {
    return null;
  }

  try {
    var file = DriveApp.getFileById(fileId);
    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (shareErr) {
      Logger.log("Could not set sharing on file " + fileId + ": " + shareErr);
    }
    return "https://drive.google.com/file/d/" + fileId + "/view";
  } catch (err) {
    Logger.log("DriveApp.getFileById failed for " + fileId + ": " + err);
    return "https://drive.google.com/file/d/" + fileId + "/view";
  }
}

function postToHomigo_(payload) {
  var config = getHomigoConfig_();

  var options = {
    method: "post",
    contentType: "application/json",
    headers: {
      Authorization: "Bearer " + config.importSecret,
      "X-Homigo-Secret": config.importSecret,
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  };

  var response = UrlFetchApp.fetch(config.apiUrl, options);
  var code = response.getResponseCode();
  var body = response.getContentText();

  if (code < 200 || code >= 300) {
    throw new Error("Homigo API " + code + ": " + body);
  }

  Logger.log("Homigo import success: " + body);
  return JSON.parse(body);
}

/** Manual test — run from Apps Script editor. Do not run during a mapping-only update. */
function testHomigoImport() {
  var mobile = "9" + String(Date.now()).slice(-9);
  var result = postToHomigo_({
    "Full Name": "Apps Script Test Worker",
    "Mobile Number": mobile,
    Gender: "Male",
    "Service Type": "Electrician, Plumber",
    Qualification: "ITI, Diploma",
    "Experience Years": "3",
    Area: "Pune",
    Pincode: "411001",
    "Preferred Timing": "Morning, Flexible",
    "Full Address": "Flat 12, Test Society",
    "Aadhaar Upload": "https://drive.google.com/file/d/test-aadhar/view",
    "Photo Upload": "https://drive.google.com/file/d/test-photo/view",
  });
  Logger.log(JSON.stringify(result));
}
