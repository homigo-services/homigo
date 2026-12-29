/**
 * Database-backed lifecycle checks for an isolated local Supabase only.
 * Refuses any non-localhost URL before creating a client.
 * Does not load secrets into logs.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const CASES = [
  "booking creation",
  "worker matching batches",
  "successful worker acceptance",
  "two workers accepting the same offer concurrently",
  "worker rejection",
  "offer expiry",
  "completion OTP request and verification",
  "cash confirmation",
  "duplicate cash confirmation",
  "admin bookings and payments APIs",
  "worker dashboard booking data",
  "database constraints and SQL RPC functions",
];

function configuredUrl() {
  if (process.env.LOCAL_SUPABASE_URL) return process.env.LOCAL_SUPABASE_URL;
  try {
    const raw = readFileSync(resolve(process.cwd(), ".env.local"), "utf8");
    const match = raw.match(/^NEXT_PUBLIC_SUPABASE_URL=(.*)$/m);
    return (match?.[1] ?? "").trim().replace(/^['"]|['"]$/g, "");
  } catch {
    return "";
  }
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

const url = configuredUrl();
const host = hostnameOf(url);
const local = host === "localhost" || host === "127.0.0.1" || host === "::1";

if (!local) {
  console.log("Isolated database tests were not run.");
  console.log(`Database target: ${host ? "hosted or non-local" : "missing"}`);
  console.log("Prerequisite: Docker and the Supabase CLI, then a local stack on 127.0.0.1:54321.");
  console.log("These cases stay pending:");
  for (const name of CASES) console.log(`- ${name}`);
  process.exit(2);
}

console.log("Local URL accepted. Database lifecycle cases are not implemented against a running stack yet.");
for (const name of CASES) console.log(`PENDING ${name}`);
process.exit(2);
