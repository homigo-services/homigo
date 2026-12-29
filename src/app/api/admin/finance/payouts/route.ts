import { NextResponse } from "next/server";
import { requireAdminApiAccess } from "@/lib/auth/admin-session";
import { isUiFixtureMode } from "@/lib/dev/ui-fixture";
import { loadAdminPayoutCentre } from "@/lib/finance/reporting";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export async function GET(request: Request) {
  if (isUiFixtureMode()) {
    return NextResponse.json({ ok: true, payouts: [], profiles: [], settlements: [], fixture: true });
  }
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;
  const supabase = createSupabaseServiceClient();
  const result = await loadAdminPayoutCentre(supabase);
  return NextResponse.json({ ok: true, ...result });
}
