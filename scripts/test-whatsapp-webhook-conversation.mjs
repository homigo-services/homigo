/**
 * Module 2 webhook and conversation checks.
 * Offline only. No hosted Supabase, no Graph send, no live-test server.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-whatsapp-webhook-conversation.mjs
 */

import { createHmac } from "node:crypto";
import { GET, ingestWhatsAppWebhook } from "../src/app/api/whatsapp/webhook/route.ts";
import {
  classifyInboundMessage,
  shouldKeepStateWithoutAdvance,
} from "../src/lib/whatsapp/input-classify.ts";
import {
  CONVERSATION_INACTIVITY_MS,
  computeExpiresAt,
  isConversationExpired,
  isConversationInactiveExpired,
} from "../src/lib/whatsapp/conversation-inactivity.ts";
import { extractBookingIntent } from "../src/lib/whatsapp/intent-extract.ts";
import { isGreeting, parseWhatsAppWebhook } from "../src/lib/whatsapp/parser.ts";
import {
  LANGUAGE_SELECTION_PROMPT,
  ONBOARDING_WELCOME_WITH_LANGUAGE,
  parseLanguageSelection,
} from "../src/lib/whatsapp/messages.ts";
import {
  greetingWelcomeWithMenu,
  isExactMainMenuKey,
  languageFromGreeting,
  languageFromMenuChoice,
  mainMenuBody,
} from "../src/lib/whatsapp/option-menus.ts";
import { buildServiceMenuMessage } from "../src/lib/whatsapp/service-menu.ts";
import {
  expireActiveChat,
  openSession,
  recoverSession,
} from "../src/lib/whatsapp/session-model.ts";
import { tryClaimWebhookEvent } from "../src/lib/whatsapp/conversation.ts";

process.env.WHATSAPP_MOCK_SEND = "true";
process.env.SMS_MOCK_SEND = "true";
process.env.RAZORPAY_MOCK_MODE = "true";
delete process.env.ALLOW_REMOTE_SUPABASE;
delete process.env.HOMIGO_LIVE_WHATSAPP_TEST;

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function matchRow(row, filters) {
  if (!row) return false;
  return filters.every((filter) => row[filter.col] === filter.val);
}

function createLedger() {
  const state = { row: null };
  const client = {
    from() {
      return {
        insert(values) {
          if (state.row?.message_id === values.message_id) {
            return Promise.resolve({ error: { code: "23505", message: "duplicate key" } });
          }
          state.row = { ...values };
          return Promise.resolve({ error: null });
        },
        update(patch) {
          const filters = [];
          const api = {
            eq(col, val) {
              filters.push({ col, val });
              return api;
            },
            select() {
              return api;
            },
            maybeSingle() {
              if (!matchRow(state.row, filters)) {
                return Promise.resolve({ data: null, error: null });
              }
              Object.assign(state.row, patch);
              return Promise.resolve({
                data: { message_id: state.row.message_id },
                error: null,
              });
            },
            then(resolve, reject) {
              if (!matchRow(state.row, filters)) {
                return Promise.resolve({ error: null }).then(resolve, reject);
              }
              Object.assign(state.row, patch);
              return Promise.resolve({ error: null }).then(resolve, reject);
            },
          };
          return api;
        },
        select() {
          const filters = [];
          const api = {
            eq(col, val) {
              filters.push({ col, val });
              return api;
            },
            maybeSingle() {
              if (!matchRow(state.row, filters)) {
                return Promise.resolve({ data: null, error: null });
              }
              return Promise.resolve({ data: { ...state.row }, error: null });
            },
          };
          return api;
        },
      };
    },
  };
  return { client, state };
}

function hiPayload(messageId, text = "Hi") {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                {
                  id: messageId,
                  from: "919000000001",
                  timestamp: "1710000000",
                  type: "text",
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function postRequest(body, headers = {}) {
  return new Request("http://local.test/api/whatsapp/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const savedEnv = {
  NODE_ENV: process.env.NODE_ENV,
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN,
  WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
};

process.env.NODE_ENV = "development";
process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = "module2-verify-token";
process.env.WHATSAPP_APP_SECRET = "module2-app-secret";

const goodGet = await GET(
  new Request(
    "http://local.test/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=module2-verify-token&hub.challenge=CHALLENGE123",
  ),
);
log(
  "1. GET verification returns the challenge",
  goodGet.status === 200 && (await goodGet.text()) === "CHALLENGE123",
);

const badToken = await GET(
  new Request(
    "http://local.test/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=CHALLENGE123",
  ),
);
log("1. GET verification rejects a wrong token", badToken.status === 403);

const missingChallenge = await GET(
  new Request(
    "http://local.test/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=module2-verify-token",
  ),
);
log("1. GET verification rejects a missing challenge", missingChallenge.status === 403);

const parsedHi = parseWhatsAppWebhook(hiPayload("wamid.hi.1", "Hi"));
log(
  "2. incoming Hi is parsed as a greeting",
  parsedHi.messages.length === 1 &&
    parsedHi.messages[0].textBody === "Hi" &&
    isGreeting("Hi") &&
    languageFromGreeting("Hi") === "en",
);

log(
  "2. Hi does not extract a service or PIN",
  (() => {
    const extracted = extractBookingIntent("Hi");
    return !extracted.serviceName && !extracted.pincode && !extracted.area;
  })(),
);

const serviceMenu = buildServiceMenuMessage(
  [
    "AC Technician",
    "Electrician",
    "Plumber",
    "Carpenter",
    "Motor Technician",
    "Geyser Service & Repair",
  ].map((name, index) => ({ id: `svc-${index + 1}`, name })),
  "en",
);
log(
  "3. main menu and service menu stay numbered",
  mainMenuBody("en").includes("Book a Service") &&
    mainMenuBody("en").includes("My Bookings") &&
    greetingWelcomeWithMenu("en", serviceMenu.body).includes("Welcome Back to Homigo") &&
    ONBOARDING_WELCOME_WITH_LANGUAGE.includes(LANGUAGE_SELECTION_PROMPT),
);

log(
  "4. language selection accepts 1/2/3 and rejects chatter",
  parseLanguageSelection("1") === "mr" &&
    parseLanguageSelection("2") === "hi" &&
    parseLanguageSelection("3") === "en" &&
    parseLanguageSelection("asdfgh") == null &&
    languageFromMenuChoice("1") === "mr",
);

log(
  "5. menu 0 returns to the main menu and service 1 is Plumber",
  isExactMainMenuKey("0") &&
    extractBookingIntent("1", { state: "service_selection", menu: serviceMenu.menu }).serviceName ===
      "Plumber" &&
    !serviceMenu.body.includes("Motor Technician") &&
    serviceMenu.body.includes("Geyser Service & Repair") &&
    serviceMenu.body.includes("Other"),
);

const invalidLanguage = classifyInboundMessage({
  text: "xyz",
  state: "language_selection",
  extracted: extractBookingIntent("xyz", { state: "language_selection" }),
  hasCurrentServiceId: false,
  isValidCurrentMenuChoice: Boolean(parseLanguageSelection("xyz")),
});
log(
  "6. invalid language input stays on the same step",
  invalidLanguage === "irrelevant" && shouldKeepStateWithoutAdvance(invalidLanguage),
);

const ledger = createLedger();
let hiCalls = 0;
const firstHi = await ingestWhatsAppWebhook(postRequest(hiPayload("wamid.dup.1")), {
  createClient: () => ledger.client,
  handleText: async () => {
    hiCalls += 1;
    return { handled: true, replied: true };
  },
});
const secondHi = await ingestWhatsAppWebhook(postRequest(hiPayload("wamid.dup.1")), {
  createClient: () => ledger.client,
  handleText: async () => {
    hiCalls += 1;
    return { handled: true, replied: true };
  },
});
log(
  "7. a repeated Hi webhook is handled once",
  firstHi.status === 200 && secondHi.status === 200 && hiCalls === 1 && ledger.state.row?.status === "processed",
);

const claimLedger = createLedger();
const firstClaim = await tryClaimWebhookEvent(claimLedger.client, {
  messageId: "wamid.claim.1",
  eventType: "text",
});
await claimLedger.client
  .from()
  .update({ status: "processed" })
  .eq("message_id", "wamid.claim.1");
const duplicateClaim = await tryClaimWebhookEvent(claimLedger.client, {
  messageId: "wamid.claim.1",
  eventType: "text",
});
log(
  "8. a processed message id is not claimed again",
  firstClaim.claimed === true && duplicateClaim.duplicate === true && duplicateClaim.claimed === false,
);

const last = new Date("2026-01-01T00:00:00.000Z");
const expiredConv = {
  last_activity_at: last.toISOString(),
  expires_at: computeExpiresAt(last).toISOString(),
  last_message_at: "2026-01-03T00:00:00.000Z",
  created_at: last.toISOString(),
  updated_at: last.toISOString(),
  context: { language_confirmed_at: "2026-01-01T00:00:00.000Z", service_name: "Plumber" },
};
const session = openSession({
  id: "session-expire",
  customerId: "customer-a",
  conversationId: "conversation-a",
  state: "address_collection",
  now: last.toISOString(),
  bookingId: "booking-0",
  context: { service_name: "Plumber", language_confirmed_at: "2026-01-01T00:00:00.000Z" },
});
const recovered = expireActiveChat(session, "2026-01-03T00:00:00.000Z");
log(
  "9. a conversation expires after the inactivity window and recovery keeps language",
  isConversationInactiveExpired(last, last.getTime() + CONVERSATION_INACTIVITY_MS + 1) === true &&
    isConversationExpired(expiredConv, last.getTime() + CONVERSATION_INACTIVITY_MS + 1) === true &&
    recovered.history.bookingSnapshot.service === "Plumber" &&
    recoverSession(JSON.stringify(recovered.history)).id === recovered.history.id &&
    recovered.active.context.language_confirmed_at === "2026-01-01T00:00:00.000Z",
);

const invalidJson = await ingestWhatsAppWebhook(postRequest("{not-json"), {
  createClient: () => {
    throw new Error("database should not be opened for invalid JSON");
  },
});
log(
  "10. invalid JSON is acknowledged without a retry",
  invalidJson.status === 200 && (await invalidJson.json()).success === true,
);

const emptyPayload = await ingestWhatsAppWebhook(
  postRequest({ object: "whatsapp_business_account", entry: [] }),
  {
    createClient: () => {
      throw new Error("database should not be opened for an empty payload");
    },
  },
);
log(
  "10. an empty webhook payload returns HTTP 200",
  emptyPayload.status === 200 && (await emptyPayload.json()).success === true,
);

const initFailure = await ingestWhatsAppWebhook(postRequest(hiPayload("wamid.init.1")), {
  createClient() {
    throw new Error("supabase unavailable");
  },
});
log("10. database init failure returns HTTP 500", initFailure.status === 500);

process.env.NODE_ENV = "production";
const unsigned = await ingestWhatsAppWebhook(postRequest(hiPayload("wamid.sig.1")), {
  createClient: () => {
    throw new Error("database should not be opened for a bad signature");
  },
});
const raw = JSON.stringify(hiPayload("wamid.sig.2"));
const goodSig = `sha256=${createHmac("sha256", process.env.WHATSAPP_APP_SECRET).update(raw).digest("hex")}`;
const signedLedger = createLedger();
const signed = await ingestWhatsAppWebhook(postRequest(raw, { "x-hub-signature-256": goodSig }), {
  createClient: () => signedLedger.client,
  handleText: async () => ({ handled: true, replied: true }),
});
log("10. production rejects a missing signature with HTTP 401", unsigned.status === 401);
log("10. production accepts a valid signature", signed.status === 200);

process.env.NODE_ENV = savedEnv.NODE_ENV;
if (savedEnv.WHATSAPP_WEBHOOK_VERIFY_TOKEN === undefined) {
  delete process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
} else {
  process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = savedEnv.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
}
if (savedEnv.WHATSAPP_APP_SECRET === undefined) {
  delete process.env.WHATSAPP_APP_SECRET;
} else {
  process.env.WHATSAPP_APP_SECRET = savedEnv.WHATSAPP_APP_SECRET;
}

console.log(`\n${passCount}/${tests.length} webhook conversation tests passed`);
if (passCount !== tests.length) process.exit(1);
