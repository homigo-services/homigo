import { NextResponse } from "next/server";
import {
  applyAdminSessionCookies,
  createAdminSession,
  createAdminSupabaseFromRequest,
  resolveAdminSessionFromRequest,
} from "@/lib/auth/admin-session";
import { SESSION_EXPIRED_MESSAGE } from "@/lib/auth/session-config";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export async function GET(request: Request) {
  const session = await resolveAdminSessionFromRequest(request, { touchActivity: false });
  if (!session.ok) {
    const response = NextResponse.json(
      {
        ok: false,
        error: session.reason === "idle" || session.reason === "absolute"
          ? "session_expired"
          : "not_authenticated",
        message:
          session.reason === "idle" || session.reason === "absolute"
            ? SESSION_EXPIRED_MESSAGE
            : "Please log in again.",
      },
      { status: 401 },
    );
    return applyAdminSessionCookies(response, null);
  }

  return NextResponse.json({ ok: true, user_id: session.userId, role: "admin" });
}

export async function POST(request: Request) {
  const response = NextResponse.json({ ok: true, role: "admin" });
  const supabaseAuth = createAdminSupabaseFromRequest(request, response);
  const {
    data: { user },
    error,
  } = await supabaseAuth.auth.getUser();

  if (error || !user) {
    return NextResponse.json(
      { ok: false, error: "not_authenticated", message: "Please log in again." },
      { status: 401 },
    );
  }

  const existing = await resolveAdminSessionFromRequest(request);
  if (existing.ok && existing.userId === user.id) {
    return response;
  }

  const supabase = createSupabaseServiceClient();
  const created = await createAdminSession(supabase, user.id);
  if ("error" in created) {
    return NextResponse.json(
      { ok: false, error: created.error, message: "Unable to start session." },
      { status: 500 },
    );
  }

  applyAdminSessionCookies(response, created.sessionToken);
  return response;
}

/** Used by AdminShell polling; same as GET without extending idle. */
export async function HEAD(request: Request) {
  const session = await resolveAdminSessionFromRequest(request, { touchActivity: false });
  if (!session.ok) {
    return new NextResponse(null, { status: 401 });
  }
  return new NextResponse(null, { status: 204 });
}
