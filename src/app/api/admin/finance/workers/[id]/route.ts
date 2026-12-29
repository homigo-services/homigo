import { NextResponse } from "next/server";
import { requireAdminApiAccess } from "@/lib/auth/admin-session";
import { isUiFixtureMode } from "@/lib/dev/ui-fixture";
import { loadAdminWorkerFinanceSummary } from "@/lib/finance/reporting";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (isUiFixtureMode()) {
    return NextResponse.json({
      ok: true,
      schema_unavailable: false,
      completed_bookings: 0,
      cash_collected: 0,
      cash_commission_outstanding: 0,
      online_earnings: 0,
      online_payable: 0,
      settlements_submitted: 0,
      settlements_verified: 0,
      payouts_completed: 0,
      payouts_pending: 0,
      transactions: [],
      fixture: true,
    });
  }
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;
  const { id } = await context.params;
  const supabase = createSupabaseServiceClient();
  const result = await loadAdminWorkerFinanceSummary(supabase, id);
  return NextResponse.json({ ok: true, ...result });
}
