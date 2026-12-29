import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import {
  createBooking,
  listBookings,
} from "@/lib/bookings/queries";
import type { BookingCreateInput } from "@/lib/bookings/queries";
import {
  requireAdminApiAccess,
} from "@/lib/workers/api-auth";
import { fixtureBookingList, isUiFixtureMode } from "@/lib/dev/ui-fixture";

export async function GET(request: Request) {
  if (isUiFixtureMode()) {
    return NextResponse.json({ success: true, bookings: fixtureBookingList });
  }
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;

  try {
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") ?? undefined;
    const paymentStatus = searchParams.get("paymentStatus") ?? undefined;
    const search = searchParams.get("search") ?? undefined;
    const limitParam = searchParams.get("limit");
    const limit = limitParam ? Number.parseInt(limitParam, 10) : undefined;

    const supabase = createSupabaseServerClient();
    const { data, error } = await listBookings(supabase, {
      status,
      paymentStatus,
      search,
      limit,
    });

    if (error) {
      return NextResponse.json(
        { success: false, message: error },
        { status: 500 },
      );
    }

    return NextResponse.json({ success: true, bookings: data }, {
      headers: { "Cache-Control": "no-store" },
    });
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
    const body = (await request.json()) as BookingCreateInput;
    if (
      !body.sevice_request_id ||
      !body.customer_id ||
      !body.worker_id ||
      !body.service_date
    ) {
      return NextResponse.json(
        {
          success: false,
          message:
            "sevice_request_id, customer_id, worker_id, and service_date are required",
        },
        { status: 400 },
      );
    }

    const supabase = createSupabaseServerClient();
    const { data, error } = await createBooking(supabase, body);

    if (error) {
      return NextResponse.json(
        { success: false, message: error },
        { status: 400 },
      );
    }

    return NextResponse.json({ success: true, booking: data });
  } catch {
    return NextResponse.json(
      { success: false, message: "Internal Server Error" },
      { status: 500 },
    );
  }
}
