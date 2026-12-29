/**
 * Context phrases and WhatsApp button/list payloads. No Graph calls. No database.
 */

import { extractBookingIntent, extractWholeMessageYesNo } from "../src/lib/whatsapp/intent-extract.ts";
import {
  looksLikeProblemDescription,
  looksLikeUnspecifiedServiceChange,
} from "../src/lib/whatsapp/address-change-intent.ts";
import {
  classifyCustomerIntent,
  looksLikeAnotherBooking,
  looksLikeBookingStatusQuery,
  looksLikeUseSavedAddress,
  shouldStartCleanBookingFromGreeting,
} from "../src/lib/whatsapp/booking-intent.ts";
import { isHomigoServiceAreaPincode } from "../src/lib/whatsapp/pincode-validate.ts";
import { isGreeting } from "../src/lib/whatsapp/parser.ts";
import {
  currentLocationFromParts,
  mergeCurrentLocation,
} from "../src/lib/whatsapp/location-correction.ts";
import {
  buildWhatsAppButtonPayload,
  buildWhatsAppListPayload,
} from "../src/lib/whatsapp/interactive.ts";
import { parseWhatsAppWebhook } from "../src/lib/whatsapp/parser.ts";
import { resolveInteractiveChoice } from "../src/lib/whatsapp/interactive.ts";
import {
  isDelayedInboundText,
  shouldSendDelayedNotice,
} from "../src/lib/whatsapp/conversation-inactivity.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const saved = currentLocationFromParts({
  area: "Palghar",
  pincode: "401404",
  flatNumber: "403",
  buildingName: "Indiabulls",
  addressLine: "Flat 403, Indiabulls, Palghar, 401404",
});

function keepsPin(text) {
  const extracted = extractBookingIntent(text, {
    state: "address_collection",
    collectingField: "address_line",
    knownArea: "Palghar",
    knownPincode: "401404",
  });
  const merged = mergeCurrentLocation({
    current: saved,
    incoming: extracted,
    text,
    isCorrection: false,
  });
  return (
    !extracted.area &&
    !extracted.pincode &&
    merged.current.pincode === "401404" &&
    merged.current.area === "Palghar" &&
    merged.changed === false
  );
}

const phrases = [
  "Te already dila aahe",
  "Pincode varach dila",
  "I already shared this",
  "Dila ahe pincode",
];
for (const phrase of phrases) {
  log(`already-provided keeps Palghar 401404: ${phrase}`, keepsPin(phrase));
}

log(
  "Same address is a saved-address reference",
  looksLikeUseSavedAddress("Same address"),
);
log(
  "Ho, tech is yes",
  extractWholeMessageYesNo("Ho, tech") === "yes",
);
log(
  "Nahi, dusra service pahije does not become an area",
  looksLikeUnspecifiedServiceChange("Nahi, dusra service pahije") &&
    !extractBookingIntent("Nahi, dusra service pahije", {
      state: "address_collection",
      knownArea: "Palghar",
      knownPincode: "401404",
    }).area,
);
log(
  "named service change still extracts Electrician",
  extractBookingIntent("plumber nako electrician pahije").serviceName === "Electrician",
);

const buttons = buildWhatsAppButtonPayload("Confirm this address?\n\nReply 1 or 2.", [
  { id: "1", title: "Yes" },
  { id: "2", title: "No" },
]);
const buttonAction = buttons.interactive.action.buttons;
log(
  "confirm buttons are Cloud API reply buttons with text fallback in the body",
  buttons.type === "interactive" &&
    buttons.interactive.type === "button" &&
    buttons.interactive.body.text.includes("Reply 1 or 2") &&
    buttonAction.length === 2 &&
    buttonAction[0].reply.id === "1" &&
    buttonAction[0].reply.title.length <= 20,
);

const tooMany = buildWhatsAppButtonPayload("Choose", [
  { id: "1", title: "One" },
  { id: "2", title: "Two" },
  { id: "3", title: "Three" },
  { id: "4", title: "Four" },
]);
log(
  "button payload keeps at most 3 buttons",
  tooMany.interactive.action.buttons.length === 3,
);

const list = buildWhatsAppListPayload(
  "Please select a service:\n\n1. AC Technician\n\nReply with the service number.",
  "Services",
  [
    { id: "1", title: "AC Technician" },
    { id: "2", title: "Electrician" },
    { id: "3", title: "Plumber" },
    { id: "4", title: "Carpenter" },
    { id: "5", title: "Motor Technician" },
  ],
);
const rows = list.interactive.action.sections[0].rows;
log(
  "service list has 5 rows and the numbered text stays in the body",
  list.interactive.type === "list" &&
    list.interactive.action.button === "Services" &&
    rows.length === 5 &&
    rows[0].id === "1" &&
    rows[0].title.length <= 24 &&
    list.interactive.body.text.includes("1. AC Technician") &&
    list.interactive.body.text.includes("\n"),
);
log(
  "empty list falls back to no payload",
  buildWhatsAppListPayload("menu", "Services", []) == null,
);

function webhook(message) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: { messaging_product: "whatsapp", messages: [message] },
          },
        ],
      },
    ],
  };
}

const buttonReply = parseWhatsAppWebhook(
  webhook({
    from: "910000000000",
    id: "wamid.TEST_BUTTON",
    timestamp: "1797430300",
    type: "interactive",
    interactive: { type: "button_reply", button_reply: { id: "address:yes", title: "Yes" } },
  }),
).messages[0];
const listReply = parseWhatsAppWebhook(
  webhook({
    from: "910000000000",
    id: "wamid.TEST_LIST",
    timestamp: "1797430301",
    type: "interactive",
    interactive: {
      type: "list_reply",
      list_reply: { id: "svc:2", title: "Electrician", description: "" },
    },
  }),
).messages[0];
const duplicate = parseWhatsAppWebhook(
  webhook({
    from: "910000000000",
    id: "wamid.TEST_LIST",
    timestamp: "1797430301",
    type: "interactive",
    interactive: { type: "list_reply", list_reply: { id: "svc:2", title: "Electrician" } },
  }),
).messages[0];

const addressYes = resolveInteractiveChoice({
  inputKind: buttonReply.inputKind,
  choiceId: buttonReply.choiceId,
  textBody: buttonReply.textBody,
  state: "address_collection",
  phase: "confirm_captured_address",
});
const addressYesOnRateCard = resolveInteractiveChoice({
  inputKind: buttonReply.inputKind,
  choiceId: buttonReply.choiceId,
  textBody: buttonReply.textBody,
  state: "rate_card_confirmation",
  phase: "awaiting_rate_confirmation",
});
const typedYes = resolveInteractiveChoice({
  inputKind: "text",
  textBody: "Ho",
  state: "rate_card_confirmation",
  phase: "awaiting_rate_confirmation",
});
const listChoice = resolveInteractiveChoice({
  inputKind: listReply.inputKind,
  choiceId: listReply.choiceId,
  textBody: listReply.textBody,
  state: "service_selection",
  phase: "booking",
});
log(
  "address button yes is accepted only for the address question",
  buttonReply.inputKind === "button" &&
    buttonReply.choiceId === "address:yes" &&
    buttonReply.textBody === "Yes" &&
    addressYes.text === "1" &&
    addressYes.mismatch === false &&
    addressYesOnRateCard.mismatch === true &&
    typedYes.text === "Ho" &&
    typedYes.mismatch === false,
);
log(
  "list reply selects a service only during service selection",
  listReply.inputKind === "list" &&
    listReply.choiceId === "svc:2" &&
    listReply.messageId === duplicate.messageId &&
    listChoice.text === "2" &&
    listChoice.mismatch === false &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "svc:2",
      state: "worker_assignment",
    }).mismatch === true &&
    extractBookingIntent("2", {
      state: "service_selection",
      menu: [{ index: 2, id: "svc-electrician", name: "Electrician" }],
    }).serviceName === "Electrician",
);

function intentOf(text, state, phase) {
  const extracted = extractBookingIntent(text, { state, phase, knownArea: "Palghar", knownPincode: "401404" });
  return {
    extracted,
    intent: classifyCustomerIntent({
      text,
      extracted,
      state,
      phase,
      hasServiceContext: state !== "service_selection",
    }),
  };
}

const question = intentOf("Kadhi milel", "worker_assignment", "worker_matching_pending");
const questionMerged = mergeCurrentLocation({
  current: saved,
  incoming: question.extracted,
  text: "Kadhi milel",
  isCorrection: false,
});
const followUp = intentOf("Kadhi milel ase vicharle", "pincode_collection", "booking");
const followMerged = mergeCurrentLocation({
  current: saved,
  incoming: followUp.extracted,
  text: "Kadhi milel ase vicharle",
  isCorrection: false,
});
log(
  "Kadhi milel stays a worker question and does not clear Palghar 401404",
  question.intent === "WORKER_QUERY" &&
    !question.extracted.area &&
    questionMerged.current.area === "Palghar" &&
    questionMerged.current.pincode === "401404" &&
    questionMerged.changed === false &&
    followUp.intent === "WORKER_QUERY" &&
    followUp.extracted.area == null &&
    followMerged.current.pincode === "401404",
  JSON.stringify({ area: followUp.extracted.area, intent: question.intent }),
);

const hi = intentOf("Hi", "service_selection", "ready");
const plumber = intentOf("Mala plumber pahije", "service_selection", "booking");
const electrician = intentOf("Plumber nako, electrician pahije", "service_selection", "booking");
const ho = intentOf("Ho", "rate_card_confirmation", "awaiting_rate_confirmation");
const nahi = intentOf("Nahi", "rate_card_confirmation", "awaiting_rate_confirmation");
const otherService = intentOf("Nahi, dusra service pahije", "address_collection", "booking");
const cancel = intentOf("Booking cancel kara", "worker_assignment", "worker_matching_pending");
const tomorrow = intentOf("Udya service pahije", "service_selection", "booking");
const sameAddress = intentOf("Toch address use kara", "address_collection", "confirm_saved_address");
const dila = intentOf("Dila ahe", "pincode_collection", "booking");
const dilaMerged = mergeCurrentLocation({
  current: saved,
  incoming: dila.extracted,
  text: "Dila ahe",
  isCorrection: false,
});
log(
  "context examples keep their meaning",
  isGreeting("Hi") &&
    !hi.extracted.area &&
    plumber.extracted.serviceName === "Plumber" &&
    electrician.extracted.serviceName === "Electrician" &&
    ho.extracted.yesNo === "yes" &&
    nahi.extracted.yesNo === "no" &&
    !otherService.extracted.area &&
    looksLikeUnspecifiedServiceChange("Nahi, dusra service pahije") &&
    cancel.intent === "CANCEL_BOOKING" &&
    Boolean(tomorrow.extracted.dateIso) &&
    tomorrow.intent !== "WORKER_QUERY" &&
    sameAddress.intent === "USE_SAVED_ADDRESS" &&
    dilaMerged.current.pincode === "401404" &&
    dilaMerged.changed === false,
  JSON.stringify({
    plumber: plumber.extracted.serviceName,
    electrician: electrician.extracted.serviceName,
    ho: ho.extracted.yesNo,
    nahi: nahi.extracted.yesNo,
    tomorrow: tomorrow.extracted.dateIso,
    cancel: cancel.intent,
    same: sameAddress.intent,
    dilaArea: dila.extracted.area,
  }),
);
log(
  "a delayed button webhook is ignored by the same timestamp gate",
  isDelayedInboundText(buttonReply.timestamp, new Date(1797430300 * 1000 + 20 * 60 * 1000)),
);

const leak = extractBookingIntent("Bathroom tap leakage", {
  state: "service_selection",
  phase: "problem_description",
});
const tomorrowSend = extractBookingIntent("Udya pathva", { state: "date_selection" });
log(
  "problem text is not an address and Udya pathva is a date",
  looksLikeProblemDescription("Bathroom tap leakage") &&
    !looksLikeProblemDescription("Mala plumber pahije") &&
    !leak.area &&
    !leak.buildingName &&
    !leak.addressLine &&
    Boolean(tomorrowSend.dateIso) &&
    !tomorrowSend.area,
  JSON.stringify({ leak, tomorrow: tomorrowSend.dateIso, area: tomorrowSend.area }),
);

const frustration = extractBookingIntent("Tu veda zalay", {
  state: "address_collection",
  knownArea: "Palghar",
  knownPincode: "401404",
});
const examples = {
  plumber: extractBookingIntent("Mala plumber pahije"),
  leak: extractBookingIntent("Bathroom madhla nal leak hotoy"),
  electrician: extractBookingIntent("Mala electrician pahije"),
  fan: extractBookingIntent("Fan chalu hot nahi"),
  ac: extractBookingIntent("AC repair karaycha aahe"),
  plumberHi: extractBookingIntent("Plumber chahiye"),
  need: extractBookingIntent("I need a plumber"),
  tap: extractBookingIntent("My bathroom tap is leaking"),
  needElec: extractBookingIntent("Need an electrician"),
};
log(
  "frustration is not a building and Hi does not restart address collection",
  !frustration.area &&
    !frustration.buildingName &&
    !frustration.addressLine &&
    isGreeting("Hi") &&
    !shouldStartCleanBookingFromGreeting("address_collection", "Hi", {}),
);
log(
  "service and problem examples stay out of the address fields",
  examples.plumber.serviceName === "Plumber" &&
    !examples.plumber.area &&
    examples.leak.serviceName === "Plumber" &&
    !examples.leak.area &&
    looksLikeProblemDescription("Bathroom madhla nal leak hotoy") &&
    examples.electrician.serviceName === "Electrician" &&
    examples.fan.serviceName == null &&
    !examples.fan.area &&
    looksLikeProblemDescription("Fan chalu hot nahi") &&
    examples.ac.serviceName === "AC Technician" &&
    looksLikeProblemDescription("AC repair karaycha aahe") &&
    examples.plumberHi.serviceName === "Plumber" &&
    examples.need.serviceName === "Plumber" &&
    looksLikeProblemDescription("My bathroom tap is leaking") &&
    !examples.tap.area &&
    examples.needElec.serviceName === "Electrician",
  JSON.stringify({
    leak: examples.leak.serviceName,
    ac: examples.ac.serviceName,
    fanArea: examples.fan.area ?? null,
  }),
);
const vasai = extractBookingIntent("Vasai madhe rahato", {
  state: "address_collection",
  knownArea: "Palghar",
  knownPincode: "401404",
});
const vasaiMerged = mergeCurrentLocation({
  current: saved,
  incoming: vasai,
  text: "Vasai madhe rahato",
  isCorrection: Boolean(vasai.isCorrection),
});
log(
  "Vasai madhe rahato is a location correction, not a random building",
  vasai.area?.toLowerCase() === "vasai" &&
    !vasai.buildingName &&
    vasaiMerged.current.area?.toLowerCase() === "vasai" &&
    !vasaiMerged.current.pincode,
  JSON.stringify({ area: vasai.area, building: vasai.buildingName, pin: vasaiMerged.current.pincode }),
);
log(
  "a late replay sends one notice, then stays quiet",
  shouldSendDelayedNotice(null, 1_000) &&
    !shouldSendDelayedNotice(new Date(1_000).toISOString(), 1_000 + 60_000) &&
    shouldSendDelayedNotice(new Date(1_000).toISOString(), 1_000 + 11 * 60_000),
);
const panvel = extractBookingIntent("Mi New Panvel Sector 17 madhe rahto");
log(
  "a second booking and a past booking stay different",
  looksLikeAnotherBooking("Mala dusri booking karaychi aahe") &&
    looksLikeBookingStatusQuery("Magchi booking kay zali") &&
    !looksLikeAnotherBooking("Magchi booking kay zali"),
);
log(
  "New Panvel is an area, not a building or a PIN",
  /panvel/i.test(panvel.area ?? "") && !panvel.pincode && !panvel.buildingName,
  JSON.stringify({ area: panvel.area ?? null, building: panvel.buildingName ?? null }),
);
log(
  "Palghar city PIN stays 401404 and 400001 stays outside",
  isHomigoServiceAreaPincode("401404") &&
    !isHomigoServiceAreaPincode("400001") &&
    !isHomigoServiceAreaPincode("410501"),
);

console.log(`\n${passCount}/${tests.length} hybrid conversation tests passed`);
if (passCount !== tests.length) process.exit(1);
