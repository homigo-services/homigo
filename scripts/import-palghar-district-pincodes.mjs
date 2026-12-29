/**
 * Write data/palghar-service-pincodes.json for PALGHAR CITY only.
 *
 * Official sources (do not invent PINs, do not use the district list):
 * - https://palghar.gov.in/en/std-pin-codes/ — Palghar taluka HQ PIN 401404
 * - https://palghar.gov.in/en/public-utility-category/postal/ — Palghar Head Post Office 401404
 * - https://palghar.gov.in/en/public-utilities/ — Palghar Municipal Council 401404
 *
 * Usage:
 *   node scripts/import-palghar-district-pincodes.mjs
 */

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const OUT_PATH = resolve(process.cwd(), "data/palghar-service-pincodes.json");

const payload = {
  city: "Palghar",
  district: "Palghar",
  state: "Maharashtra",
  scope: "city",
  rule:
    "Homigo serves Palghar city only. A PIN6 is accepted only when it is the official Palghar city / Municipal Council / Head Post Office PIN. This is not the Palghar district list and not a 401xxx prefix rule.",
  source: {
    publisher: "District Palghar, Government of Maharashtra",
    catalog: "Official district website — STD & PIN Codes; Postal; Public Utilities",
    resource_title: "Palghar Municipal Council / Palghar Head Post Office PIN",
    url: "https://palghar.gov.in/en/std-pin-codes/",
    supporting_urls: [
      "https://palghar.gov.in/en/std-pin-codes/",
      "https://palghar.gov.in/en/public-utility-category/postal/",
      "https://palghar.gov.in/en/public-utilities/",
    ],
    updated_at: "2026-09-23",
    imported_at: new Date().toISOString(),
    record_count: 1,
  },
  pincodes: ["401404"],
  excluded_examples: {
    vasai: "401201",
    virar: "401303",
    boisar: "401501",
    dahanu: "401602",
    jawhar: "401603",
    mokhada: "401604",
    vikramgad: "401605",
    talasari: "401606",
    wada: "421303",
  },
};

writeFileSync(OUT_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
console.log(`Wrote ${OUT_PATH} with ${payload.pincodes.length} Palghar-city PIN(s).`);
