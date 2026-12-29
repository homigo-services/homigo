/**
 * Option-menu decisions. No WhatsApp send and no hosted database.
 */

import { readFileSync } from "node:fs";
import { canAssignNearbyWorker } from "../src/lib/whatsapp/address-validate.ts";
import { bookingSummaryMessage } from "../src/lib/whatsapp/booking-messages.ts";
import { ASK_PREVIOUS_ADDRESS } from "../src/lib/whatsapp/booking-messages.ts";
import { beginNewBookingLocationContext } from "../src/lib/whatsapp/booking-flow.ts";
import { buildServiceMenuMessage } from "../src/lib/whatsapp/service-menu.ts";
import { presentKnownMenu } from "../src/lib/whatsapp/menu-presentation.ts";
import {
  buildWhatsAppListPayload,
  resolveInteractiveChoice,
} from "../src/lib/whatsapp/interactive.ts";
import { dateSelectionPrompt, slotSelectionPrompt, ASK_EDIT_WHICH_FIELD, serviceChangeConfirmMessage, capturedAddressConfirmationMessage, addressConsistencyMessage } from "../src/lib/whatsapp/booking-messages.ts";
import { addressChoiceBody } from "../src/lib/whatsapp/address-clarification.ts";
import { paymentModeMenu } from "../src/lib/whatsapp/payment-mode.ts";
import { isHomigoServiceAreaPincode } from "../src/lib/whatsapp/pincode-validate.ts";
import { isGreeting } from "../src/lib/whatsapp/parser.ts";
import { parseAddressComponents, validateBookingLocation } from "../src/lib/whatsapp/address-validate.ts";
import {
  addressSelectionMenu,
  changeDetailsMenu,
  greetingReplayTarget,
  greetingWelcomeWithMenu,
  helpMenuBody,
  helpReply,
  isExactMainMenuKey,
  languageFromGreeting,
  languageFromMenuChoice,
  languageMenuBody,
  mainMenuBody,
  myAddressesMenuBody,
  myBookingsMenuBody,
  addressFieldPrompt,
  bookingClosedNotice,
  firstMissingAddressField,
  formatCollectedAddress,
  nextAddressStep,
  welcomeMessage,
  problemCategoryLabel,
  savedAddressChoice,
  serviceProblemMenu,
  summaryMenuChoice,
  parseMenuNumber,
  serviceStays,
  strictServiceSelection,
} from "../src/lib/whatsapp/option-menus.ts";

const tests = [];
function log(name, ok, detail = "") {
  tests.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const services = [
  "AC Technician",
  "Electrician",
  "Plumber",
  "Carpenter",
  "Motor Technician",
  "Geyser Service & Repair",
].map((name, index) => ({ id: `svc-${index + 1}`, name }));

const menu = buildServiceMenuMessage(services, "en");
log(
  "X. service menu wording and numbering stay 1 to 6",
  menu.body.includes("1. 🚰 Plumber") &&
    menu.body.includes("2. ⚡ Electrician") &&
    menu.body.includes("3. ❄️ AC Installation / Repair") &&
    menu.body.includes("4. 🪚 Carpenter") &&
    menu.body.includes("5. 🔥 Geyser Service & Repair") &&
    menu.body.includes("6. ✍️ Other") &&
    !menu.body.includes("Motor Technician") &&
    menu.body.includes("🔧 Which service do you need?") &&
    !menu.body.includes("0. Main menu") &&
    !menu.body.includes("Book a Service"),
);

log(
  "C. Hi opens the existing English welcome",
  languageFromGreeting("Hi") === "en" &&
    greetingWelcomeWithMenu("en", menu.body).includes("Welcome Back to Homigo! 👋") &&
    greetingWelcomeWithMenu("en", menu.body).includes("1. 🚰 Plumber"),
);
log(
  "D. नमस्कार opens the existing Marathi greeting",
  languageFromGreeting("नमस्कार") === "mr" &&
    greetingWelcomeWithMenu("mr", "MENU").includes("Homigo मध्ये पुन्हा स्वागत आहे! 👋"),
);
log(
  "E. नमस्ते opens the existing Hindi greeting",
  languageFromGreeting("नमस्ते") === "hi" &&
    greetingWelcomeWithMenu("hi", "MENU").includes("Homigo में वापस स्वागत है! 👋"),
);

const plumber = strictServiceSelection("1", menu.menu);
const sentence = strictServiceSelection("I need a plumber tomorrow", menu.menu);
log(
  "A/T. a service number selects the service and a sentence does not",
  plumber?.name === "Plumber" && sentence === null,
);

const before = { service_id: "plumber-id", service_name: "Plumber", booking_area: "Palghar" };
const changed = beginNewBookingLocationContext(before);
log(
  "F/G/U. address confirm or change keeps the selected service",
  savedAddressChoice("1") === "confirm" &&
    savedAddressChoice("YES") === "confirm" &&
    savedAddressChoice("2") === "change" &&
    savedAddressChoice("3") === "add" &&
    serviceStays(before, changed) &&
    changed.service_id === "plumber-id" &&
    changed.service_name === "Plumber" &&
    changed.booking_area === "",
);

log(
  "H/I. invalid text is not a menu choice, and 0 opens the main menu",
  savedAddressChoice("what is the weather") === null &&
    isExactMainMenuKey("0") &&
    mainMenuBody("en").includes("1️⃣ 🛠️ Book a Service") &&
    mainMenuBody("mr").includes("🛠️ सेवा बुक करा") &&
    mainMenuBody("mr").includes("🌐 भाषा बदला") &&
    mainMenuBody("en").includes("Change Language") &&
    !mainMenuBody("en").includes("My Addresses") &&
    languageFromMenuChoice("1") === "mr" &&
    languageFromMenuChoice("2") === "hi" &&
    languageFromMenuChoice("3") === "en" &&
    languageMenuBody("mr").includes("1. मराठी") &&
    addressSelectionMenu("en", "").includes("Use saved address") &&
    addressSelectionMenu("mr", "").includes("नवीन पत्ता जोडा") &&
    mainMenuBody("hi").includes("सेवा बुक करें") &&
    welcomeMessage("mr").includes("Homigo मध्ये पुन्हा स्वागत आहे! 👋") &&
    myBookingsMenuBody("en").includes("4. Back to Main Menu") &&
    helpMenuBody("en").includes("3. Contact Homigo") &&
    helpMenuBody("en").includes("4. Main Menu") &&
    languageMenuBody("en").includes("4. Back to Main Menu"),
);

log(
  "J. help replies stay in the selected language",
  helpReply("mr", 1).includes("बुकिंग") &&
    helpReply("hi", 2).includes("401404") &&
    helpReply("en", 3).includes("Contact Homigo") &&
    !helpReply("en", 3).includes("same chat"),
);

log(
  "Q. PIN whitelist still accepts only 401404",
  isHomigoServiceAreaPincode("401404") && !isHomigoServiceAreaPincode("410501"),
);

log(
  "problem category is a fixed label, not a guessed sentence",
  problemCategoryLabel("en", 2) === "Leak or repair" &&
    ASK_PREVIOUS_ADDRESS.en.includes("3. Add a new address"),
);

log(
  "confirmed address with area Ib advances instead of asking for the address again",
  firstMissingAddressField({
    pin: "401404",
    city: "Palghar",
    area: "Ib",
    flat: "3555",
    building: "Ib",
  }) === null &&
    formatCollectedAddress({
      flat: "3555",
      building: "Ib",
      area: "Ib",
      city: "Palghar",
      pin: "401404",
    }).includes("Area: Ib") &&
    formatCollectedAddress({
      flat: "3555",
      building: "Ib",
      area: "Ib",
      city: "Palghar",
      pin: "401404",
    }).includes("Building: Ib") &&
    addressFieldPrompt("mr", "confirm").includes("हा पत्ता बरोबर आहे का?") &&
    !addressFieldPrompt("mr", "pincode").includes("0. Main menu") &&
    !addressFieldPrompt("en", "city").includes("0. Main menu"),
);

const kept = parseAddressComponents({
  area: "Ib",
  pincode: "401404",
  addressLine: "3555, Ib, Ib, Palghar, 401404",
  flatNumber: "3555",
  buildingName: "Ib",
});
log(
  "stored area Ib is not replaced by the city Palghar",
  kept.area === "Ib" &&
    kept.buildingName === "Ib" &&
    kept.pincode === "401404" &&
    kept.flatNumber === "3555",
  JSON.stringify(kept),
);

const servicesUnderTest = [
  "AC Installation / Repair",
  "Electrician",
  "Plumber",
  "Carpenter",
  "Geyser Service & Repair",
  "Other",
];
const sharedAddress = {
  pin: "401404",
  city: "Palghar",
  area: "Ib",
  flat: "3555",
  building: "Ib",
};
const addressAdvanceIsShared = servicesUnderTest.every((serviceName) => {
  const missing = firstMissingAddressField(sharedAddress);
  const allowed = isHomigoServiceAreaPincode(sharedAddress.pin);
  const rejected = !isHomigoServiceAreaPincode("410501");
  const greetingIsNotAPin = isGreeting("Hi") && isGreeting("नमस्कार") && firstMissingAddressField({
    ...sharedAddress,
    pin: "Hi",
  }) === "pincode";
  const menu = serviceProblemMenu("en", serviceName);
  const checked = validateBookingLocation({
    area: "Ib",
    pincode: "401404",
    addressLine: "3555, Ib, Ib, Palghar, 401404",
    flatNumber: "3555",
    buildingName: "Ib",
  });
  return (
    missing === null &&
    allowed &&
    rejected &&
    greetingIsNotAPin &&
    menu.includes("1️⃣") &&
    menu.includes("4️⃣") &&
    checked.area === "Ib" &&
    checked.components.buildingName === "Ib" &&
    !checked.gaps.includes("missing_area") &&
    serviceName.length > 0
  );
});
const greetingSteps = [
  ["service_selection", "ready", "service"],
  ["address_collection", "address_menu", "address_menu"],
  ["pincode_collection", "address_fields", "address_field"],
  ["service_selection", "problem_category", "problem"],
  ["date_selection", "date_selection", "date"],
  ["slot_selection", "slot_selection", "slot"],
  ["rate_card_confirmation", "awaiting_rate_confirmation", "summary"],
  ["completed", "booking_closed", "welcome"],
  ["service_selection", "nav_menu", "welcome"],
];
const greetingIsShared = servicesUnderTest.every((serviceName) =>
  greetingSteps.every(
    ([state, phase, expected]) =>
      greetingReplayTarget({ state, phase, navScreen: phase === "nav_menu" ? "main" : "" }) ===
        expected && serviceName.length > 0,
  ),
);
log(
  "a greeting repeats the current step for every service",
  greetingIsShared &&
    greetingReplayTarget({ state: "service_selection", phase: "nav_menu", navScreen: "help" }) === "help" &&
    greetingReplayTarget({ state: "service_selection", phase: "nav_menu", navScreen: "language" }) === "language",
);

log(
  "address confirmation rules are the same for every service",
  addressAdvanceIsShared,
);

log(
  "address questions are one field at a time",
  addressFieldPrompt("en", "pincode").includes("PIN") &&
    nextAddressStep("pincode") === "city" &&
    nextAddressStep("building") === "landmark" &&
    nextAddressStep("landmark") === "confirm" &&
    !addressFieldPrompt("en", "pincode").includes("building"),
);

log(
  "problem options follow the selected service",
  serviceProblemMenu("en", "Plumber").includes("Tap or pipe leak") &&
    serviceProblemMenu("mr", "Electrician").includes("वीज नाही"),
);

log(
  "closed booking notice starts a new journey",
  bookingClosedNotice("mr", {
    reference: "ABC12345",
    service: "Plumber",
    address: "Palghar",
    when: "2026-12-18",
    dateLabel: "१८ डिसेंबर",
    timeLabel: "१० ते १२",
  }).includes("विनंती क्रमांक") &&
    bookingClosedNotice("en", {
      reference: "ABC12345",
      service: "Plumber",
      address: "Palghar",
      when: "18 December",
      dateLabel: "18 December",
      timeLabel: "10 to 12",
    }).includes("Request ID") &&
    bookingClosedNotice("en", {
      reference: "ABC12345",
      service: "Plumber",
      address: "Palghar",
      when: "18 December",
      dateLabel: "18 December",
      timeLabel: "10 to 12",
    }).includes("Your booking request has been received!") &&
    bookingClosedNotice("en", {
      reference: "ABC12345",
      service: "Plumber",
      address: "Palghar",
      when: "18 December",
    }).includes("Finding a Service Partner") &&
    !bookingClosedNotice("en", {
      reference: "ABC12345",
      service: "Plumber",
      address: "Palghar",
      when: "18 December",
    }).includes("Your booking is confirmed") &&
    !bookingClosedNotice("en", {
      reference: "ABC12345",
      service: "Plumber",
      address: "Palghar",
      when: "18 December",
    }).includes("Your request is saved"),
);

const visitLine = "403, Ib, Palghar, Palghar, 401404";
const summary = bookingSummaryMessage("mr", {
  service: "Electrician",
  address: visitLine,
  problem: "वीज नाही",
  serviceDate: "2026-12-18",
  slotValue: "18:00-19:00",
});
log(
  "summary confirm accepts 1 and पुष्टी, and a short building stays a visit",
  summaryMenuChoice("1") === 1 &&
    summaryMenuChoice("1️⃣") === 1 &&
    summaryMenuChoice("पुष्टी करा") === 1 &&
    parseMenuNumber("2️⃣", 4) === 2 &&
    savedAddressChoice("1️⃣") === "confirm" &&
    canAssignNearbyWorker({
      area: "Palghar",
      pincode: "401404",
      addressLine: visitLine,
      city: "Palghar",
    }) &&
    summaryMenuChoice("पुष्टी") === 1 &&
    summaryMenuChoice("पुष्टि") === 1 &&
    summaryMenuChoice("बदला") === 2 &&
    summaryMenuChoice("रद्द") === 3 &&
    canAssignNearbyWorker({
      area: "Palghar",
      pincode: "401404",
      addressLine: visitLine,
      flatNumber: "403",
      buildingName: "Ib",
    }) &&
    summary.includes("🛠️ सेवा: Electrician") &&
    summary.includes("📍 पत्ता:") &&
    summary.includes("₹1,000") &&
    summary.includes("1️⃣ ✅ बुकिंग मान्य करा") &&
    !summary.includes("1 — मान्य") &&
    !summary.includes("0. Main menu"),
);

const acSummary = bookingSummaryMessage("mr", {
  service: "AC Technician",
  address: "520, Indiabulls, Palghar, Palghar, 401404",
  problem: "❄️ थंड होत नाही",
  serviceDate: "2026-12-28",
  slotValue: "18:00-19:00",
});
const acExpected = [
  "🛠️ सेवा: AC Technician",
  "",
  "📍 पत्ता:",
  "520, Indiabulls",
  "Palghar, Palghar",
  "401404",
  "",
  "🔍 कामाचा प्रकार: ❄️ थंड होत नाही",
  "",
  "📅 तारीख: २८ डिसेंबर, २०२६",
  "",
  "⏰ वेळ: 6 ते 7",
  "",
  "💰 शुल्क: ₹1,000",
  "",
  "💳 पेमेंट पद्धत: काम पूर्ण झाल्यावर निवडा",
  "",
  "━━━━━━━━━━━━━━",
  "",
  "तपशील तपासा आणि पर्याय निवडा:",
].join("\n");
log(
  "mr AC Technician summary matches the requested confirmation format",
  acSummary.startsWith(acExpected) &&
    acSummary.includes("1️⃣ ✅ बुकिंग मान्य करा") &&
    acSummary.includes("2️⃣ ✏️ तपशील बदला") &&
    acSummary.includes("3️⃣ ❌ बुकिंग रद्द करा") &&
    !acSummary.includes("*सेवा:*") &&
    !acSummary.includes("🧾"),
);

for (const [lang, serviceLine, addressLabel, instruction] of [
  ["mr", "🛠️ सेवा: Plumber", "📍 पत्ता:", "तपशील तपासा आणि पर्याय निवडा:"],
  ["hi", "🛠️ सेवा: Electrician", "📍 पता:", "विवरण जाँचें और एक विकल्प चुनें:"],
  ["en", "🛠️ Service: Carpenter", "📍 Address:", "Review the details and choose an option:"],
]) {
  const formatted = bookingSummaryMessage(lang, {
    service: serviceLine.split(": ")[1],
    address: "520, Indiabulls, Palghar, Palghar, 401404",
    problem: "Installation",
    serviceDate: "2026-12-28",
    slotValue: "18:00-19:00",
  });
  const presented = presentKnownMenu(formatted);
  const payload = presented
    ? buildWhatsAppListPayload(
        presented.body,
        presented.button,
        presented.rows,
        presented.section,
      )
    : null;
  const body = payload?.interactive?.body?.text ?? "";
  log(
    `${lang} booking summary keeps section spacing, multiline address, and list payload line breaks`,
    formatted.startsWith(serviceLine) &&
      formatted.includes(`${addressLabel}\n520, Indiabulls\nPalghar, Palghar\n401404`) &&
      formatted.includes(instruction) &&
      formatted.includes("━━━━━━━━━━━━━━") &&
      formatted.split("\n").length >= 20 &&
      !/पेमेंट पद्धत: Cash|Payment method: Cash|भुगतान का तरीका: Cash/i.test(formatted) &&
      presented?.kind === "summary" &&
      presented.rows[0]?.id === "rate:yes" &&
      presented.rows[1]?.id === "rate:change" &&
      presented.rows[2]?.id === "rate:no" &&
      presented.rows[3]?.id === "nav:home" &&
      body.includes("\n") &&
      body.includes("520, Indiabulls\nPalghar, Palghar\n401404") &&
      body.includes(instruction) &&
      !body.includes("1️⃣") &&
      payload.interactive.action.sections[0].rows[0].id === "rate:yes",
    `lines=${formatted.split("\n").length}`,
  );
}

const locality = validateBookingLocation({
  area: "Tembhode",
  city: "Palghar",
  pincode: "401404",
  flatNumber: "403",
  buildingName: "Ib",
  addressLine: "403, Ib, Tembhode, Palghar, 401404",
});
const outside = validateBookingLocation({
  area: "Vasai",
  pincode: "401404",
  flatNumber: "12",
  buildingName: "Sea View",
  addressLine: "12, Sea View, Vasai, 401404",
});
log(
  "city Palghar plus a local area is a visit, and Vasai stays outside",
  locality.status === "VALID" && outside.status !== "VALID",
);
log(
  "Hi during flat collection repeats the flat question",
  greetingReplayTarget({
    state: "address_collection",
    phase: "address_fields",
    addressStep: "flat",
  }) === "address_field",
);

const webhook = readFileSync("src/app/api/whatsapp/webhook/route.ts", "utf8");
log(
  "K. duplicate webhook events are skipped before the booking flow",
  webhook.includes("claim.duplicate") && webhook.includes("duplicate webhook skipped"),
);

const handler = readFileSync("src/lib/whatsapp/handler.ts", "utf8");
log(
  "W. a greeting uses the saved language path when language is already known",
  handler.includes("language_already_confirmed") &&
    handler.includes("sendCustomerWelcomeMenu") &&
    handler.includes("active_booking_support"),
);

function optionLines(text) {
  return text.split("\n").filter((line) => /^(?:\d{1,2}[.)]|\d\uFE0F?\u20E3)\s+/.test(line.trim()));
}

function menuOk(menu, expectedMode, minRows) {
  if (!menu) return false;
  const numbered = optionLines(menu.body);
  const titlesFit = menu.rows.every((row) => row.title.length <= 24);
  const ids = new Set(menu.rows.map((row) => row.id));
  return (
    menu.mode === expectedMode &&
    menu.rows.length >= minRows &&
    menu.rows.length <= 10 &&
    numbered.length === 0 &&
    optionLines(menu.fallback).length >= minRows - (menu.rows.some((row) => row.id === "nav:home") ? 1 : 0) &&
    titlesFit &&
    menu.button.length <= 20 &&
    menu.section.length <= 24 &&
    ids.size === menu.rows.length
  );
}

const main = presentKnownMenu(mainMenuBody("en"));
const mainMr = presentKnownMenu(mainMenuBody("mr"));
const mainHi = presentKnownMenu(mainMenuBody("hi"));
log(
  "list. main menu is a 4-row list and the body has no numbers",
  menuOk(main, "list", 4) &&
    menuOk(mainMr, "list", 4) &&
    menuOk(mainHi, "list", 4) &&
    main.rows.map((row) => row.id).join() === "main:1,main:2,main:3,main:4" &&
    mainMr.button === "पर्याय पाहा" &&
    mainHi.button === "विकल्प देखें" &&
    !main.rows.some((row) => row.id === "nav:home"),
);

const language = presentKnownMenu(languageMenuBody("mr"));
const onboarding = presentKnownMenu("Please select your preferred language:\n\n1. मराठी\n2. हिंदी\n3. English");
log(
  "list. language change and the first language choice are both lists",
  menuOk(language, "list", 4) &&
    language.rows.some((row) => row.id === "nav:home" && row.title === "मुख्य मेनू") &&
    menuOk(onboarding, "list", 3) &&
    !onboarding.rows.some((row) => row.id === "nav:home"),
);

const serviceList = presentKnownMenu(menu.body);
log(
  "list. service choices open as a list and keep svc ids",
  menuOk(serviceList, "list", 7) &&
    serviceList.rows[0].id === "svc:1" &&
    serviceList.rows.some((row) => row.id === "nav:home"),
);

const bookings = presentKnownMenu(myBookingsMenuBody("en"));
const help = presentKnownMenu(helpMenuBody("hi"));
const addresses = presentKnownMenu(myAddressesMenuBody("mr", "403, Ib"));
log(
  "list. bookings, help and saved-address screens use one list",
  menuOk(bookings, "list", 4) &&
    menuOk(help, "list", 4) &&
    menuOk(addresses, "list", 4) &&
    bookings.rows.at(-1).id === "nav:home" &&
    help.rows.at(-1).id === "nav:home" &&
    addresses.rows.at(-1).id === "nav:home",
);

const addressMenu = presentKnownMenu(addressSelectionMenu("en", "403, Ib, Tembhode"));
const savedChoice = presentKnownMenu(ASK_PREVIOUS_ADDRESS.en);
const summaryMenu = presentKnownMenu(bookingSummaryMessage("en", {
  service: "Plumber",
  address: "403, Ib",
  problem: "Leak",
  serviceDate: "2026-12-20",
  slotValue: "08:00-10:00",
}));
const problem = presentKnownMenu(serviceProblemMenu("mr", "Plumber"));
const details = presentKnownMenu(changeDetailsMenu("en"));
const edit = presentKnownMenu(ASK_EDIT_WHICH_FIELD.en);
const dates = presentKnownMenu(dateSelectionPrompt("en"));
const slots = presentKnownMenu(slotSelectionPrompt("mr", "2099-01-01"));
const clarify = presentKnownMenu(addressChoiceBody("en"));
const field = presentKnownMenu(addressFieldPrompt("en", "confirm"));
const menuChecks = {
  addressMenu: menuOk(addressMenu, "list", 4),
  savedChoice: menuOk(savedChoice, "list", 3),
  summaryMenu: menuOk(summaryMenu, "list", 4),
  summaryId: summaryMenu?.rows[0]?.id === "rate:yes",
  problem: menuOk(problem, "list", 4),
  details: menuOk(details, "list", 4),
  detailsBack: details?.rows.some((row) => row.id === "details:0"),
  edit: menuOk(edit, "list", 4),
  dates: menuOk(dates, "list", 3),
  slots: menuOk(slots, "list", 4),
  slotCount: (slots?.rows.length ?? 99) <= 10,
  clarify: menuOk(clarify, "list", 4),
  clarifyId: clarify?.rows[0]?.id === "addr:building",
  clarifyHome: !clarify?.rows.some((row) => row.id === "nav:home"),
  field: menuOk(field, "list", 2),
};
log(
  "list. every menu with two or more choices uses the shared list",
  Object.values(menuChecks).every(Boolean),
);

log(
  "list. a selected row becomes the same number the booking flow already reads",
  resolveInteractiveChoice({
    inputKind: "list",
    choiceId: "main:2",
    state: "service_selection",
    phase: "nav_menu",
    navScreen: "main",
  }).text === "2" &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "main:2",
      state: "service_selection",
      phase: "nav_menu",
      navScreen: "bookings",
    }).mismatch === true &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "nav:home",
      state: "service_selection",
      phase: "nav_menu",
      navScreen: "help",
    }).text === "0" &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "lang:1",
      state: "language_selection",
      phase: "",
    }).text === "1" &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "details:0",
      state: "rate_card_confirmation",
      phase: "change_booking_details",
    }).text === "0" &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "svc:2",
      state: "service_selection",
      phase: "booking",
    }).text === "2" &&
    resolveInteractiveChoice({
      inputKind: "text",
      textBody: "मुख्य मेनू",
      state: "service_selection",
      phase: "nav_menu",
    }).text === "मुख्य मेनू" &&
    languageFromMenuChoice("1") === "mr" &&
    savedAddressChoice("3") === "add",
);

const addressYes = presentKnownMenu(capturedAddressConfirmationMessage("en", "403, Ib, Tembhode"));
const previousOrNew = presentKnownMenu(addressConsistencyMessage("mr", {
  savedArea: "Tembhode",
  currentArea: "Palghar",
  currentPincode: "401404",
}));
const cancelConfirm = presentKnownMenu("Cancel ABCD1234?\n\n1. Yes, cancel\n2. No, go back");
const cancelTwo = presentKnownMenu("Reply with the number to cancel. This will ask you to confirm.\n\n1. Booking ABCD1234\n2. Request EFGH5678");
const serviceChange = presentKnownMenu(serviceChangeConfirmMessage("en", "Electrician", "Plumber"));
const serviceChangeMr = presentKnownMenu(serviceChangeConfirmMessage("mr", "Electrician", "Plumber"));
const serviceChangeHi = presentKnownMenu(serviceChangeConfirmMessage("hi", "Electrician", "Plumber"));
log(
  "list. address, cancel and service-change choices are lists",
  menuOk(addressYes, "list", 2) &&
    addressYes.rows.map((row) => row.id).join() === "address:yes,address:no" &&
    menuOk(previousOrNew, "list", 2) &&
    previousOrNew.rows[0].id === "address:yes" &&
    menuOk(field, "list", 2) &&
    field.rows.map((row) => row.id).join() === "field:1,field:2" &&
    menuOk(cancelConfirm, "list", 2) &&
    cancelConfirm.rows[0].id === "cancel:1" &&
    menuOk(cancelTwo, "list", 2) &&
    cancelTwo.rows.length <= 5 &&
    menuOk(serviceChange, "list", 2) &&
    menuOk(serviceChangeMr, "list", 2) &&
    menuOk(serviceChangeHi, "list", 2) &&
    serviceChange.rows.map((row) => row.id).join() === "svcchange:1,svcchange:2" &&
    serviceChange.rows[1].title === "Keep current" &&
    serviceChange.rows[1].description.includes("Electrician") &&
    serviceChangeMr.rows[0].title === "निश्चित करा" &&
    serviceChangeHi.rows[1].title === "यही रखें" &&
    !serviceChange.rows.some((row) => row.id === "nav:home") &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "svcchange:2",
      state: "service_selection",
      phase: "confirm_service_change",
    }).text === "2" &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "svcchange:2",
      state: "service_selection",
      phase: "booking",
    }).mismatch === true &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "address:yes",
      state: "address_collection",
      phase: "confirm_captured_address",
    }).text === "1",
);

log(
  "list. a one-option cash payment menu stays plain text",
  presentKnownMenu(paymentModeMenu("en")) === null &&
    presentKnownMenu(paymentModeMenu("mr")) === null,
);

const failed = tests.filter((ok) => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} option-menu tests passed`);
if (failed > 0) process.exit(1);
