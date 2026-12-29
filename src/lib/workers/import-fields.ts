import { dedupeServices, normalizeMediaUrl } from "./helpers";
import { normalizeIndianMobile } from "./mobile-normalize";
import type { GoogleFormWorkerPayload, ImportWorkerInput } from "./types";

function scalarText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  return null;
}

function valueIsPresent(value: string | string[] | undefined): boolean {
  if (Array.isArray(value)) {
    return value.some((entry) => String(entry).trim() !== "");
  }
  return scalarText(value) !== null;
}

const GOOGLE_FORM_FIELD_ALIASES: Record<string, string> = {
  "full name": "Full Name",
  full_name: "Full Name",
  name: "Full Name",
  "y b": "Full Name",
  "mobile number": "Mobile Number",
  mobile_number: "Mobile Number",
  mobile: "Mobile Number",
  "alternate mobile": "Alternate mobile",
  alternatr_mobile: "Alternate mobile",
  gender: "Gender",
  qualification: "Qualification",
  "service type": "Service Type",
  services: "Service Type",
  "experience years": "Experience Years",
  experience_years: "Experience Years",
  experience: "Experience Years",
  area: "Area",
  pincode: "Pincode",
  "preferred timing": "Preferred Timing",
  preferred_timing: "Preferred Timing",
  "full address": "Full Address",
  "address line": "Full Address",
  address_line: "Full Address",
  address: "Full Address",
  "aadhaar upload": "Aadhaar Upload",
  "aadhaar upload url": "Aadhaar Upload",
  "aadhaar url": "Aadhaar Upload",
  "aadhar url": "Aadhaar Upload",
  "address proof upload": "Address Proof Upload",
  "address proof upload url": "Address Proof Upload",
  "address proof url": "Address Proof Upload",
  "photo upload": "Photo Upload",
  "photo upload url": "Photo Upload",
  "photo url": "Photo Upload",
  photo: "Photo Upload",
  "police verification upload": "Police Verification Upload",
  "police verification upload url": "Police Verification Upload",
  "police verification url": "Police Verification Upload",
  "certificate document upload": "Certificate Document Upload",
  "certificate document upload url": "Certificate Document Upload",
  "certificate upload url": "Certificate Document Upload",
  "certificate url": "Certificate Document Upload",
};

/** Trim whitespace/newlines and map known Google Form titles to canonical keys. */
export function canonicalGoogleFormFieldKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  return GOOGLE_FORM_FIELD_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

const GOOGLE_FORM_SERVICE_ALIASES: Record<string, string> = {
  "ac installation/ repair": "AC Technician",
  "ac installation/repair": "AC Technician",
  "ac installation / repair": "AC Technician",
  "geyser service & repair": "Geyser Service & Repair",
  "geyser service and repair": "Geyser Service & Repair",
};

export function canonicalGoogleFormServiceName(name: string): string {
  const compact = name.trim().toLowerCase().replace(/\s+/g, " ");
  return GOOGLE_FORM_SERVICE_ALIASES[compact] ?? name.trim();
}

/**
 * Google Form titles can arrive with trailing spaces, newlines, or different
 * capitalization. Match on the canonical key, and keep an already-canonical
 * key when both exist.
 */
export function normalizeGoogleFormPayload(
  payload: GoogleFormWorkerPayload,
): GoogleFormWorkerPayload {
  const normalized: GoogleFormWorkerPayload = {};
  for (const [rawKey, value] of Object.entries(payload)) {
    const key = canonicalGoogleFormFieldKey(rawKey);
    if (!key) continue;
    const existing = normalized[key];
    if (existing === undefined) {
      normalized[key] = value;
      continue;
    }
    if (rawKey === key && valueIsPresent(value)) {
      normalized[key] = value;
      continue;
    }
    if (!valueIsPresent(existing) && valueIsPresent(value)) {
      normalized[key] = value;
    }
  }
  return normalized;
}

function pick(payload: GoogleFormWorkerPayload, ...keys: string[]): string | null {
  for (const key of keys) {
    const val = payload[key];
    if (Array.isArray(val) && val.length > 0) {
      return val
        .map((entry) => String(entry).trim())
        .filter(Boolean)
        .join(", ");
    }
    const text = scalarText(val);
    if (text) return text;
  }
  return null;
}

function pickUrl(payload: GoogleFormWorkerPayload, ...keys: string[]): string | undefined {
  return normalizeMediaUrl(pick(payload, ...keys)) ?? undefined;
}

/** Map Google Form payload → ImportWorkerInput (same shape as Admin Import). */
export function googleFormPayloadToImportInput(
  payload: GoogleFormWorkerPayload,
): ImportWorkerInput {
  const fields = normalizeGoogleFormPayload(payload);
  const experienceRaw = pick(
    fields,
    "Experience Years",
    "experience_years",
    "Experience",
  );
  const experienceYears = experienceRaw
    ? Number.parseInt(experienceRaw, 10)
    : 0;

  return {
    // "y b" is the older Google Form title for the worker name only.
    fullName:
      pick(fields, "Full Name", "Full name", "full_name", "Name", "y b") ?? "",
    mobile: normalizeIndianMobile(
      pick(
        fields,
        "Mobile Number",
        "Mobile number",
        "mobile_number",
        "Mobile",
      ) ?? "",
    ),
    alternateMobile: (() => {
      const raw =
        pick(
          fields,
          "Alternate Mobile",
          "Alternate mobile",
          "alternatr_mobile",
        ) ?? "";
      const normalized = normalizeIndianMobile(raw);
      return normalized || undefined;
    })(),
    gender: pick(fields, "Gender", "gender") ?? "",
    qualifications: parseMultiSelectInput(
      fields.Qualification ?? fields.qualification,
    ),
    preferredTimings: parseMultiSelectInput(
      fields["Preferred Timing"] ??
        fields["Preferred timing"] ??
        fields.preferred_timing,
    ),
    services: dedupeServices(
      parseMultiSelectInput(
        fields["Service Type"] ?? fields.Services ?? fields.services,
      ).map(canonicalGoogleFormServiceName),
    ),
    experienceYears: Number.isFinite(experienceYears) ? experienceYears : 0,
    area: pick(fields, "Area", "area") ?? "",
    pincode: pick(fields, "Pincode", "pincode") ?? "",
    address:
      pick(
        fields,
        "Full Address",
        "Address line",
        "address_line",
        "Address",
      ) ?? "",
    aadhaarUrl: pickUrl(
      fields,
      "Aadhaar Upload",
      "Aadhaar Upload URL",
      "Aadhaar URL",
      "Aadhar URL",
    ),
    addressProofUrl: pickUrl(
      fields,
      "Address Proof Upload",
      "Address proof upload",
      "Address Proof Upload URL",
      "Address Proof URL",
    ),
    photoUrl: pickUrl(
      fields,
      "Photo Upload",
      "Photo Upload URL",
      "Photo URL",
      "Photo",
    ),
    policeVerificationUrl: pickUrl(
      fields,
      "Police Verification Upload",
      "Police Verification Upload URL",
      "Police Verification URL",
    ),
    certificateUrl: pickUrl(
      fields,
      "Certificate Document Upload",
      "Certificate Document Upload URL",
      "Certificate Upload URL",
      "Certificate URL",
    ),
  };
}

/** Generate unique worker_code for new imports — shared by Admin + Google Form. */
export function generateWorkerCode(mobile: string): string {
  const digits = mobile.replace(/\D/g, "");
  const tail = digits.slice(-4).padStart(4, "0");
  const unique = Date.now().toString(36).toUpperCase();
  return `HW-${tail}${unique}`;
}

/** Build workers row fields — shared by Admin Import and Google Form import. */
export function buildWorkerInsertFields(
  input: ImportWorkerInput,
): Record<string, unknown> {
  return {
    worker_code: generateWorkerCode(input.mobile.trim()),
    "Full name": input.fullName.trim(),
    mobile_number: normalizeIndianMobile(input.mobile),
    alternatr_mobile: input.alternateMobile
      ? normalizeIndianMobile(input.alternateMobile) || null
      : null,
    gender: input.gender.trim(),
    qualification: joinMultiSelectValues(input.qualifications),
    preferred_timing: joinMultiSelectValues(input.preferredTimings),
    experience_years: input.experienceYears,
    area: input.area.trim(),
    pincode: input.pincode.trim(),
    address_line: input.address.trim(),
    last_login_at: null,
    status: "pending",
    is_verified: false,
    is_available: false,
    rating: 0,
    total_jobs_completed: 0,
    wallet_due_amount: 0,
  };
}

export function joinMultiSelectValues(values: string[] | undefined): string | null {
  if (!values || values.length === 0) return null;
  const cleaned = values.map((v) => v.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned.join(", ") : null;
}

export function parseMultiSelectInput(
  value: string | string[] | undefined,
): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map((v) => v.trim()).filter(Boolean);
  }
  return value
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function splitStoredMultiSelect(
  value: string | null | undefined,
): string[] {
  if (!value?.trim()) return [];
  return parseMultiSelectInput(value);
}
