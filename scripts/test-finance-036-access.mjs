/**
 * Static access-pattern checks for migration 036.
 * Does not connect to hosted Supabase, send WhatsApp, or execute SQL remotely.
 *
 * Usage:
 *   node scripts/test-finance-036-access.mjs
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

const migration = await read("../supabase/migrations/036_worker_wallets_payouts_and_finance_security.sql");
assert.doesNotMatch(migration, /SET amount_collected = amount_due/);
assert.match(migration, /Do not rewrite existing settlement rows/);
assert.match(migration, /REVOKE ALL ON TABLE public\.workers FROM PUBLIC, anon, authenticated/);
assert.match(migration, /REVOKE ALL ON TABLE public\.booking FROM PUBLIC, anon, authenticated/);
assert.match(migration, /REVOKE ALL ON TABLE public\.customers FROM PUBLIC, anon, authenticated/);
assert.match(migration, /finance_method_allowed/);
assert.match(migration, /payout_method_disabled/);
assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.submit_worker_cash_settlement\(UUID, UUID, TEXT, NUMERIC, TEXT, TEXT\) TO service_role/);
assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.record_homigo_worker_payout\(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT\) TO service_role/);
assert.doesNotMatch(migration, /razorpay/);

const serverClient = await read("../src/lib/supabase-server.ts");
assert.match(serverClient, /SUPABASE_SERVICE_ROLE_KEY/);
assert.doesNotMatch(serverClient, /Using anon key for server API routes/);

const webhook = await read("../src/app/api/whatsapp/webhook/route.ts");
assert.match(webhook, /createSupabaseServiceClient/);

const bookingFlow = await read("../src/lib/whatsapp/booking-flow.ts");
assert.match(bookingFlow, /from\("customers"\)/);
assert.match(bookingFlow, /from\("booking"\)/);

const workerImport = await read("../src/app/api/workers/import/route.ts");
const workerImportAdmin = await read("../src/app/api/workers/import/admin/route.ts");
const workerProfile = await read("../src/app/api/workers/[id]/route.ts");
const workerMe = await read("../src/app/api/worker/me/route.ts");
assert.match(workerImport, /createSupabaseServerClient/);
assert.match(workerImportAdmin, /createSupabaseServerClient/);
assert.match(workerProfile, /createSupabaseServerClient/);
assert.match(workerMe, /createSupabaseServiceClient/);
assert.match(workerMe, /requireWorkerApiSession/);

const workerFinance = await read("../src/app/api/worker/finance/route.ts");
assert.match(workerFinance, /requireWorkerApiSession/);
assert.match(workerFinance, /auth\.workerId/);
assert.doesNotMatch(workerFinance, /body\.worker_id/);
assert.match(workerFinance, /proofPathOwnedByWorker/);

const adminFinance = await read("../src/app/api/admin/finance/route.ts");
assert.match(adminFinance, /requireAdminApiAccess/);
assert.match(adminFinance, /resolveAdminActorId/);
assert.doesNotMatch(adminFinance, /adminId: "admin"/);
assert.match(adminFinance, /adminCanAccessProofPath/);

const workerProof = await read("../src/app/api/worker/finance/proof/route.ts");
assert.match(workerProof, /proofPathOwnedByWorker/);
assert.match(workerProof, /requireWorkerApiSession/);

const browserUsers = [
  "../src/app/admin/login/page.tsx",
  "../src/components/admin/AdminHeader.tsx",
];
for (const file of browserUsers) {
  const source = await read(file);
  assert.doesNotMatch(source, /\.from\("workers"\)/);
  assert.doesNotMatch(source, /\.from\("booking"\)/);
  assert.doesNotMatch(source, /\.from\("customers"\)/);
}

const cash = await read("../src/lib/bookings/cash-payment-completion.ts");
assert.match(cash, /completeCashBookingAndPostFinance/);

console.log("PASS finance 036 access-pattern checks");
console.log("Hosted Supabase was not queried. Migration 036 was not executed remotely.");
