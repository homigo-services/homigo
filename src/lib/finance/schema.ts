import type { SupabaseClient } from "@supabase/supabase-js";

export function isMissingFinanceSchema(message: string | null | undefined): boolean {
  const text = String(message ?? "");
  return (
    /could not find the (table|function)/i.test(text) ||
    /schema cache/i.test(text) ||
    /PGRST202/i.test(text) ||
    /PGRST205/i.test(text)
  );
}

export async function financeSchemaReady(
  supabase: SupabaseClient,
): Promise<boolean> {
  const { error } = await supabase.from("finance_settings").select("id").limit(1);
  return !error;
}
