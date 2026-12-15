/**
 * Staging health + cron auth checks. Does not print secrets.
 */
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

const tests = [];
let pass = 0;
const providerHits = [];

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) pass += 1;
}

function installFetchGuard() {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === "string" ? input : input?.url ?? input);
    if (/graph\.facebook\.com|api\.twilio\.com|api\.msg91\.com|api\.razorpay\.com/i.test(url)) {
      providerHits.push(url);
      throw new Error("blocked provider HTTP");
    }
    return original(input, init);
  };
  return () => {
    globalThis.fetch = original;
  };
}

async function postCron(headers = {}) {
  const res = await fetch("http://localhost:3000/api/cron/expire-worker-offers", {
    method: "POST",
    headers,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const restore = installFetchGuard();
try {
  const healthRes = await fetch("http://localhost:3000/api/health");
  const health = await healthRes.json();
  log(
    "GET /api/health is 200 and ok",
    healthRes.status === 200 && health.ok === true && health.environment === "development",
    `status=${healthRes.status} ok=${health.ok} env=${health.environment}`,
  );
  log("health cron_secret present", health.checks?.cron_secret === true);
  log("health app_url present", health.checks?.app_url === true);
  log("health has no production mock warnings", Array.isArray(health.warnings) && health.warnings.length === 0);

  const none = await postCron();
  log("cron without secret is unauthorized", none.status === 401 && none.json?.ok === false);

  const wrong = await postCron({ authorization: "Bearer wrong-staging-secret" });
  log("cron with wrong secret is unauthorized", wrong.status === 401 && wrong.json?.ok === false);

  const secret = process.env.CRON_SECRET?.trim();
  const okCron = Boolean(secret);
  const good = okCron
    ? await postCron({ authorization: `Bearer ${secret}` })
    : { status: 0, json: {} };
  log(
    "cron with staging secret is accepted",
    good.status === 200 && good.json?.ok === true,
    `status=${good.status} expired=${good.json?.expired ?? "n/a"} advanced=${good.json?.batches_advanced ?? "n/a"}`,
  );

  log("zero provider HTTP from this client", providerHits.length === 0, String(providerHits.length));
} finally {
  restore();
}

const failed = tests.filter((t) => !t.ok);
console.log(`\n${pass}/${tests.length} passed`);
if (failed.length) process.exitCode = 1;
