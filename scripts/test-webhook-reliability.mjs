/**
 * Webhook claim and proxy-gate checks. No hosted database and no outbound sends.
 */

import { existsSync, readFileSync } from "node:fs";
import { tryClaimWebhookEvent } from "../src/lib/whatsapp/conversation.ts";
import { ingestWhatsAppWebhook } from "../src/app/api/whatsapp/webhook/route.ts";
import { releaseConversationLock } from "../src/lib/whatsapp/conversation-lock.ts";
import { upsertCustomerFromWhatsApp } from "../src/lib/whatsapp/customer.ts";
import { isPublicProxyPath, config as proxyConfig } from "../src/proxy.ts";
import {
  assertWebhookLease,
  markWebhookDeliveryAmbiguous,
  runWithWebhookLease,
  WebhookOwnershipLost,
  WebhookRpcError,
} from "../src/lib/whatsapp/webhook-lease.ts";
import { classifyWhatsAppProviderResult } from "../src/lib/whatsapp/client.ts";

const tests = [];

function log(name, ok, detail = "") {
  tests.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function matchRow(row, filters) {
  if (!row) return false;
  for (const filter of filters) {
    if (filter.op === "eq" && row[filter.col] !== filter.val) return false;
    if (filter.op === "lt" && !(String(row[filter.col]) < String(filter.val))) return false;
  }
  return true;
}

function createLedger(initial) {
  const state = { row: initial ? { ...initial } : null };
  let queue = Promise.resolve();
  const run = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const client = {
    from() {
      return {
        insert(values) {
          return run(async () => {
            if (state.row?.message_id === values.message_id) {
              return { error: { code: "23505", message: "duplicate key" } };
            }
            state.row = { ...values };
            return { error: null };
          });
        },
        update(patch) {
          const filters = [];
          const api = {
            eq(col, val) {
              filters.push({ op: "eq", col, val });
              return api;
            },
            lt(col, val) {
              filters.push({ op: "lt", col, val });
              return api;
            },
            select() {
              return api;
            },
            maybeSingle() {
              return run(async () => {
                if (!matchRow(state.row, filters)) return { data: null, error: null };
                Object.assign(state.row, patch);
                return { data: { message_id: state.row.message_id }, error: null };
              });
            },
            then(resolve, reject) {
              return run(async () => {
                if (state.failUpdates) return { error: { message: "update failed" } };
                if (!matchRow(state.row, filters)) return { error: null };
                Object.assign(state.row, patch);
                return { error: null };
              }).then(resolve, reject);
            },
          };
          return api;
        },
        select() {
          const filters = [];
          const api = {
            eq(col, val) {
              filters.push({ op: "eq", col, val });
              return api;
            },
            maybeSingle() {
              return run(async () => {
                if (!matchRow(state.row, filters)) return { data: null, error: null };
                return { data: { ...state.row }, error: null };
              });
            },
          };
          return api;
        },
      };
    },
  };

  return { client, state };
}

function webhookRequest(messageId) {
  const body = {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                {
                  id: messageId,
                  from: "919999999999",
                  timestamp: "1710000000",
                  type: "text",
                  text: { body: "hi" },
                },
              ],
            },
          },
        ],
      },
    ],
  };
  return new Request("http://localhost/api/whatsapp/webhook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const savedEnv = {
  NODE_ENV: process.env.NODE_ENV,
  ALLOW_REMOTE_SUPABASE: process.env.ALLOW_REMOTE_SUPABASE,
  HOMIGO_LIVE_WHATSAPP_TEST: process.env.HOMIGO_LIVE_WHATSAPP_TEST,
};
process.env.NODE_ENV = "development";
delete process.env.ALLOW_REMOTE_SUPABASE;
delete process.env.HOMIGO_LIVE_WHATSAPP_TEST;

const initFailure = await ingestWhatsAppWebhook(webhookRequest("init-fail"), {
  createClient() {
    throw new Error("supabase unavailable");
  },
});
log("Supabase init failure returns HTTP 500", initFailure.status === 500);

const handlerLedger = createLedger();
const handlerFailure = await ingestWhatsAppWebhook(webhookRequest("handler-fail"), {
  createClient: () => handlerLedger.client,
  handleText: async () => ({ handled: true, replied: false, error: "save failed" }),
});
const handlerBody = await handlerFailure.json();
log(
  "handler failure is not acknowledged as success",
  handlerFailure.status === 500 &&
    handlerBody.success === false &&
    handlerLedger.state.row?.status === "failed",
);

const markLedger = createLedger();
markLedger.state.failUpdates = true;
const markFailure = await ingestWhatsAppWebhook(webhookRequest("mark-fail"), {
  createClient: () => markLedger.client,
  handleText: async () => ({ handled: true, replied: true }),
});
log(
  "processed-mark database error stays retryable",
  markFailure.status === 500 && markLedger.state.row?.status !== "processed",
);

const staleAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
const staleLedger = createLedger({
  message_id: "stale-1",
  status: "processing",
  processed_at: staleAt,
});
const [firstClaim, secondClaim] = await Promise.all([
  tryClaimWebhookEvent(staleLedger.client, { messageId: "stale-1" }),
  tryClaimWebhookEvent(staleLedger.client, { messageId: "stale-1" }),
]);
log(
  "an aged processing row is not reclaimed while it may still be running",
  firstClaim.claimed === false &&
    secondClaim.claimed === false &&
    firstClaim.busy === true &&
    secondClaim.busy === true &&
    staleLedger.state.row.processed_at === staleAt,
);

let slowCalls = 0;
let releaseSlow;
const slowLedger = createLedger();
const slowRun = ingestWhatsAppWebhook(webhookRequest("slow-handler"), {
  createClient: () => slowLedger.client,
  handleText: () => {
    slowCalls += 1;
    return new Promise((resolve) => {
      releaseSlow = () => resolve({ handled: true, replied: true });
    });
  },
});
for (let i = 0; i < 50 && slowCalls === 0; i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 10));
}
slowLedger.state.row.processed_at = staleAt;
const slowRetry = await ingestWhatsAppWebhook(webhookRequest("slow-handler"), {
  createClient: () => slowLedger.client,
  handleText: async () => {
    slowCalls += 1;
    return { handled: true, replied: true };
  },
});
releaseSlow();
const slowFirst = await slowRun;
log(
  "a handler longer than two minutes is not run a second time",
  slowCalls === 1 && slowRetry.status === 500 && slowFirst.status === 200,
);

let replyCalls = 0;
const duplicateLedger = createLedger();
duplicateLedger.state.failUpdates = true;
const firstDelivery = await ingestWhatsAppWebhook(webhookRequest("reply-once"), {
  createClient: () => duplicateLedger.client,
  handleText: async () => {
    replyCalls += 1;
    return { handled: true, replied: true };
  },
});
const secondDelivery = await ingestWhatsAppWebhook(webhookRequest("reply-once"), {
  createClient: () => duplicateLedger.client,
  handleText: async () => {
    replyCalls += 1;
    return { handled: true, replied: true };
  },
});
log(
  "a successful reply is not sent again when the processed mark fails",
  replyCalls === 1 &&
    firstDelivery.status === 500 &&
    secondDelivery.status === 500 &&
    duplicateLedger.state.row.status === "processing",
);

const failedLedger = createLedger({
  message_id: "failed-1",
  status: "failed",
  processed_at: staleAt,
});
const retried = await tryClaimWebhookEvent(failedLedger.client, { messageId: "failed-1" });
const secondRetry = await tryClaimWebhookEvent(failedLedger.client, { messageId: "failed-1" });
log(
  "a failed event can be retried once",
  retried.claimed === true &&
    retried.pending === true &&
    secondRetry.claimed === false &&
    secondRetry.busy === true,
);

const doneLedger = createLedger({
  message_id: "done-1",
  status: "processed",
  processed_at: new Date().toISOString(),
});
const duplicate = await tryClaimWebhookEvent(doneLedger.client, { messageId: "done-1" });
log(
  "a processed event is skipped",
  duplicate.duplicate === true && duplicate.claimed === false && doneLedger.state.row.status === "processed",
);

function createFencedLedger() {
  const events = new Map();
  const effects = new Map();
  let renewOk = true;
  let queue = Promise.resolve();
  const run = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const client = {
    async rpc(name, args) {
      return run(async () => {
        if (name === "claim_whatsapp_webhook_event") {
          const now = Date.parse(args.p_now);
          let row = events.get(args.p_message_id);
          if (!row) {
            row = {
              message_id: args.p_message_id,
              status: "processing",
              claim_token: args.p_token,
              lease_expires_at: new Date(now + args.p_lease_seconds * 1000).toISOString(),
              processed_at: args.p_now,
            };
            events.set(args.p_message_id, row);
            return { data: { result: "claimed", token: args.p_token }, error: null };
          }
          if (row.status === "processed") return { data: { result: "duplicate" }, error: null };
          const leaseEnds = row.lease_expires_at ? Date.parse(row.lease_expires_at) : 0;
          const expired =
            row.status === "failed" ||
            (row.status === "processing" && row.lease_expires_at && leaseEnds <= now);
          if (expired && row.claim_token !== args.p_token) {
            row.status = "processing";
            row.claim_token = args.p_token;
            row.lease_expires_at = new Date(now + args.p_lease_seconds * 1000).toISOString();
            return { data: { result: "reclaimed", token: args.p_token }, error: null };
          }
          return { data: { result: "busy" }, error: null };
        }
        if (name === "renew_whatsapp_webhook_lease") {
          const row = events.get(args.p_message_id);
          if (!renewOk || !row || row.claim_token !== args.p_token || row.status !== "processing") {
            return { data: false, error: null };
          }
          if (Date.parse(row.lease_expires_at) <= Date.parse(args.p_now)) return { data: false, error: null };
          row.lease_expires_at = new Date(Date.parse(args.p_now) + args.p_lease_seconds * 1000).toISOString();
          return { data: true, error: null };
        }
        if (name === "finish_whatsapp_webhook_event") {
          const row = events.get(args.p_message_id);
          if (!row || row.claim_token !== args.p_token || row.status !== "processing") {
            return { data: false, error: null };
          }
          row.status = args.p_status;
          row.lease_expires_at = null;
          return { data: true, error: null };
        }
        if (name === "begin_whatsapp_effect") {
          let effect = effects.get(args.p_key);
          if (!effect) {
            effect = {
              status: "reserved",
              claim_token: args.p_token,
              record_id: args.p_record_id,
              provider_message_id: null,
            };
            effects.set(args.p_key, effect);
          }
          if (effect.status === "sending" || effect.status === "sent") {
            return {
              data: {
                action: "skip",
                record_id: effect.record_id,
                provider_message_id: effect.provider_message_id,
              },
              error: null,
            };
          }
          effect.status = "sending";
          effect.claim_token = args.p_token;
          effect.record_id = effect.record_id ?? args.p_record_id;
          return { data: { action: "send", record_id: effect.record_id }, error: null };
        }
        if (name === "finish_whatsapp_effect") {
          const effect = effects.get(args.p_key);
          if (!effect || effect.claim_token !== args.p_token || effect.status !== "sending") {
            return { data: false, error: null };
          }
          effect.status = args.p_status;
          effect.provider_message_id = args.p_provider_message_id;
          return { data: true, error: null };
        }
        return { data: null, error: { message: "could not find the function" } };
      });
    },
  };
  return {
    client,
    events,
    effects,
    setRenewOk(value) {
      renewOk = value;
    },
  };
}

const fenced = createFencedLedger();
const fencedOk = await ingestWhatsAppWebhook(webhookRequest("fenced-ok"), {
  createClient: () => fenced.client,
  handleText: async () => ({ handled: true, replied: true }),
});
log(
  "in-memory fence: a successful handler is marked processed only for its token",
  fencedOk.status === 200 && fenced.events.get("fenced-ok")?.status === "processed",
);
const fencedAgain = await ingestWhatsAppWebhook(webhookRequest("fenced-ok"), {
  createClient: () => fenced.client,
  handleText: async () => ({ handled: true, replied: true }),
});
log(
  "in-memory fence: a processed message is not handled again",
  fencedAgain.status === 200 && fenced.events.get("fenced-ok")?.status === "processed",
);

const owned = createFencedLedger();
const firstOwned = await tryClaimWebhookEvent(owned.client, { messageId: "owned-1" });
const secondOwned = await tryClaimWebhookEvent(owned.client, { messageId: "owned-1" });
log(
  "in-memory fence: two claims of a live lease cannot both win",
  firstOwned.claimed === true &&
    secondOwned.busy === true &&
    firstOwned.token !== secondOwned.token,
);

owned.events.get("owned-1").lease_expires_at = new Date(Date.now() - 1000).toISOString();
const recovered = await tryClaimWebhookEvent(owned.client, { messageId: "owned-1" });
const oldFinish = await owned.client.rpc("finish_whatsapp_webhook_event", {
  p_message_id: "owned-1",
  p_token: firstOwned.token,
  p_status: "processed",
  p_error: null,
});
log(
  "in-memory fence: an expired lease can be recovered and the old token cannot finish it",
  recovered.claimed === true &&
    recovered.token !== firstOwned.token &&
    oldFinish.data === false &&
    owned.events.get("owned-1").claim_token === recovered.token &&
    owned.events.get("owned-1").status === "processing",
);

const lost = createFencedLedger();
const lostResponse = await ingestWhatsAppWebhook(webhookRequest("lost-owner"), {
  createClient: () => lost.client,
  handleText: async () => {
    lost.setRenewOk(false);
    await assertWebhookLease();
    return { handled: true, replied: true };
  },
});
log(
  "in-memory fence: a lost lease is released only while this token still owns it",
  lostResponse.status === 500 && lost.events.get("lost-owner")?.status === "failed",
);

const stolen = createFencedLedger();
const stolenResponse = await ingestWhatsAppWebhook(webhookRequest("stolen-owner"), {
  createClient: () => stolen.client,
  handleText: async () => {
    const row = stolen.events.get("stolen-owner");
    row.claim_token = "newer-owner";
    row.status = "processing";
    throw new WebhookOwnershipLost();
  },
});
log(
  "a lost claim does not overwrite the newer owner's processing row",
  stolenResponse.status === 500 &&
    stolen.events.get("stolen-owner")?.status === "processing" &&
    stolen.events.get("stolen-owner")?.claim_token === "newer-owner",
);

const rpcLedger = createFencedLedger();
const rpcLogs = [];
const previousError = console.error;
console.error = (...args) => {
  rpcLogs.push(args.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" "));
};
const rpcResponse = await ingestWhatsAppWebhook(webhookRequest("rpc-error"), {
  createClient: () => rpcLedger.client,
  handleText: async () => {
    throw new WebhookRpcError({
      code: "42P01",
      message: "relation does not exist for 919999999999",
      details: "token 11111111-1111-4111-8111-111111111111",
      hint: "bearer secret-value",
    });
  },
});
console.error = previousError;
const rpcLog = rpcLogs.join("\n");
log(
  "an RPC database error keeps its code and releases only this claim",
  rpcResponse.status === 500 &&
    rpcLedger.events.get("rpc-error")?.status === "failed" &&
    rpcLog.includes("42P01") &&
    rpcLog.includes("relation does not exist") &&
    !rpcLog.includes("919999999999") &&
    !rpcLog.includes("11111111-1111-4111-8111-111111111111") &&
    !rpcLog.includes("secret-value"),
);

let customerInserts = 0;
const customerClient = {
  from() {
    const api = {
      select() {
        return api;
      },
      eq() {
        return api;
      },
      is() {
        return api;
      },
      insert() {
        customerInserts += 1;
        return api;
      },
      single: async () => ({ data: null, error: { message: "insert should not run" } }),
      maybeSingle: async () => ({ data: null, error: null }),
    };
    return api;
  },
  async rpc(_name, _args) {
    return {
      data: null,
      error: {
        code: "42703",
        message: "column claim_token does not exist",
        details: "whatsapp_processed_events",
        hint: "check the column",
      },
    };
  },
};
let preserved = null;
await runWithWebhookLease(customerClient, "customer-rpc", "token-1", async () => {
  try {
    await upsertCustomerFromWhatsApp(customerClient, "919999999999");
  } catch (err) {
    preserved = err;
  }
});
log(
  "customer upsert preserves a database error and does not insert a customer",
  preserved instanceof WebhookRpcError &&
    !(preserved instanceof WebhookOwnershipLost) &&
    preserved.code === "42703" &&
    preserved.message === "column claim_token does not exist" &&
    preserved.details === "whatsapp_processed_events" &&
    preserved.hint === "check the column" &&
    customerInserts === 0,
);

const ownerClient = {
  from() {
    const api = {
      select() {
        return api;
      },
      eq() {
        return api;
      },
      is() {
        return api;
      },
      maybeSingle: async () => ({ data: null, error: null }),
    };
    return api;
  },
  async rpc() {
    return { data: { ok: false, error: "ownership_lost" }, error: null };
  },
};
let ownerError = null;
await runWithWebhookLease(ownerClient, "customer-owner", "token-1", async () => {
  try {
    await upsertCustomerFromWhatsApp(ownerClient, "919999999999");
  } catch (err) {
    ownerError = err;
  }
});
log(
  "a genuine ownership_lost response stays distinct from a database error",
  ownerError instanceof WebhookOwnershipLost && !(ownerError instanceof WebhookRpcError),
);

function conversationClient(lockId, ownershipLost) {
  const state = {
    context: { processing_lock: lockId, processing_lock_at: new Date().toISOString() },
    updates: 0,
  };
  const client = {
    from() {
      const api = {
        select() {
          return api;
        },
        eq() {
          return api;
        },
        is() {
          return api;
        },
        order() {
          return api;
        },
        limit() {
          return api;
        },
        maybeSingle: async () => ({
          data: {
            id: "conv-1",
            whatsapp_mobile: "919999999999",
            state: "language_selection",
            preferred_language: "en",
            context: state.context,
          },
          error: null,
        }),
      };
      return api;
    },
    async rpc(name, args) {
      if (name !== "update_whatsapp_conversation_as_owner") {
        return { data: null, error: { message: "missing function" } };
      }
      if (ownershipLost) return { data: { ok: false, error: "ownership_lost" }, error: null };
      state.updates += 1;
      state.context = args.p_patch.context;
      return { data: { ok: true, row: { id: "conv-1", context: state.context } }, error: null };
    },
  };
  return { client, state };
}

const held = conversationClient("msg-lock", false);
await runWithWebhookLease(held.client, "msg-lock", "token-1", async () => {
  await releaseConversationLock(held.client, "919999999999", "msg-lock");
});
log(
  "failure releases only the conversation lock held by this message",
  held.state.updates === 1 && held.state.context.processing_lock === undefined,
);

const otherLock = conversationClient("other-message", false);
await runWithWebhookLease(otherLock.client, "msg-lock", "token-1", async () => {
  await releaseConversationLock(otherLock.client, "919999999999", "msg-lock");
});
log(
  "failure does not clear another message's conversation lock",
  otherLock.state.updates === 0 && otherLock.state.context.processing_lock === "other-message",
);

const lostLock = conversationClient("msg-lock", true);
await runWithWebhookLease(lostLock.client, "msg-lock", "token-1", async () => {
  await releaseConversationLock(lostLock.client, "919999999999", "msg-lock");
});
log(
  "a lost webhook owner does not force-clear the conversation lock",
  lostLock.state.updates === 0 && lostLock.state.context.processing_lock === "msg-lock",
);

const concurrent = createFencedLedger();
let concurrentHandlers = 0;
const [firstConcurrent, secondConcurrent] = await Promise.all([
  ingestWhatsAppWebhook(webhookRequest("concurrent-hi"), {
    createClient: () => concurrent.client,
    handleText: async () => {
      concurrentHandlers += 1;
      return { handled: true, replied: true };
    },
  }),
  ingestWhatsAppWebhook(webhookRequest("concurrent-hi"), {
    createClient: () => concurrent.client,
    handleText: async () => {
      concurrentHandlers += 1;
      return { handled: true, replied: true };
    },
  }),
]);
const concurrentStatuses = [firstConcurrent.status, secondConcurrent.status].sort();
log(
  "two deliveries of the same Meta message run the handler once",
  concurrentHandlers === 1 &&
    concurrentStatuses.includes(200) &&
    concurrent.events.get("concurrent-hi")?.status === "processed",
);

const outbox = createFencedLedger();
const outboxClaim = await tryClaimWebhookEvent(outbox.client, { messageId: "outbox-1" });
const { beginWhatsAppEffect } = await import("../src/lib/whatsapp/webhook-lease.ts");
let sends = 0;
await runWithWebhookLease(outbox.client, "outbox-1", outboxClaim.token, async () => {
  const first = await beginWhatsAppEffect(outbox.client, { key: "offer:1:whatsapp", kind: "worker_offer_whatsapp" });
  if (first.action === "send") sends += 1;
  await outbox.client.rpc("finish_whatsapp_effect", {
    p_key: "offer:1:whatsapp",
    p_token: outboxClaim.token,
    p_status: "sent",
    p_provider_message_id: "wamid.1",
  });
  const second = await beginWhatsAppEffect(outbox.client, { key: "offer:1:whatsapp", kind: "worker_offer_whatsapp" });
  if (second.action === "send") sends += 1;
});
log(
  "in-memory fence: a sent outbox row is not sent again",
  sends === 1 && outbox.effects.get("offer:1:whatsapp")?.status === "sent",
);

log(
  "Meta 4xx can be retried and 5xx or a timeout cannot",
  classifyWhatsAppProviderResult({ ok: false, statusCode: 400, error: "bad request" }) === "failed" &&
    classifyWhatsAppProviderResult({ ok: false, error: "WhatsApp not configured" }) === "failed" &&
    classifyWhatsAppProviderResult({ ok: false, statusCode: 500, error: "server" }) === "ambiguous" &&
    classifyWhatsAppProviderResult({ ok: false, error: "Network error" }) === "ambiguous",
);

const ambiguousLedger = createFencedLedger();
const ambiguousResponse = await ingestWhatsAppWebhook(webhookRequest("ambiguous-send"), {
  createClient: () => ambiguousLedger.client,
  handleText: async () => {
    markWebhookDeliveryAmbiguous();
    return { handled: true, replied: false };
  },
});
log(
  "an unconfirmed customer delivery stays retryable and is not marked processed",
  ambiguousResponse.status === 500 && ambiguousLedger.events.get("ambiguous-send")?.status === "processing",
);

const proxySource = readFileSync("src/proxy.ts", "utf8");
const adminRoute = readFileSync("src/app/api/bookings/route.ts", "utf8");
const workerRoute = readFileSync("src/app/api/worker/bookings/route.ts", "utf8");
const cronRoute = readFileSync("src/app/api/cron/expire-worker-offers/route.ts", "utf8");
log(
  "admin and worker pages stay behind proxy, and public webhook does not",
  !existsSync("src/middleware.ts") &&
    proxySource.includes("export async function proxy") &&
    proxyConfig.matcher.includes("/admin/:path*") &&
    proxyConfig.matcher.includes("/worker/:path*") &&
    proxySource.includes('pathname.startsWith("/admin")') &&
    proxySource.includes('pathname.startsWith("/worker")') &&
    isPublicProxyPath("/api/whatsapp/webhook") &&
    isPublicProxyPath("/api/health") &&
    !isPublicProxyPath("/admin") &&
    !isPublicProxyPath("/api/bookings") &&
    !isPublicProxyPath("/api/worker/bookings"),
);
log(
  "admin, worker, and cron APIs keep their own checks",
  adminRoute.includes("requireAdminApiAccess") &&
    workerRoute.includes("requireWorkerApiSession") &&
    cronRoute.includes("verifyCronSecret"),
);

process.env.NODE_ENV = savedEnv.NODE_ENV;
if (savedEnv.ALLOW_REMOTE_SUPABASE === undefined) delete process.env.ALLOW_REMOTE_SUPABASE;
else process.env.ALLOW_REMOTE_SUPABASE = savedEnv.ALLOW_REMOTE_SUPABASE;
if (savedEnv.HOMIGO_LIVE_WHATSAPP_TEST === undefined) delete process.env.HOMIGO_LIVE_WHATSAPP_TEST;
else process.env.HOMIGO_LIVE_WHATSAPP_TEST = savedEnv.HOMIGO_LIVE_WHATSAPP_TEST;

const failed = tests.filter((ok) => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} webhook reliability tests passed`);
if (failed > 0) process.exit(1);
