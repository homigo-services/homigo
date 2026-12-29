/**
 * Cash payment selection must survive stale active-booking navigation.
 * Offline only. Mocked WhatsApp. No hosted writes, no confirmCashPayment.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-cash-payment-nav-intercept.mjs
 */

process.env.WHATSAPP_MOCK_SEND = "true";
process.env.SMS_MOCK_SEND = "true";
process.env.RAZORPAY_MOCK_MODE = "true";
process.env.HOMIGO_CASH_ONLY_PILOT = "true";
if (process.env.NODE_ENV === "production") {
  process.env.NODE_ENV = "development";
}

import {
  lifecycleKeepsOwnReplies,
  maybeHandleActiveBookingSupport,
  setActiveBookingSupportSenderForTests,
} from "../src/lib/whatsapp/active-booking-support.ts";
import { paymentModeButtons } from "../src/lib/whatsapp/completion-messages.ts";
import {
  buildPaymentSelectionContext,
  clearActiveBookingNavContext,
} from "../src/lib/whatsapp/conversation-context.ts";
import { resolveInteractiveChoice } from "../src/lib/whatsapp/interactive.ts";
import { parsePaymentModeSelection } from "../src/lib/whatsapp/payment-mode.ts";
import { handlePaymentSelectionInbound } from "../src/lib/whatsapp/service-completion-flow.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function canConfirmCash(booking) {
  return (
    Boolean(booking?.otp_verified) &&
    String(booking?.Payment_mode ?? "").toLowerCase() === "cash" &&
    String(booking?.payment_status ?? "") === "pending"
  );
}

function matchRow(row, filters) {
  return filters.every((filter) => {
    const value = row[filter.col];
    if (filter.op === "eq") return value === filter.val;
    if (filter.op === "is") {
      return filter.val === null ? value == null : value === filter.val;
    }
    if (filter.op === "neq") return value !== filter.val;
    return false;
  });
}

function createMockDb(initial) {
  const store = {
    booking: initial.booking.map((row) => ({ ...row })),
    "service-request": (initial.requests ?? []).map((row) => ({ ...row })),
    whatsapp_conversations: initial.conversations.map((row) => ({
      ...row,
      context: { ...(row.context ?? {}) },
    })),
    customers: (initial.customers ?? []).map((row) => ({ ...row })),
    booking_online_payments: (initial.payments ?? []).map((row) => ({
      ...row,
    })),
    writes: [],
  };

  function from(table) {
    const filters = [];
    let mode = "select";
    let payload = null;
    let orderCol = null;
    let ascending = true;
    let limitN = null;
    const api = {
      select() {
        return api;
      },
      update(next) {
        mode = "update";
        payload = next;
        return api;
      },
      insert(next) {
        mode = "insert";
        payload = next;
        return api;
      },
      eq(col, val) {
        filters.push({ op: "eq", col, val });
        return api;
      },
      is(col, val) {
        filters.push({ op: "is", col, val });
        return api;
      },
      neq(col, val) {
        filters.push({ op: "neq", col, val });
        return api;
      },
      order(col, opts) {
        orderCol = col;
        ascending = opts?.ascending !== false;
        return api;
      },
      limit(n) {
        limitN = n;
        return api;
      },
      maybeSingle: async () => {
        const rows = currentRows();
        return { data: rows[0] ?? null, error: null };
      },
      single: async () => {
        const result = execute();
        const row = Array.isArray(result.data) ? result.data[0] : result.data;
        return {
          data: row ?? null,
          error: row ? null : { message: "not found" },
        };
      },
      // biome-ignore lint/suspicious/noThenProperty: supabase query builder mock
      then(resolve, reject) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };

    function currentRows() {
      let rows = [...(store[table] ?? [])];
      rows = rows.filter((row) => matchRow(row, filters));
      if (orderCol) {
        rows.sort((a, b) => {
          const left = String(a[orderCol] ?? "");
          const right = String(b[orderCol] ?? "");
          return ascending
            ? left.localeCompare(right)
            : right.localeCompare(left);
        });
      }
      if (limitN != null) rows = rows.slice(0, limitN);
      return rows;
    }

    function execute() {
      if (mode === "update") {
        store.writes.push({ table, payload });
        const rows = store[table] ?? [];
        const updated = [];
        for (const row of rows) {
          if (matchRow(row, filters)) {
            Object.assign(row, payload);
            updated.push(row);
          }
        }
        return { data: updated, error: null };
      }
      if (mode === "insert") {
        store.writes.push({ table, payload });
        const rows = Array.isArray(payload) ? payload : [payload];
        store[table] = [...(store[table] ?? []), ...rows];
        return { data: payload, error: null };
      }
      return { data: currentRows(), error: null };
    }

    return api;
  }

  return {
    store,
    from,
    rpc: async () => ({
      data: null,
      error: { message: "Could not find the function in the schema cache" },
    }),
  };
}

const BOOKING_ID = "267f95b9-ab08-4963-aa88-8957607141a5";
const CUSTOMER_ID = "9d6a473d-d0e8-4a66-b443-633f5c6f0ddd";
const WORKER_ID = "28044fae-238e-479a-af2b-0ec82b6d4720";
const CONV_ID = "e9588351-62c8-438d-9b5a-dcdf762d1115";
const now = "2026-12-29T08:56:01.864Z";

const customer = {
  id: CUSTOMER_ID,
  mobile: "919657708046",
  preferred_language: "en",
};

function bookingRow(extra = {}) {
  return {
    id: BOOKING_ID,
    customer_id: CUSTOMER_ID,
    worker_id: WORKER_ID,
    booking_status: "in_progress",
    payment_status: "pending",
    Payment_mode: null,
    payment_received_at: null,
    otp_verified: true,
    final_amount: 1000,
    sevice_request_id: "801e82c8-34da-49cf-8e60-0df72c5af6e7",
    created_at: now,
    ...extra,
  };
}

function conversationRow(extra = {}) {
  return {
    id: CONV_ID,
    customer_id: CUSTOMER_ID,
    whatsapp_mobile: customer.mobile,
    preferred_language: "en",
    state: extra.state ?? "service_completion",
    booking_id: BOOKING_ID,
    service_request_id: "801e82c8-34da-49cf-8e60-0df72c5af6e7",
    context: extra.context ?? {
      phase: "nav_menu",
      nav_screen: "active_booking",
      booking_id: BOOKING_ID,
      otp_verified_at: now,
      active_support_item_id: BOOKING_ID,
      active_support_item_kind: "booking",
    },
    last_message_id: "wamid-prev",
    last_message_at: now,
    updated_at: now,
  };
}

const outbound = [];
setActiveBookingSupportSenderForTests(async (_to, body) => {
  outbound.push(body);
  return { ok: true };
});

const cashButton = paymentModeButtons()[0];
log(
  "1. cash button id is payment:cash and title is Cash — ₹1000",
  cashButton?.id === "payment:cash" && cashButton?.title === "Cash — ₹1000",
);

log(
  "2. payment:cash maps during payment_selection",
  resolveInteractiveChoice({
    inputKind: "button",
    choiceId: "payment:cash",
    textBody: "Cash — ₹1000",
    state: "service_completion",
    phase: "payment_selection",
    navScreen: "active_booking",
  }).text === "1",
);

log(
  "3. Cash — ₹1000 title maps after phase drift to nav_menu",
  resolveInteractiveChoice({
    inputKind: "button",
    choiceId: "payment:cash",
    textBody: "Cash — ₹1000",
    state: "service_completion",
    phase: "nav_menu",
    navScreen: "active_booking",
    awaitingPaymentSelection: true,
  }).text === "1" &&
    resolveInteractiveChoice({
      inputKind: "button",
      choiceId: "",
      textBody: "Cash — ₹1000",
      state: "service_completion",
      phase: "nav_menu",
      navScreen: "active_booking",
    }).text === "1" &&
    parsePaymentModeSelection("Cash — ₹1000") === "cash",
);

const staleContext = {
  phase: "nav_menu",
  nav_screen: "active_booking",
  booking_id: BOOKING_ID,
  otp_verified_at: now,
  language_confirmed_at: now,
  active_support_item_id: BOOKING_ID,
  active_support_item_kind: "booking",
  final_amount: 1000,
};
const unlocked = buildPaymentSelectionContext(staleContext, BOOKING_ID, now);
log(
  "4. OTP payment unlock clears stale active-booking nav and keeps booking context",
  unlocked.phase === "payment_selection" &&
    unlocked.booking_id === BOOKING_ID &&
    unlocked.otp_verified_at === now &&
    unlocked.final_amount === 1000 &&
    unlocked.nav_screen == null &&
    unlocked.active_support_item_id == null &&
    clearActiveBookingNavContext(staleContext).nav_screen == null,
);

log(
  "5. lifecycle keeps cash replies even with stale nav_screen",
  lifecycleKeepsOwnReplies("service_completion", "1", "nav_menu") &&
    lifecycleKeepsOwnReplies(
      "service_completion",
      "Cash — ₹1000",
      "nav_menu",
    ) &&
    lifecycleKeepsOwnReplies("booking_confirmed", "1", "payment_selection") &&
    !lifecycleKeepsOwnReplies(
      "service_completion",
      "booking status",
      "nav_menu",
    ) &&
    !lifecycleKeepsOwnReplies("service_completion", "Hi", "payment_selection"),
);

{
  outbound.length = 0;
  const db = createMockDb({
    booking: [bookingRow()],
    conversations: [conversationRow()],
    customers: [customer],
  });
  const skippedCash = await maybeHandleActiveBookingSupport({
    supabase: db,
    customer,
    conversation: db.store.whatsapp_conversations[0],
    lang: "en",
    messageId: "wamid-cash-1",
    text: "1",
  });
  const skippedTitle = await maybeHandleActiveBookingSupport({
    supabase: db,
    customer,
    conversation: db.store.whatsapp_conversations[0],
    lang: "en",
    messageId: "wamid-cash-title",
    text: "Cash — ₹1000",
  });
  log(
    "6. stale nav_screen=active_booking does not intercept cash selection",
    skippedCash === null && skippedTitle === null && outbound.length === 0,
  );

  const status = await maybeHandleActiveBookingSupport({
    supabase: db,
    customer,
    conversation: db.store.whatsapp_conversations[0],
    lang: "en",
    messageId: "wamid-status",
    text: "my booking",
  });
  log(
    "7. active-booking status still works when explicitly requested",
    status?.handled === true &&
      String(outbound.at(-1) ?? "").includes(
        "Booking 267F95B9 status: in_progress",
      ) &&
      String(outbound.at(-1) ?? "").includes("You have an active booking."),
  );
}

{
  outbound.length = 0;
  const db = createMockDb({
    booking: [bookingRow({ otp_verified: false })],
    conversations: [
      conversationRow({
        state: "booking_confirmed",
        context: {
          phase: "nav_menu",
          nav_screen: "active_booking",
          booking_id: BOOKING_ID,
          active_support_item_id: BOOKING_ID,
          active_support_item_kind: "booking",
        },
      }),
    ],
    customers: [customer],
  });
  const menuStatus = await maybeHandleActiveBookingSupport({
    supabase: db,
    customer,
    conversation: db.store.whatsapp_conversations[0],
    lang: "en",
    messageId: "wamid-menu-1",
    text: "1",
  });
  log(
    "7b. active-booking menu choice 1 still shows status before payment selection",
    menuStatus?.handled === true &&
      String(outbound.at(-1) ?? "").includes(
        "Booking 267F95B9 status: in_progress",
      ),
  );
}

{
  const db = createMockDb({
    booking: [bookingRow()],
    conversations: [conversationRow()],
    customers: [customer],
    payments: [],
  });
  log(
    "8. worker Confirm Cash Received is hidden before Cash is selected",
    canConfirmCash(db.store.booking[0]) === false,
  );

  const conversation = db.store.whatsapp_conversations[0];
  const first = await handlePaymentSelectionInbound(
    db,
    conversation,
    customer.mobile,
    "en",
    "wamid-select-cash",
    "1",
  );
  const afterFirst = db.store.booking[0];
  const convAfterFirst = db.store.whatsapp_conversations[0];
  log(
    "9. OTP-verified booking saves Cash after phase/nav drift",
    first.handled === true &&
      afterFirst.Payment_mode === "cash" &&
      afterFirst.payment_status === "pending" &&
      afterFirst.booking_status === "in_progress" &&
      afterFirst.payment_received_at == null &&
      convAfterFirst.state === "payment_pending" &&
      convAfterFirst.context.phase === "cash_payment_pending" &&
      convAfterFirst.context.payment_mode === "cash" &&
      convAfterFirst.context.nav_screen == null,
  );
  log(
    "10. worker Confirm Cash Received becomes available only after Cash is selected",
    canConfirmCash(afterFirst) === true,
  );

  const writesAfterFirst = db.store.writes.filter(
    (row) => row.table === "booking",
  ).length;
  const second = await handlePaymentSelectionInbound(
    db,
    convAfterFirst,
    customer.mobile,
    "en",
    "wamid-select-cash-again",
    "Cash — ₹1000",
  );
  const bookingWrites = db.store.writes.filter(
    (row) => row.table === "booking",
  );
  log(
    "11. duplicate Cash selection does not complete payment or create payment records",
    second.handled === true &&
      db.store.booking.length === 1 &&
      db.store.booking[0].Payment_mode === "cash" &&
      db.store.booking[0].payment_status === "pending" &&
      db.store.booking[0].booking_status === "in_progress" &&
      db.store.booking[0].payment_received_at == null &&
      db.store.booking_online_payments.length === 0 &&
      bookingWrites.length === writesAfterFirst,
  );
}

{
  const db = createMockDb({
    booking: [bookingRow({ otp_verified: false, Payment_mode: null })],
    conversations: [
      conversationRow({
        context: {
          phase: "otp_pending",
          booking_id: BOOKING_ID,
        },
      }),
    ],
    customers: [customer],
  });
  await handlePaymentSelectionInbound(
    db,
    db.store.whatsapp_conversations[0],
    customer.mobile,
    "en",
    "wamid-before-otp",
    "1",
  );
  log(
    "12. Cash is not saved before OTP verification",
    db.store.booking[0].Payment_mode == null &&
      canConfirmCash(db.store.booking[0]) === false,
  );
}

setActiveBookingSupportSenderForTests(null);

const failed = tests.filter((row) => !row.ok).length;
console.log(
  `\n${passCount}/${tests.length} cash payment nav intercept tests passed`,
);
if (failed > 0) process.exit(1);
