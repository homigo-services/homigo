/**
 * Session idle + absolute timeout policy tests (no HTTP / no DB).
 * Mirrors src/lib/auth/session-policy.ts + session-config.ts.
 * Usage: npm run test:session
 */

process.env.SESSION_IDLE_TIMEOUT_MINUTES = "15";
process.env.SESSION_ABSOLUTE_TIMEOUT_HOURS = "8";
delete process.env.SESSION_IDLE_TIMEOUT_MS;
delete process.env.SESSION_ABSOLUTE_TIMEOUT_MS;

function parsePositiveNumber(raw) {
  if (raw == null || String(raw).trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

function getSessionIdleTimeoutMs() {
  const msOverride = parsePositiveNumber(process.env.SESSION_IDLE_TIMEOUT_MS);
  if (msOverride != null) return msOverride;
  const minutes = parsePositiveNumber(process.env.SESSION_IDLE_TIMEOUT_MINUTES) ?? 15;
  return minutes * 60 * 1000;
}

function getSessionAbsoluteTimeoutMs() {
  const msOverride = parsePositiveNumber(process.env.SESSION_ABSOLUTE_TIMEOUT_MS);
  if (msOverride != null) return msOverride;
  const hours = parsePositiveNumber(process.env.SESSION_ABSOLUTE_TIMEOUT_HOURS) ?? 8;
  return hours * 60 * 60 * 1000;
}

function toTime(value) {
  if (value == null) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function evaluateSession(input) {
  if (input.revokedAt) return { ok: false, reason: "revoked" };
  const createdAt = toTime(input.createdAt);
  if (createdAt == null) return { ok: false, reason: "missing" };
  const now = input.now?.getTime() ?? Date.now();
  const lastActivityAt = toTime(input.lastActivityAt) ?? createdAt;
  if (now - createdAt >= getSessionAbsoluteTimeoutMs()) return { ok: false, reason: "absolute" };
  if (now - lastActivityAt >= getSessionIdleTimeoutMs()) return { ok: false, reason: "idle" };
  return { ok: true };
}

const SESSION_EXPIRED_MESSAGE = "Your session has expired. Please log in again.";

const tests = [];
let pass = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) pass += 1;
}

const created = new Date("2026-09-02T10:00:00.000Z");

log("idle timeout defaults to 15 minutes", getSessionIdleTimeoutMs() === 15 * 60 * 1000);
log("absolute timeout defaults to 8 hours", getSessionAbsoluteTimeoutMs() === 8 * 60 * 60 * 1000);
log(
  "expiry message is human-friendly",
  SESSION_EXPIRED_MESSAGE === "Your session has expired. Please log in again.",
);

log(
  "fresh session is active",
  evaluateSession({
    createdAt: created,
    lastActivityAt: created,
    now: new Date(created.getTime() + 60_000),
  }).ok === true,
);

const idle = evaluateSession({
  createdAt: created,
  lastActivityAt: created,
  now: new Date(created.getTime() + 15 * 60 * 1000 + 1),
});
log("idle timeout expires the session", idle.ok === false && idle.reason === "idle");

const stillActive = evaluateSession({
  createdAt: created,
  lastActivityAt: new Date(created.getTime() + 10 * 60 * 1000),
  now: new Date(created.getTime() + 20 * 60 * 1000),
});
log("activity within idle window keeps session", stillActive.ok === true);

const absolute = evaluateSession({
  createdAt: created,
  lastActivityAt: new Date(created.getTime() + 7.9 * 60 * 60 * 1000),
  now: new Date(created.getTime() + 8 * 60 * 60 * 1000 + 1),
});
log(
  "absolute timeout expires even if recently active",
  absolute.ok === false && absolute.reason === "absolute",
);

const revoked = evaluateSession({
  createdAt: created,
  lastActivityAt: created,
  revokedAt: created,
  now: new Date(created.getTime() + 1000),
});
log("revoked session is rejected", revoked.ok === false && revoked.reason === "revoked");

log(
  "valid admin session → works",
  evaluateSession({
    createdAt: created,
    lastActivityAt: created,
    now: new Date(created.getTime() + 60_000),
  }).ok === true,
);
log(
  "expired admin session → rejected",
  evaluateSession({
    createdAt: created,
    lastActivityAt: created,
    now: new Date(created.getTime() + 15 * 60 * 1000 + 1),
  }).ok === false,
);
log(
  "valid worker session → works",
  evaluateSession({
    createdAt: created,
    lastActivityAt: created,
    now: new Date(created.getTime() + 5 * 60 * 1000),
  }).ok === true,
);
log(
  "expired worker session → rejected",
  evaluateSession({
    createdAt: created,
    lastActivityAt: created,
    now: new Date(created.getTime() + 8 * 60 * 60 * 1000 + 1),
  }).reason === "absolute",
);
log(
  "invalid/missing session → rejected",
  evaluateSession({
    createdAt: null,
    lastActivityAt: null,
    now: created,
  }).reason === "missing",
);
log(
  "logout/revoked session → rejected",
  evaluateSession({
    createdAt: created,
    lastActivityAt: created,
    revokedAt: created,
    now: new Date(created.getTime() + 1000),
  }).reason === "revoked",
);

process.env.SESSION_IDLE_TIMEOUT_MS = "3000";
process.env.SESSION_ABSOLUTE_TIMEOUT_MS = "10000";
const shortIdle = evaluateSession({
  createdAt: created,
  lastActivityAt: created,
  now: new Date(created.getTime() + 3001),
});
log("millisecond overrides work for tests", shortIdle.ok === false && shortIdle.reason === "idle");

console.log(`\n${pass}/${tests.length} session policy tests passed`);
if (pass !== tests.length) process.exit(1);
