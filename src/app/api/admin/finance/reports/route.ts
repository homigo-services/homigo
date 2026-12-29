import { NextResponse } from "next/server";
import { requireAdminApiAccess } from "@/lib/auth/admin-session";
import { isUiFixtureMode } from "@/lib/dev/ui-fixture";
import { parseFinanceFilters } from "@/lib/finance/filters";
import { loadAdminFinanceReports } from "@/lib/finance/reporting";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export async function GET(request: Request) {
  if (isUiFixtureMode()) {
    return NextResponse.json({
      ok: true,
      schema_unavailable: false,
      daily: [],
      monthly: [],
      services: [],
      workers: [],
      cash_outstanding: [],
      online_payable: [],
      settlements: [],
      payouts: [],
      adjustments: [],
      fixture: true,
    });
  }
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;
  const supabase = createSupabaseServiceClient();
  const result = await loadAdminFinanceReports(supabase, parseFinanceFilters(new URL(request.url)));
  return NextResponse.json({ ok: true, ...result });
}
