import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { randomBytes } from "node:crypto";
import {
  ADMIN_SESSION_COOKIE,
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
import { assertNonProductionSupabaseUrlSafe } from "@/lib/env/dev-safety";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export type AdminSessionLookup =
  | { ok: true; userId: string; sessionId: string }
  | { ok: false; reason: SessionExpiryReason | "forbidden" };

interface AdminSessionRow {
  id: string;
  user_id: string;
  created_at: string;
  last_activity_at: string | null;
  expires_at: string;
  revoked_at: string | null;
  role: string | null;
}

async function loadAdminSession(
  supabase: SupabaseClient,
  tokenHash: string,
): Promise<AdminSessionRow | null> {
  const { data } = await supabase
    .from("admin_sessions")
    .select("id, user_id, created_at, last_activity_at, expires_at, revoked_at, role")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  return (data as AdminSessionRow | null) ?? null;
}

async function revokeByHash(supabase: SupabaseClient, tokenHash: string): Promise<void> {
  await supabase
    .from("admin_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("token_hash", tokenHash)
    .is("revoked_at", null);
}

export async function createAdminSession(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ sessionToken: string } | { error: string }> {
  const sessionToken = randomBytes(32).toString("base64url");
  const tokenHash = await hashSessionToken(sessionToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + getSessionAbsoluteTimeoutMs()).toISOString();

  const { error } = await supabase.from("admin_sessions").insert({
    user_id: userId,
    token_hash: tokenHash,
    role: "admin",
    created_at: now.toISOString(),
    last_activity_at: now.toISOString(),
    expires_at: expiresAt,
  });

  if (error) return { error: error.message };
  return { sessionToken };
}

export async function resolveAdminSessionFromToken(
  supabase: SupabaseClient,
  sessionToken: string,
  options: { touchActivity?: boolean } = {},
): Promise<AdminSessionLookup> {
  const tokenHash = await hashSessionToken(sessionToken);
  const row = await loadAdminSession(supabase, tokenHash);
  if (!row) return { ok: false, reason: "missing" };

  const evaluation = evaluateSession({
    createdAt: row.created_at,
    lastActivityAt: row.last_activity_at,
    revokedAt: row.revoked_at,
  });

  if (!evaluation.ok) {
    if (evaluation.reason === "idle" || evaluation.reason === "absolute") {
      await revokeByHash(supabase, tokenHash);
    }
    return { ok: false, reason: evaluation.reason };
  }

  if (options.touchActivity !== false) {
    const nowIso = new Date().toISOString();
    await supabase
      .from("admin_sessions")
      .update({ last_activity_at: nowIso })
      .eq("id", row.id);
  }

  return { ok: true, userId: String(row.user_id), sessionId: String(row.id) };
}

export async function revokeAdminSessionToken(
  supabase: SupabaseClient,
  sessionToken: string,
): Promise<void> {
  await revokeByHash(supabase, await hashSessionToken(sessionToken));
}

export async function resolveAdminSessionFromRequest(
  request: Request,
  options: { touchActivity?: boolean } = {},
): Promise<AdminSessionLookup> {
  const token = readCookieValue(request.headers.get("cookie"), ADMIN_SESSION_COOKIE);
  if (!token) return { ok: false, reason: "missing" };

  const supabase = createSupabaseServiceClient();
  return resolveAdminSessionFromToken(supabase, token, options);
}

export function adminSessionCookie(sessionToken: string): string {
  return buildSessionCookie(ADMIN_SESSION_COOKIE, sessionToken);
}

export function clearAdminSessionCookie(): string {
  return clearSessionCookie(ADMIN_SESSION_COOKIE);
}

export function adminUnauthorizedResponse(reason?: SessionExpiryReason | "forbidden") {
  if (reason === "forbidden") {
    return NextResponse.json(
      {
        success: false,
        error: "forbidden",
        message: "You do not have access to this resource.",
      },
      { status: 403 },
    );
  }

  if (reason && isExpiredSessionReason(reason)) {
    return NextResponse.json(
      {
        success: false,
        error: "session_expired",
        message: SESSION_EXPIRED_MESSAGE,
      },
      { status: 401 },
    );
  }

  return NextResponse.json(
    {
      success: false,
      error: "not_authenticated",
      message: "Please log in again.",
    },
    { status: 401 },
  );
}

function matchesAdminSecret(request: Request): boolean {
  const secret = process.env.ADMIN_API_SECRET?.trim();
  if (!secret) return false;
  const authHeader = request.headers.get("authorization");
  const customHeader = request.headers.get("x-admin-secret");
  return authHeader === `Bearer ${secret}` || customHeader === secret;
}

/**
 * Admin-only API guard.
 * Allows ADMIN_API_SECRET for machine scripts; otherwise requires a live admin session.
 * Worker sessions are never accepted (403).
 */
export async function resolveAdminActorId(request: Request): Promise<string | null> {
  if (matchesAdminSecret(request)) return "admin-api-secret";
  const admin = await resolveAdminSessionFromRequest(request);
  return admin.ok ? admin.userId : null;
}

export async function requireAdminApiAccess(
  request: Request,
): Promise<NextResponse | null> {
  if (matchesAdminSecret(request)) return null;

  const admin = await resolveAdminSessionFromRequest(request);
  if (admin.ok) return null;

  const workerToken = readCookieValue(
    request.headers.get("cookie"),
    WORKER_SESSION_COOKIE,
  );
  if (workerToken) {
    return adminUnauthorizedResponse("forbidden");
  }

  return adminUnauthorizedResponse(admin.reason);
}

export function applyAdminSessionCookies(
  response: NextResponse,
  sessionToken: string | null,
): NextResponse {
  if (sessionToken) {
    response.headers.append("Set-Cookie", adminSessionCookie(sessionToken));
  } else {
    response.headers.append("Set-Cookie", clearAdminSessionCookie());
  }
  return response;
}

/** Create a Supabase SSR client bound to this request so signOut can clear auth cookies. */
export function createAdminSupabaseFromRequest(request: Request, response: NextResponse) {
  assertNonProductionSupabaseUrlSafe();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.headers.get("cookie")
            ? request.headers
                .get("cookie")!
                .split(";")
                .map((part) => {
                  const eq = part.indexOf("=");
                  const name = part.slice(0, eq).trim();
                  const value = part.slice(eq + 1).trim();
                  return { name, value };
                })
                .filter((cookie) => cookie.name)
            : [];
        },
        setAll(cookiesToSet) {
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );
}
