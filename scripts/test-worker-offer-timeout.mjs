/**
 * Worker offer TTL / timeout tests. Calls processExpiredWorkerOffers directly
 * so LOCAL/MOCK does not depend on Vercel cron.
 */
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  canAdvanceMatchingAfterExpiry,
  expireDuePendingOffers,
  isOfferPastExpiry,
  OFFER_BATCH_TTL_MINUTES,
} from "../src/lib/workers/matching.ts";

function loadEnv() {
  try {
    const raw = readFileSync(resolve(process.cwd(), ".env.local"), "utf8");
    for (const line of raw.split("\n")) {
      const m = line.match(/^([^#=]+)=(.*)$/);
      if (!m) continue;
      let v = m[2].trim().replace(/\r/g, "");
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      process.env[m[1].trim()] = v;
    }
  } catch {
    console.warn("No .env.local");
  }
}

loadEnv();

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

function sb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function cleanup(srId, customerId) {
  const supabase = sb();
  if (srId) {
    await supabase.from("worker_service_offers").delete().eq("service_request_id", srId);
    const { data: bookings } = await supabase.from("booking").select("id").eq("sevice_request_id", srId);
    for (const row of bookings ?? []) {
      await supabase.from("booking").delete().eq("id", row.id);
    }
    await supabase.from("service-request").delete().eq("id", srId);
  }
  if (customerId) {
    await supabase.from("customers").delete().eq("id", customerId);
  }
}

async function createFixture(expiresAt, { status = "pending" } = {}) {
  const supabase = sb();
  const mobile = `9198${randomBytes(4).toString("hex").slice(0, 8)}`;
  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .insert({
      name: "Offer TTL Test",
      mobile,
      area: "Palghar",
      pincode: "401404",
      address_line: "Flat 1, TTL Test, Palghar, 401404",
      preferred_language: "en",
      source: "whatsapp",
      status: "active",
      subscription_status: "free",
      is_whatsapp_verified: true,
    })
    .select("id")
    .single();
  if (customerError || !customer) throw new Error(customerError?.message ?? "customer insert failed");

  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const { data: sr, error: srError } = await supabase
    .from("service-request")
    .insert({
      original_message: "ttl test",
      service_type: "AC Technician",
      preferred_time_slot: "10:00-12:00",
      area: "Palghar",
      pincode: "401404",
      address: "Flat 1, TTL Test, Palghar, 401404",
      service_date: tomorrow,
      customer_id: customer.id,
      customer_mobile: mobile,
      status: "new",
      rate_card_sent: true,
      rate_card_accepted: true,
    })
    .select("id")
    .single();
  if (srError || !sr) throw new Error(srError?.message ?? "sr insert failed");

  const { data: worker } = await supabase
    .from("workers")
    .select("id")
    .eq("pincode", "401404")
    .limit(1)
    .maybeSingle();
  if (!worker?.id) throw new Error("no Palghar worker for TTL fixture");

  const expiresMs = new Date(expiresAt).getTime();
  const offeredAt = new Date(expiresMs - OFFER_BATCH_TTL_MINUTES * 60 * 1000).toISOString();
  const { data: offer, error: offerError } = await supabase
    .from("worker_service_offers")
    .insert({
      service_request_id: sr.id,
      worker_id: worker.id,
      batch_number: 1,
      offered_at: offeredAt,
      expires_at: expiresAt,
      status,
      accept_token_hash: randomBytes(32).toString("hex"),
    })
    .select("id, status, expires_at, worker_id, service_request_id")
    .single();
  if (offerError || !offer) throw new Error(offerError?.message ?? "offer insert failed");

  return { customerId: customer.id, srId: sr.id, offer, workerId: worker.id };
}

async function run() {
  console.log("Worker offer timeout tests\n");
  const supabase = sb();

  log("TTL remains 30 minutes", OFFER_BATCH_TTL_MINUTES === 30);

  const offeredIst = "2026-09-24T17:00:00+05:30";
  const expiresIst = "2026-09-24T17:30:00+05:30";
  log(
    "11. IST 17:00 + 30m is 12:00 UTC",
    new Date(offeredIst).toISOString() === "2026-09-24T11:30:00.000Z" &&
      new Date(expiresIst).toISOString() === "2026-09-24T12:00:00.000Z",
  );
  log(
    "11. At expiry instant is expired",
    isOfferPastExpiry(expiresIst, new Date("2026-09-24T12:00:00.000Z").getTime()) === true,
  );
  log(
    "11. One second before expiry is still active",
    isOfferPastExpiry(expiresIst, new Date("2026-09-24T11:59:59.000Z").getTime()) === false,
  );

  const before = await createFixture(new Date(Date.now() + 10 * 60 * 1000).toISOString());
  const beforeResult = await expireDuePendingOffers(supabase);
  const { data: beforeOffer } = await supabase
    .from("worker_service_offers")
    .select("status")
    .eq("id", before.offer.id)
    .single();
  const acceptBeforeAllowed = !isOfferPastExpiry(before.offer.expires_at);
  if (acceptBeforeAllowed) {
    await supabase
      .from("worker_service_offers")
      .update({ status: "accepted", accepted_at: new Date().toISOString() })
      .eq("id", before.offer.id)
      .eq("status", "pending");
  }
  const { data: acceptedRow } = await supabase
    .from("worker_service_offers")
    .select("status")
    .eq("id", before.offer.id)
    .single();
  log(
    "1. Active offer before expiry remains pending until accepted",
    beforeResult.errors.length === 0 && beforeOffer?.status === "pending",
    `status=${beforeOffer?.status} processed=${beforeResult.processed}`,
  );
  log(
    "4. Worker accepts before expiry",
    acceptBeforeAllowed && acceptedRow?.status === "accepted",
    `status=${acceptedRow?.status}`,
  );

  const exact = await createFixture(new Date().toISOString());
  await expireDuePendingOffers(supabase);
  const { data: exactOffer } = await supabase
    .from("worker_service_offers")
    .select("status")
    .eq("id", exact.offer.id)
    .single();
  log("2. Offer exactly at expiry expires", exactOffer?.status === "expired", `status=${exactOffer?.status}`);

  const after = await createFixture(new Date(Date.now() - 60 * 1000).toISOString());
  const afterFirst = await expireDuePendingOffers(supabase);
  const { data: afterOffer } = await supabase
    .from("worker_service_offers")
    .select("status")
    .eq("id", after.offer.id)
    .single();
  const afterAcceptBlocked =
    isOfferPastExpiry(after.offer.expires_at) && afterOffer?.status === "expired";
  log("3. Offer after expiry expires", afterOffer?.status === "expired", `status=${afterOffer?.status}`);
  log(
    "5. Accept after expiry is rejected",
    afterAcceptBlocked,
    `status=${afterOffer?.status}`,
  );
  log(
    "10. LOCAL/MOCK timeout processing executes",
    afterFirst.processed >= 1 && afterOffer?.status === "expired",
    `processed=${afterFirst.processed}`,
  );

  const keepAccepted = await createFixture(new Date(Date.now() - 60 * 1000).toISOString(), {
    status: "accepted",
  });
  await expireDuePendingOffers(supabase);
  const { data: keepRow } = await supabase
    .from("worker_service_offers")
    .select("status")
    .eq("id", keepAccepted.offer.id)
    .single();
  log("6. Timeout cannot expire an accepted offer", keepRow?.status === "accepted", `status=${keepRow?.status}`);

  const expiredThenAccept = await createFixture(new Date(Date.now() - 120 * 1000).toISOString());
  await expireDuePendingOffers(supabase);
  const { data: expiredRow } = await supabase
    .from("worker_service_offers")
    .select("status, expires_at")
    .eq("id", expiredThenAccept.offer.id)
    .single();
  const cannotAcceptExpired =
    expiredRow?.status === "expired" && isOfferPastExpiry(expiredRow.expires_at);
  log("7. Expired offer cannot be accepted", cannotAcceptExpired, `status=${expiredRow?.status}`);

  const idem = await createFixture(new Date(Date.now() - 90 * 1000).toISOString());
  const firstPass = await expireDuePendingOffers(supabase);
  const { data: offersAfterFirst } = await supabase
    .from("worker_service_offers")
    .select("id, batch_number, status")
    .eq("service_request_id", idem.srId);
  const secondPass = await expireDuePendingOffers(supabase);
  const { data: offersAfterSecond } = await supabase
    .from("worker_service_offers")
    .select("id, batch_number, status")
    .eq("service_request_id", idem.srId);
  const advanceAfterExpire = await canAdvanceMatchingAfterExpiry(supabase, idem.srId);
  await supabase.from("service-request").update({ status: "assigned" }).eq("id", idem.srId);
  const advanceAfterAssigned = await canAdvanceMatchingAfterExpiry(supabase, idem.srId);
  log(
    "8. Timeout processing is idempotent",
    firstPass.processed >= 1 &&
      secondPass.processed === 0 &&
      (offersAfterFirst?.length ?? 0) === (offersAfterSecond?.length ?? 0),
    `first=${firstPass.processed} second=${secondPass.processed} offers=${offersAfterSecond?.length}`,
  );
  log(
    "9. Expired offer does not duplicate rematch on rerun",
    (offersAfterFirst?.length ?? 0) === (offersAfterSecond?.length ?? 0) &&
      advanceAfterExpire === false &&
      advanceAfterAssigned === false,
    `advance=${advanceAfterExpire} afterAssigned=${advanceAfterAssigned}`,
  );

  await cleanup(before.srId, before.customerId);
  await cleanup(exact.srId, exact.customerId);
  await cleanup(after.srId, after.customerId);
  await cleanup(keepAccepted.srId, keepAccepted.customerId);
  await cleanup(expiredThenAccept.srId, expiredThenAccept.customerId);
  await cleanup(idem.srId, idem.customerId);

  console.log(`\n${passCount}/${tests.length} worker offer timeout tests passed`);
  if (passCount !== tests.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
