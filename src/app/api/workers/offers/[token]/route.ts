import { NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import {
  acceptWorkerOfferByToken,
  finalizeWorkerOfferAcceptance,
} from "@/lib/workers/offer-actions";
import { offerAcceptConfirmHtml } from "@/lib/workers/offer-accept-page";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function htmlPage(title: string, body: string, ok: boolean): NextResponse {
  const color = ok ? "#059669" : "#dc2626";
  return new NextResponse(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font-family:system-ui;max-width:32rem;margin:2rem auto;padding:1rem"><h1 style="color:${color}">${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p></body></html>`,
    { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

/** Opening the link only shows a confirm button. POST accepts the offer. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  return new NextResponse(offerAcceptConfirmHtml(decodeURIComponent(token)), {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export async function POST(
  _request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;

  let supabase;
  try {
    supabase = createSupabaseServiceClient();
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        message: err instanceof Error ? err.message : "Server error",
      },
      { status: 500 },
    );
  }

  const result = await acceptWorkerOfferByToken(supabase, decodeURIComponent(token));

  await finalizeWorkerOfferAcceptance(supabase, result);

  if (!result.ok) {
    return NextResponse.json(
      { success: false, error: result.error, message: result.message },
      { status: 400 },
    );
  }

  return NextResponse.json({
    success: true,
    booking_id: result.bookingId,
    worker_id: result.workerId,
    service_request_id: result.serviceRequestId,
    offer_id: result.offerId,
  });
}
