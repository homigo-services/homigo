/**
 * Session, isolation, lock, and history rules. No hosted database and no WhatsApp.
 */

import {
  asksForPreviousBooking,
  looksLikeAnotherBooking,
  looksLikeResumeBooking,
} from "../src/lib/whatsapp/booking-intent.ts";
import {
  isPersistentWrite,
  nextProcessingStatus,
  resetPersistenceGapsForTests,
  noteOperationalGap,
  getHistoryPersistenceStatus,
} from "../src/lib/whatsapp/message-log.ts";
import {
  attachBooking,
  canMutateBooking,
  daysBetween,
  expireActiveChat,
  inboundTargetsActiveSession,
  openSession,
  pageMessages,
  pickResumableSession,
  recoverSession,
  releaseLock,
  splitForNewBooking,
  tryClaimLock,
} from "../src/lib/whatsapp/session-model.ts";

const tests = [];
function log(name, ok, detail = "") {
  tests.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const now = "2026-12-16T12:00:00.000Z";
let active = openSession({
  id: "session-0",
  customerId: "customer-a",
  conversationId: "conversation-a",
  state: "address_collection",
  now,
  bookingId: "booking-0",
  context: {
    service_name: "Plumber",
    problem_description: "Bathroom leak",
    booking_area: "Palghar",
    booking_pincode: "401404",
    booking_address_line: "Flat 403",
    assigned_worker_id: "worker-1",
    payment_mode: "cash",
  },
});
const history = [active];

for (let index = 1; index <= 100; index += 1) {
  const split = splitForNewBooking(active, {
    id: `session-${index}`,
    bookingId: `booking-${index}`,
    state: "service_selection",
    now: new Date(Date.parse(now) + index * 1000).toISOString(),
    context: {
      service_name: index % 2 === 0 ? "Electrician" : "Carpenter",
      problem_description: `problem ${index}`,
    },
  });
  history[history.length - 1] = split.closed;
  history.push(split.opened);
  active = split.opened;
}

const first = history[0];
log(
  "100 bookings keep the first plumber snapshot",
  history.length === 101 &&
    first.bookingSnapshot.service === "Plumber" &&
    first.bookingSnapshot.problem === "Bathroom leak" &&
    first.bookingSnapshot.pincode === "401404" &&
    first.bookingId === "booking-0" &&
    active.bookingId === "booking-100" &&
    active.bookingSnapshot.service !== "Plumber" &&
    new Set(history.map((session) => session.bookingId)).size === 101,
);

const after30 = new Date(Date.parse(first.updatedAt) + 30 * 24 * 60 * 60 * 1000).toISOString();
const after90 = new Date(Date.parse(first.updatedAt) + 90 * 24 * 60 * 60 * 1000).toISOString();
const expired = expireActiveChat(active, after90);
log(
  "a return after 30 and 90 days keeps the unfinished snapshot",
  daysBetween(first.updatedAt, after30) >= 30 &&
    daysBetween(first.updatedAt, after90) >= 90 &&
    expired.history.bookingSnapshot.service === active.bookingSnapshot.service &&
    !expired.active.bookingSnapshot.service &&
    pickResumableSession([expired.history, expired.active])?.bookingId === active.bookingId,
);

const restarted = recoverSession(JSON.stringify(expired.history));
log(
  "server restart reads the persisted session",
  restarted.id === expired.history.id &&
    restarted.state === expired.history.state &&
    restarted.bookingSnapshot.pincode === expired.history.bookingSnapshot.pincode,
);

const lockNow = Date.parse(now);
let customerA = {};
let customerB = {};
const firstLock = tryClaimLock(customerA, "message-1", lockNow, 30_000);
customerA = firstLock.context;
const secondLock = tryClaimLock(customerA, "message-2", lockNow + 10, 30_000);
const otherCustomer = tryClaimLock(customerB, "message-2", lockNow, 30_000);
customerA = releaseLock(customerA, "message-1");
const afterRelease = tryClaimLock(customerA, "message-2", lockNow + 20, 30_000);
log(
  "one customer is locked while another customer proceeds",
  firstLock.claimed &&
    !secondLock.claimed &&
    otherCustomer.claimed &&
    afterRelease.claimed,
);

const staleA = tryClaimLock({}, "message-1", lockNow, 30_000);
const staleB = tryClaimLock({}, "message-2", lockNow, 30_000);
log(
  "a stale lock read is not treated as the database claim",
  staleA.claimed && staleB.claimed && !secondLock.claimed,
);

log(
  "an older session message does not apply to the active session",
  inboundTargetsActiveSession({
    messageSessionId: "session-0",
    activeSessionId: "session-100",
    lastAppliedMs: Date.parse(now) + 100_000,
    incomingMs: Date.parse(now),
  }) === "other_session" &&
    inboundTargetsActiveSession({
      activeSessionId: "session-100",
      lastAppliedMs: Date.parse(now) + 100_000,
      incomingMs: Date.parse(now),
    }) === "older",
);

const messages = [
  { customerId: "customer-a", bookingId: "booking-0", createdAt: "2026-01-01T00:00:00.000Z" },
  { customerId: "customer-b", bookingId: "booking-b", createdAt: "2026-02-01T00:00:00.000Z" },
  { customerId: "customer-a", bookingId: null, createdAt: "2026-03-01T00:00:00.000Z" },
];
const attached = attachBooking(messages, "booking-100", "2026-02-15T00:00:00.000Z");
const page = pageMessages(attached, "customer-a", 1);
log(
  "customer pages do not include another customer or retag an old booking",
  attached[0].bookingId === "booking-0" &&
    attached[1].bookingId === "booking-b" &&
    attached[2].bookingId === "booking-100" &&
    page.rows.length === 1 &&
    page.rows[0].customerId === "customer-a" &&
    page.nextCursor === "2026-03-01T00:00:00.000Z" &&
    !canMutateBooking("booking-100", "booking-0"),
);

log(
  "delivery status does not move backwards",
  nextProcessingStatus("accepted", "delivered") === "delivered" &&
    nextProcessingStatus("delivered", "read") === "read" &&
    nextProcessingStatus("delivered", "failed") === "delivered" &&
    nextProcessingStatus("rejected", "accepted") === "rejected" &&
    nextProcessingStatus(null, "failed") === "failed",
);

resetPersistenceGapsForTests();
noteOperationalGap("HISTORY_PERSISTENCE_UNAVAILABLE", "whatsapp_messages");
log(
  "a missing history table is not a successful write",
  !isPersistentWrite({ stored: false, reason: "unavailable" }) &&
    getHistoryPersistenceStatus().historyPersistent === false &&
    getHistoryPersistenceStatus().gaps[0]?.code === "HISTORY_PERSISTENCE_UNAVAILABLE",
);

log(
  "resume, new booking, and previous booking stay distinct",
  looksLikeResumeBooking("continue booking") &&
    looksLikeAnotherBooking("Mala dusri booking karaychi aahe") &&
    asksForPreviousBooking("Magchi booking kay zali") &&
    !looksLikeResumeBooking("Mala dusri booking karaychi aahe") &&
    !looksLikeAnotherBooking("Magchi booking kay zali"),
);

const failed = tests.filter((ok) => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} conversation session tests passed`);
if (failed > 0) process.exit(1);
