/**
 * Welcome, Help/Contact, confirmation, and customer-facing status checks.
 * Offline only. No WhatsApp send and no hosted database.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-customer-support-welcome-status.mjs
 */

import {
  availableContactChannels,
  contactActionHref,
  missingContactChannels,
} from "../src/lib/whatsapp/contact-config.ts";
import {
  bookingAcceptedStatusLabel,
  customerFacingStatus,
  customerFacingStatusLabel,
  findingPartnerStatusLabel,
} from "../src/lib/whatsapp/customer-status.ts";
import {
  LANGUAGE_SELECTION_PROMPT,
  ONBOARDING_WELCOME_WITH_LANGUAGE,
} from "../src/lib/whatsapp/messages.ts";
import { presentKnownMenu } from "../src/lib/whatsapp/menu-presentation.ts";
import { resolveInteractiveChoice } from "../src/lib/whatsapp/interactive.ts";
import {
  bookingClosedNotice,
  contactChoiceFromMenu,
  contactMenuBody,
  greetingReplayTarget,
  helpMenuBody,
  languageMenuBody,
  mainMenuBody,
  welcomeMessage,
} from "../src/lib/whatsapp/option-menus.ts";
import { bookingConfirmationMessage } from "../src/lib/whatsapp/booking-confirmation.ts";

const tests = [];
function log(name, ok, detail = "") {
  tests.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const previous = {
  HOMIGO_CONTACT_EMAIL: process.env.HOMIGO_CONTACT_EMAIL,
  HOMIGO_CONTACT_PHONE: process.env.HOMIGO_CONTACT_PHONE,
  HOMIGO_CONTACT_WHATSAPP: process.env.HOMIGO_CONTACT_WHATSAPP,
  HOMIGO_CONTACT_CALLS_ENABLED: process.env.HOMIGO_CONTACT_CALLS_ENABLED,
  HOMIGO_CONTACT_WHATSAPP_HUMAN: process.env.HOMIGO_CONTACT_WHATSAPP_HUMAN,
  HOMIGO_BOT_WHATSAPP_NUMBER: process.env.HOMIGO_BOT_WHATSAPP_NUMBER,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(previous)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
}

delete process.env.HOMIGO_CONTACT_EMAIL;
delete process.env.HOMIGO_CONTACT_PHONE;
delete process.env.HOMIGO_CONTACT_WHATSAPP;
delete process.env.HOMIGO_CONTACT_CALLS_ENABLED;
delete process.env.HOMIGO_CONTACT_WHATSAPP_HUMAN;
delete process.env.HOMIGO_BOT_WHATSAPP_NUMBER;

log(
  "A. new customer sees welcome and language selection before the main menu",
  ONBOARDING_WELCOME_WITH_LANGUAGE.includes("Welcome to Homigo! 👋") &&
    ONBOARDING_WELCOME_WITH_LANGUAGE.includes("Your trusted home service partner.") &&
    LANGUAGE_SELECTION_PROMPT.includes("Please select your preferred language") &&
    LANGUAGE_SELECTION_PROMPT.includes("1. मराठी") &&
    !ONBOARDING_WELCOME_WITH_LANGUAGE.includes("Book a Service"),
);

log(
  "B. existing customer welcome uses the saved language and does not ask for language first",
  welcomeMessage("en") === "Welcome Back to Homigo! 👋" &&
    welcomeMessage("mr").includes("पुन्हा स्वागत") &&
    welcomeMessage("hi").includes("वापस स्वागत") &&
    mainMenuBody("mr").includes("सेवा बुक करा") &&
    mainMenuBody("en").includes("Change Language") &&
    !welcomeMessage("en").includes("preferred language"),
);

log(
  "C. change language menu stays a list and can return to the main menu",
  languageMenuBody("en").includes("Select Your Preferred Language:") &&
    languageMenuBody("en").includes("4. Back to Main Menu") &&
    presentKnownMenu(languageMenuBody("hi"))?.mode === "list",
);

log(
  "D. help menu uses Contact Homigo and stays a list in all three languages",
  helpMenuBody("en").includes("1. Booking Help") &&
    helpMenuBody("en").includes("3. Contact Homigo") &&
    helpMenuBody("mr").includes("Homigo शी संपर्क") &&
    helpMenuBody("hi").includes("Homigo से संपर्क") &&
    presentKnownMenu(helpMenuBody("en"))?.rows.length === 4 &&
    presentKnownMenu(helpMenuBody("mr"))?.kind === "help" &&
    presentKnownMenu(helpMenuBody("hi"))?.kind === "help",
);

const missing = availableContactChannels();
const missingMenu = contactMenuBody("en");
log(
  "E. missing contact config hides email, call, and WhatsApp actions",
  missing.length === 0 &&
    missingMenu.includes("No verified Homigo contact channel is available yet.") &&
    missingMenu.includes("1. Back to Help") &&
    !missingMenu.includes("mailto:") &&
    !missingMenu.includes("tel:") &&
    !missingMenu.includes("wa.me") &&
    contactChoiceFromMenu("1") === "back" &&
    missingContactChannels().includes("HOMIGO_CONTACT_EMAIL"),
);

process.env.HOMIGO_CONTACT_EMAIL = "help@example.test";
process.env.HOMIGO_CONTACT_PHONE = "919000000001";
process.env.HOMIGO_CONTACT_CALLS_ENABLED = "true";
process.env.HOMIGO_CONTACT_WHATSAPP = "919000000001";
process.env.HOMIGO_CONTACT_WHATSAPP_HUMAN = "true";
process.env.HOMIGO_BOT_WHATSAPP_NUMBER = "919000000001";
const loopSafe = availableContactChannels();
log(
  "E2. WhatsApp Homigo stays hidden when it would reopen the same bot number",
  loopSafe.includes("email") &&
    loopSafe.includes("call") &&
    !loopSafe.includes("whatsapp") &&
    contactActionHref("email") === "mailto:help@example.test" &&
    contactActionHref("whatsapp") === null,
);

process.env.HOMIGO_BOT_WHATSAPP_NUMBER = "919000000099";
const full = availableContactChannels();
const fullMenu = contactMenuBody("en", full);
const fullList = presentKnownMenu(fullMenu);
log(
  "E3. verified channels appear as a Contact Homigo list",
  full.join() === "email,call,whatsapp" &&
    fullMenu.includes("1. Email Homigo") &&
    fullMenu.includes("4. Back to Help") &&
    fullList?.kind === "contact" &&
    fullList.mode === "list" &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "contact:1",
      textBody: "Email Homigo",
      state: "service_selection",
      phase: "nav_menu",
      navScreen: "contact",
    }).text === "1",
);

log(
  "F. booking confirmation uses live details and Finding a Service Partner",
  bookingClosedNotice("en", {
    reference: "REQ12345",
    service: "Plumber",
    address: "403, Ib, Palghar, 401404",
    when: "18 December",
    dateLabel: "18 December",
    timeLabel: "10 to 12",
  }).includes("Booking Details:") &&
    bookingClosedNotice("mr", {
      reference: "REQ12345",
      service: "Plumber",
      address: "403, Ib",
      when: "18 December",
    }).includes("सेवा भागीदार शोधत आहोत") &&
    bookingClosedNotice("hi", {
      reference: "REQ12345",
      service: "Plumber",
      address: "403, Ib",
      when: "18 December",
    }).includes("सेवा साथी ढूँढ रहे हैं") &&
    findingPartnerStatusLabel("en") === "Finding a Service Partner",
);

log(
  "G. customer-facing status follows backend state and does not accept early",
  customerFacingStatus({ kind: "request", status: "new" }) === "finding_partner" &&
    customerFacingStatus({ kind: "booking", status: "pending" }) === "finding_partner" &&
    customerFacingStatus({ kind: "booking", status: "assigned", workerId: "w1" }) ===
      "booking_accepted" &&
    customerFacingStatus({ kind: "booking", status: "in_progress" }) ===
      "service_in_progress" &&
    customerFacingStatus({ kind: "booking", status: "completed" }) === "completed" &&
    customerFacingStatus({ kind: "request", status: "worker_not_found" }) ===
      "partner_unavailable" &&
    customerFacingStatus({ kind: "booking", status: "cancelled" }) === "cancelled" &&
    customerFacingStatusLabel("en", { kind: "booking", status: "pending" }) !==
      "Booking Accepted" &&
    bookingAcceptedStatusLabel("en") === "Booking Accepted" &&
    bookingConfirmationMessage("en", {
      bookingId: "00000000-0000-0000-0000-000000000001",
      bookingRef: "ABCD1234",
      workerName: "Worker",
      workerArea: "Palghar",
      serviceType: "Plumber",
      serviceDate: "2026-12-21",
      timeSlot: "09:00-12:00",
      finalAmount: 1000,
      paymentMode: "cash",
    }).includes("Booking Accepted"),
);

log(
  "H. Hi during address collection keeps the current booking step",
  greetingReplayTarget({
    state: "address_collection",
    phase: "address_fields",
  }) === "address_field" &&
    greetingReplayTarget({
      state: "service_selection",
      phase: "nav_menu",
      navScreen: "main",
    }) === "welcome",
);

restoreEnv();
const failed = tests.filter((ok) => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} passed`);
if (failed) process.exit(1);
