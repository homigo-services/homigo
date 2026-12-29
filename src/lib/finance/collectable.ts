import type { SupabaseClient } from "@supabase/supabase-js";
import { approvedServiceBill, calculateVisitOnlySplit } from "./calculate";
import { loadFinanceSettings } from "./settings";

export async function resolveCollectableAmount(
  supabase: SupabaseClient,
  booking: {
    final_amount?: number | null;
    base_amount?: number | null;
    lead_charge?: number | null;
    visit_only_customer_confirmed_at?: string | null;
  },
): Promise<number> {
  if (booking.visit_only_customer_confirmed_at) {
    const settings = await loadFinanceSettings(supabase);
    return calculateVisitOnlySplit(settings).customer_bill_amount;
  }
  return approvedServiceBill(booking);
}
