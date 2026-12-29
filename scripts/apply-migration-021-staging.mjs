/**
 * Apply 021 to the confirmed staging/dummy Supabase project only.
 * Additive/idempotent SQL. Does not print secrets or full URLs.
 *
 * Usage: node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/apply-migration-021-staging.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadEnv() {
  const raw = readFileSync(resolve(process.cwd(), ".env.local"), "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (!m) continue;
    process.env[m[1].trim()] = m[2].trim().replace(/\r/g, "").replace(/^["']|["']$/g, "");
  }
}

loadEnv();

function hostKind() {
  const raw = String(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const host = raw.replace(/^https?:\/\//, "").split("/")[0];
  const ref = host.split(".")[0] ?? "";
  const isLocal = /localhost|127\.0\.0\.1/.test(host);
  const isSupabase = /\.supabase\.co$/i.test(host);
  const looksProd = /prod|production/i.test(host);
  return {
    raw,
    host,
    ref,
    isLocal,
    isSupabase,
    looksProd,
    kind: isLocal ? "localhost" : isSupabase ? "hosted-supabase" : "other",
  };
}

async function columnExists(supabase, table, column) {
  const { error } = await supabase.from(table).select(column).limit(1);
  if (!error) return true;
  return !/column|schema cache|does not exist/i.test(error.message ?? "");
}

const host = hostKind();
console.log("021_apply host_kind=" + host.kind);
console.log("ALLOW_REMOTE_SUPABASE=" + process.env.ALLOW_REMOTE_SUPABASE);
console.log("WHATSAPP_MOCK_SEND=" + process.env.WHATSAPP_MOCK_SEND);
console.log("SMS_MOCK_SEND=" + process.env.SMS_MOCK_SEND);
console.log("RAZORPAY_MOCK_MODE=" + process.env.RAZORPAY_MOCK_MODE);

if (host.looksProd) {
  console.error("STOP: host looks like production");
  process.exit(1);
}
if (!host.isSupabase) {
  console.error("STOP: database is not the confirmed hosted staging Supabase project");
  process.exit(1);
}
if (process.env.ALLOW_REMOTE_SUPABASE !== "true") {
  console.error("STOP: ALLOW_REMOTE_SUPABASE is not true");
  process.exit(1);
}

const sql = readFileSync(
  resolve(process.cwd(), "supabase/migrations/021_phase2_customer_notifications_payments.sql"),
  "utf8",
);
const supabase = createClient(host.raw, process.env.SUPABASE_SERVICE_ROLE_KEY);

const before = {
  customers: (await supabase.from("customers").select("id", { count: "exact", head: true })).count,
  notification_records: (await supabase.from("notification_records").select("id", { count: "exact", head: true })).count,
  booking_online_payments: (await supabase.from("booking_online_payments").select("id", { count: "exact", head: true }))
    .count,
  bookings: (await supabase.from("booking").select("id", { count: "exact", head: true })).count,
};
console.log("counts_before", JSON.stringify(before));

const alreadyApplied =
  (await columnExists(supabase, "notification_records", "customer_id")) &&
  (await columnExists(supabase, "notification_records", "booking_id")) &&
  (await columnExists(supabase, "booking_online_payments", "expires_at"));

if (alreadyApplied) {
  console.log("021_already_applied=true");
} else {
  const attempts = [];
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const bodies = [{ query: sql }, { sql }];

  const urls = [
    { name: "pg_query", url: `${host.raw}/pg/query` },
    { name: "pgrest_query", url: `${host.raw}/rest/v1/rpc/query` },
    { name: "management_query", url: `https://api.supabase.com/v1/projects/${host.ref}/database/query` },
  ];

  let applied = false;
  for (const target of urls) {
    for (const body of bodies) {
      try {
        const res = await fetch(target.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
          },
          body: JSON.stringify(body),
        });
        const text = await res.text();
        const snippet = text.replace(/\s+/g, " ").slice(0, 160);
        attempts.push(`${target.name}:${res.status}`);
        if (res.ok && !/error|jwt|unauthorized|not found/i.test(snippet)) {
          applied = true;
          console.log(`021_apply_via=${target.name} status=${res.status}`);
          break;
        }
      } catch (err) {
        attempts.push(`${target.name}:network`);
      }
    }
    if (applied) break;
  }

  if (!applied) {
    const rpc = await supabase.rpc("exec_sql", { sql });
    attempts.push(`rpc_exec_sql:${rpc.error?.code ?? "ok"}`);
    if (!rpc.error) applied = true;
  }

  console.log("021_apply_attempts=" + attempts.join(","));
  if (!applied) {
    console.log("021_apply_status=BLOCKED_NO_DDL_CHANNEL");
    console.log("021_apply_hint=run supabase/migrations/021_phase2_customer_notifications_payments.sql in staging SQL Editor");
  }
}

const schema = {
  notification_records_worker_id: await columnExists(supabase, "notification_records", "worker_id"),
  notification_records_customer_id: await columnExists(supabase, "notification_records", "customer_id"),
  notification_records_booking_id: await columnExists(supabase, "notification_records", "booking_id"),
  booking_online_payments_expires_at: await columnExists(supabase, "booking_online_payments", "expires_at"),
};
console.log("schema", JSON.stringify(schema));

const { error: rpcErr } = await supabase.rpc("complete_booking_after_online_payment", {
  p_booking_id: "00000000-0000-0000-0000-000000000000",
});
console.log(
  "rpc_complete_booking_after_online_payment",
  rpcErr ? `missing_or_error code=${rpcErr.code}` : "callable",
);

const { data: versions, error: versionErr } = await supabase
  .schema("supabase_migrations")
  .from("schema_migrations")
  .select("version")
  .like("version", "%021%");
console.log(
  "schema_migrations_021",
  versionErr ? `unavailable:${versionErr.code ?? "err"}` : JSON.stringify(versions ?? []),
);

const after = {
  customers: (await supabase.from("customers").select("id", { count: "exact", head: true })).count,
  notification_records: (await supabase.from("notification_records").select("id", { count: "exact", head: true })).count,
  booking_online_payments: (await supabase.from("booking_online_payments").select("id", { count: "exact", head: true }))
    .count,
  bookings: (await supabase.from("booking").select("id", { count: "exact", head: true })).count,
};
console.log("counts_after", JSON.stringify(after));
const countsMatch =
  before.customers === after.customers &&
  before.notification_records === after.notification_records &&
  before.booking_online_payments === after.booking_online_payments &&
  before.bookings === after.bookings;
console.log("existing_data_preserved=" + countsMatch);

if (
  schema.notification_records_worker_id &&
  schema.notification_records_customer_id &&
  schema.notification_records_booking_id &&
  schema.booking_online_payments_expires_at
) {
  console.log("021_schema_verified=true");
  process.exit(0);
}

console.log("021_schema_verified=false");
process.exit(2);
