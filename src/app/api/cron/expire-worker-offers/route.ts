import { NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { verifyCronSecret } from "@/lib/cron/auth";
import { processExpiredWorkerOffers } from "@/lib/workers/batch-matching";
import { sendWorkerNotFoundMessages } from "@/lib/workers/customer-notify";

/**
 * Vercel Hobby only runs crons once a day, so the five-minute schedule in
 * vercel.json does not fire on that plan. A later approved external scheduler
 * can POST this same route with `Authorization: Bearer <CRON_SECRET>`.
 * Do not add that scheduler until it is approved. Repeat runs are safe:
 * only still-pending expired offers are updated.
 */

export async function POST(request: Request) {
  if (!verifyCronSecret(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  try {
    const supabase = createSupabaseServiceClient();
    const result = await processExpiredWorkerOffers(supabase);
    await sendWorkerNotFoundMessages(supabase);

    return NextResponse.json({
      ok: true,
      expired: result.processed,
      batches_advanced: result.advanced,
      errors: result.errors,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Server error" },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  return POST(request);
}
