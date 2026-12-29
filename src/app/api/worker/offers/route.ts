import { NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { getActiveRateCard } from "@/lib/bookings/rate-card";
import { processExpiredWorkerOffers } from "@/lib/workers/batch-matching";
import { isOfferPastExpiry, resolveServiceId } from "@/lib/workers/matching";
import { fixtureWorkerOffers, isUiFixtureMode } from "@/lib/dev/ui-fixture";
import { requireWorkerApiSession } from "@/lib/workers/auth";
import { formatIsoAsDdMmYyyy } from "@/lib/whatsapp/slots";

export async function GET(request: Request) {
  if (isUiFixtureMode()) {
    return NextResponse.json({ ok: true, offers: fixtureWorkerOffers });
  }
  try {
    const supabase = createSupabaseServiceClient();
    const auth = await requireWorkerApiSession(supabase, request);
    if (!auth.ok) return auth.response;
    const workerId = auth.workerId;

    await processExpiredWorkerOffers(supabase);

    const { data: offers } = await supabase
      .from("worker_service_offers")
      .select(
        "id, status, expires_at, batch_number, offered_at, service_request_id",
      )
      .eq("worker_id", workerId)
      .in("status", ["pending", "accepted", "rejected", "expired", "cancelled"])
      .order("offered_at", { ascending: false })
      .limit(20);

    const enriched = [];
    for (const offer of offers ?? []) {
      const { data: sr } = await supabase
        .from("service-request")
        .select(
          "service_type, area, service_date, preferred_time_slot, customer_mobile, customer_id",
        )
        .eq("id", offer.service_request_id)
        .maybeSingle();

      let customer_contact: string | null = sr?.customer_mobile
        ? String(sr.customer_mobile)
        : null;
      if (!customer_contact && sr?.customer_id) {
        const { data: customer } = await supabase
          .from("customers")
          .select("mobile")
          .eq("id", sr.customer_id)
          .maybeSingle();
        customer_contact = customer?.mobile ? String(customer.mobile) : null;
      }

      let estimated_earning: number | null = null;
      if (sr?.service_type && sr.service_date) {
        const resolved = await resolveServiceId(supabase, {
          serviceType: String(sr.service_type),
        });
        if (resolved.serviceId) {
          const rate = await getActiveRateCard(
            supabase,
            resolved.serviceId,
            String(sr.service_date),
          );
          estimated_earning = rate.amounts?.worker_earning ?? null;
        }
      }

      enriched.push({
        id: offer.id,
        status: offer.status,
        expires_at: offer.expires_at,
        batch_number: offer.batch_number,
        offered_at: offer.offered_at,
        service_type: sr?.service_type ?? null,
        area: sr?.area ?? null,
        service_date: sr?.service_date
          ? formatIsoAsDdMmYyyy(String(sr.service_date))
          : null,
        preferred_time_slot: sr?.preferred_time_slot ?? null,
        customer_contact,
        estimated_earning,
        is_expired:
          offer.status === "expired" ||
          (offer.status === "pending" && isOfferPastExpiry(String(offer.expires_at))),
      });
    }

    return NextResponse.json({ ok: true, offers: enriched });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Server error" },
      { status: 500 },
    );
  }
}
