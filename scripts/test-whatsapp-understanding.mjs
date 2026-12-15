/**
 * AI understanding layer tests.
 * Deterministic extract remains authoritative. AI cannot invent or persist.
 */

import { parseAiUnderstandingJson } from "../src/lib/whatsapp/ai-understanding-types.ts";
import {
  extractBookingIntent,
} from "../src/lib/whatsapp/intent-extract.ts";
import {
  classifyCustomerIntent,
  looksLikeCancelIntent,
  looksLikeChangeAddress,
  looksLikePaymentQuery,
  looksLikeRateQuery,
  looksLikeServiceAreaQuery,
  looksLikeWorkerQuery,
} from "../src/lib/whatsapp/booking-intent.ts";
import {
  normalizeInboundMessage,
  understandCustomerMessage,
} from "../src/lib/whatsapp/understand-message.ts";
import { isHomigoServiceAreaPincode } from "../src/lib/whatsapp/pincode-validate.ts";
import { emptyAiUnderstanding } from "../src/lib/whatsapp/ai-understanding-types.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function classify(text, extra = {}) {
  const extracted = extractBookingIntent(text, {
    state: extra.state ?? "address_collection",
    phase: extra.phase ?? "booking",
    knownArea: extra.knownArea,
    knownPincode: extra.knownPincode,
  });
  return {
    extracted,
    intent: classifyCustomerIntent({
      text,
      extracted,
      state: extra.state ?? "address_collection",
      phase: extra.phase ?? "booking",
      hasServiceContext: extra.hasServiceContext ?? true,
    }),
  };
}

async function understand(text, extra = {}, aiClient = null) {
  return understandCustomerMessage({
    text,
    state: extra.state ?? "address_collection",
    phase: extra.phase ?? "booking",
    knownArea: extra.knownArea ?? "Palghar",
    knownPincode: extra.knownPincode ?? "401404",
    collectingField: extra.collectingField ?? "address_line",
    hasServiceContext: extra.hasServiceContext ?? true,
    collected: {
      service: extra.service ?? "Maid",
      area: extra.knownArea ?? "Palghar",
      pincode: extra.knownPincode ?? "401404",
    },
    aiClient,
    minConfidence: extra.minConfidence ?? 0.7,
  });
}

async function run() {
  console.log("WhatsApp understanding layer tests\n");

  log(
    "normalize collapses pin code spelling",
    normalizeInboundMessage("  my pin   code is 401404  ") === "my pincode is 401404",
  );

  const parsed = parseAiUnderstandingJson({
    intent: "CHANGE_ADDRESS",
    entities: { service: null, area: "Palghar", pincode: "401404" },
    confidence: 1.4,
    is_correction: true,
  });
  log(
    "schema clamps confidence and keeps grounded fields",
    parsed?.intent === "CHANGE_ADDRESS" &&
      parsed.confidence === 1 &&
      parsed.entities.area === "Palghar" &&
      parsed.entities.pincode === "401404",
    JSON.stringify(parsed),
  );
  log("invalid intent JSON is rejected", parseAiUnderstandingJson({ intent: "HACK_DB" }) === null);

  log(
    "greeting hi has no booking fields",
    !extractBookingIntent("hi").serviceName &&
      !extractBookingIntent("hi").area &&
      !extractBookingIntent("hi").pincode,
  );
  log("hello is greeting-classifiable", extractBookingIntent("hello").serviceName == null);
  log(
    "bare book / new booking / I want to book do not assign a service",
    ["book", "new booking", "I want to book", "start"].every(
      (text) => extractBookingIntent(text).serviceName == null,
    ),
  );
  log(
    "electrician pahije extracts Electrician without date or slot",
    extractBookingIntent("electrician pahije").serviceName === "Electrician" &&
      extractBookingIntent("electrician pahije").dateIso == null,
  );
  log(
    "mala cleaning pahije extracts Maid",
    extractBookingIntent("mala cleaning pahije").serviceName === "Maid",
  );
  log(
    "ghar clean karaycha ahe extracts Maid",
    extractBookingIntent("ghar clean karaycha ahe").serviceName === "Maid",
  );
  log(
    "udya sakali ya extracts tomorrow morning slot",
    Boolean(extractBookingIntent("udya sakali ya").dateIso) &&
      Boolean(extractBookingIntent("udya sakali ya").slot),
  );
  log(
    "address change karaycha ahe is CHANGE_ADDRESS",
    looksLikeChangeAddress("address change karaycha ahe") &&
      classify("address change karaycha ahe").intent === "CHANGE_ADDRESS",
  );
  log(
    "mala booking cancel karaychi ahe is cancel",
    looksLikeCancelIntent("mala booking cancel karaychi ahe") &&
      classify("mala booking cancel karaychi ahe").intent === "CANCEL_BOOKING",
  );
  log(
    "Panvel availability is SERVICE_AREA_QUERY not area persist intent",
    looksLikeServiceAreaQuery("tumchi service Panvel madhe ahe ka?") &&
      classify("tumchi service Panvel madhe ahe ka?").intent === "SERVICE_AREA_QUERY",
  );
  log(
    "rate kiti ahe is RATE_QUERY",
    looksLikeRateQuery("rate kiti ahe?") &&
      classify("rate kiti ahe?").intent === "RATE_QUERY",
  );
  log(
    "worker kadhi yeil is WORKER_QUERY",
    looksLikeWorkerQuery("worker kadhi yeil?") &&
      classify("worker kadhi yeil?").intent === "WORKER_QUERY",
  );
  log(
    "payment online query",
    looksLikePaymentQuery("payment online karu shakto ka?") &&
      classify("payment online karu shakto ka?").intent === "PAYMENT_QUERY",
  );
  log(
    "AC service ahe ka is FAQ/service-area, not forced book",
    classify("AC service ahe ka?").intent === "FAQ" ||
      classify("AC service ahe ka?").intent === "SERVICE_AREA_QUERY",
  );
  const acAvail = classify("AC service available ahe ka?");
  log(
    "AC service available ahe ka does not extract area Available",
    String(acAvail.extracted.area ?? "").toLowerCase() !== "available" &&
      (acAvail.intent === "FAQ" || acAvail.intent === "SERVICE_AREA_QUERY"),
    JSON.stringify(acAvail.extracted),
  );
  log(
    "mala kahi vegla vicharaycha ahe is FAQ",
    classify("mala kahi vegla vicharaycha ahe").intent === "FAQ",
  );
  log(
    "400001 extracts PIN and is not Homigo service PIN",
    extractBookingIntent("400001").pincode === "400001" &&
      isHomigoServiceAreaPincode("400001") === false,
  );
  log(
    "New Panvel Sector 17 extracts area without inventing PIN",
    extractBookingIntent("New Panvel Sector 17").area != null &&
      !extractBookingIntent("New Panvel Sector 17").pincode,
  );

  const outOfOrder = await understand("Saturday la booking pahije", {
    collectingField: "address_line",
    state: "address_collection",
  });
  log(
    "out-of-order Saturday during address is date, not address",
    Boolean(outOfOrder.extracted.dateIso) && !outOfOrder.extracted.addressLine,
    JSON.stringify(outOfOrder.extracted),
  );

  const detOnly = await understand("Palghar 401404", {}, null);
  log(
    "AI disabled path equals deterministic extract",
    detOnly.extracted.area === "Palghar" &&
      detOnly.extracted.pincode === "401404" &&
      detOnly.ai.used === false,
  );

  const invented = await understand("I need cleaning", {}, async () => ({
    ...emptyAiUnderstanding("BOOK_SERVICE"),
    intent: "BOOK_SERVICE",
    confidence: 0.99,
    entities: {
      ...emptyAiUnderstanding().entities,
      service: "cleaning",
      pincode: "401404",
      area: "Palghar",
    },
  }));
  log(
    "AI cannot invent Palghar 401404 when not in the message",
    invented.extracted.serviceName === "Maid" &&
      invented.extracted.pincode !== "401404" &&
      invented.extracted.area !== "Palghar",
    JSON.stringify(invented.extracted),
  );

  const low = await understand("ho te", { state: "date_selection" }, async () => ({
    ...emptyAiUnderstanding("CONFIRM"),
    intent: "CONFIRM",
    confidence: 0.41,
  }));
  log(
    "low-confidence AI confirm is not used",
    low.intent !== "CONFIRM_BOOKING" && low.ai.confidence === 0.41,
    low.intent,
  );

  const grounded = await understand(
    "mala cleaning Saturday la 2 vajta pahije New Panvel 410206",
    { hasServiceContext: false, knownArea: null, knownPincode: null },
    async () => ({
      ...emptyAiUnderstanding("BOOK_SERVICE"),
      intent: "BOOK_SERVICE",
      confidence: 0.95,
      has_multiple_entities: true,
      entities: {
        ...emptyAiUnderstanding().entities,
        service: "cleaning",
        date: "Saturday",
        time: "2 vajta",
        area: "New Panvel",
        pincode: "410206",
      },
    }),
  );
  log(
    "multi-entity message keeps service/date/area/PIN from the text",
    grounded.extracted.serviceName === "Maid" &&
      Boolean(grounded.extracted.dateIso) &&
      grounded.extracted.pincode === "410206",
    JSON.stringify(grounded.extracted),
  );

  const correction = await understand(
    "nako udya, Saturday la kara",
    { state: "date_selection" },
    async () => ({
      ...emptyAiUnderstanding("CHANGE_DATE"),
      intent: "CHANGE_DATE",
      confidence: 0.93,
      is_correction: true,
      entities: { ...emptyAiUnderstanding().entities, date: "Saturday" },
    }),
  );
  log(
    "correction flag + Saturday date from mixed Marathi",
    correction.extracted.isCorrection === true && Boolean(correction.extracted.dateIso),
    JSON.stringify(correction.extracted),
  );

  const conflict = await understand("Palghar", {}, async () => ({
    ...emptyAiUnderstanding("PROVIDE_LOCATION"),
    intent: "PROVIDE_LOCATION",
    confidence: 0.99,
    entities: { ...emptyAiUnderstanding().entities, area: "Vasai" },
  }));
  log(
    "deterministic Palghar wins over AI Vasai",
    conflict.extracted.area === "Palghar",
    conflict.extracted.area,
  );

  const failed = tests.filter((t) => !t.ok);
  console.log(`\n${passCount}/${tests.length} passed`);
  if (failed.length) {
    console.log("Failures:");
    for (const item of failed) console.log(` - ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
    process.exitCode = 1;
  }
}

run();
