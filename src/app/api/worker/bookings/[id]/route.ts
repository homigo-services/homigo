import { NextResponse } from "next/server";
import { canExposeDevOtpInApi, isWhatsappMockSendEnabled } from "@/lib/env/runtime";
import { confirmCashPayment } from "@/lib/bookings/cash-payment-completion";
import { requestVisitOnlyCharge } from "@/lib/finance/visit-only";
import { executeCompletionOtpRequest } from "@/lib/bookings/completion-otp-request";
import { executeWorkerCompletionOtpVerification } from "@/lib/bookings/completion-otp-verify";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { requireWorkerApiSession } from "@/lib/workers/auth";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const OTP_REQUEST_ERRORS: Record<string, string> = {
  booking_not_found: "Booking not found.",
  worker_not_assigned: "You are not assigned to this booking.",
  invalid_booking_state: "Booking is not ready for completion OTP.",
  already_verified: "Service completion is already verified.",
  customer_not_found: "Customer contact not found.",
  update_failed: "Unable to generate completion OTP.",
  otp_not_delivered: "The completion OTP could not be sent on WhatsApp. Request it again.",
  delivery_unconfirmed:
    "WhatsApp did not confirm delivery. Do not request another code until this one expires.",
};

const OTP_VERIFY_ERRORS: Record<string, string> = {
  booking_not_found: "Booking not found.",
  worker_not_assigned: "You are not assigned to this booking.",
  worker_mismatch: "You are not assigned to this booking.",
  no_otp_pending: "No completion OTP is pending. Request OTP first.",
  already_verified: "Completion already verified.",
  expired: "OTP has expired. Request a new OTP.",
  too_many_attempts: "Too many incorrect attempts. Request a new OTP.",
  invalid_otp: "Incorrect OTP.",
  update_failed: "Unable to verify OTP.",
};

const CASH_ERRORS: Record<string, string> = {
  booking_not_found: "Booking not found.",
  worker_not_assigned: "You are not assigned to this booking.",
  invalid_payment_mode: "Customer has not selected Cash payment.",
  payment_not_pending: "Payment is not pending.",
  otp_not_verified: "Completion OTP must be verified first.",
  already_completed: "Payment is already completed.",
  update_failed: "Unable to confirm cash payment.",
};

function actionFromRequest(request: Request): string {
  const url = new URL(request.url);
  const queryAction = url.searchParams.get("action")?.trim();
  if (queryAction) return queryAction;
  const parts = url.pathname.split("/").filter(Boolean);
  const last = parts.at(-1) ?? "";
  if (
    last === "request-completion-otp" ||
    last === "verify-completion-otp" ||
    last === "confirm-cash" ||
    last === "request-visit-only"
  ) {
    return last;
  }
  return "";
}

async function requireAssignedWorker(
  request: Request,
  bookingId: string,
): Promise<{ supabase: ReturnType<typeof createSupabaseServiceClient>; workerId: string } | NextResponse> {
  const supabase = createSupabaseServiceClient();
  const auth = await requireWorkerApiSession(supabase, request);
  if (!auth.ok) return auth.response;

  const { data: booking } = await supabase
    .from("booking")
    .select("worker_id")
    .eq("id", bookingId)
    .maybeSingle();

  if (!booking || String(booking.worker_id) !== auth.workerId) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }

  return { supabase, workerId: auth.workerId };
}

async function handleRequestCompletionOtp(request: Request, bookingId: string) {
  const authorized = await requireAssignedWorker(request, bookingId);
  if (authorized instanceof NextResponse) return authorized;

  const result = await executeCompletionOtpRequest(authorized.supabase, {
    bookingId,
    workerId: authorized.workerId,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        message: OTP_REQUEST_ERRORS[result.error ?? ""] ?? "Request failed",
      },
      { status: 400 },
    );
  }

  return NextResponse.json({
    ok: true,
    booking_id: result.bookingId,
    already_sent: result.alreadySent ?? false,
    message_sent: result.messageSent ?? false,
    ...(canExposeDevOtpInApi() && isWhatsappMockSendEnabled() && result.devOtp
      ? { dev_otp: result.devOtp }
      : {}),
  });
}

async function handleVerifyCompletionOtp(request: Request, bookingId: string) {
  let body: { otp?: string };
  try {
    body = (await request.json()) as { otp?: string };
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const otp = body.otp?.trim();
  if (!otp) {
    return NextResponse.json({ ok: false, error: "otp_required" }, { status: 400 });
  }

  const authorized = await requireAssignedWorker(request, bookingId);
  if (authorized instanceof NextResponse) return authorized;

  const result = await executeWorkerCompletionOtpVerification(authorized.supabase, {
    bookingId,
    workerId: authorized.workerId,
    rawOtp: otp,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        message: OTP_VERIFY_ERRORS[result.error ?? ""] ?? "Verification failed",
        attempts_remaining: result.attemptsRemaining,
      },
      { status: 400 },
    );
  }

  return NextResponse.json({
    ok: true,
    already_verified: result.alreadyVerified ?? false,
    payment_unlocked: result.paymentUnlocked ?? true,
    customer_notified: result.customerNotified ?? false,
  });
}

async function handleRequestVisitOnly(request: Request, bookingId: string) {
  const authorized = await requireAssignedWorker(request, bookingId);
  if (authorized instanceof NextResponse) return authorized;

  const result = await requestVisitOnlyCharge(authorized.supabase, {
    bookingId,
    workerId: authorized.workerId,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        message:
          result.error === "schema_unavailable"
            ? "Visit-only charging is not available until the finance migration is applied."
            : "Unable to request visit-only confirmation.",
      },
      { status: 400 },
    );
  }

  return NextResponse.json({
    ok: true,
    already_requested: result.alreadyRequested ?? false,
  });
}

async function handleConfirmCash(request: Request, bookingId: string) {
  const authorized = await requireAssignedWorker(request, bookingId);
  if (authorized instanceof NextResponse) return authorized;

  const result = await confirmCashPayment(authorized.supabase, {
    bookingId,
    workerId: authorized.workerId,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        message: CASH_ERRORS[result.error ?? ""] ?? "Confirmation failed",
      },
      { status: 400 },
    );
  }

  return NextResponse.json({
    ok: true,
    already_completed: result.alreadyCompleted ?? false,
    booking_id: result.bookingId,
    payment_status: result.paymentStatus,
    booking_status: result.bookingStatus,
  });
}

/**
 * Worker booking actions.
 * Frontend posts to /api/worker/bookings/{id}/request-completion-otp (etc).
 * Next was not registering the extra nested folders, so this [id] route
 * handles those actions via rewrite and/or trailing path segment.
 */
export async function POST(request: Request, context: RouteContext) {
  const { id: bookingId } = await context.params;

  try {
    const action = actionFromRequest(request);
    if (action === "request-completion-otp") {
      return await handleRequestCompletionOtp(request, bookingId);
    }
    if (action === "verify-completion-otp") {
      return await handleVerifyCompletionOtp(request, bookingId);
    }
    if (action === "confirm-cash") {
      return await handleConfirmCash(request, bookingId);
    }
    if (action === "request-visit-only") {
      return await handleRequestVisitOnly(request, bookingId);
    }
    return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Server error" },
      { status: 500 },
    );
  }
}
