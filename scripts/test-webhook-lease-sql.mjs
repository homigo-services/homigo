/**
 * Runs migration 025 against an in-memory Postgres (PGlite).
 * One database connection. This checks the SQL predicates.
 * It does not prove two hosted Postgres backends or two OS processes.
 * It does not connect to hosted Supabase.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const tests = [];
function log(name, ok, detail = "") {
  tests.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function asObject(value) {
  if (typeof value === "string") return JSON.parse(value);
  return value;
}

const db = new PGlite();
const migration013 = readFileSync(resolve("supabase/migrations/013_whatsapp_processed_events.sql"), "utf8");
const migration024 = readFileSync(resolve("supabase/migrations/024_webhook_processing_status.sql"), "utf8");
const migration025 = readFileSync(resolve("supabase/migrations/025_webhook_claim_lease.sql"), "utf8");
const migration026 = readFileSync(
  resolve("supabase/migrations/026_offer_booking_idempotency_indexes.sql"),
  "utf8",
);
const migration027 = readFileSync(
  resolve("supabase/migrations/027_webhook_fenced_writes.sql"),
  "utf8",
);
const migration028 = readFileSync(
  resolve("supabase/migrations/028_webhook_remaining_fenced_writes.sql"),
  "utf8",
);
const migration029 = readFileSync(
  resolve("supabase/migrations/029_webhook_session_customer_fence.sql"),
  "utf8",
);
const migration030 = readFileSync(
  resolve("supabase/migrations/030_conversation_notification_fence.sql"),
  "utf8",
);
await db.exec(migration013);
await db.exec(migration024);
await db.exec(migration025);

async function claim(messageId, token, now) {
  const result = await db.query(
    `SELECT public.claim_whatsapp_webhook_event($1, $2, $3::timestamptz, 45, 'message', '919000000000', 'hash') AS result`,
    [messageId, token, now],
  );
  return asObject(result.rows[0].result);
}

const first = await claim("m1", "token-a", "2026-12-17T10:00:00Z");
const second = await claim("m1", "token-b", "2026-12-17T10:00:10Z");
log(
  "a live lease rejects a second claim",
  first.result === "claimed" && second.result === "busy",
  `${first.result}/${second.result}`,
);

await db.query(
  `UPDATE public.whatsapp_processed_events SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE message_id = 'm1'`,
);
const recovered = await claim("m1", "token-c", "2026-12-17T10:01:00Z");
const oldFinish = await db.query(
  `SELECT public.finish_whatsapp_webhook_event('m1', 'token-a', 'processed', NULL) AS ok`,
);
const newFinish = await db.query(
  `SELECT public.finish_whatsapp_webhook_event('m1', 'token-c', 'failed', 'boom') AS ok`,
);
log(
  "an expired lease is recoverable and the old token cannot finish it",
  recovered.result === "reclaimed" && oldFinish.rows[0].ok === false && newFinish.rows[0].ok === true,
  `recovered=${recovered.result} old=${oldFinish.rows[0].ok} current=${newFinish.rows[0].ok}`,
);

const afterOldFinish = await db.query(
  `SELECT status, claim_token FROM public.whatsapp_processed_events WHERE message_id = 'm1'`,
);
log(
  "the failed finish from the new token is the only status change",
  afterOldFinish.rows[0].status === "failed" && afterOldFinish.rows[0].claim_token === "token-c",
);

const retry = await claim("m1", "token-d", "2026-12-17T10:02:00Z");
const done = await db.query(
  `SELECT public.finish_whatsapp_webhook_event('m1', 'token-d', 'processed', NULL) AS ok`,
);
const duplicate = await claim("m1", "token-e", "2026-12-17T10:03:00Z");
log(
  "a failed row can be claimed again and a processed row cannot",
  retry.result === "reclaimed" && done.rows[0].ok === true && duplicate.result === "duplicate",
);

const renewBefore = await db.query(
  `SELECT public.renew_whatsapp_webhook_lease('m2', 'token-live', '2026-12-17T11:00:00Z', 45) AS ok`,
);
await claim("m2", "token-live", "2026-12-17T11:00:00Z");
const renewOk = await db.query(
  `SELECT public.renew_whatsapp_webhook_lease('m2', 'token-live', '2026-12-17T11:00:20Z', 45) AS ok`,
);
await db.query(
  `UPDATE public.whatsapp_processed_events SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE message_id = 'm2'`,
);
const renewLate = await db.query(
  `SELECT public.renew_whatsapp_webhook_lease('m2', 'token-live', '2026-12-17T11:02:00Z', 45) AS ok`,
);
await db.query(
  `UPDATE public.whatsapp_processed_events SET lease_expires_at = clock_timestamp() + interval '45 seconds' WHERE message_id = 'm2' AND claim_token = 'token-live'`,
);
log(
  "renewal works only before the lease expires",
  renewBefore.rows[0].ok === false && renewOk.rows[0].ok === true && renewLate.rows[0].ok === false,
);

const effectA = asObject(
  (
    await db.query(
      `SELECT public.begin_whatsapp_effect('offer:1:whatsapp', 'worker_offer_whatsapp', 'm2', 'token-live', 'offer-1') AS result`,
    )
  ).rows[0].result,
);
const effectB = asObject(
  (
    await db.query(
      `SELECT public.begin_whatsapp_effect('offer:1:whatsapp', 'worker_offer_whatsapp', 'm2', 'token-other', 'offer-1') AS result`,
    )
  ).rows[0].result,
);
const wrongEffectFinish = await db.query(
  `SELECT public.finish_whatsapp_effect('offer:1:whatsapp', 'token-other', 'sent', 'wamid.1') AS ok`,
);
const effectFinish = await db.query(
  `SELECT public.finish_whatsapp_effect('offer:1:whatsapp', 'token-live', 'sent', 'wamid.1') AS ok`,
);
const effectC = asObject(
  (
    await db.query(
      `SELECT public.begin_whatsapp_effect('offer:1:whatsapp', 'worker_offer_whatsapp', 'm2', 'token-live', 'offer-1') AS result`,
    )
  ).rows[0].result,
);
log(
  "an outbox send can be finished by its owner only, and a later attempt is skipped",
  effectA.action === "send" &&
    effectB.action === "skip" &&
    wrongEffectFinish.rows[0].ok === false &&
    effectFinish.rows[0].ok === true &&
    effectC.action === "skip" &&
    effectC.provider_message_id === "wamid.1",
);

const sameRecord = asObject(
  (
    await db.query(
      `SELECT public.begin_whatsapp_effect('service-request:m2', 'service_request', 'm2', 'token-live', '11111111-1111-4111-8111-111111111111') AS result`,
    )
  ).rows[0].result,
);
const sameRecordAgain = asObject(
  (
    await db.query(
      `SELECT public.begin_whatsapp_effect('service-request:m2', 'service_request', 'm2', 'token-other', '22222222-2222-4222-8222-222222222222') AS result`,
    )
  ).rows[0].result,
);
log(
  "a service-request effect keeps the first record id",
  sameRecord.action === "send" &&
    sameRecordAgain.action === "skip" &&
    sameRecordAgain.record_id === "11111111-1111-4111-8111-111111111111",
);

await db.exec(`
  CREATE TABLE public.booking (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    sevice_request_id uuid NOT NULL,
    booking_status text NOT NULL
  );
  CREATE TABLE public.worker_service_offers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    service_request_id uuid NOT NULL,
    worker_id uuid NOT NULL,
    batch_number integer NOT NULL,
    status text NOT NULL DEFAULT 'pending'
  );
`);
await db.exec(migration026);

const requestId = "33333333-3333-4333-8333-333333333333";
const workerId = "44444444-4444-4444-8444-444444444444";
await db.query(
  `INSERT INTO public.worker_service_offers (service_request_id, worker_id, batch_number) VALUES ($1, $2, 1)`,
  [requestId, workerId],
);
let offerDuplicate = false;
try {
  await db.query(
    `INSERT INTO public.worker_service_offers (service_request_id, worker_id, batch_number) VALUES ($1, $2, 1)`,
    [requestId, workerId],
  );
} catch (err) {
  offerDuplicate = /duplicate|unique/i.test(err.message);
}
await db.query(
  `INSERT INTO public.booking (sevice_request_id, booking_status) VALUES ($1, 'assigned')`,
  [requestId],
);
let bookingDuplicate = false;
try {
  await db.query(
    `INSERT INTO public.booking (sevice_request_id, booking_status) VALUES ($1, 'assigned')`,
    [requestId],
  );
} catch (err) {
  bookingDuplicate = /duplicate|unique/i.test(err.message);
}
await db.query(
  `INSERT INTO public.booking (sevice_request_id, booking_status) VALUES ($1, 'cancelled')`,
  [requestId],
);
log(
  "offer and open-booking uniqueness is enforced when those tables exist",
  offerDuplicate && bookingDuplicate,
  `offer=${offerDuplicate} booking=${bookingDuplicate}`,
);

const [parallelA, parallelB] = await Promise.all([
  claim("m3", "token-p1", "2026-12-17T12:00:00Z"),
  claim("m3", "token-p2", "2026-12-17T12:00:00Z"),
]);
const parallelWinners = [parallelA.result, parallelB.result].filter((result) => result === "claimed" || result === "reclaimed");
log(
  "two queued claims on one PGlite connection produce one owner",
  parallelWinners.length === 1 &&
    [parallelA.result, parallelB.result].includes("busy"),
  `${parallelA.result}/${parallelB.result}`,
);

await db.exec(`
  ALTER TABLE public.worker_service_offers
    ADD COLUMN IF NOT EXISTS expires_at timestamptz,
    ADD COLUMN IF NOT EXISTS accept_token_hash text,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz,
    ADD COLUMN IF NOT EXISTS offered_at timestamptz DEFAULT now();
  CREATE TABLE IF NOT EXISTS public."service-request" (
    id uuid PRIMARY KEY,
    original_message text,
    service_type text,
    issue_type text,
    preferred_time_slot text,
    area text,
    pincode text,
    address text,
    service_date date,
    customer_id uuid,
    customer_mobile text,
    service_frequency text,
    service_duration text,
    status text,
    rate_card_sent boolean,
    rate_card_accepted boolean
  );
  CREATE TABLE IF NOT EXISTS public.whatsapp_conversations (
    id uuid PRIMARY KEY,
    customer_id uuid,
    whatsapp_mobile text,
    preferred_language text,
    state text,
    service_request_id uuid,
    booking_id uuid,
    context jsonb NOT NULL DEFAULT '{}'::jsonb,
    last_message_id text,
    last_message_at timestamptz,
    last_activity_at timestamptz,
    expires_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
`);
await db.exec(`
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
  END $$;
`);
await db.exec(migration027);

await claim("fence-1", "token-old", "2026-12-17T13:00:00Z");
await db.query(
  `UPDATE public.whatsapp_processed_events SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE message_id = 'fence-1'`,
);
await claim("fence-1", "token-new", "2026-12-17T13:01:00Z");
const sessionConversationId = "55555555-5555-4555-8555-555555555555";
await db.query(
  `INSERT INTO public.whatsapp_conversations (id, whatsapp_mobile, preferred_language, state) VALUES ($1, '919111111111', 'mr', 'service_selection')`,
  [sessionConversationId],
);
const oldConversation = asObject(
  (
    await db.query(
      `SELECT public.update_whatsapp_conversation_as_owner('fence-1', 'token-old', $1::uuid, '{"state":"completed"}'::jsonb) AS result`,
      [sessionConversationId],
    )
  ).rows[0].result,
);
const newConversation = asObject(
  (
    await db.query(
      `SELECT public.update_whatsapp_conversation_as_owner('fence-1', 'token-new', $1::uuid, '{"state":"slot_selection"}'::jsonb) AS result`,
      [sessionConversationId],
    )
  ).rows[0].result,
);
const storedState = await db.query(
  `SELECT state FROM public.whatsapp_conversations WHERE id = $1`,
  [sessionConversationId],
);
log(
  "an old token cannot update a conversation after ownership changes",
  oldConversation.error === "ownership_lost" &&
    newConversation.ok === true &&
    storedState.rows[0].state === "slot_selection",
);

const servicePayload = {
  original_message: "fan",
  service_type: "Electrician",
  preferred_time_slot: "09:00-11:00",
  area: "Palghar",
  pincode: "401404",
  address: "1 Ib",
  service_date: "2026-12-20",
  customer_id: "66666666-6666-4666-8666-666666666666",
  customer_mobile: "919111111111",
  status: "new",
  rate_card_sent: false,
  rate_card_accepted: false,
};
const oldService = asObject(
  (
    await db.query(
      `SELECT public.create_service_request_as_owner('fence-1', 'token-old', NULL, $1::jsonb) AS result`,
      [JSON.stringify(servicePayload)],
    )
  ).rows[0].result,
);
const newService = asObject(
  (
    await db.query(
      `SELECT public.create_service_request_as_owner('fence-1', 'token-new', NULL, $1::jsonb) AS result`,
      [JSON.stringify(servicePayload)],
    )
  ).rows[0].result,
);
const repeatService = asObject(
  (
    await db.query(
      `SELECT public.create_service_request_as_owner('fence-1', 'token-new', NULL, $1::jsonb) AS result`,
      [JSON.stringify(servicePayload)],
    )
  ).rows[0].result,
);
const serviceCount = await db.query(
  `SELECT count(*)::int AS n FROM public."service-request" WHERE inbound_message_id = 'fence-1'`,
);
log(
  "the same inbound message creates one service request and a replaced owner cannot create another",
  oldService.error === "ownership_lost" &&
    newService.created === true &&
    repeatService.created === false &&
    repeatService.row.id === newService.row.id &&
    serviceCount.rows[0].n === 1,
);

const offerWorker = "77777777-7777-4777-8777-777777777777";
const oldOffer = asObject(
  (
    await db.query(
      `SELECT public.insert_worker_offer_as_owner('fence-1', 'token-old', $1::uuid, $2::uuid, 1, clock_timestamp() + interval '30 minutes', 'hash-old') AS result`,
      [newService.row.id, offerWorker],
    )
  ).rows[0].result,
);
const firstOffer = asObject(
  (
    await db.query(
      `SELECT public.insert_worker_offer_as_owner('fence-1', 'token-new', $1::uuid, $2::uuid, 1, clock_timestamp() + interval '30 minutes', 'hash-new') AS result`,
      [newService.row.id, offerWorker],
    )
  ).rows[0].result,
);
const secondOffer = asObject(
  (
    await db.query(
      `SELECT public.insert_worker_offer_as_owner('fence-1', 'token-new', $1::uuid, $2::uuid, 1, clock_timestamp() + interval '30 minutes', 'hash-again') AS result`,
      [newService.row.id, offerWorker],
    )
  ).rows[0].result,
);
const offerCount = await db.query(
  `SELECT count(*)::int AS n FROM public.worker_service_offers WHERE service_request_id = $1 AND worker_id = $2 AND batch_number = 1`,
  [newService.row.id, offerWorker],
);
log(
  "an old token cannot insert an offer, and a second insert reuses the same offer",
  oldOffer.error === "ownership_lost" &&
    firstOffer.created === true &&
    secondOffer.created === false &&
    secondOffer.row.id === firstOffer.row.id &&
    offerCount.rows[0].n === 1,
);

const [raceA, raceB] = await Promise.all([
  db.query(
    `SELECT public.insert_worker_offer_as_owner('fence-1', 'token-new', $1::uuid, $2::uuid, 2, clock_timestamp() + interval '30 minutes', 'hash-race') AS result`,
    [newService.row.id, offerWorker],
  ),
  db.query(
    `SELECT public.insert_worker_offer_as_owner('fence-1', 'token-new', $1::uuid, $2::uuid, 2, clock_timestamp() + interval '30 minutes', 'hash-race-2') AS result`,
    [newService.row.id, offerWorker],
  ),
]);
const raceCount = await db.query(
  `SELECT count(*)::int AS n FROM public.worker_service_offers WHERE service_request_id = $1 AND worker_id = $2 AND batch_number = 2`,
  [newService.row.id, offerWorker],
);
log(
  "two queued offer inserts on one connection create one offer",
  raceCount.rows[0].n === 1 &&
    [asObject(raceA.rows[0].result).created, asObject(raceB.rows[0].result).created].filter(Boolean).length === 1,
);

const ambiguous = asObject(
  (
    await db.query(
      `SELECT public.begin_whatsapp_effect('reply:fence-1:abc', 'customer_reply', 'fence-1', 'token-new', NULL) AS result`,
    )
  ).rows[0].result,
);
const ambiguousAgain = asObject(
  (
    await db.query(
      `SELECT public.begin_whatsapp_effect('reply:fence-1:abc', 'customer_reply', 'fence-1', 'token-new', NULL) AS result`,
    )
  ).rows[0].result,
);
const reconcileWithoutProof = await db.query(
  `SELECT public.reconcile_whatsapp_effect('reply:fence-1:abc', 'sent', NULL, 'checked meta') AS ok`,
);
const reconcileSent = await db.query(
  `SELECT public.reconcile_whatsapp_effect('reply:fence-1:abc', 'sent', 'wamid.confirmed', 'checked meta logs') AS ok`,
);
const afterReconcile = await db.query(
  `SELECT status, provider_message_id FROM public.whatsapp_effect_outbox WHERE idempotency_key = 'reply:fence-1:abc'`,
);
log(
  "a sending effect is not resent, and manual reconciliation requires a provider id",
  ambiguous.action === "send" &&
    ambiguousAgain.action === "skip" &&
    ambiguousAgain.status === "sending" &&
    reconcileWithoutProof.rows[0].ok === false &&
    reconcileSent.rows[0].ok === true &&
    afterReconcile.rows[0].status === "sent" &&
    afterReconcile.rows[0].provider_message_id === "wamid.confirmed",
);

const searchPath = await db.query(
  `SELECT proconfig FROM pg_proc WHERE proname = 'webhook_owner_ok'`,
);
const anonExecute = await db.query(
  `SELECT has_function_privilege('anon', 'public.webhook_owner_ok(text,text)', 'execute') AS allowed`,
);
const serviceExecute = await db.query(
  `SELECT has_function_privilege('service_role', 'public.insert_worker_offer_as_owner(text,text,uuid,uuid,integer,timestamptz,text)', 'execute') AS allowed`,
);
log(
  "webhook functions set search_path and are not executable by anon",
  Array.isArray(searchPath.rows[0].proconfig) &&
    searchPath.rows[0].proconfig.some((item) => String(item).includes("search_path=public")) &&
    anonExecute.rows[0].allowed === false &&
    serviceExecute.rows[0].allowed === true,
);

await db.exec(`
  CREATE TABLE IF NOT EXISTS public.customers (
    id uuid PRIMARY KEY,
    area text,
    pincode text,
    address_line text,
    landmark text,
    flat_number text,
    building_name text,
    city text,
    state text,
    updated_at timestamptz
  );
  CREATE TABLE IF NOT EXISTS public.whatsapp_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id uuid,
    conversation_id uuid,
    booking_id uuid,
    session_id uuid,
    direction text NOT NULL,
    provider_message_id text,
    body text NOT NULL,
    processing_status text NOT NULL,
    provider_timestamp timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_messages_provider_id
    ON public.whatsapp_messages (provider_message_id)
    WHERE provider_message_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS public.whatsapp_session_transitions (
    id bigserial PRIMARY KEY,
    customer_id uuid NOT NULL,
    conversation_id uuid,
    from_state text,
    to_state text NOT NULL,
    provider_message_id text,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS public.whatsapp_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id uuid NOT NULL,
    conversation_id uuid,
    booking_id uuid,
    service_request_id uuid,
    status text NOT NULL,
    state text NOT NULL,
    context jsonb NOT NULL DEFAULT '{}'::jsonb,
    booking_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb
  );
`);
await db.exec(migration028);

const historyCustomer = (await db.query(`SELECT gen_random_uuid() AS id`)).rows[0].id;
await db.query(`INSERT INTO public.customers (id, area) VALUES ($1, 'Tembhode')`, [historyCustomer]);
const oldHistory = asObject(
  (
    await db.query(
      `SELECT public.append_whatsapp_message_as_owner('fence-1', 'token-old', $1::jsonb) AS result`,
      [JSON.stringify({
        customer_id: historyCustomer,
        direction: "inbound",
        body: "1",
        processing_status: "received",
        provider_message_id: "wamid.history",
      })],
    )
  ).rows[0].result,
);
const newHistory = asObject(
  (
    await db.query(
      `SELECT public.append_whatsapp_message_as_owner('fence-1', 'token-new', $1::jsonb) AS result`,
      [JSON.stringify({
        customer_id: historyCustomer,
        direction: "inbound",
        body: "1",
        processing_status: "received",
        provider_message_id: "wamid.history",
      })],
    )
  ).rows[0].result,
);
const historyCount = await db.query(`SELECT count(*)::int AS n FROM public.whatsapp_messages`);
log(
  "an old token cannot write session history",
  oldHistory.error === "ownership_lost" && newHistory.ok === true && historyCount.rows[0].n === 1,
);

const oldStatus = asObject(
  (
    await db.query(
      `SELECT public.update_service_request_as_owner('fence-1', 'token-old', $1::uuid, '{"status":"cancelled"}'::jsonb) AS result`,
      [newService.row.id],
    )
  ).rows[0].result,
);
const newStatus = asObject(
  (
    await db.query(
      `SELECT public.update_service_request_as_owner('fence-1', 'token-new', $1::uuid, '{"status":"worker_not_found"}'::jsonb) AS result`,
      [newService.row.id],
    )
  ).rows[0].result,
);
const storedStatus = await db.query(`SELECT status FROM public."service-request" WHERE id = $1`, [newService.row.id]);
log(
  "an old token cannot change a service-request status",
  oldStatus.error === "ownership_lost" &&
    newStatus.ok === true &&
    storedStatus.rows[0].status === "worker_not_found",
);

const oldCustomer = asObject(
  (
    await db.query(
      `SELECT public.update_customer_as_owner('fence-1', 'token-old', $1::uuid, '{"area":"Vasai"}'::jsonb) AS result`,
      [historyCustomer],
    )
  ).rows[0].result,
);
const customerArea = await db.query(`SELECT area FROM public.customers WHERE id = $1`, [historyCustomer]);
log(
  "an old token cannot change a customer location",
  oldCustomer.error === "ownership_lost" && customerArea.rows[0].area === "Tembhode",
);

await db.query(
  `SELECT public.begin_whatsapp_effect('completion-otp:test', 'completion_otp', NULL, 'notification', NULL)`,
);
await db.query(
  `SELECT public.note_whatsapp_effect_accepted('completion-otp:test', 'notification', 'wamid.otp')`,
);
await db.query(
  `SELECT public.finish_whatsapp_effect('completion-otp:test', 'notification', 'sent', 'wamid.otp')`,
);
await db.query(`SELECT public.apply_whatsapp_effect_delivery('wamid.otp', 'sent')`);
await db.query(`SELECT public.apply_whatsapp_effect_delivery('wamid.otp', 'failed')`);
const callbackRow = await db.query(
  `SELECT status, provider_status FROM public.whatsapp_effect_outbox WHERE idempotency_key = 'completion-otp:test'`,
);
log(
  "a duplicate provider callback does not change a sent outbox row",
  callbackRow.rows[0].status === "sent",
);

await db.exec(`
  ALTER TABLE public.booking
    ADD COLUMN IF NOT EXISTS customer_id uuid,
    ADD COLUMN IF NOT EXISTS worker_id uuid,
    ADD COLUMN IF NOT EXISTS cancel_reason text,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz;
`);
const bookingId = (await db.query(`SELECT id FROM public.booking WHERE booking_status = 'assigned' LIMIT 1`)).rows[0].id;
const oldBooking = asObject(
  (
    await db.query(
      `SELECT public.update_booking_status_as_owner('fence-1', 'token-old', $1::uuid, 'cancelled', 'customer_cancel', NULL) AS result`,
      [bookingId],
    )
  ).rows[0].result,
);
const bookingStatus = await db.query(`SELECT booking_status FROM public.booking WHERE id = $1`, [bookingId]);
const oldOffers = asObject(
  (
    await db.query(
      `SELECT public.cancel_pending_offers_as_owner('fence-1', 'token-old', $1::uuid) AS result`,
      [newService.row.id],
    )
  ).rows[0].result,
);
log(
  "an old token cannot cancel a booking or its pending offers",
  oldBooking.error === "ownership_lost" &&
    bookingStatus.rows[0].booking_status === "assigned" &&
    oldOffers.error === "ownership_lost",
);

const anonReconcile = await db.query(
  `SELECT has_function_privilege('anon', 'public.reconcile_whatsapp_effect(text,text,text,text)', 'execute') AS allowed`,
);
const anonHistory = await db.query(
  `SELECT has_function_privilege('anon', 'public.append_whatsapp_message_as_owner(text,text,jsonb)', 'execute') AS allowed`,
);
log(
  "manual reconciliation and fenced history writes are not executable by anon",
  anonReconcile.rows[0].allowed === false && anonHistory.rows[0].allowed === false,
);

await db.exec(`
  ALTER TABLE public.customers
    ADD COLUMN IF NOT EXISTS name text,
    ADD COLUMN IF NOT EXISTS mobile text,
    ADD COLUMN IF NOT EXISTS preferred_language text,
    ADD COLUMN IF NOT EXISTS is_whatsapp_verified boolean,
    ADD COLUMN IF NOT EXISTS source text,
    ADD COLUMN IF NOT EXISTS status text,
    ADD COLUMN IF NOT EXISTS subscription_status text,
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_mobile_test ON public.customers (mobile);
  CREATE TABLE IF NOT EXISTS public.whatsapp_session_archives (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id uuid,
    conversation_id uuid,
    booking_id uuid,
    service_request_id uuid,
    state text NOT NULL,
    context jsonb NOT NULL DEFAULT '{}'::jsonb,
    archived_reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  ALTER TABLE public.whatsapp_sessions
    ADD COLUMN IF NOT EXISTS closed_at timestamptz,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz,
    ADD COLUMN IF NOT EXISTS last_transition_at timestamptz;
  ALTER TABLE public.whatsapp_session_transitions
    ADD COLUMN IF NOT EXISTS session_id uuid;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_sessions_one_active_test
    ON public.whatsapp_sessions (customer_id) WHERE status = 'active';
`);
await db.exec(migration029);

await db.query(
  `UPDATE public.whatsapp_processed_events
   SET lease_expires_at = clock_timestamp() + interval '45 seconds'
   WHERE message_id = 'fence-1' AND claim_token = 'token-new'`,
);
const oldProfile = asObject(
  (
    await db.query(
      `SELECT public.upsert_customer_from_whatsapp_as_owner('fence-1', 'token-old', '919000000001') AS result`,
    )
  ).rows[0].result,
);
const firstProfile = asObject(
  (
    await db.query(
      `SELECT public.upsert_customer_from_whatsapp_as_owner('fence-1', 'token-new', '919000000001') AS result`,
    )
  ).rows[0].result,
);
await db.query(`UPDATE public.customers SET area = 'Tembhode' WHERE mobile = '919000000001'`);
const secondProfile = asObject(
  (
    await db.query(
      `SELECT public.upsert_customer_from_whatsapp_as_owner('fence-1', 'token-new', '919000000001') AS result`,
    )
  ).rows[0].result,
);
const profileCount = await db.query(
  `SELECT count(*)::int AS n, max(area) AS area FROM public.customers WHERE mobile = '919000000001'`,
);
log(
  "an old token cannot create a customer, and a retry keeps the saved area",
  oldProfile.error === "ownership_lost" &&
    firstProfile.created === true &&
    secondProfile.created === false &&
    profileCount.rows[0].n === 1 &&
    profileCount.rows[0].area === "Tembhode",
);

const profileId = firstProfile.row.id;
await db.query(`UPDATE public.customers SET preferred_language = 'mr' WHERE id = $1`, [profileId]);
const oldLanguage = asObject(
  (
    await db.query(
      `SELECT public.update_customer_language_as_owner('fence-1', 'token-old', $1::uuid, 'en') AS result`,
      [profileId],
    )
  ).rows[0].result,
);
const language = await db.query(`SELECT preferred_language FROM public.customers WHERE id = $1`, [profileId]);
log(
  "an old token cannot change the customer language",
  oldLanguage.error === "ownership_lost" && language.rows[0].preferred_language === "mr",
);

const oldArchive = asObject(
  (
    await db.query(
      `SELECT public.archive_whatsapp_session_as_owner('fence-1', 'token-old', $1::jsonb) AS result`,
      [JSON.stringify({
        customer_id: profileId,
        conversation_id: sessionConversationId,
        state: "service_selection",
        context: {},
        archived_reason: "new_booking",
      })],
    )
  ).rows[0].result,
);
const firstArchive = asObject(
  (
    await db.query(
      `SELECT public.archive_whatsapp_session_as_owner('fence-1', 'token-new', $1::jsonb) AS result`,
      [JSON.stringify({
        customer_id: profileId,
        conversation_id: sessionConversationId,
        state: "service_selection",
        context: {},
        archived_reason: "new_booking",
      })],
    )
  ).rows[0].result,
);
const secondArchive = asObject(
  (
    await db.query(
      `SELECT public.archive_whatsapp_session_as_owner('fence-1', 'token-new', $1::jsonb) AS result`,
      [JSON.stringify({
        customer_id: profileId,
        conversation_id: sessionConversationId,
        state: "service_selection",
        context: {},
        archived_reason: "new_booking",
      })],
    )
  ).rows[0].result,
);
const archiveCount = await db.query(
  `SELECT count(*)::int AS n FROM public.whatsapp_session_archives WHERE inbound_message_id = 'fence-1'`,
);
log(
  "an old token cannot archive a session, and a retry does not archive twice",
  oldArchive.error === "ownership_lost" &&
    firstArchive.ok === true &&
    secondArchive.duplicate === true &&
    archiveCount.rows[0].n === 1,
);

await db.query(
  `INSERT INTO public.whatsapp_sessions (customer_id, conversation_id, status, state) VALUES ($1, $2, 'active', 'date_selection')`,
  [profileId, sessionConversationId],
);
const oldRotate = asObject(
  (
    await db.query(
      `SELECT public.rotate_and_archive_whatsapp_session_as_owner(
        'fence-2', 'token-old', $1::uuid, $2::uuid, NULL, NULL,
        'date_selection', '{}'::jsonb, '{}'::jsonb, 'archived', 'service_selection', '{}'::jsonb, 'new_booking'
      ) AS result`,
      [profileId, sessionConversationId],
    )
  ).rows[0].result,
);
const stillActive = await db.query(
  `SELECT count(*)::int AS n FROM public.whatsapp_sessions WHERE customer_id = $1 AND status = 'active' AND state = 'date_selection'`,
  [profileId],
);
await claim("fence-2", "token-rotate", new Date().toISOString());
const firstRotate = asObject(
  (
    await db.query(
      `SELECT public.rotate_and_archive_whatsapp_session_as_owner(
        'fence-2', 'token-rotate', $1::uuid, $2::uuid, NULL, NULL,
        'date_selection', '{}'::jsonb, '{}'::jsonb, 'archived', 'service_selection', '{}'::jsonb, 'new_booking'
      ) AS result`,
      [profileId, sessionConversationId],
    )
  ).rows[0].result,
);
const secondRotate = asObject(
  (
    await db.query(
      `SELECT public.rotate_and_archive_whatsapp_session_as_owner(
        'fence-2', 'token-rotate', $1::uuid, $2::uuid, NULL, NULL,
        'date_selection', '{}'::jsonb, '{}'::jsonb, 'archived', 'service_selection', '{}'::jsonb, 'new_booking'
      ) AS result`,
      [profileId, sessionConversationId],
    )
  ).rows[0].result,
);
const activeSessions = await db.query(
  `SELECT count(*)::int AS n FROM public.whatsapp_sessions WHERE customer_id = $1 AND status = 'active'`,
  [profileId],
);
log(
  "an old token cannot close a session after a new one is opened",
  oldRotate.error === "ownership_lost" &&
    stillActive.rows[0].n === 1 &&
    firstRotate.ok === true &&
    secondRotate.duplicate === true &&
    activeSessions.rows[0].n === 1,
  `old=${oldRotate.error} activeBefore=${stillActive.rows[0].n} first=${JSON.stringify(firstRotate)} second=${JSON.stringify(secondRotate)} activeAfter=${activeSessions.rows[0].n}`,
);

const firstOtp = asObject(
  (
    await db.query(
      `SELECT public.begin_whatsapp_effect('worker-login-otp:abc', 'worker_login_otp', NULL, 'notification', NULL) AS result`,
    )
  ).rows[0].result,
);
const secondOtp = asObject(
  (
    await db.query(
      `SELECT public.begin_whatsapp_effect('worker-login-otp:abc', 'worker_login_otp', NULL, 'notification', NULL) AS result`,
    )
  ).rows[0].result,
);
log(
  "a repeated OTP effect is not sent again while the first attempt is unresolved",
  firstOtp.action === "send" && secondOtp.action === "skip" && secondOtp.status === "sending",
);

await db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_conversations_mobile_test
    ON public.whatsapp_conversations (whatsapp_mobile);
  CREATE TABLE IF NOT EXISTS public.notification_records (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    offer_id uuid,
    worker_id uuid,
    customer_id uuid,
    booking_id uuid,
    channel text NOT NULL,
    notification_type text NOT NULL DEFAULT 'worker_offer',
    status text NOT NULL DEFAULT 'pending',
    provider_message_id text,
    sent_at timestamptz,
    failed_at timestamptz,
    error_message text,
    idempotency_key text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_records_idempotency_test
    ON public.notification_records (idempotency_key)
    WHERE idempotency_key IS NOT NULL;
`);
await db.exec(migration030);
await db.query(
  `UPDATE public.whatsapp_processed_events
   SET lease_expires_at = clock_timestamp() + interval '45 seconds'
   WHERE message_id = 'fence-1' AND claim_token = 'token-new'`,
);

const oldFirstChat = asObject(
  (
    await db.query(
      `SELECT public.ensure_whatsapp_conversation_as_owner('fence-1', 'token-old', '919000000077', $1::uuid, 'mr', '{}'::jsonb) AS result`,
      [profileId],
    )
  ).rows[0].result,
);
const firstChat = asObject(
  (
    await db.query(
      `SELECT public.ensure_whatsapp_conversation_as_owner('fence-1', 'token-new', '919000000077', $1::uuid, 'mr', '{"whatsapp_onboarding_started":false}'::jsonb) AS result`,
      [profileId],
    )
  ).rows[0].result,
);
const secondChat = asObject(
  (
    await db.query(
      `SELECT public.ensure_whatsapp_conversation_as_owner('fence-1', 'token-new', '919000000077', $1::uuid, 'en', '{}'::jsonb) AS result`,
      [profileId],
    )
  ).rows[0].result,
);
const conversationCount = await db.query(
  `SELECT count(*)::int AS n, max(preferred_language) AS language FROM public.whatsapp_conversations WHERE whatsapp_mobile = '919000000077'`,
);
log(
  "an old token cannot create a conversation, and a retry returns the first row",
  oldFirstChat.error === "ownership_lost" &&
    firstChat.created === true &&
    secondChat.created === false &&
    secondChat.row.id === firstChat.row.id &&
    conversationCount.rows[0].n === 1 &&
    conversationCount.rows[0].language === "mr",
);

const [raceConversationA, raceConversationB] = await Promise.all([
  db.query(
    `SELECT public.ensure_whatsapp_conversation_as_owner('fence-1', 'token-new', '919000000088', $1::uuid, 'mr', '{}'::jsonb) AS result`,
    [profileId],
  ),
  db.query(
    `SELECT public.ensure_whatsapp_conversation_as_owner('fence-1', 'token-new', '919000000088', $1::uuid, 'mr', '{}'::jsonb) AS result`,
    [profileId],
  ),
]);
const raceConversationCount = await db.query(
  `SELECT count(*)::int AS n FROM public.whatsapp_conversations WHERE whatsapp_mobile = '919000000088'`,
);
const raceRowA = asObject(raceConversationA.rows[0].result);
const raceRowB = asObject(raceConversationB.rows[0].result);
log(
  "two queued first inserts for one mobile create one conversation",
  raceConversationCount.rows[0].n === 1 &&
    raceRowA.ok === true &&
    raceRowB.ok === true &&
    raceRowA.row.id === raceRowB.row.id,
);

const keptConversation = asObject(
  (
    await db.query(
      `SELECT public.ensure_whatsapp_conversation_as_owner('fence-1', 'token-new', '919111111111', $1::uuid, 'en', '{}'::jsonb) AS result`,
      [profileId],
    )
  ).rows[0].result,
);
log(
  "an existing conversation is returned without replacing its state",
  keptConversation.created === false &&
    keptConversation.row.state === "slot_selection" &&
    keptConversation.row.preferred_language === "mr",
);

const offerId = "66666666-6666-4666-8666-666666666666";
const oldNotification = asObject(
  (
    await db.query(
      `SELECT public.upsert_worker_notification_as_owner('fence-1', 'token-old', $1::uuid, $2::uuid, 'app', 'offer:test:app', 'sent', NULL, NULL, false) AS result`,
      [offerId, profileId],
    )
  ).rows[0].result,
);
const firstNotification = asObject(
  (
    await db.query(
      `SELECT public.upsert_worker_notification_as_owner('fence-1', 'token-new', $1::uuid, $2::uuid, 'app', 'offer:test:app', 'sent', 'wamid.keep', NULL, false) AS result`,
      [offerId, profileId],
    )
  ).rows[0].result,
);
const secondNotification = asObject(
  (
    await db.query(
      `SELECT public.upsert_worker_notification_as_owner('fence-1', 'token-new', $1::uuid, $2::uuid, 'app', 'offer:test:app', 'failed', NULL, 'later', false) AS result`,
      [offerId, profileId],
    )
  ).rows[0].result,
);
const notificationRow = await db.query(
  `SELECT count(*)::int AS n, max(status) AS status, max(provider_message_id) AS provider_message_id
   FROM public.notification_records WHERE idempotency_key = 'offer:test:app'`,
);
log(
  "an old token cannot write a notification, and a sent record is not replaced",
  oldNotification.error === "ownership_lost" &&
    firstNotification.created === true &&
    secondNotification.preserved === true &&
    notificationRow.rows[0].n === 1 &&
    notificationRow.rows[0].status === "sent" &&
    notificationRow.rows[0].provider_message_id === "wamid.keep",
);

const customerNotifyBookingId = "77777777-7777-4777-8777-777777777777";
const oldCustomerNotification = asObject(
  (
    await db.query(
      `SELECT public.upsert_customer_notification_as_owner(
         'fence-1', 'token-old', $1::uuid, $2::uuid, NULL, 'whatsapp',
         'customer_booking_confirmed', 'customer:test:whatsapp', 'sent', NULL, NULL, false
       ) AS result`,
      [customerNotifyBookingId, profileId],
    )
  ).rows[0].result,
);
const firstCustomerNotification = asObject(
  (
    await db.query(
      `SELECT public.upsert_customer_notification_as_owner(
         'fence-1', 'token-new', $1::uuid, $2::uuid, NULL, 'whatsapp',
         'customer_booking_confirmed', 'customer:test:whatsapp', 'sent', 'wamid.customer', NULL, false
       ) AS result`,
      [customerNotifyBookingId, profileId],
    )
  ).rows[0].result,
);
const secondCustomerNotification = asObject(
  (
    await db.query(
      `SELECT public.upsert_customer_notification_as_owner(
         'fence-1', 'token-new', $1::uuid, $2::uuid, NULL, 'whatsapp',
         'customer_booking_confirmed', 'customer:test:whatsapp', 'failed', NULL, 'later', false
       ) AS result`,
      [customerNotifyBookingId, profileId],
    )
  ).rows[0].result,
);
const customerNotificationRow = await db.query(
  `SELECT count(*)::int AS n, max(status) AS status, max(provider_message_id) AS provider_message_id
   FROM public.notification_records WHERE idempotency_key = 'customer:test:whatsapp'`,
);
log(
  "an old token cannot write a customer notification, and a sent record is not replaced",
  oldCustomerNotification.error === "ownership_lost" &&
    firstCustomerNotification.created === true &&
    secondCustomerNotification.preserved === true &&
    customerNotificationRow.rows[0].n === 1 &&
    customerNotificationRow.rows[0].status === "sent" &&
    customerNotificationRow.rows[0].provider_message_id === "wamid.customer",
);

const anonLock = await db.query(
  `SELECT has_function_privilege('anon', 'public.claim_whatsapp_conversation_lock(uuid,text,timestamptz,integer)', 'execute') AS allowed`,
);
const anonRotate = await db.query(
  `SELECT has_function_privilege('anon', 'public.rotate_whatsapp_session(uuid,uuid,uuid,uuid,text,jsonb,jsonb,text,text,jsonb)', 'execute') AS allowed`,
);
const rotatePath = await db.query(
  `SELECT proconfig FROM pg_proc WHERE proname = 'rotate_whatsapp_session'`,
);
log(
  "hardened session functions are not executable by anon and set search_path",
  anonLock.rows[0].allowed === false &&
    anonRotate.rows[0].allowed === false &&
    Array.isArray(rotatePath.rows[0].proconfig) &&
    rotatePath.rows[0].proconfig.some((item) => String(item).includes("search_path=public")),
);

const anonCustomer = await db.query(
  `SELECT has_function_privilege('anon', 'public.upsert_customer_from_whatsapp_as_owner(text,text,text)', 'execute') AS allowed`,
);
log(
  "the fenced customer upsert is not executable by anon",
  anonCustomer.rows[0].allowed === false,
);

const failed = tests.filter((ok) => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} webhook lease SQL tests passed`);
console.log("Database: in-memory PGlite, one connection. Hosted Postgres concurrency was not tested.");
if (failed > 0) process.exit(1);
