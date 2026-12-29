/**
 * WhatsApp service menu vs Google Form options.
 * Offline only. No hosted writes, no Graph send, no live-test server.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-whatsapp-service-menu.mjs
 */

import { extractBookingIntent } from "../src/lib/whatsapp/intent-extract.ts";
import { isExactMainMenuKey } from "../src/lib/whatsapp/option-menus.ts";
import { presentKnownMenu } from "../src/lib/whatsapp/menu-presentation.ts";
import {
  HOMIGO_WHATSAPP_MENU_DISPLAY_NAMES,
  resolveOtherServiceName,
} from "../src/lib/whatsapp/service-catalog-map.ts";
import {
  buildServiceMenuMessage,
  resolveServiceFromMenu,
} from "../src/lib/whatsapp/service-menu.ts";
import { canonicalGoogleFormServiceName } from "../src/lib/workers/import-fields.ts";

const tests = [];
function log(name, ok, detail = "") {
  tests.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const catalog = [
  { id: "4af5ea50-e30b-4f35-9d1e-19bea85fc334", name: "AC Technician" },
  { id: "15464e37-c20d-4776-a114-28500fc6cc0f", name: "Carpenter" },
  { id: "f54fb909-cb93-48ba-8961-ed8aebde2fbf", name: "Electrician" },
  { id: "eeeb0efc-21cb-4e5b-b29d-e3b9d68c65ae", name: "Geyser Service & Repair" },
  { id: "6f411cc8-beb8-4a26-a32a-6f3ef657adf0", name: "House Cleaning" },
  { id: "a2715b51-2edb-4d03-b1db-a3d017b6c97a", name: "Motor Technician" },
  { id: "df2bff68-d245-4773-a53a-1298abf74e3e", name: "Plumber" },
];

const menu = buildServiceMenuMessage(catalog, "en");
const formOptions = [
  "Plumber",
  "Electrician",
  "AC Installation / Repair",
  "Carpenter",
  "Geyser Service & Repair",
  "Other",
];

log(
  "1. all six Google Form options appear in WhatsApp",
  formOptions.every((name, index) => menu.body.includes(`${index + 1}.`) && menu.body.includes(name)) &&
    menu.menu.map((entry) => entry.name).join(",") === formOptions.join(",") &&
    HOMIGO_WHATSAPP_MENU_DISPLAY_NAMES.join(",") === formOptions.join(","),
  menu.body,
);

log(
  "2. Motor Technician is not displayed in this service selection menu",
  !menu.body.includes("Motor Technician") &&
    !menu.menu.some((entry) => entry.name === "Motor Technician" || entry.catalogName === "Motor Technician"),
);

const geyser = resolveServiceFromMenu("5", menu.menu);
const geyserTyped = resolveServiceFromMenu("Geyser Service & Repair", menu.menu);
log(
  "3. Geyser Service & Repair is selectable and correctly mapped",
  geyser?.id === "eeeb0efc-21cb-4e5b-b29d-e3b9d68c65ae" &&
    geyser?.catalogName === "Geyser Service & Repair" &&
    geyserTyped?.id === geyser?.id &&
    extractBookingIntent("5", { state: "service_selection", menu: menu.menu }).serviceName ===
      "Geyser Service & Repair",
  JSON.stringify(geyser),
);

const ac = resolveServiceFromMenu("3", menu.menu);
const acAlias = resolveServiceFromMenu("AC Technician", menu.menu);
const acForm = resolveServiceFromMenu("AC Installation / Repair", menu.menu);
log(
  "4. AC Installation / Repair maps to the existing AC Technician catalog record",
  ac?.name === "AC Installation / Repair" &&
    ac?.catalogName === "AC Technician" &&
    ac?.id === "4af5ea50-e30b-4f35-9d1e-19bea85fc334" &&
    acAlias?.id === ac?.id &&
    acForm?.id === ac?.id &&
    canonicalGoogleFormServiceName("AC Installation / Repair") === "AC Technician",
  JSON.stringify({ ac, acAlias, acForm }),
);

const emptyOther = resolveOtherServiceName("   ", catalog);
const mappedOther = resolveOtherServiceName("AC Installation / Repair", catalog);
const geyserOther = resolveOtherServiceName("Geyser Repair", catalog);
const plumbingOther = resolveOtherServiceName("Plumbing Work", catalog);
const customOther = resolveOtherServiceName("RO Repair", catalog);
const motorOther = resolveOtherServiceName("Motor Technician", catalog);
log(
  "5. Other accepts custom service names",
  emptyOther.kind === "empty" &&
    mappedOther.kind === "mapped" &&
    mappedOther.serviceId === "4af5ea50-e30b-4f35-9d1e-19bea85fc334" &&
    geyserOther.kind === "mapped" &&
    geyserOther.serviceId === "eeeb0efc-21cb-4e5b-b29d-e3b9d68c65ae" &&
    plumbingOther.kind === "mapped" &&
    plumbingOther.serviceId === "df2bff68-d245-4773-a53a-1298abf74e3e" &&
    customOther.kind === "custom" &&
    customOther.name === "RO Repair" &&
    motorOther.kind === "mapped" &&
    motorOther.serviceId === "a2715b51-2edb-4d03-b1db-a3d017b6c97a" &&
    resolveServiceFromMenu("6", menu.menu)?.name === "Other",
  JSON.stringify({ emptyOther, mappedOther, geyserOther, plumbingOther, customOther, motorOther }),
);

const presented = presentKnownMenu(menu.body);
log(
  "6. Main Menu navigation still works",
  isExactMainMenuKey("0") &&
    isExactMainMenuKey("menu") &&
    Boolean(presented?.rows.some((row) => row.id === "nav:home")) &&
    presented?.rows.filter((row) => row.id.startsWith("svc:")).length === 6 &&
    !presented?.rows.some((row) => /motor technician/i.test(row.title)),
  JSON.stringify(presented?.rows ?? []),
);

log(
  "7. Google Form service aliases stay unchanged",
  canonicalGoogleFormServiceName("AC Installation/ Repair") === "AC Technician" &&
    canonicalGoogleFormServiceName("AC Installation / Repair") === "AC Technician" &&
    canonicalGoogleFormServiceName("Geyser Service & Repair") === "Geyser Service & Repair" &&
    canonicalGoogleFormServiceName("Plumber") === "Plumber" &&
    canonicalGoogleFormServiceName("Other") === "Other",
);

const failed = tests.filter((ok) => !ok).length;
console.log(`${tests.length - failed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
