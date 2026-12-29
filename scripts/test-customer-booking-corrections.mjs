/**
 * Customer booking-flow corrections. Offline only.
 * No hosted Supabase writes and no WhatsApp send.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-customer-booking-corrections.mjs
 */

import { canAssignNearbyWorker, validateBookingLocation } from "../src/lib/whatsapp/address-validate.ts";
import {
  capturedAddressConfirmationMessage,
  dateSelectionPrompt,
  slotSelectionPrompt,
} from "../src/lib/whatsapp/booking-messages.ts";
import { nextIncompleteVisitStep } from "../src/lib/whatsapp/booking-flow.ts";
import { presentKnownMenu } from "../src/lib/whatsapp/menu-presentation.ts";
import {
  addressSelectionMenu,
  formatCollectedAddress,
  languageContinueChoice,
  welcomeMessage,
} from "../src/lib/whatsapp/option-menus.ts";
import {
  bookingDateOptions,
  getAvailableSlotsForDate,
  isSlotAvailableForDate,
  parseBookingDateSelection,
  parseSlotSelection,
  TIME_SLOTS,
  todayIso,
  tomorrowIso,
} from "../src/lib/whatsapp/slots.ts";
import { LANGUAGE_SELECTION_PROMPT } from "../src/lib/whatsapp/messages.ts";

const tests = [];
function log(name, ok, detail = "") {
  tests.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const morning = new Date("2026-12-27T04:30:00.000Z"); // 10:00 IST
const evening = new Date("2026-12-27T16:50:00.000Z"); // 22:20 IST
const lateSlot = new Date("2026-12-27T12:50:00.000Z"); // 18:20 IST

log(
  "1. existing customer keeps the saved language and can still change it from the main menu",
  languageContinueChoice("1") === "continue" &&
    languageContinueChoice("2") === "change" &&
    LANGUAGE_SELECTION_PROMPT.includes("1. मराठी") &&
    LANGUAGE_SELECTION_PROMPT.includes("Please select your preferred language"),
);

log(
  "2. Marathi welcome uses the requested line breaks",
  welcomeMessage("mr") === "Homigo मध्ये पुन्हा स्वागत आहे! 👋",
);

const savedMenu = addressSelectionMenu("mr", "453, Ib, Inbbb, Palghar, 401404");
const savedList = presentKnownMenu(savedMenu);
log(
  "3. saved address is on its own line",
  savedMenu.includes("📍 जतन केलेला पत्ता:\n\n453, Ib, Inbbb, Palghar, 401404\n\nतुमचा सेवा पत्ता निवडा.") &&
    Boolean(savedList?.body.includes("453, Ib, Inbbb, Palghar, 401404")),
);

const confirmation = `${formatCollectedAddress({
  flat: "403",
  building: "IB",
  area: "Wada",
  city: "Palghar",
  pin: "401404",
})}\n\n📍 हा पत्ता बरोबर आहे का?`;
const captured = capturedAddressConfirmationMessage(
  "mr",
  formatCollectedAddress({
    flat: "403",
    building: "IB",
    area: "Wada",
    city: "Palghar",
    pin: "401404",
  }),
);
log(
  "4. address confirmation puts each field on its own line",
  confirmation ===
    "Flat: 403\n\nBuilding: IB\n\nArea: Wada\n\nCity: Palghar\n\nPIN: 401404\n\n📍 हा पत्ता बरोबर आहे का?" &&
    captured.includes("Flat: 403\n\nBuilding: IB") &&
    captured.includes("📍 हा पत्ता बरोबर आहे का?"),
);

const morningOptions = bookingDateOptions(morning, "mr");
const eveningOptions = bookingDateOptions(evening, "mr");
const morningPrompt = dateSelectionPrompt("mr", morning);
log(
  "5. date menu is built from the current Kolkata date",
  todayIso(morning) === "2026-12-27" &&
    tomorrowIso(morning) === "2026-12-28" &&
    morningPrompt.startsWith("📅 तुमच्यासाठी सोयीची तारीख निवडा.") &&
    morningOptions[0]?.iso === "2026-12-27" &&
    morningOptions[1]?.iso === "2026-12-28" &&
    !morningPrompt.includes("24-02-2026") &&
    !morningPrompt.includes("February") &&
    parseBookingDateSelection("1", morning) === "2026-12-27" &&
    parseBookingDateSelection("24-02-2026", morning) === null,
);

log(
  "6. today disappears after the last valid slot, and a 30-minute service must fit before closing",
  getAvailableSlotsForDate("2026-12-27", morning).length > 0 &&
    eveningOptions.every((option) => option.iso !== "2026-12-27") &&
    eveningOptions[0]?.iso === "2026-12-28" &&
    parseBookingDateSelection("1", evening) === "2026-12-28" &&
    isSlotAvailableForDate(TIME_SLOTS[5], "2026-12-27", morning, 30) &&
    !isSlotAvailableForDate(TIME_SLOTS[5], "2026-12-27", lateSlot, 30) &&
    !isSlotAvailableForDate(TIME_SLOTS[5], "2026-12-27", morning, 90) &&
    slotSelectionPrompt("mr", "2026-12-27", evening).includes("6 ते 7") === false,
);

const confirmed = {
  booking_pincode: "401404",
  booking_city: "Palghar",
  booking_area: "Tembhode",
  booking_flat_number: "403",
  booking_building_name: "IB",
  previous_address_confirmed: true,
};
log(
  "7. a confirmed Palghar address is not sent back to the area question after slot selection",
  parseSlotSelection("6 ते 7")?.value === "18:00-19:00" &&
    nextIncompleteVisitStep(confirmed) === null &&
    canAssignNearbyWorker({
      area: "Tembhode",
      pincode: "401404",
      addressLine: "403, IB, Tembhode, Palghar, 401404",
      flatNumber: "403",
      buildingName: "IB",
      city: "Palghar",
    }) &&
    nextIncompleteVisitStep({
      ...confirmed,
      booking_area: "Wada",
    }) === "area" &&
    validateBookingLocation({
      area: "Wada",
      pincode: "401404",
      addressLine: "403, IB, Wada, Palghar, 401404",
      flatNumber: "403",
      buildingName: "IB",
      city: "Palghar",
    }).gaps.includes("pincode_area_mismatch"),
);

const failed = tests.filter((test) => !test.ok);
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
if (failed.length > 0) process.exit(1);
