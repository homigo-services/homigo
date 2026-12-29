import { NextResponse } from "next/server";
import { requireAdminApiAccess } from "@/lib/auth/admin-session";
import { isUiFixtureMode } from "@/lib/dev/ui-fixture";
import { isMissingFinanceSchema } from "@/lib/finance/schema";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export async function GET(request: Request) {
  if (isUiFixtureMode()) {
    return NextResponse.json({ ok: true, adjustments: [], audit: [], fixture: true });
  }
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;
  const supabase = createSupabaseServiceClient();
  const [adjustmentsRes, auditRes, workersRes] = await Promise.all([
    supabase.from("finance_adjustments").select("*").order("created_at", { ascending: false }).limit(300),
    supabase.from("finance_audit_logs").select("*").order("created_at", { ascending: false }).limit(300),
    supabase.from("workers").select('id, worker_code, "Full name"'),
  ]);
  if (adjustmentsRes.error) {
    return NextResponse.json({
      ok: true,
      schema_unavailable: isMissingFinanceSchema(adjustmentsRes.error.message),
      adjustments: [],
      audit: [],
      workers: [],
    });
  }
  return NextResponse.json({
    ok: true,
    schema_unavailable: false,
    adjustments: adjustmentsRes.data ?? [],
    audit: auditRes.data ?? [],
    workers: workersRes.data ?? [],
  });
}
