/**
 * Postgres-backed history and session checks.
 * Uses an embedded Postgres process. Does not connect to hosted Supabase.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const tests = [];
function log(name, ok, detail = "") {
  tests.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const db = new PGlite();
try {
  await db.query("SELECT gen_random_uuid()");
} catch {
  await db.exec(`
    CREATE FUNCTION gen_random_uuid()
    RETURNS uuid
    LANGUAGE sql
    VOLATILE
    AS $$
      SELECT (
        substr(md5(random()::text || clock_timestamp()::text), 1, 8) || '-' ||
        substr(md5(random()::text || clock_timestamp()::text), 1, 4) || '-' ||
        '4' || substr(md5(random()::text || clock_timestamp()::text), 1, 3) || '-' ||
        substr('89ab', floor(random() * 4 + 1)::int, 1) ||
        substr(md5(random()::text), 1, 3) || '-' ||
        substr(md5(random()::text || clock_timestamp()::text), 1, 12)
      )::uuid
    $$;
  `);
}
await db.exec(`
  CREATE TABLE public.customers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid()
  );
  CREATE TABLE public."service-request" (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id UUID
  );
  CREATE TABLE public.booking (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id UUID REFERENCES public.customers (id),
    booking_status TEXT,
    payment_status TEXT,
    "Payment_mode" TEXT,
    worker_id UUID,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE public.whatsapp_conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id UUID REFERENCES public.customers (id),
    whatsapp_mobile TEXT UNIQUE,
    state TEXT,
    context JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`);

const migration022 = readFileSync(
  resolve("supabase/migrations/022_conversation_history.sql"),
  "utf8",
);
const migration023 = readFileSync(
  resolve("supabase/migrations/023_conversation_sessions.sql"),
  "utf8",
);
await db.exec(migration022);
await db.exec(migration023);

const customerA = (await db.query("INSERT INTO public.customers DEFAULT VALUES RETURNING id")).rows[0].id;
const customerB = (await db.query("INSERT INTO public.customers DEFAULT VALUES RETURNING id")).rows[0].id;
const conversationA = (
  await db.query(
    "INSERT INTO public.whatsapp_conversations (customer_id, whatsapp_mobile, state) VALUES ($1, '919000000001', 'service_selection') RETURNING id",
    [customerA],
  )
).rows[0].id;
const conversationB = (
  await db.query(
    "INSERT INTO public.whatsapp_conversations (customer_id, whatsapp_mobile, state) VALUES ($1, '919000000002', 'service_selection') RETURNING id",
    [customerB],
  )
).rows[0].id;

const bookingIds = [];
for (let index = 0; index < 100; index += 1) {
  const inserted = await db.query(
    `INSERT INTO public.booking (customer_id, booking_status, payment_status, "Payment_mode", notes)
     VALUES ($1, 'pending', 'pending', 'cash', $2)
     RETURNING id`,
    [customerA, `plumber visit ${index}`],
  );
  bookingIds.push(inserted.rows[0].id);
}
const otherBooking = (
  await db.query(
    `INSERT INTO public.booking (customer_id, booking_status, payment_status, notes)
     VALUES ($1, 'completed', 'completed', 'other customer')
     RETURNING id`,
    [customerB],
  )
).rows[0].id;

await db.query("UPDATE public.booking SET notes = 'corrected address', booking_status = 'cancelled' WHERE id = $1 AND customer_id = $2", [
  bookingIds[0],
  customerA,
]);
const untouched = await db.query("SELECT notes, booking_status FROM public.booking WHERE id = $1", [
  bookingIds[99],
]);
const wrongCustomer = await db.query(
  "UPDATE public.booking SET notes = 'stolen' WHERE id = $1 AND customer_id = $2 RETURNING id",
  [bookingIds[0], customerB],
);
log(
  "100 bookings stay separate and a customer filter blocks a cross-customer update",
  untouched.rows[0].notes === "plumber visit 99" &&
    untouched.rows[0].booking_status === "pending" &&
    wrongCustomer.rows.length === 0,
);

await db.query(
  `INSERT INTO public.whatsapp_sessions
     (customer_id, conversation_id, booking_id, status, state, context, booking_snapshot)
   VALUES ($1, $2, $3, 'active', 'address_collection', $4::jsonb, $5::jsonb)`,
  [
    customerA,
    conversationA,
    bookingIds[0],
    JSON.stringify({ service_name: "Plumber", problem_description: "leak", booking_pincode: "401404" }),
    JSON.stringify({ service: "Plumber", problem: "leak", pincode: "401404", bookingId: bookingIds[0] }),
  ],
);

for (let index = 1; index < 100; index += 1) {
  await db.query(
    `SELECT public.rotate_whatsapp_session(
      $1, $2, $3, NULL, 'address_collection', $4::jsonb, $5::jsonb, 'pending', 'service_selection', $6::jsonb
    )`,
    [
      customerA,
      conversationA,
      bookingIds[index - 1],
      JSON.stringify({ service_name: "Plumber", booking_id: bookingIds[index - 1] }),
      JSON.stringify({ service: "Plumber", bookingId: bookingIds[index - 1], pincode: "401404" }),
      JSON.stringify({ service_name: "Electrician", booking_id: bookingIds[index] }),
    ],
  );
}

const sessions = await db.query(
  `SELECT status, booking_snapshot->>'service' AS service, booking_id
   FROM public.whatsapp_sessions
   WHERE customer_id = $1
   ORDER BY created_at ASC`,
  [customerA],
);
const activeCount = sessions.rows.filter((row) => row.status === "active").length;
log(
  "100 session rotations leave one active session and the first booking snapshot",
  sessions.rows.length === 100 &&
    activeCount === 1 &&
    sessions.rows[0].service === "Plumber" &&
    sessions.rows[0].booking_id === bookingIds[0] &&
    sessions.rows[0].status === "pending",
  `rows=${sessions.rows.length} active=${activeCount}`,
);

await db.exec(`
  INSERT INTO public.whatsapp_messages (
    customer_id, conversation_id, direction, provider_message_id, body, processing_status, created_at
  )
  SELECT
    '${customerA}',
    '${conversationA}',
    'inbound',
    'a-' || i,
    'message ' || i,
    'received',
    timestamp '2024-01-01' + (i || ' seconds')::interval
  FROM generate_series(1, 50000) AS i
`);
await db.exec(`
  INSERT INTO public.whatsapp_messages (
    customer_id, conversation_id, direction, provider_message_id, body, processing_status, created_at
  )
  SELECT
    '${customerB}',
    '${conversationB}',
    'inbound',
    'b-' || i,
    'other ' || i,
    'received',
    timestamp '2025-01-01' + (i || ' seconds')::interval
  FROM generate_series(1, 1000) AS i
`);

const started = performance.now();
const page = await db.query(
  `SELECT customer_id, provider_message_id
   FROM public.whatsapp_messages
   WHERE customer_id = $1
   ORDER BY created_at DESC
   LIMIT 20`,
  [customerA],
);
const elapsedMs = performance.now() - started;
const plan = await db.query(
  `EXPLAIN SELECT customer_id
   FROM public.whatsapp_messages
   WHERE customer_id = $1
   ORDER BY created_at DESC
   LIMIT 20`,
  [customerA],
);
const planText = plan.rows.map((row) => Object.values(row).join(" ")).join("\n");
const isolated = page.rows.every((row) => row.customer_id === customerA);
log(
  "50000 stored messages page 20 rows for one customer",
  isolated && page.rows.length === 20 && elapsedMs < 1000 && /Index/i.test(planText),
  `elapsedMs=${elapsedMs.toFixed(1)} plan=${planText.split("\n")[0]}`,
);

let duplicateBlocked = false;
try {
  await db.query(
    `INSERT INTO public.whatsapp_messages
      (customer_id, conversation_id, direction, provider_message_id, body, processing_status)
     VALUES ($1, $2, 'inbound', 'a-1', 'again', 'received')`,
    [customerA, conversationA],
  );
} catch (error) {
  duplicateBlocked = /duplicate|unique/i.test(String(error?.message ?? error));
}
log("a duplicate provider message id is rejected by the database", duplicateBlocked);

const locked = await db.query(
  "SELECT public.claim_whatsapp_conversation_lock($1, 'lock-a', now(), 30)",
  [conversationA],
);
const busy = await db.query(
  "SELECT public.claim_whatsapp_conversation_lock($1, 'lock-b', now(), 30)",
  [conversationA],
);
const other = await db.query(
  "SELECT public.claim_whatsapp_conversation_lock($1, 'lock-b', now(), 30)",
  [conversationB],
);
log(
  "the database lock is per conversation",
  locked.rows[0].claim_whatsapp_conversation_lock === true &&
    busy.rows[0].claim_whatsapp_conversation_lock === false &&
    other.rows[0].claim_whatsapp_conversation_lock === true,
);

await db.query(
  `INSERT INTO public.whatsapp_messages
    (customer_id, conversation_id, direction, provider_message_id, body, processing_status)
   VALUES ($1, $2, 'outbound', 'wamid-status', 'reply', 'accepted')`,
  [customerA, conversationA],
);
await db.query(
  "UPDATE public.whatsapp_messages SET processing_status = 'delivered' WHERE provider_message_id = 'wamid-status' AND processing_status = 'accepted'",
);
await db.query(
  "UPDATE public.whatsapp_messages SET processing_status = 'read' WHERE provider_message_id = 'wamid-status' AND processing_status = 'delivered'",
);
const status = await db.query(
  "SELECT processing_status FROM public.whatsapp_messages WHERE provider_message_id = 'wamid-status'",
);
log(
  "accepted, delivered, and read stay on one outbound row",
  status.rows.length === 1 && status.rows[0].processing_status === "read",
);

const counts = await db.query(
  "SELECT customer_id, count(*)::int AS total FROM public.whatsapp_messages GROUP BY customer_id",
);
console.log(
  `dataset customers=2 bookings=${bookingIds.length + 1} messages=${counts.rows.map((row) => row.total).join("+")} otherBooking=${otherBooking.slice(0, 8)}`,
);

const failed = tests.filter((ok) => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} database history tests passed`);
if (failed > 0) process.exit(1);
await db.close();
