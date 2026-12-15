import { NextResponse } from "next/server";
import {
  applyAdminSessionCookies,
  createAdminSupabaseFromRequest,
  revokeAdminSessionToken,
} from "@/lib/auth/admin-session";
import { ADMIN_SESSION_COOKIE, readCookieValue } from "@/lib/auth/session-cookie";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export async function POST(request: Request) {
  const response = NextResponse.json({ ok: true });
  const token = readCookieValue(request.headers.get("cookie"), ADMIN_SESSION_COOKIE);

  if (token) {
    try {
      const supabase = createSupabaseServiceClient();
      await revokeAdminSessionToken(supabase, token);
    } catch {
      // still clear cookies
    }
  }

  const supabaseAuth = createAdminSupabaseFromRequest(request, response);
  await supabaseAuth.auth.signOut();
  applyAdminSessionCookies(response, null);
  return response;
}
