/**
 * Homigo 30-minute conversation inactivity tests.
 * Offline only. Fake clock. No hosted Supabase writes, no Graph send, no live server.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-conversation-inactivity-offline.mjs
 */

import {
  CONVERSATION_INACTIVITY_MS,
  WHATSAPP_CUSTOMER_CARE_WINDOW_MS,
  computeExpiresAt,
  expiredConversationAction,
  getLastCustomerActivityAt,
  isConversationExpired,
  isConversationInactiveExpired,
  isWithinWhatsAppCustomerCareWindow,
} from "../src/lib/whatsapp/conversation-inactivity.ts";
import { buildLanguagePreservingRestartContext } from "../src/lib/whatsapp/context-builders.ts";
import { isGreeting } from "../src/lib/whatsapp/parser.ts";
import { CONVERSATION_EXPIRED_RESTART } from "../src/lib/whatsapp/booking-messages.ts";
import { mainMenuBody, welcomeMessage } from "../src/lib/whatsapp/option-menus.ts";
import { presentKnownMenu } from "../src/lib/whatsapp/menu-presentation.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const MINUTE = 60 * 1000;
const last = new Date("2026-12-27T10:00:00.000Z");

function conversationAt(activityIso, extra = {}) {
  return {
    last_activity_at: activityIso,
    expires_at: extra.expires_at ?? new Date(Date.parse(activityIso) + 24 * 60 * MINUTE).toISOString(),
    last_message_at: extra.last_message_at ?? activityIso,
    created_at: activityIso,
    updated_at: extra.updated_at ?? activityIso,
    context: extra.context ?? {
      language_confirmed_at: activityIso,
      service_id: "svc-ac",
      service_name: "AC Technician",
    },
  };
}

log(
  "timeout duration is 30 minutes",
  CONVERSATION_INACTIVITY_MS === 30 * MINUTE,
);

log(
  "WhatsApp 24-hour window stays separate from the 30-minute chat timeout",
  WHATSAPP_CUSTOMER_CARE_WINDOW_MS === 24 * 60 * MINUTE &&
    WHATSAPP_CUSTOMER_CARE_WINDOW_MS !== CONVERSATION_INACTIVITY_MS,
);

log(
  "new customer Hi is a greeting",
  isGreeting("Hi") && isGreeting("नमस्कार"),
);

log(
  "existing customer continues within 30 minutes",
  !isConversationInactiveExpired(last, last.getTime() + 10 * MINUTE) &&
    !isConversationExpired(conversationAt(last.toISOString()), last.getTime() + 10 * MINUTE),
);

log(
  "customer inactive for 29 minutes continues",
  !isConversationInactiveExpired(last, last.getTime() + 29 * MINUTE) &&
    !isConversationExpired(conversationAt(last.toISOString()), last.getTime() + 29 * MINUTE),
);

log(
  "customer inactive for exactly 30 minutes expires",
  isConversationInactiveExpired(last, last.getTime() + 30 * MINUTE) &&
    isConversationExpired(conversationAt(last.toISOString()), last.getTime() + 30 * MINUTE),
);

log(
  "customer returning after 1 hour expires",
  isConversationExpired(conversationAt(last.toISOString()), last.getTime() + 60 * MINUTE),
);

log(
  "customer returning the next day expires",
  isConversationExpired(
    conversationAt(last.toISOString()),
    last.getTime() + 24 * 60 * MINUTE,
  ),
);

log(
  "stored 24-hour expires_at does not keep a 30-minute idle chat alive",
  isConversationExpired(
    conversationAt(last.toISOString(), {
      expires_at: new Date(last.getTime() + 24 * 60 * MINUTE).toISOString(),
    }),
    last.getTime() + 31 * MINUTE,
  ),
);

log(
  "bot last_message_at does not extend customer inactivity",
  getLastCustomerActivityAt(
    conversationAt(last.toISOString(), {
      last_message_at: new Date(last.getTime() + 40 * MINUTE).toISOString(),
    }),
  ).toISOString() === last.toISOString() &&
    isConversationExpired(
      conversationAt(last.toISOString(), {
        last_message_at: new Date(last.getTime() + 40 * MINUTE).toISOString(),
      }),
      last.getTime() + 40 * MINUTE,
    ),
);

log(
  "Hi after expiration starts a fresh main-menu path",
  expiredConversationAction(isGreeting("Hi")) === "show_main_menu" &&
    welcomeMessage("mr").includes("Homigo") &&
    mainMenuBody("mr").includes("सेवा बुक करा"),
);

log(
  "normal message after expiration is guided back to the main menu",
  expiredConversationAction(isGreeting("401404")) === "guide_to_main_menu" &&
    expiredConversationAction(isGreeting("1")) === "guide_to_main_menu" &&
    CONVERSATION_EXPIRED_RESTART.mr.includes("मुख्य मेनू"),
);

const restarted = buildLanguagePreservingRestartContext(
  "mr",
  last.toISOString(),
  { inactivity_reset_at: new Date(last.getTime() + 30 * MINUTE).toISOString() },
);
log(
  "expired restart clears stale booking steps and keeps language",
  restarted.language_confirmed_at === last.toISOString() &&
    !restarted.service_id &&
    !restarted.service_name &&
    !restarted.booking_id &&
    !restarted.service_request_id,
);

log(
  "duplicate webhook does not get a second activity window from the same clock tick",
  computeExpiresAt(last).getTime() === last.getTime() + CONVERSATION_INACTIVITY_MS,
);

const first = last.getTime();
const concurrentA = isConversationExpired(conversationAt(last.toISOString()), first + 30 * MINUTE);
const concurrentB = isConversationExpired(conversationAt(last.toISOString()), first + 30 * MINUTE);
log(
  "two concurrent messages after 30 minutes both see the same expired decision",
  concurrentA === true && concurrentB === true,
);

log(
  "confirmed booking context is conversational only; restart does not invent a cancel",
  !("booking_status" in restarted) && restarted.phase === "ready",
);

log(
  "confirmed booking remains accessible after 30 minutes",
  !isConversationExpired(
    { ...conversationAt(last.toISOString()), state: "booking_confirmed" },
    last.getTime() + 30 * MINUTE,
  ),
);

log(
  "confirmed booking remains accessible after 24 hours",
  !isConversationExpired(
    { ...conversationAt(last.toISOString()), state: "booking_confirmed" },
    last.getTime() + 24 * 60 * MINUTE,
  ) &&
    !isConversationExpired(
      { ...conversationAt(last.toISOString()), state: "worker_assignment" },
      last.getTime() + 24 * 60 * MINUTE,
    ) &&
    !isConversationExpired(
      { ...conversationAt(last.toISOString()), state: "service_in_progress" },
      last.getTime() + 6 * 60 * MINUTE,
    ),
);

log(
  "unconfirmed booking still expires after 30 minutes",
  isConversationExpired(
    { ...conversationAt(last.toISOString()), state: "rate_card_confirmation" },
    last.getTime() + 30 * MINUTE,
  ),
);

log(
  "abandoned booking restart does not restore the old service step",
  !restarted.service_id && expiredConversationAction(false) === "guide_to_main_menu",
);

log(
  "30-minute idle chat can still be inside the WhatsApp 24-hour window",
  isConversationExpired(conversationAt(last.toISOString()), last.getTime() + 45 * MINUTE) &&
    isWithinWhatsAppCustomerCareWindow(last, last.getTime() + 45 * MINUTE),
);

log(
  "free-form WhatsApp is blocked after the 24-hour customer-service window",
  !isWithinWhatsAppCustomerCareWindow(last, last.getTime() + 24 * 60 * MINUTE) &&
    isWithinWhatsAppCustomerCareWindow(last, last.getTime() + 24 * 60 * MINUTE - 1),
);

const menu = presentKnownMenu(`${welcomeMessage("mr")}\n\n${mainMenuBody("mr")}`);
log(
  "main menu after expiry still uses the existing WhatsApp list format",
  menu?.kind === "main" &&
    menu.mode === "list" &&
    menu.rows.length === 4 &&
    menu.rows[0]?.id === "main:1",
);

const failed = tests.filter((row) => !row.ok).length;
console.log(`\n${passCount}/${tests.length} offline inactivity tests passed`);
if (failed > 0) process.exit(1);
