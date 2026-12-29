/**
 * Static check that Graph API calls stay in the WhatsApp client,
 * plus the outbox behavior when begin_whatsapp_effect is missing.
 * Does not send a message and does not connect to a database.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { deliverDurableWhatsApp } from "../src/lib/whatsapp/client.ts";

const tests = [];
function log(name, ok, detail = "") {
  tests.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function filesUnder(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) filesUnder(path, acc);
    else if (path.endsWith(".ts") || path.endsWith(".tsx")) acc.push(path);
  }
  return acc;
}

const srcFiles = filesUnder(resolve("src"));
const graphFiles = srcFiles
  .filter((path) => readFileSync(path, "utf8").includes("graph.facebook.com"))
  .map((path) => path.replaceAll("\\", "/"));
log(
  "WhatsApp Graph calls stay in the client",
  graphFiles.length === 1 && graphFiles[0].endsWith("src/lib/whatsapp/client.ts"),
  graphFiles.join(", "),
);

function callCount(symbol) {
  return srcFiles.filter((path) => {
    const text = readFileSync(path, "utf8");
    const matches = text.match(new RegExp(`\\b${symbol}\\b`, "g")) ?? [];
    return matches.length > 0 && !path.replaceAll("\\", "/").endsWith(definitionFile(symbol));
  });
}

function definitionFile(symbol) {
  if (symbol === "sendTextWhatsAppFirst") return "src/lib/notifications/whatsapp-first.ts";
  return "src/lib/whatsapp/worker-assigned.ts";
}

const textCallers = callCount("sendTextWhatsAppFirst");
const assignedCallers = callCount("sendWorkerAssignedNotification");
log("sendTextWhatsAppFirst has no caller", textCallers.length === 0, textCallers.join(", "));
log(
  "sendWorkerAssignedNotification has no caller",
  assignedCallers.length === 0,
  assignedCallers.join(", "),
);

let providerCalled = false;
const missing = await deliverDurableWhatsApp({
  supabase: {
    rpc: async () => ({ data: null, error: { message: "Could not find the function begin_whatsapp_effect" } }),
  },
  key: "worker-login-otp:missing",
  kind: "worker_login_otp",
  send: async () => {
    providerCalled = true;
    return { ok: true, messageId: "should-not-send" };
  },
});
log(
  "a missing outbox function does not send",
  missing.ok === false && missing.error === "outbox_unavailable" && providerCalled === false,
);

const failed = tests.filter((ok) => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} send-coverage tests passed`);
if (failed > 0) process.exit(1);
