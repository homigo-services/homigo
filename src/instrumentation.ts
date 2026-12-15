import { assertLocalDevSafety } from "@/lib/env/dev-safety";
import { isNonProductionRuntime, shouldRunLocalOfferExpiryTicker } from "@/lib/env/runtime";

const LOCAL_OFFER_EXPIRY_MS = 60_000;

/** LOCAL/MOCK: process offer TTL without Vercel cron. No-op in production. */
export async function register(): Promise<void> {
  assertLocalDevSafety();

  if (process.env.NEXT_RUNTIME === "edge") return;
  if (!shouldRunLocalOfferExpiryTicker()) {
    if (isNonProductionRuntime()) {
      console.log(
        "[local-offer-expiry] skipped (requires WhatsApp and SMS mock in non-production)",
      );
    }
    return;
  }

  const { createSupabaseServiceClient } = await import("@/lib/supabase-server");
  const { processExpiredWorkerOffers } = await import("@/lib/workers/batch-matching");

  const tick = async () => {
    try {
      const supabase = createSupabaseServiceClient();
      await processExpiredWorkerOffers(supabase);
    } catch (err) {
      console.error("[local-offer-expiry]", err instanceof Error ? err.message : err);
    }
  };

  await tick();
  setInterval(() => {
    void tick();
  }, LOCAL_OFFER_EXPIRY_MS);
}
