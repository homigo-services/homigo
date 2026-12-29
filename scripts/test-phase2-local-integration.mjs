/**
 * Phase 2 local integration. In-memory fixtures only.
 * Does not load .env.local, open Supabase, or call Meta, MSG91, Twilio, or Razorpay.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.HOMIGO_SMS_FALLBACK;
process.env.WHATSAPP_MOCK_SEND = "true";
process.env.SMS_MOCK_SEND = "true";
process.env.RAZORPAY_MOCK_MODE = "true";
process.env.NODE_ENV = "development";
process.env.ADMIN_API_SECRET = "phase2-admin-test";
process.env.CRON_SECRET = "phase2-cron-test";
process.env.WHATSAPP_APP_SECRET = "phase2-wa-secret";

const providerCalls = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const target = String(url);
  providerCalls.push(target);
  if (/graph\.facebook\.com|msg91\.com|twilio\.com|razorpay\.com/i.test(target)) {
    throw new Error(`provider call blocked: ${target}`);
  }
  return originalFetch(url, init);
};

function memoryDb(seed) {
  const tables = structuredClone(seed);
  function rowsOf(table) {
    if (!tables[table]) tables[table] = [];
    return tables[table];
  }
  function matches(row, filters) {
    return filters.every((filter) => {
      const value = row[filter.key];
      if (filter.op === "eq") return value === filter.value;
      if (filter.op === "neq") return value !== filter.value;
      if (filter.op === "is") return filter.value == null ? value == null : value === filter.value;
      if (filter.op === "in") return filter.value.includes(value);
      if (filter.op === "lte") return String(value ?? "") <= String(filter.value);
      return false;
    });
  }
  return {
    tables,
    from(table) {
      const state = { filters: [], patch: null, mode: "select" };
      const chain = {
        select() {
          return chain;
        },
        eq(key, value) {
          state.filters.push({ op: "eq", key, value });
          return chain;
        },
        neq(key, value) {
          state.filters.push({ op: "neq", key, value });
          return chain;
        },
        is(key, value) {
          state.filters.push({ op: "is", key, value });
          return chain;
        },
        lte(key, value) {
          state.filters.push({ op: "lte", key, value });
          return chain;
        },
        in(key, values) {
          state.filters.push({ op: "in", key, value: values });
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        update(patch) {
          state.mode = "update";
          state.patch = patch;
          return chain;
        },
        insert(row) {
          const rows = rowsOf(table);
          if (
            (row.message_id && rows.some((item) => item.message_id === row.message_id)) ||
            (row.idempotency_key && rows.some((item) => item.idempotency_key === row.idempotency_key))
          ) {
            return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate" } });
          }
          const stored = { ...row, id: row.id ?? crypto.randomUUID() };
          rows.push(stored);
          return Promise.resolve({ data: stored, error: null });
        },
        maybeSingle() {
          return chain.run(true);
        },
        then(resolve, reject) {
          return chain.run(false).then(resolve, reject);
        },
        async run(single) {
          const rows = rowsOf(table);
          const found = rows.filter((row) => matches(row, state.filters));
          if (state.mode === "update") {
            for (const row of found) Object.assign(row, state.patch);
          }
          const data = single ? (found[0] ?? null) : found;
          return { data, error: null };
        },
      };
      return chain;
    },
    rpc(name, args) {
      if (name === "begin_whatsapp_effect") {
        return Promise.resolve({
          data: { action: "send", record_id: args.p_record_id ?? null },
          error: null,
        });
      }
      if (name === "finish_whatsapp_effect") {
        return Promise.resolve({ data: true, error: null });
      }
      if (name !== "reject_worker_service_offer") {
        return Promise.resolve({
          data: null,
          error: { code: "PGRST202", message: `Could not find the function ${name} in the schema cache` },
        });
      }
      const rows = rowsOf("worker_service_offers");
      const offer = rows.find((row) => row.id === args.p_offer_id);
      if (!offer || offer.worker_id !== args.p_worker_id) {
        return Promise.resolve({ data: { ok: false, error: "worker_mismatch" }, error: null });
      }
      if (offer.status !== "pending") {
        return Promise.resolve({ data: { ok: false, error: "offer_not_pending" }, error: null });
      }
      offer.status = "rejected";
      return Promise.resolve({
        data: { ok: true, service_request_id: offer.service_request_id },
        error: null,
      });
    },
  };
}

const { confirmCashPayment } = await import("../src/lib/bookings/cash-payment-completion.ts");
const { executeCompletionOtpRequest } = await import("../src/lib/bookings/completion-otp-request.ts");
const { verifyCompletionOtp } = await import("../src/lib/bookings/completion-otp.ts");
const { acceptWorkerOffer, rejectWorkerOffer } = await import("../src/lib/workers/offer-actions.ts");
const { expireDuePendingOffers } = await import("../src/lib/workers/matching.ts");
const { tryClaimWebhookEvent } = await import("../src/lib/whatsapp/conversation.ts");
const { recordWhatsAppDeliveryStatuses } = await import("../src/lib/whatsapp/apply-delivery-status.ts");
const { verifyWhatsAppWebhookSignature } = await import("../src/lib/whatsapp/webhook-signature.ts");
const { resolveAdminSessionFromToken } = await import("../src/lib/auth/admin-session.ts");
const { GET: bookingsGet } = await import("../src/app/api/bookings/route.ts");
const { POST: cronPost } = await import("../src/app/api/cron/expire-worker-offers/route.ts");
const { POST: webhookPost } = await import("../src/app/api/whatsapp/webhook/route.ts");
const { WORKER_SESSION_COOKIE } = await import("../src/lib/auth/session-cookie.ts");
const { HOMIGO_CASH_PAYMENT_AMOUNT } = await import("../src/lib/whatsapp/homigo-services.ts");

const tests = [];
function check(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) console.error(detail);
}

function bookingRow(overrides = {}) {
  return {
    id: "booking-1",
    worker_id: "worker-1",
    customer_id: "customer-1",
    sevice_request_id: "sr-1",
    Payment_mode: "cash",
    payment_status: "pending",
    payment_received_at: null,
    booking_status: "assigned",
    otp_verified: false,
    final_amount: 1000,
    completion_otp_hash: null,
    otp_generated_at: null,
    otp_expires_at: null,
    otp_attempts: 0,
    ...overrides,
  };
}

function baseTables(booking) {
  return {
    booking: [booking],
    customers: [{ id: "customer-1", mobile: "919000000001", preferred_language: "en" }],
    workers: [{ id: "worker-1", "Full name": "Local Fixture Worker" }],
    "service-request": [{ id: "sr-1", status: "assigned", service_type: "AC Technician" }],
    notification_records: [],
    whatsapp_conversations: [],
    whatsapp_processed_events: [],
    worker_service_offers: [],
    admin_sessions: [],
  };
}

const cashDb = memoryDb(baseTables(bookingRow()));
const missingOtp = await confirmCashPayment(cashDb, { bookingId: "booking-1", workerId: "worker-1" });
check("cash before OTP is refused", missingOtp.ok === false && missingOtp.error === "otp_not_verified");
check("refused cash does not complete the booking", cashDb.tables.booking[0].payment_status === "pending");

const wrongWorker = await confirmCashPayment(cashDb, { bookingId: "booking-1", workerId: "worker-2" });
check("cash from another worker is refused", wrongWorker.error === "worker_not_assigned");

cashDb.tables.booking[0].Payment_mode = "upi";
cashDb.tables.booking[0].otp_verified = true;
const upi = await confirmCashPayment(cashDb, { bookingId: "booking-1", workerId: "worker-1" });
check("UPI cash confirmation is refused", upi.error === "invalid_payment_mode");
cashDb.tables.booking[0].Payment_mode = "cash";
cashDb.tables.booking[0].otp_verified = false;

const otpFlow = memoryDb(baseTables(bookingRow()));
const sent = await executeCompletionOtpRequest(otpFlow, { bookingId: "booking-1", workerId: "worker-1" });
check("completion OTP send is mocked", sent.ok === true && sent.messageSent === true && sent.devOtp?.length === 6);
check("OTP value is not stored in plaintext", otpFlow.tables.booking[0].completion_otp_hash !== sent.devOtp);
const duplicateRequest = await executeCompletionOtpRequest(otpFlow, { bookingId: "booking-1", workerId: "worker-1" });
check("duplicate OTP request does not mint a second code", duplicateRequest.alreadySent === true && duplicateRequest.devOtp == null);

const wrongCode = await verifyCompletionOtp(otpFlow, {
  bookingId: "booking-1",
  workerId: "worker-1",
  rawOtp: "000000",
});
check("wrong completion OTP is rejected", wrongCode.ok === false && wrongCode.error === "invalid_otp");
const verified = await verifyCompletionOtp(otpFlow, {
  bookingId: "booking-1",
  workerId: "worker-1",
  rawOtp: sent.devOtp,
});
check("correct completion OTP verifies", verified.ok === true && otpFlow.tables.booking[0].otp_verified === true);
const verifiedAgain = await verifyCompletionOtp(otpFlow, {
  bookingId: "booking-1",
  workerId: "worker-1",
  rawOtp: sent.devOtp,
});
check("repeat OTP verification is idempotent", verifiedAgain.alreadyVerified === true);

const paid = await confirmCashPayment(otpFlow, { bookingId: "booking-1", workerId: "worker-1" });
check(
  "cash completes only after OTP verification",
  paid.ok === true &&
    paid.alreadyCompleted === false &&
    otpFlow.tables.booking[0].payment_status === "completed" &&
    otpFlow.tables.booking[0].booking_status === "completed" &&
    Number(otpFlow.tables.booking[0].final_amount) === HOMIGO_CASH_PAYMENT_AMOUNT,
);
const paidAgain = await confirmCashPayment(otpFlow, { bookingId: "booking-1", workerId: "worker-1" });
check("second cash confirmation does not send another completion", paidAgain.alreadyCompleted === true && paidAgain.messageSent === false);
check("service request is completed with the cash booking", otpFlow.tables["service-request"][0].status === "completed");

const race = memoryDb(baseTables(bookingRow({ otp_verified: true, booking_status: "in_progress" })));
const [first, second] = await Promise.all([
  confirmCashPayment(race, { bookingId: "booking-1", workerId: "worker-1" }),
  confirmCashPayment(race, { bookingId: "booking-1", workerId: "worker-1" }),
]);
const winners = [first, second].filter((result) => result.ok && result.alreadyCompleted === false);
check("concurrent cash confirmation has one winner", winners.length === 1 && race.tables.booking[0].payment_status === "completed");

const failedSend = memoryDb(baseTables(bookingRow({ id: "booking-fail" })));
process.env.WHATSAPP_MOCK_SEND = "false";
const undelivered = await executeCompletionOtpRequest(failedSend, {
  bookingId: "booking-fail",
  workerId: "worker-1",
});
process.env.WHATSAPP_MOCK_SEND = "true";
check(
  "failed WhatsApp OTP is not left as delivered",
  undelivered.ok === false &&
    undelivered.error === "otp_not_delivered" &&
    failedSend.tables.booking[0].completion_otp_hash == null,
);

const offers = memoryDb({
  worker_service_offers: [
    {
      id: "offer-reject",
      service_request_id: "sr-1",
      worker_id: "worker-1",
      status: "pending",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      batch_number: 1,
    },
    {
      id: "offer-old",
      service_request_id: "sr-1",
      worker_id: "worker-2",
      status: "pending",
      expires_at: new Date(Date.now() - 60_000).toISOString(),
      batch_number: 1,
    },
    {
      id: "offer-expired",
      service_request_id: "sr-2",
      worker_id: "worker-1",
      status: "expired",
      expires_at: new Date(Date.now() - 60_000).toISOString(),
      batch_number: 1,
    },
  ],
});
const rejected = await rejectWorkerOffer(offers, { offerId: "offer-reject", workerId: "worker-1", channel: "app" });
check("worker rejection marks the offer rejected", rejected.ok === true && offers.tables.worker_service_offers[0].status === "rejected");
const rejectedAgain = await rejectWorkerOffer(offers, { offerId: "offer-reject", workerId: "worker-1", channel: "app" });
check("duplicate rejection is not a second accept", rejectedAgain.ok === false);
const mismatch = await acceptWorkerOffer(offers, { offerId: "offer-old", workerId: "worker-1", channel: "app" });
check("accept by the wrong worker is refused", mismatch.error === "worker_mismatch");
const expired = await acceptWorkerOffer(offers, { offerId: "offer-expired", workerId: "worker-1", channel: "app" });
check("already expired offer cannot be accepted", expired.error === "offer_expired");
const firstExpiry = await expireDuePendingOffers(offers);
const secondExpiry = await expireDuePendingOffers(offers);
check("offer expiry is idempotent", firstExpiry.processed === 1 && secondExpiry.processed === 0);
const lateAccept = await acceptWorkerOffer(offers, { offerId: "offer-old", workerId: "worker-2", channel: "app" });
check("offer past expiry cannot be accepted", lateAccept.error === "offer_expired");

const events = memoryDb({ whatsapp_processed_events: [], notification_records: [] });
const claim = await tryClaimWebhookEvent(events, { messageId: "wamid.1", eventType: "text" });
const claimAgain = await tryClaimWebhookEvent(events, { messageId: "wamid.1", eventType: "text" });
check("duplicate webhook event is not claimed twice", claim.claimed === true && claimAgain.duplicate === true && claimAgain.claimed === false);

events.tables.notification_records.push({
  id: "notice-1",
  provider_message_id: "wamid.out",
  status: "sent",
  error_message: null,
  sent_at: new Date().toISOString(),
});
await recordWhatsAppDeliveryStatuses(events, [{ id: "wamid.out", status: "sent", timestamp: "100" }]);
await recordWhatsAppDeliveryStatuses(events, [
  { id: "wamid.out", status: "delivered", timestamp: "200" },
  { id: "wamid.out", status: "sent", timestamp: "150" },
]);
await recordWhatsAppDeliveryStatuses(events, [{ id: "wamid.out", status: "failed", timestamp: "180", errors: [{ code: 131026 }] }]);
check(
  "older failure does not overwrite delivery",
  events.tables.notification_records[0].status === "sent" &&
    events.tables.notification_records[0].error_message === "meta:delivered:200",
);

const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
const goodSig = `sha256=${createHmac("sha256", process.env.WHATSAPP_APP_SECRET).update(body).digest("hex")}`;
check("webhook signature accepts the matching digest", verifyWhatsAppWebhookSignature(body, goodSig, process.env.WHATSAPP_APP_SECRET));
check("webhook signature rejects a different digest", verifyWhatsAppWebhookSignature(body, "sha256=00", process.env.WHATSAPP_APP_SECRET) === false);

process.env.NODE_ENV = "production";
const badWebhook = await webhookPost(
  new Request("http://local.test/api/whatsapp/webhook", {
    method: "POST",
    headers: { "x-hub-signature-256": "sha256=00" },
    body,
  }),
);
process.env.NODE_ENV = "development";
check("production webhook rejects a bad signature before any database call", badWebhook.status === 401);

const anonymous = await bookingsGet(new Request("http://local.test/api/bookings"));
check("admin bookings API rejects an anonymous caller", anonymous.status === 401);
const workerCookie = await bookingsGet(
  new Request("http://local.test/api/bookings", {
    headers: { cookie: `${WORKER_SESSION_COOKIE}=worker-token` },
  }),
);
check("admin bookings API rejects a worker session", workerCookie.status === 403);
const cronMissing = await cronPost(new Request("http://local.test/api/cron/expire-worker-offers", { method: "POST" }));
const cronWrong = await cronPost(
  new Request("http://local.test/api/cron/expire-worker-offers", {
    method: "POST",
    headers: { authorization: "Bearer wrong" },
  }),
);
check("offer expiry cron rejects a missing or wrong secret", cronMissing.status === 401 && cronWrong.status === 401);

const sessionDb = memoryDb({
  admin_sessions: [
    {
      id: "session-1",
      user_id: "admin-1",
      token_hash: "unused",
      role: "admin",
      created_at: new Date().toISOString(),
      last_activity_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      revoked_at: null,
    },
  ],
});
const { createAdminSession } = await import("../src/lib/auth/admin-session.ts");
const created = await createAdminSession(sessionDb, "admin-1");
check("admin session can be created in the local fixture", created.sessionToken?.length > 10);
const resolved = await resolveAdminSessionFromToken(sessionDb, created.sessionToken);
check("fresh admin session resolves", resolved.ok === true);
sessionDb.tables.admin_sessions.find((row) => row.token_hash !== "unused").revoked_at = new Date().toISOString();
const revoked = await resolveAdminSessionFromToken(sessionDb, created.sessionToken);
check("revoked admin session is rejected", revoked.ok === false);

const providerHits = providerCalls.filter((url) => /graph\.facebook\.com|msg91\.com|twilio\.com|razorpay\.com/i.test(url));
check("no provider HTTP calls were made", providerHits.length === 0, String(providerHits.length));

const failed = tests.filter((test) => !test.ok);
console.log(`\n${tests.length - failed.length}/${tests.length} local integration checks passed`);
if (failed.length) process.exit(1);
