import { NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { verifyCronSecret } from "@/lib/cron/auth";
import { expireDueOnlinePayments } from "@/lib/payments/lifecycle";

export async function POST(request: Request) {
  if (!verifyCronSecret(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  try {
    const supabase = createSupabaseServiceClient();
    const result = await expireDueOnlinePayments(supabase);
    return NextResponse.json({
      ok: true,
      expired: result.processed,
      errors: result.errors,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Server error" },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  return POST(request);
}
