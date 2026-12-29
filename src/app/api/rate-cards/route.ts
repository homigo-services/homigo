import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { calculateBookingAmounts } from "@/lib/rate-cards/calculator";
import { createRateCard, listRateCards } from "@/lib/rate-cards/queries";
import type { RateCardCreateInput } from "@/lib/rate-cards/queries";
import {
  requireAdminApiAccess,
} from "@/lib/workers/api-auth";
import { fixtureRateCards, isUiFixtureMode } from "@/lib/dev/ui-fixture";

export async function GET(request: Request) {
  if (isUiFixtureMode()) {
    return NextResponse.json({ success: true, rate_cards: fixtureRateCards });
  }
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;

  try {
    const { searchParams } = new URL(request.url);
    const activeOnly = searchParams.get("activeOnly") === "true";

    const supabase = createSupabaseServerClient();
    const { data, error } = await listRateCards(supabase, { activeOnly });

    if (error) {
      return NextResponse.json(
        { success: false, message: error },
        { status: 500 },
      );
    }

    return NextResponse.json({ success: true, rate_cards: data });
  } catch {
    return NextResponse.json(
      { success: false, message: "Internal Server Error" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;

  try {
    const body = (await request.json()) as RateCardCreateInput;
    if (!body.service_id) {
      return NextResponse.json(
        { success: false, message: "service_id is required" },
        { status: 400 },
      );
    }

    const amounts = calculateBookingAmounts({
      base_amount: body.base_amount ?? 0,
      lead_charge: body.lead_charge ?? 0,
      platform_commission: body.platform_commission ?? 0,
      worker_earning: body.worker_earning ?? 0,
    });

    const supabase = createSupabaseServerClient();
    const { data, error } = await createRateCard(supabase, {
      ...body,
      worker_earning: body.worker_earning ?? amounts.worker_earning,
    });

    if (error) {
      return NextResponse.json(
        { success: false, message: error },
        { status: 400 },
      );
    }

    return NextResponse.json({ success: true, rate_card: data });
  } catch {
    return NextResponse.json(
      { success: false, message: "Internal Server Error" },
      { status: 500 },
    );
  }
}
