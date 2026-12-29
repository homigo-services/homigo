import { NextResponse } from "next/server";
import { requireAdminApiAccess } from "@/lib/auth/admin-session";
import { isUiFixtureMode } from "@/lib/dev/ui-fixture";
import { loadAdminFinanceTransactionDetail } from "@/lib/finance/reporting";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (isUiFixtureMode()) {
    return NextResponse.json({ ok: true, transaction: null, fixture: true });
  }
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;
  const { id } = await context.params;
  const supabase = createSupabaseServiceClient();
  const result = await loadAdminFinanceTransactionDetail(supabase, id);
  if (!("transaction" in result) || (!result.transaction && !result.schema_unavailable)) {
    return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, ...result });
}
