import { NextResponse } from "next/server";
import { requireAdminApiAccess } from "@/lib/auth/admin-session";
import { isUiFixtureMode } from "@/lib/dev/ui-fixture";
import { parseFinanceFilters } from "@/lib/finance/filters";
import { loadAdminFinanceTransactions, transactionsToCsv } from "@/lib/finance/reporting";
import { createSupabaseServiceClient } from "@/lib/supabase-server";

export async function GET(request: Request) {
  if (isUiFixtureMode()) {
    return NextResponse.json({ ok: true, transactions: [], schema_unavailable: false, fixture: true });
  }
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;
  const supabase = createSupabaseServiceClient();
  const url = new URL(request.url);
  const result = await loadAdminFinanceTransactions(supabase, parseFinanceFilters(url));
  if (url.searchParams.get("format") === "csv") {
    return new NextResponse(transactionsToCsv(result.transactions), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="homigo-finance-transactions.csv"',
      },
    });
  }
  return NextResponse.json({ ok: true, ...result });
}
