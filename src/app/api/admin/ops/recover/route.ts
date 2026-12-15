import { NextResponse } from "next/server";
import { requireAdminApiAccess } from "@/lib/auth/admin-session";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import {
  executeAdminOpsAction,
  type AdminOpsAction,
} from "@/lib/admin/ops-recovery";

const ACTIONS = new Set<AdminOpsAction>([
  "resend_booking_confirmation",
  "resend_worker_offer_notifications",
  "process_expired_offers",
  "notify_worker_not_found",
  "retry_matching",
  "expire_pending_payments",
]);

export async function POST(request: Request) {
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;

  let body: { action?: string; service_request_id?: string; booking_id?: string };
  try {
    body = (await request.json()) as { action?: string; service_request_id?: string; booking_id?: string };
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const action = body.action?.trim() as AdminOpsAction | undefined;
  if (!action || !ACTIONS.has(action)) {
    return NextResponse.json({ ok: false, error: "invalid_action" }, { status: 400 });
  }

  try {
    const supabase = createSupabaseServiceClient();
    const result = await executeAdminOpsAction(supabase, {
      action,
      serviceRequestId: body.service_request_id,
      bookingId: body.booking_id,
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Server error" },
      { status: 500 },
    );
  }
}
