import { NextResponse } from "next/server";
import { verifyCronSecret } from "@/lib/cron/auth";
import { applyOverdueFinancialRestrictions } from "@/lib/finance/posting";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export async function POST(request: Request) {
  if (!verifyCronSecret(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const supabase = createSupabaseServiceClient();
  const result = await applyOverdueFinancialRestrictions(supabase);
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}

export async function GET(request: Request) {
  return POST(request);
}
