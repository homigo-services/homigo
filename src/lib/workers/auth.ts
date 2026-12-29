import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  buildSessionCookie,
  clearSessionCookie,
  readCookieValue,
  WORKER_SESSION_COOKIE,
} from "@/lib/auth/session-cookie";
import {
  getSessionAbsoluteTimeoutMs,
  SESSION_EXPIRED_MESSAGE,
} from "@/lib/auth/session-config";
import {
  evaluateSession,
  isExpiredSessionReason,
  type SessionExpiryReason,
} from "@/lib/auth/session-policy";
import { hashSessionToken } from "@/lib/auth/token-hash";
import { canExposeDevOtpInApi, isSmsFallbackEnabled } from "@/lib/env/runtime";
import { isSmsMockEnabled } from "@/lib/sms/client";
import { sendWorkerLoginWhatsAppFirst } from "@/lib/notifications/whatsapp-first";
import { isWhatsappMockSendEnabled } from "@/lib/whatsapp/config";

export { WORKER_SESSION_COOKIE };

const OTP_TTL_MINUTES = 10;
const MAX_OTP_ATTEMPTS = 5;
const MAX_OTP_REQUESTS_PER_HOUR = 5;

function isDevOtpAllowed(): boolean {
  return canExposeDevOtpInApi() && (isWhatsappMockSendEnabled() || isSmsMockEnabled());
}

function hashValue(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function generateOtp(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function normalizeMobile(mobile: string): string {
  const digits = mobile.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

function workerMobileCandidates(mobile: string): string[] {
  const digits = mobile.replace(/\D/g, "");
  const candidates = new Set<string>();
  if (digits) candidates.add(digits);
  if (digits.length === 10) candidates.add(`91${digits}`);
  if (digits.length === 12 && digits.startsWith("91")) candidates.add(digits.slice(2));
  return [...candidates];
}

export async function findWorkerByMobile(
  supabase: SupabaseClient,
  mobile: string,
): Promise<{ id: string; mobile: string; name: string; lang: "mr" | "hi" | "en" } | null> {
  const normalized = normalizeMobile(mobile);
  const { data } = await supabase
    .from("workers")
    .select('id, mobile_number, "Full name", preferred_language, status, is_verified, deleted_at')
    .in("mobile_number", workerMobileCandidates(mobile))
    .is("deleted_at", null)
    .limit(1);

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || row.status !== "active" || !row.is_verified) return null;

  const langRaw = String(row.preferred_language ?? "mr");
  const lang = langRaw === "hi" || langRaw === "en" ? langRaw : "mr";

  return {
    id: String(row.id),
    mobile: normalized,
    name: String(row["Full name"] ?? "Worker"),
    lang,
  };
}

export async function requestWorkerOtp(
  supabase: SupabaseClient,
  mobile: string,
): Promise<{ ok: boolean; error?: string; devOtp?: string }> {
  const worker = await findWorkerByMobile(supabase, mobile);
  if (!worker) {
    return { ok: false, error: "Worker not found or not active" };
  }

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count: recentRequests } = await supabase
    .from("worker_login_otps")
    .select("id", { count: "exact", head: true })
    .eq("worker_id", worker.id)
    .gte("created_at", oneHourAgo);

  if ((recentRequests ?? 0) >= MAX_OTP_REQUESTS_PER_HOUR) {
    return { ok: false, error: "Too many OTP requests. Try again later." };
  }

  const otp = generateOtp();
  const otpHash = hashValue(otp);
  const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000).toISOString();

  const { error } = await supabase.from("worker_login_otps").insert({
    worker_id: worker.id,
    mobile: worker.mobile,
    otp_hash: otpHash,
    expires_at: expiresAt,
  });

  if (error) {
    return { ok: false, error: error.message };
  }

  const delivered = await sendWorkerLoginWhatsAppFirst(worker.mobile, otp, {
    supabase,
    idempotencyKey: `worker-login-otp:${otpHash}`,
  });
  const smsDelivered = isSmsFallbackEnabled() && Boolean(delivered.sms?.ok);
  if (!delivered.whatsapp.ok && !smsDelivered) {
    const authTemplateMissing = delivered.whatsapp.error?.includes(
      "Approved WhatsApp Authentication template is not configured",
    );
    if (authTemplateMissing && isDevOtpAllowed()) {
      return { ok: true, devOtp: otp };
    }
    console.error("[worker-login-otp] WhatsApp send failed", {
      error: delivered.whatsapp.error ?? "send_failed",
    });
    return {
      ok: false,
      error: `WhatsApp failed: ${delivered.whatsapp.error ?? "unknown error"}`,
    };
  }

  return {
    ok: true,
    ...(isDevOtpAllowed() &&
    (delivered.whatsapp.mocked || (smsDelivered && delivered.sms?.mocked))
      ? { devOtp: otp }
      : {}),
  };
}

export async function verifyWorkerOtp(
  supabase: SupabaseClient,
  mobile: string,
  otp: string,
): Promise<{ ok: boolean; error?: string; sessionToken?: string; workerId?: string }> {
  const worker = await findWorkerByMobile(supabase, mobile);
  if (!worker) return { ok: false, error: "Worker not found" };

  const { data: rows } = await supabase
    .from("worker_login_otps")
    .select("id, otp_hash, expires_at, attempts, verified_at")
    .eq("worker_id", worker.id)
    .eq("mobile", worker.mobile)
    .is("verified_at", null)
    .order("created_at", { ascending: false })
    .limit(1);

  const row = rows?.[0];
  if (!row) return { ok: false, error: "No OTP pending" };

  if (new Date(String(row.expires_at)).getTime() < Date.now()) {
    return { ok: false, error: "OTP expired" };
  }

  if (Number(row.attempts) >= MAX_OTP_ATTEMPTS) {
    return { ok: false, error: "Too many attempts" };
  }

  const submitted = hashValue(otp.trim());
  const expected = String(row.otp_hash);
  const match =
    submitted.length === expected.length &&
    timingSafeEqual(Buffer.from(submitted), Buffer.from(expected));

  if (!match) {
    await supabase
      .from("worker_login_otps")
      .update({ attempts: Number(row.attempts) + 1 })
      .eq("id", row.id);
    return { ok: false, error: "Invalid OTP" };
  }

  await supabase
    .from("worker_login_otps")
    .update({ verified_at: new Date().toISOString() })
    .eq("id", row.id);

  const sessionToken = randomBytes(32).toString("base64url");
  const tokenHash = await hashSessionToken(sessionToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + getSessionAbsoluteTimeoutMs()).toISOString();

  const sessionPayload = {
    worker_id: worker.id,
    token_hash: tokenHash,
    expires_at: expiresAt,
    last_seen_at: now.toISOString(),
    last_activity_at: now.toISOString(),
    created_at: now.toISOString(),
  };

  let { error: sessionError } = await supabase.from("worker_sessions").insert(sessionPayload);
  if (sessionError) {
    const { last_activity_at: _ignored, ...legacyPayload } = sessionPayload;
    const retry = await supabase.from("worker_sessions").insert(legacyPayload);
    sessionError = retry.error;
  }

  if (sessionError) {
    return { ok: false, error: sessionError.message };
  }

  await supabase
    .from("workers")
    .update({ last_login_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", worker.id);

  return { ok: true, sessionToken, workerId: worker.id };
}

export type WorkerSessionLookup =
  | { ok: true; workerId: string }
  | { ok: false; reason: SessionExpiryReason };

export async function resolveWorkerSessionToken(
  supabase: SupabaseClient,
  sessionToken: string,
): Promise<WorkerSessionLookup> {
  const tokenHash = await hashSessionToken(sessionToken);

  const { data } = await supabase
    .from("worker_sessions")
    .select("id, worker_id, created_at, last_seen_at, last_activity_at, expires_at, revoked_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (!data) return { ok: false, reason: "missing" };

  const lastActivityAt =
    data.last_activity_at ?? data.last_seen_at ?? data.created_at;
  const evaluation = evaluateSession({
    createdAt: String(data.created_at),
    lastActivityAt: lastActivityAt ? String(lastActivityAt) : null,
    revokedAt: data.revoked_at ? String(data.revoked_at) : null,
  });

  if (!evaluation.ok) {
    if (evaluation.reason === "idle" || evaluation.reason === "absolute") {
      await supabase
        .from("worker_sessions")
        .update({ revoked_at: new Date().toISOString() })
        .eq("token_hash", tokenHash)
        .is("revoked_at", null);
    }
    return { ok: false, reason: evaluation.reason };
  }

  const nowIso = new Date().toISOString();
  await supabase
    .from("worker_sessions")
    .update({ last_seen_at: nowIso, last_activity_at: nowIso })
    .eq("token_hash", tokenHash);

  return { ok: true, workerId: String(data.worker_id) };
}

export async function getWorkerIdFromSessionToken(
  supabase: SupabaseClient,
  sessionToken: string,
): Promise<string | null> {
  const result = await resolveWorkerSessionToken(supabase, sessionToken);
  return result.ok ? result.workerId : null;
}

export async function revokeWorkerSession(
  supabase: SupabaseClient,
  sessionToken: string,
): Promise<void> {
  const tokenHash = await hashSessionToken(sessionToken);
  await supabase
    .from("worker_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("token_hash", tokenHash)
    .is("revoked_at", null);
}

export async function resolveWorkerSessionFromRequest(
  supabase: SupabaseClient,
  request: Request,
): Promise<WorkerSessionLookup> {
  const fromHeader = readCookieValue(
    request.headers.get("cookie"),
    WORKER_SESSION_COOKIE,
  );
  if (fromHeader) {
    return resolveWorkerSessionToken(supabase, fromHeader);
  }

  try {
    const store = await cookies();
    const token = store.get(WORKER_SESSION_COOKIE)?.value;
    if (token) return resolveWorkerSessionToken(supabase, token);
  } catch {
    // cookies() unavailable outside request context
  }

  return { ok: false, reason: "missing" };
}

export async function getWorkerSessionFromRequest(
  supabase: SupabaseClient,
  request: Request,
): Promise<string | null> {
  const result = await resolveWorkerSessionFromRequest(supabase, request);
  return result.ok ? result.workerId : null;
}

export function workerUnauthorizedResponse(reason?: SessionExpiryReason) {
  if (reason && isExpiredSessionReason(reason)) {
    return NextResponse.json(
      {
        ok: false,
        error: "session_expired",
        message: SESSION_EXPIRED_MESSAGE,
      },
      { status: 401 },
    );
  }

  return NextResponse.json(
    {
      ok: false,
      error: "not_authenticated",
      message: "Please log in again.",
    },
    { status: 401 },
  );
}

export async function requireWorkerApiSession(
  supabase: SupabaseClient,
  request: Request,
): Promise<{ ok: true; workerId: string } | { ok: false; response: NextResponse }> {
  const result = await resolveWorkerSessionFromRequest(supabase, request);
  if (result.ok) return { ok: true, workerId: result.workerId };
  return { ok: false, response: workerUnauthorizedResponse(result.reason) };
}

export function buildWorkerSessionCookie(sessionToken: string): string {
  return buildSessionCookie(WORKER_SESSION_COOKIE, sessionToken);
}

export function clearWorkerSessionCookie(): string {
  return clearSessionCookie(WORKER_SESSION_COOKIE);
}
