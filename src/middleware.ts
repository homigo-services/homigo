import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  ADMIN_SESSION_COOKIE,
  clearSessionCookie,
  readCookieValue,
  WORKER_SESSION_COOKIE,
} from "@/lib/auth/session-cookie";
import { hashSessionToken } from "@/lib/auth/token-hash";
import { evaluateSession } from "@/lib/auth/session-policy";
import { assertNonProductionSupabaseUrlSafe } from "@/lib/env/dev-safety";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

function copyCookies(from: NextResponse, to: NextResponse) {
  for (const cookie of from.cookies.getAll()) {
    to.cookies.set(cookie.name, cookie.value);
  }
}

function withClearedSessionCookie(response: NextResponse, name: string): NextResponse {
  response.headers.append("Set-Cookie", clearSessionCookie(name));
  return response;
}

function loginRedirect(request: NextRequest, path: string, expired: boolean) {
  const url = new URL(path, request.url);
  if (expired) url.searchParams.set("expired", "1");
  return NextResponse.redirect(url);
}

async function validateHashedSession(
  table: "admin_sessions" | "worker_sessions",
  token: string,
): Promise<{ ok: true } | { ok: false; expired: boolean }> {
  try {
    const supabase = createSupabaseServiceClient();
    const tokenHash = await hashSessionToken(token);
    const { data } = await supabase
      .from(table)
      .select("*")
      .eq("token_hash", tokenHash)
      .maybeSingle();

    const row = data as {
      created_at?: string;
      last_activity_at?: string | null;
      last_seen_at?: string | null;
      revoked_at?: string | null;
    } | null;

    if (!row) return { ok: false, expired: false };

    const lastActivity = row.last_activity_at ?? row.last_seen_at ?? row.created_at;

    const evaluation = evaluateSession({
      createdAt: String(row.created_at),
      lastActivityAt: lastActivity ? String(lastActivity) : null,
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    });

    if (!evaluation.ok) {
      if (evaluation.reason === "idle" || evaluation.reason === "absolute") {
        await supabase
          .from(table)
          .update({ revoked_at: new Date().toISOString() })
          .eq("token_hash", tokenHash)
          .is("revoked_at", null);
        return { ok: false, expired: true };
      }
      return { ok: false, expired: evaluation.reason === "revoked" };
    }

    const nowIso = new Date().toISOString();
    const patch: Record<string, string> = { last_activity_at: nowIso };
    if (table === "worker_sessions") patch.last_seen_at = nowIso;
    await supabase.from(table).update(patch).eq("token_hash", tokenHash);

    return { ok: true };
  } catch {
    return { ok: false, expired: false };
  }
}

export async function middleware(request: NextRequest) {
  assertNonProductionSupabaseUrlSafe();

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          supabaseResponse = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            supabaseResponse.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;
  const isAdminLogin = pathname === "/admin/login";
  const isWorkerLogin = pathname === "/worker/login";
  const cookieHeader = request.headers.get("cookie");

  if (pathname.startsWith("/worker")) {
    const workerToken = readCookieValue(cookieHeader, WORKER_SESSION_COOKIE);

    if (isWorkerLogin) {
      if (workerToken) {
        const session = await validateHashedSession("worker_sessions", workerToken);
        if (session.ok) {
          const redirect = NextResponse.redirect(new URL("/worker/offers", request.url));
          copyCookies(supabaseResponse, redirect);
          return redirect;
        }
        const redirect = loginRedirect(request, "/worker/login", session.expired);
        copyCookies(supabaseResponse, redirect);
        return withClearedSessionCookie(redirect, WORKER_SESSION_COOKIE);
      }
      return supabaseResponse;
    }

    if (!workerToken) {
      const redirect = loginRedirect(request, "/worker/login", false);
      copyCookies(supabaseResponse, redirect);
      return redirect;
    }

    const session = await validateHashedSession("worker_sessions", workerToken);
    if (!session.ok) {
      const redirect = loginRedirect(request, "/worker/login", session.expired);
      copyCookies(supabaseResponse, redirect);
      return withClearedSessionCookie(redirect, WORKER_SESSION_COOKIE);
    }

    return supabaseResponse;
  }

  if (isAdminLogin) {
    const adminToken = readCookieValue(cookieHeader, ADMIN_SESSION_COOKIE);
    if (user && adminToken) {
      const session = await validateHashedSession("admin_sessions", adminToken);
      if (session.ok) {
        const redirect = NextResponse.redirect(new URL("/admin", request.url));
        copyCookies(supabaseResponse, redirect);
        return redirect;
      }
    }
    return supabaseResponse;
  }

  if (pathname.startsWith("/admin")) {
    const adminToken = readCookieValue(cookieHeader, ADMIN_SESSION_COOKIE);
    if (!user || !adminToken) {
      if (user) {
        await supabase.auth.signOut();
      }
      const redirect = loginRedirect(request, "/admin/login", Boolean(user || adminToken));
      copyCookies(supabaseResponse, redirect);
      return withClearedSessionCookie(redirect, ADMIN_SESSION_COOKIE);
    }

    const session = await validateHashedSession("admin_sessions", adminToken);
    if (!session.ok) {
      await supabase.auth.signOut();
      const redirect = loginRedirect(request, "/admin/login", session.expired);
      copyCookies(supabaseResponse, redirect);
      return withClearedSessionCookie(redirect, ADMIN_SESSION_COOKIE);
    }

    return supabaseResponse;
  }

  return supabaseResponse;
}

export const config = {
  matcher: ["/admin", "/admin/:path*", "/worker", "/worker/:path*"],
};
