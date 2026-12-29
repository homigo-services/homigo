/**
 * Active booking protection and support menus.
 * Offline only. No hosted Supabase writes, no Graph send, no live server.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-active-booking-support.mjs
 */

process.env.WHATSAPP_MOCK_SEND = "true";
process.env.SMS_MOCK_SEND = "true";
process.env.RAZORPAY_MOCK_MODE = "true";

import { readFileSync } from "node:fs";
import {
  activeBookingMenuBody,
  activeBookingSelectBody,
  bookingStatusReply,
  conversationProtectedFromInactivity,
  isActiveBookingStatus,
  isCollectingUnconfirmedBooking,
  isTerminalWorkStatus,
  looksLikeWorkerDelay,
  maybeHandleActiveBookingSupport,
  mergeActiveWorkItems,
  paginateActiveBookings,
  resolveSavedPickerChoice,
  setActiveBookingSupportSenderForTests,
  WHATSAPP_LIST_ROW_LIMIT,
  workerDelayReply,
  workerIsAssigned,
} from "../src/lib/whatsapp/active-booking-support.ts";
import { looksLikeBookingStatusQuery } from "../src/lib/whatsapp/booking-intent.ts";
import { isConversationExpired } from "../src/lib/whatsapp/conversation-inactivity.ts";
import { resolveInteractiveChoice } from "../src/lib/whatsapp/interactive.ts";
import { presentKnownMenu } from "../src/lib/whatsapp/menu-presentation.ts";
import { isGreeting } from "../src/lib/whatsapp/parser.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const MINUTE = 60 * 1000;
const last = new Date("2026-12-27T10:00:00.000Z");

function conversation(state, extra = {}) {
  return {
    state,
    last_activity_at: last.toISOString(),
    expires_at: new Date(last.getTime() + 30 * MINUTE).toISOString(),
    last_message_at: last.toISOString(),
    created_at: last.toISOString(),
    updated_at: last.toISOString(),
    context: extra.context ?? { language_confirmed_at: last.toISOString() },
    booking_id: extra.booking_id ?? null,
    service_request_id: extra.service_request_id ?? null,
  };
}

const assigned = {
  id: "aaaaaaaa-1111-2222-3333-444444444444",
  booking_status: "assigned",
  worker_id: "worker-1",
  sevice_request_id: "req-1",
  service_date: "2026-12-28",
};
const second = {
  id: "bbbbbbbb-1111-2222-3333-444444444444",
  booking_status: "in_progress",
  worker_id: "worker-2",
  sevice_request_id: "req-2",
  service_date: "2026-12-28",
};
const completed = {
  id: "cccccccc-1111-2222-3333-444444444444",
  booking_status: "completed",
  worker_id: "worker-3",
  sevice_request_id: "req-3",
  service_date: "2026-12-20",
};
const cancelled = {
  id: "dddddddd-1111-2222-3333-444444444444",
  booking_status: "cancelled",
  worker_id: null,
  sevice_request_id: "req-4",
  service_date: "2026-12-21",
};

log(
  "1. unconfirmed booking expires after 30 minutes",
  isConversationExpired(
    conversation("rate_card_confirmation"),
    last.getTime() + 30 * MINUTE,
  ) &&
    isConversationExpired(
      conversation("address_collection"),
      last.getTime() + 45 * MINUTE,
    ),
);

log(
  "2. confirmed booking remains accessible after 30 minutes",
  conversationProtectedFromInactivity(conversation("booking_confirmed")) &&
    !isConversationExpired(
      conversation("booking_confirmed"),
      last.getTime() + 30 * MINUTE,
    ),
);

log(
  "3. confirmed booking remains accessible after 24 hours",
  !isConversationExpired(
    conversation("booking_confirmed"),
    last.getTime() + 24 * 60 * MINUTE,
  ) &&
    !isConversationExpired(
      conversation("worker_assignment"),
      last.getTime() + 24 * 60 * MINUTE,
    ) &&
    !isConversationExpired(
      conversation("service_in_progress"),
      last.getTime() + 24 * 60 * MINUTE,
    ),
);

const hiMenu = presentKnownMenu(activeBookingMenuBody("en"));
log(
  "4. customer sends Hi while worker is on the way",
  isGreeting("Hi") &&
    conversationProtectedFromInactivity(conversation("booking_confirmed")) &&
    activeBookingMenuBody("en").includes("My Booking / Booking Status") &&
    activeBookingMenuBody("en").includes("Worker Not Arrived") &&
    activeBookingMenuBody("en").includes("Contact Homigo") &&
    activeBookingMenuBody("en").includes("Book Another Service") &&
    hiMenu?.kind === "active" &&
    hiMenu.mode === "list" &&
    hiMenu.rows[0]?.id === "active:1" &&
    resolveInteractiveChoice({
      inputKind: "list",
      choiceId: "active:2",
      textBody: "Worker not arrived",
      state: "booking_confirmed",
      phase: "nav_menu",
      navScreen: "active_booking",
    }).text === "2",
);

const pendingAssigned = {
  kind: "booking",
  id: "eeeeeeee-1111-2222-3333-444444444444",
  status: "pending",
  workerId: "worker-9",
  serviceRequestId: "req-9",
  serviceDate: "2026-12-28",
};
const pendingUnassigned = {
  ...pendingAssigned,
  id: "ffffffff-1111-2222-3333-444444444444",
  workerId: null,
};

log(
  "5. customer reports worker delay",
  looksLikeWorkerDelay("Worker ajun ala nahi") &&
    looksLikeWorkerDelay("Worker late aahe") &&
    looksLikeWorkerDelay("Worker has not arrived") &&
    workerDelayReply("en", {
      kind: "booking",
      id: assigned.id,
      status: "assigned",
      workerId: assigned.worker_id,
      serviceRequestId: assigned.sevice_request_id,
      serviceDate: assigned.service_date,
    }).includes("will not start a new booking"),
);

log(
  "5b. pending booking with worker_id is treated as assigned",
  workerIsAssigned(pendingAssigned) &&
    bookingStatusReply("en", pendingAssigned).includes("Booking Accepted") &&
    !workerDelayReply("en", pendingAssigned).includes("still assigning") &&
    workerDelayReply("en", pendingUnassigned).includes("still assigning") &&
    pendingAssigned.status === "pending",
);

log(
  "6. customer asks for booking status",
  looksLikeBookingStatusQuery("Booking status") &&
    bookingStatusReply("en", {
      kind: "booking",
      id: assigned.id,
      status: "assigned",
      workerId: assigned.worker_id,
      serviceRequestId: assigned.sevice_request_id,
      serviceDate: assigned.service_date,
    }).includes("Booking Accepted"),
);

const multiple = mergeActiveWorkItems(
  [assigned, second, completed, cancelled],
  [],
);
const picker = activeBookingSelectBody("en", multiple);
const pickerMenu = presentKnownMenu(picker);
log(
  "7. customer has multiple active bookings",
  multiple.length === 2 &&
    picker.includes("Select a booking") &&
    picker.includes("AAAAAAAA") &&
    picker.includes("BBBBBBBB") &&
    !picker.includes("CCCCCCCC") &&
    pickerMenu?.kind === "pick" &&
    pickerMenu.rows.length === 2,
);

log(
  "8. customer starts another booking while an existing booking is active",
  isCollectingUnconfirmedBooking(
    conversation("service_selection", {
      context: { language_confirmed_at: last.toISOString(), phase: "ready" },
    }),
  ) &&
    !isCollectingUnconfirmedBooking(conversation("booking_confirmed")) &&
    mergeActiveWorkItems([assigned], []).length === 1,
);

log(
  "9. completed booking does not incorrectly block a new booking",
  isTerminalWorkStatus("completed") &&
    isTerminalWorkStatus("cancelled") &&
    !isActiveBookingStatus("completed") &&
    mergeActiveWorkItems([completed, cancelled], []).length === 0 &&
    !conversationProtectedFromInactivity(conversation("completed")),
);

const before = JSON.stringify(assigned);
const merged = mergeActiveWorkItems(
  [assigned],
  [{ id: "req-1", status: "assigned", rate_card_accepted: true }],
);
log(
  "10. existing customer and booking data remain unchanged",
  JSON.stringify(assigned) === before &&
    merged.length === 1 &&
    merged[0]?.id === assigned.id &&
    assigned.booking_status === "assigned" &&
    assigned.worker_id === "worker-1",
);

const continueMenu = presentKnownMenu(
  activeBookingMenuBody("en", { continueDraft: true }),
);
log(
  "11. Hi during unfinished draft offers continue and stays a WhatsApp list",
  activeBookingMenuBody("en", { continueDraft: true }).includes(
    "Continue unfinished booking",
  ) &&
    continueMenu?.kind === "active" &&
    continueMenu.rows.length === 5 &&
    continueMenu.rows[4]?.id === "active:5" &&
    continueMenu.rows.every((row) => row.title.length <= 24),
);

const eleven = Array.from({ length: 11 }, (_, index) => ({
  kind: "booking",
  id: `booking-${String(index + 1).padStart(2, "0")}-1111-2222-3333-444444444444`,
  status: "assigned",
  workerId: `worker-${index + 1}`,
  serviceRequestId: `req-${index + 1}`,
  serviceDate: "2026-12-28",
}));
const page0 = paginateActiveBookings(eleven, 0);
const page1 = paginateActiveBookings(eleven, 1);
const moreBody = activeBookingSelectBody("en", page0);
const moreMenu = presentKnownMenu(moreBody);
log(
  "12. more than 10 active bookings paginates instead of hiding rows",
  page0.pageItems.length === 9 &&
    page0.hasMore &&
    page0.optionCount === 10 &&
    page0.optionCount <= WHATSAPP_LIST_ROW_LIMIT &&
    moreBody.includes("More Bookings") &&
    moreBody.includes("BOOKING-11") === false &&
    page1.pageItems.some((item) => item.id === eleven[10].id) &&
    page1.hasPrev &&
    moreMenu?.rows.length === 10 &&
    moreMenu.rows.every((row) => row.title.length <= 24),
);

const savedPicker = {
  active_support_ids: [second.id, assigned.id],
  active_support_has_more: false,
  active_support_has_prev: false,
};
const liveReordered = mergeActiveWorkItems([assigned, second], []);
log(
  "13. picker selection uses saved IDs after live records reorder",
  liveReordered[0]?.id === assigned.id &&
    resolveSavedPickerChoice(1, savedPicker).action === "select" &&
    resolveSavedPickerChoice(1, savedPicker).id === second.id &&
    resolveSavedPickerChoice(2, savedPicker).id === assigned.id,
);

log(
  "14. missing saved picker IDs never guesses a booking",
  resolveSavedPickerChoice(1, {}).action === "invalid",
);

for (const lang of ["en", "mr", "hi"]) {
  const menu = presentKnownMenu(activeBookingMenuBody(lang));
  const continueMenuLang = presentKnownMenu(
    activeBookingMenuBody(lang, { continueDraft: true }),
  );
  const picker = presentKnownMenu(activeBookingSelectBody(lang, multiple));
  const paged = presentKnownMenu(
    activeBookingSelectBody(lang, paginateActiveBookings(eleven, 0)),
  );
  log(
    `15. ${lang} interactive lists stay within WhatsApp limits`,
    menu?.mode === "list" &&
      menu.rows.length === 4 &&
      continueMenuLang?.mode === "list" &&
      continueMenuLang.rows.length === 5 &&
      picker?.mode === "list" &&
      picker.rows.length === 2 &&
      paged?.mode === "list" &&
      paged.rows.length === 10 &&
      [
        ...menu.rows,
        ...continueMenuLang.rows,
        ...picker.rows,
        ...paged.rows,
      ].every((row) => row.title.length <= 24),
  );
}

function matchRow(row, filters) {
  return filters.every((filter) => row[filter.col] === filter.val);
}

function createMockDb(initial) {
  const store = {
    booking: initial.booking.map((row) => ({ ...row })),
    "service-request": (initial.requests ?? []).map((row) => ({ ...row })),
    whatsapp_conversations: initial.conversations.map((row) => ({
      ...row,
      context: { ...(row.context ?? {}) },
    })),
    services: initial.services.map((row) => ({ ...row })),
    writes: [],
    order: [],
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
        filters.push({ col, val });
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
        return { data: row ?? null, error: row ? null : { message: "not found" } };
      },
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
          return ascending ? left.localeCompare(right) : right.localeCompare(left);
        });
      }
      if (limitN != null) rows = rows.slice(0, limitN);
      return rows;
    }

    function execute() {
      store.order.push({ table, mode, payload });
      if (mode === "update") {
        store.writes.push({ table, payload });
        const rows = store[table] ?? [];
        for (const row of rows) {
          if (matchRow(row, filters)) Object.assign(row, payload);
        }
        return { data: currentRows(), error: null };
      }
      if (mode === "insert") {
        store.writes.push({ table, payload });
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

const catalog = [
  { id: "df2bff68-d245-4773-a53a-1298abf74e3e", name: "Plumber", service_name: "Plumber", is_active: true },
  { id: "f54fb909-cb93-48ba-8961-ed8aebde2fbf", name: "Electrician", service_name: "Electrician", is_active: true },
  { id: "4af5ea50-e30b-4f35-9d1e-19bea85fc334", name: "AC Technician", service_name: "AC Technician", is_active: true },
  { id: "15464e37-c20d-4776-a114-28500fc6cc0f", name: "Carpenter", service_name: "Carpenter", is_active: true },
  { id: "eeeb0efc-21cb-4e5b-b29d-e3b9d68c65ae", name: "Geyser Service & Repair", service_name: "Geyser Service & Repair", is_active: true },
];

const customer = {
  id: "cust-1",
  name: "Test",
  mobile: "919999000001",
  area: "Palghar",
  pincode: "401404",
  address_line: "Test",
  created_at: last.toISOString(),
  landmark: null,
  alternate_mobile: null,
  preferred_language: "en",
  is_whatsapp_verified: true,
  status: "active",
  source: "whatsapp",
  subscription_status: "none",
  updated_at: last.toISOString(),
  is_blocked: false,
  block_reason: null,
  notes: null,
  deleted_at: null,
};

function conversationRow(extra = {}) {
  return {
    id: "conv-1",
    customer_id: customer.id,
    whatsapp_mobile: customer.mobile,
    preferred_language: extra.lang ?? "en",
    state: extra.state ?? "booking_confirmed",
    service_request_id: extra.service_request_id ?? "req-1",
    booking_id: extra.booking_id ?? assigned.id,
    context: extra.context ?? { language_confirmed_at: last.toISOString() },
    last_message_id: "wamid-prev",
    last_message_at: last.toISOString(),
    last_activity_at: last.toISOString(),
    expires_at: new Date(last.getTime() + 30 * MINUTE).toISOString(),
    created_at: last.toISOString(),
    updated_at: last.toISOString(),
  };
}

function bookingRow(row) {
  return {
    customer_id: customer.id,
    created_at: last.toISOString(),
    ...row,
  };
}

const outbound = [];
setActiveBookingSupportSenderForTests(async (_to, body) => {
  outbound.push(body);
  return { ok: true };
});

async function handle(db, conversation, text, extra = {}) {
  return maybeHandleActiveBookingSupport({
    supabase: db,
    customer: { ...customer, preferred_language: extra.lang ?? "en" },
    conversation,
    lang: extra.lang ?? "en",
    messageId: extra.messageId ?? `wamid-${outbound.length + 1}`,
    text,
    expiredDraft: extra.expiredDraft,
  });
}

function liveConversation(db) {
  return db.store.whatsapp_conversations[0];
}

{
  const db = createMockDb({
    booking: [bookingRow(assigned)],
    conversations: [
      conversationRow({
        state: "address_collection",
        context: {
          language_confirmed_at: last.toISOString(),
          phase: "address_fields",
          service_id: "svc-1",
        },
      }),
    ],
    services: catalog,
  });
  const beforeBooking = JSON.stringify(db.store.booking);
  const skipped = await handle(db, liveConversation(db), "Palghar");
  const hi = await handle(db, liveConversation(db), "Hi");
  const afterHi = liveConversation(db);
  log(
    "16. Hi during active booking plus unfinished draft shows support menu",
    skipped === null &&
      hi?.handled === true &&
      outbound.at(-1)?.includes("You have an active booking.") &&
      outbound.at(-1)?.includes("Continue unfinished booking") &&
      afterHi.context.paused_draft &&
      afterHi.context.nav_screen === "active_booking" &&
      JSON.stringify(db.store.booking) === beforeBooking,
  );

  const continued = await handle(db, liveConversation(db), "5");
  log(
    "17. continue unfinished booking restores the paused draft",
    continued?.handled === true &&
      liveConversation(db).state === "address_collection" &&
      !liveConversation(db).context.paused_draft &&
      JSON.stringify(db.store.booking) === beforeBooking,
  );
}

{
  outbound.length = 0;
  const db = createMockDb({
    booking: [bookingRow(assigned)],
    conversations: [conversationRow()],
    services: catalog,
  });
  const beforeBooking = JSON.stringify(db.store.booking[0]);
  await handle(db, liveConversation(db), "Hi");
  const booked = await handle(db, liveConversation(db), "4");
  const afterBook = liveConversation(db);
  const follow = await handle(db, liveConversation(db), "Plumber");
  log(
    "18. Book Another Service starts the service list and keeps the old booking",
    booked?.handled === true &&
      afterBook.state === "service_selection" &&
      afterBook.context.new_draft_active === true &&
      Array.isArray(afterBook.context.service_menu) &&
      afterBook.context.service_menu.length > 0 &&
      afterBook.context.nav_screen !== "main" &&
      follow === null &&
      JSON.stringify(db.store.booking[0]) === beforeBooking &&
      db.store.booking[0].booking_status === "assigned" &&
      db.store.writes.every((write) => write.table !== "booking"),
  );

  const hiAgain = await handle(db, liveConversation(db), "Hi");
  log(
    "19. Hi during the new draft reopens active-booking support",
    hiAgain?.handled === true &&
      outbound.at(-1)?.includes("Continue unfinished booking") &&
      db.store.booking[0].id === assigned.id,
  );
}

{
  outbound.length = 0;
  const db = createMockDb({
    booking: [bookingRow(assigned), bookingRow(second)],
    conversations: [
      conversationRow({
        context: {
          language_confirmed_at: last.toISOString(),
          phase: "nav_menu",
          nav_screen: "active_booking_select",
          active_support_ids: [second.id, assigned.id],
          active_support_page: 0,
          active_support_has_more: false,
          active_support_has_prev: false,
        },
      }),
    ],
    services: catalog,
  });
  const picked = await handle(db, liveConversation(db), "1");
  log(
    "20. selecting 1 uses the saved first ID even if live order differs",
    picked?.handled === true &&
      liveConversation(db).context.active_support_item_id === second.id,
  );
}

{
  outbound.length = 0;
  const db = createMockDb({
    booking: [
      bookingRow(assigned),
      bookingRow({ ...second, booking_status: "completed" }),
    ],
    conversations: [
      conversationRow({
        context: {
          language_confirmed_at: last.toISOString(),
          phase: "nav_menu",
          nav_screen: "active_booking_select",
          active_support_ids: [assigned.id, second.id],
          active_support_page: 0,
        },
      }),
    ],
    services: catalog,
  });
  const picked = await handle(db, liveConversation(db), "2");
  log(
    "21. booking completed between picker display and selection refreshes the picker",
    picked?.handled === true &&
      liveConversation(db).context.nav_screen === "active_booking_select" &&
      liveConversation(db).context.active_support_item_id !== second.id &&
      outbound.at(-1)?.includes("Select a booking"),
  );
}

{
  outbound.length = 0;
  const many = Array.from({ length: 11 }, (_, index) =>
    bookingRow({
      id: `booking-${String(index + 1).padStart(2, "0")}-aaaa-bbbb-cccc-dddddddddddd`,
      booking_status: "assigned",
      worker_id: `worker-${index + 1}`,
      sevice_request_id: `req-${index + 1}`,
      service_date: "2026-12-28",
      created_at: `2026-12-28T10:${String(index).padStart(2, "0")}:00.000Z`,
    }),
  );
  const db = createMockDb({
    booking: many,
    conversations: [conversationRow({ booking_id: many[0].id })],
    services: catalog,
  });
  await handle(db, liveConversation(db), "Hi");
  const firstPage = JSON.parse(JSON.stringify(liveConversation(db)));
  const moreChoice = String(firstPage.context.active_support_ids.length + 1);
  await handle(db, liveConversation(db), moreChoice);
  const secondPage = JSON.parse(JSON.stringify(liveConversation(db)));
  log(
    "22. customer selecting More Bookings sees the next saved page",
    firstPage.context.nav_screen === "active_booking_select" &&
      firstPage.context.active_support_ids.length === 9 &&
      firstPage.context.active_support_has_more === true &&
      outbound[0]?.includes("More Bookings") &&
      secondPage.context.active_support_page === 1 &&
      secondPage.context.active_support_ids.length === 2 &&
      secondPage.context.active_support_ids.every(
        (id) => !firstPage.context.active_support_ids.includes(id),
      ) &&
      secondPage.context.active_support_has_prev === true,
  );
}

{
  outbound.length = 0;
  const db = createMockDb({
    booking: [bookingRow(assigned)],
    conversations: [conversationRow()],
    services: catalog,
  });
  let navSavedBeforeSend = false;
  setActiveBookingSupportSenderForTests(async (_to, body) => {
    navSavedBeforeSend =
      liveConversation(db).context.nav_screen === "active_booking" &&
      liveConversation(db).context.phase === "nav_menu";
    outbound.push(body);
    return { ok: true };
  });
  await handle(db, liveConversation(db), "Hi");
  const tap = resolveInteractiveChoice({
    inputKind: "list",
    choiceId: "active:1",
    textBody: "My booking",
    state: liveConversation(db).state,
    phase: liveConversation(db).context.phase,
    navScreen: liveConversation(db).context.nav_screen,
  });
  log(
    "23. fast list tap succeeds because nav context is saved before send",
    navSavedBeforeSend && tap.mismatch === false && tap.text === "1",
  );
}

{
  outbound.length = 0;
  const db = createMockDb({
    booking: [bookingRow(assigned)],
    conversations: [conversationRow()],
    services: catalog,
  });
  const before = JSON.stringify(liveConversation(db).context);
  setActiveBookingSupportSenderForTests(async () => ({ ok: false }));
  const failedSend = await handle(db, liveConversation(db), "Hi");
  log(
    "24. send failure restores the previous navigation state",
    failedSend?.replied === false &&
      liveConversation(db).context.nav_screen !== "active_booking" &&
      JSON.stringify({
        language_confirmed_at: liveConversation(db).context.language_confirmed_at,
      }) ===
        JSON.stringify({
          language_confirmed_at: JSON.parse(before).language_confirmed_at,
        }),
  );
  setActiveBookingSupportSenderForTests(async (_to, body) => {
    outbound.push(body);
    return { ok: true };
  });
}

{
  outbound.length = 0;
  const db = createMockDb({
    booking: [bookingRow(assigned), bookingRow(second)],
    conversations: [
      conversationRow({
        context: {
          language_confirmed_at: last.toISOString(),
          phase: "nav_menu",
          nav_screen: "active_booking_select",
          active_support_ids: [assigned.id, second.id],
          active_support_page: 0,
        },
      }),
    ],
    services: catalog,
  });
  const restarted = JSON.parse(JSON.stringify(liveConversation(db)));
  const picked = await handle(db, restarted, "2");
  const duplicate = await handle(db, liveConversation(db), "2");
  log(
    "25. server restart with saved navigation context still selects by ID",
    picked?.handled === true &&
      liveConversation(db).context.active_support_item_id === second.id &&
      duplicate?.handled === true,
  );
}

{
  const db = createMockDb({
    booking: [bookingRow({ ...assigned, booking_status: "pending", worker_id: "worker-1" })],
    conversations: [conversationRow()],
    services: catalog,
  });
  const before = JSON.stringify(db.store.booking[0]);
  await handle(db, liveConversation(db), "Worker has not arrived");
  log(
    "26. pending plus worker_id delay reply does not change booking status",
    outbound.at(-1)?.includes("still assigning") === false &&
      JSON.stringify(db.store.booking[0]) === before &&
      db.store.booking[0].booking_status === "pending" &&
      db.store.booking[0].worker_id === "worker-1",
  );
}

const webhook = readFileSync("src/app/api/whatsapp/webhook/route.ts", "utf8");
const handler = readFileSync("src/lib/whatsapp/handler.ts", "utf8");
log(
  "27. duplicate webhook and concurrent conversation lock remain in place",
  webhook.includes("claim.duplicate") &&
    webhook.includes("duplicate webhook skipped") &&
    handler.includes("withConversationLock") &&
    handler.includes("resolveInteractiveChoice"),
);

setActiveBookingSupportSenderForTests(null);

const failed = tests.filter((row) => !row.ok).length;
console.log(
  `\n${passCount}/${tests.length} active booking support tests passed`,
);
if (failed > 0) process.exit(1);
