import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingFinanceSchema } from "./schema";

export async function loadRestrictedWorkerIds(
  supabase: SupabaseClient,
): Promise<Set<string>> {
  const { data, error } = await supabase
    .from("worker_financial_restrictions")
    .select("worker_id")
    .eq("active", true);

  if (error) {
    if (!isMissingFinanceSchema(error.message)) {
      console.error("[finance] restriction lookup failed:", error.message);
    }
    return new Set();
  }

  return new Set((data ?? []).map((row) => String(row.worker_id)));
}

export function excludeRestrictedWorkers<T extends { id: string }>(
  workers: T[],
  restrictedIds: Set<string>,
): T[] {
  if (restrictedIds.size === 0) return workers;
  return workers.filter((worker) => !restrictedIds.has(worker.id));
}
