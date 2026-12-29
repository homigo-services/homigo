/**
 * Specific-address choices. No WhatsApp send and no hosted database.
 */

import {
  addressChoiceBody,
  addressChoiceRows,
  addressSummary,
  clarificationTurn,
  snapshotAddressLine,
  clarifyPrompt,
  copyBookingAddress,
  parseAddressChoice,
  parseSharedLocation,
  recoverClarifyMode,
  sameSharedLocation,
  shouldOfferAddressChoices,
} from "../src/lib/whatsapp/address-clarification.ts";
import { buildWhatsAppListPayload } from "../src/lib/whatsapp/interactive.ts";
import { resolveInteractiveChoice } from "../src/lib/whatsapp/interactive.ts";
import { parseWhatsAppWebhook } from "../src/lib/whatsapp/parser.ts";
import { splitForNewBooking, openSession } from "../src/lib/whatsapp/session-model.ts";

const tests = [];
function log(name, ok, detail = "") {
  tests.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const body = addressChoiceBody("mr");
const rows = addressChoiceRows();
const payload = buildWhatsAppListPayload(body, "पत्ता निवडा", rows, "पत्ता");
log(
  "the four options are a WhatsApp list and the same numbered text",
  Boolean(payload) &&
    payload.interactive.action.sections[0].rows.length === 4 &&
    payload.interactive.action.sections[0].rows[0].id === "addr:building" &&
    body.includes("तुमचा नेमका Address निवडा किंवा भरा.") &&
    body.includes("1. Building / Society चे नाव") &&
    body.includes("2. जवळचा Landmark") &&
    body.includes("3. WhatsApp वर Live Location पाठवेन") &&
    body.includes("4. पूर्ण Address स्वतः लिहीन"),
);
log(
  "a missing list payload still leaves the numbered text",
  buildWhatsAppListPayload("", "पत्ता", rows) === null && body.includes("4. पूर्ण Address"),
);
log(
  "an address list reply is accepted only during address clarification",
  resolveInteractiveChoice({
    inputKind: "list",
    choiceId: "addr:landmark",
    state: "address_collection",
    phase: "address_clarification",
  }).text === "2" &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "addr:landmark",
      state: "service_selection",
      phase: "ready",
    }).mismatch === true,
);

log(
  "a clear address does not show the choices",
  shouldOfferAddressChoices({
    addressComplete: true,
    hasBuilding: true,
    hasFlat: true,
    mode: null,
  }) === false &&
    shouldOfferAddressChoices({
      addressComplete: false,
      hasBuilding: false,
      hasFlat: false,
      mode: null,
    }) === true &&
    shouldOfferAddressChoices({
      addressComplete: false,
      hasBuilding: true,
      hasFlat: false,
      mode: null,
    }) === false,
);

for (const sample of ["1", "Building / Society चे नाव", "इमारत"]) {
  log(`option 1 from ${sample}`, parseAddressChoice(sample) === 1);
}
log("option 2 landmark", parseAddressChoice("जवळचा Landmark") === 2 && parseAddressChoice("jawalcha landmark") === 2);
log("option 3 location", parseAddressChoice("WhatsApp वर Live Location पाठवेन") === 3);
log("option 4 full address", parseAddressChoice("पूर्ण Address स्वतः लिहीन") === 4);

const building = clarificationTurn({
  text: "Indiabulls Greens",
  mode: "building",
  hasArea: true,
  hasPin: true,
  hasBuilding: false,
  hasFlat: false,
});
log(
  "a building answer is saved as the building",
  building.action === "saved_building" && building.building === "Indiabulls Greens",
);

const landmark = clarificationTurn({
  text: "Railway station",
  mode: "landmark",
  hasArea: true,
  hasPin: true,
  hasBuilding: false,
  hasFlat: false,
});
log(
  "a landmark answer is saved as the landmark",
  landmark.action === "saved_landmark" &&
    landmark.landmark === "Railway station" &&
    landmark.building == null,
);

const locationPayload = {
  object: "whatsapp_business_account",
  entry: [
    {
      changes: [
        {
          value: {
            messages: [
              {
                id: "wamid.LOCATIONTEST",
                from: "919000000001",
                timestamp: "1710000000",
                type: "location",
                location: {
                  latitude: 19.6968,
                  longitude: 72.7654,
                  name: "Home",
                  address: "Palghar",
                },
              },
            ],
          },
        },
      ],
    },
  ],
};
const parsed = parseWhatsAppWebhook(locationPayload).messages[0];
log(
  "a WhatsApp location pin keeps latitude, longitude, name and address",
  parsed.location?.latitude === 19.6968 &&
    parsed.location?.longitude === 72.7654 &&
    parsed.location?.name === "Home" &&
    parsed.location?.address === "Palghar" &&
    parseSharedLocation({ latitude: 95, longitude: 10 }) === null,
);

const savedLocation = clarificationTurn({
  text: "",
  mode: "location",
  location: parsed.location,
  hasArea: true,
  hasPin: true,
  hasBuilding: false,
  hasFlat: false,
});
log(
  "the same location pin is not applied twice",
  savedLocation.action === "saved_location" &&
    sameSharedLocation(
      { latitude: 19.6968, longitude: 72.7654 },
      parsed.location,
    ) &&
    clarificationTurn({
      text: "",
      mode: "location",
      locationInvalid: true,
      hasArea: true,
      hasPin: true,
      hasBuilding: false,
      hasFlat: false,
    }).action === "ask_location",
);

const full = clarificationTurn({
  text: "Flat 403, Indiabulls Greens, Palghar 401404",
  mode: "full",
  hasArea: false,
  hasPin: false,
  hasBuilding: false,
  hasFlat: false,
  looksComplete: true,
});
log(
  "a typed full address is parsed by the existing address flow",
  full.action === "use_full_text" &&
    clarifyPrompt("mr", "full").includes("पूर्ण Address"),
);

log(
  "Marathi and Roman Marathi choices stay distinct from a sentence",
  parseAddressChoice("building che nav") === 1 &&
    clarificationTurn({
      text: "Hi",
      mode: "landmark",
      hasArea: true,
      hasPin: true,
      hasBuilding: false,
      hasFlat: false,
      isGreeting: true,
    }).action === "repeat",
);

const switched = clarificationTurn({
  text: "2",
  mode: "building",
  hasArea: true,
  hasPin: true,
  hasBuilding: false,
  hasFlat: false,
});
log("the customer can switch from building to landmark", switched.action === "ask_landmark");

const vague = clarificationTurn({
  text: "Station",
  mode: "menu",
  hasArea: true,
  hasPin: true,
  hasBuilding: false,
  hasFlat: false,
});
log(
  "an ambiguous place asks one clarification instead of saving a field",
  vague.action === "ask_ambiguous" && vague.token === "Station",
);

const restarted = recoverClarifyMode(
  JSON.stringify({ address_clarify_mode: "landmark", booking_area: "Palghar" }),
);
log("address clarification survives a restart", restarted === "landmark");

const previous = copyBookingAddress({
  building: "Old Society",
  landmark: "Old station",
  area: "Palghar",
  pincode: "401404",
});
const next = { ...previous, building: "New Society", landmark: "Market" };
log(
  "a new booking address does not change the previous booking snapshot",
  previous.building === "Old Society" && previous.landmark === "Old station" && next.building === "New Society",
);

const active = openSession({
  id: "s1",
  customerId: "customer-a",
  conversationId: "c1",
  state: "address_collection",
  now: "2026-12-16T00:00:00.000Z",
  bookingId: "booking-old",
  context: {
    booking_area: "Palghar",
    booking_pincode: "401404",
    booking_building_name: "Old Society",
    booking_landmark: "Old station",
  },
});
const split = splitForNewBooking(active, {
  id: "s2",
  bookingId: "booking-new",
  state: "service_selection",
  now: "2026-12-17T00:00:00.000Z",
  context: { booking_building_name: "New Society" },
});
log(
  "session history keeps the old building after a new booking starts",
  split.closed.bookingSnapshot.building === "Old Society" &&
    split.closed.bookingSnapshot.landmark === "Old station" &&
    split.opened.bookingSnapshot.building === "New Society",
);

const duplicate = parseWhatsAppWebhook(locationPayload).messages[0];
log(
  "a duplicate location webhook carries the same provider id and coordinates",
  duplicate.messageId === parsed.messageId &&
    sameSharedLocation(parsed.location, duplicate.location),
);

const recorded = snapshotAddressLine("Flat 12, Old Society, Palghar, 401404", {
  landmark: "Market",
  latitude: 19.6968,
  longitude: 72.7654,
});
log(
  "a booking snapshot keeps the landmark and pin beside the original area",
  recorded.includes("Palghar") &&
    recorded.includes("Landmark Market") &&
    recorded.includes("19.69680, 72.76540") &&
    !recorded.startsWith("Market"),
);

log(
  "the summary keeps landmark separate from the building",
  addressSummary({
    building: "Indiabulls Greens",
    landmark: "Railway station",
    area: "Palghar",
    pincode: "401404",
  }) === "Indiabulls Greens, Landmark Railway station, Palghar, 401404",
);

const failed = tests.filter((ok) => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} address clarification tests passed`);
if (failed > 0) process.exit(1);
