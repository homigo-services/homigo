import { NextResponse } from "next/server";
import { requireAdminApiAccess, resolveAdminActorId } from "@/lib/auth/admin-session";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import { isUiFixtureMode } from "@/lib/dev/ui-fixture";
import {
  recordHomigoPayout,
  recordManualCashSettlement,
  reviewWorkerSettlement,
} from "@/lib/finance/settlements";
import { DEFAULT_FINANCE_SETTINGS } from "@/lib/finance/types";
import { loadFinanceSettings } from "@/lib/finance/settings";
import { loadAdminFinanceCentre } from "@/lib/finance/wallet";
import { buildFinanceReconciliation } from "@/lib/finance/reconciliation";
import { parseFinanceFilters } from "@/lib/finance/filters";
import { loadAdminFinanceDashboard } from "@/lib/finance/reporting";
import {
  applyFinanceAdjustment,
  failWorkerPayout,
  refundBookingCollection,
} from "@/lib/finance/adjustments";
import type { FinanceDirection } from "@/lib/finance/types";
import {
  adminCanAccessProofPath,
  createFinanceProofUrl,
  uploadFinanceProof,
} from "@/lib/finance/proofs";
import type { SettlementMethod } from "@/lib/finance/types";

export async function GET(request: Request) {
  if (isUiFixtureMode()) {
    return NextResponse.json({
      ok: true,
      settings: DEFAULT_FINANCE_SETTINGS,
      summary: {
        cash_commission_outstanding: 0,
        online_earnings_payable: 0,
        overdue_cash_commission: 0,
        pending_submissions: 0,
        pending_payouts: 0,
        settlements_completed_today: 0,
        settlements_completed_month: 0,
      },
      workers: [],
      settlements: [],
      submissions: [],
      payouts: [],
      snapshots: [],
      rules: [],
      restrictions: [],
      reconciliation: { issues: [], snapshot_count: 0 },
      dashboard: {
        total_customer_collections: 0,
        total_cash_collections: 0,
        total_online_collections: 0,
        homigo_commission_earned: 0,
        worker_cash_outstanding: 0,
        worker_online_payable: 0,
        pending_cash_settlements: 0,
        pending_online_payouts: 0,
        completed_settlements: 0,
        refunds_and_adjustments: 0,
      },
      services: [],
      schema_unavailable: false,
      fixture: true,
    });
  }
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;
  const supabase = createSupabaseServiceClient();
  const url = new URL(request.url);
  const proofPath = url.searchParams.get("proof_path");
  if (proofPath) {
    if (!adminCanAccessProofPath(proofPath)) {
      return NextResponse.json({ ok: false, error: "proof_path_forbidden" }, { status: 403 });
    }
    const signed = await createFinanceProofUrl(supabase, proofPath);
    return NextResponse.json({ ok: Boolean(signed), url: signed });
  }

  const centre = await loadAdminFinanceCentre(supabase);
  if ("error" in centre && centre.schema_unavailable) {
    return NextResponse.json({
      ok: true,
      settings: DEFAULT_FINANCE_SETTINGS,
      settlements: [],
      schema_unavailable: true,
      rules: [],
      restrictions: [],
      workers: [],
      submissions: [],
      payouts: [],
      summary: {},
      reconciliation: { issues: [] },
      dashboard: {},
      services: [],
    });
  }
  const reconciliation = await buildFinanceReconciliation(supabase);
  const dashboard = await loadAdminFinanceDashboard(supabase, parseFinanceFilters(url));
  return NextResponse.json({
    ok: true,
    ...centre,
    reconciliation,
    dashboard: "dashboard" in dashboard ? dashboard.dashboard : {},
    services: "services" in dashboard ? dashboard.services : [],
    filters: "filters" in dashboard ? dashboard.filters : null,
  });
}

export async function POST(request: Request) {
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;
  const adminId = await resolveAdminActorId(request);
  if (!adminId) {
    return NextResponse.json({ ok: false, error: "not_authenticated" }, { status: 401 });
  }
  const supabase = createSupabaseServiceClient();
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ ok: false, error: "file_required" }, { status: 400 });
    }
    const uploaded = await uploadFinanceProof(supabase, {
      ownerType: "admin",
      ownerId: adminId,
      fileName: file.name,
      bytes: Buffer.from(await file.arrayBuffer()),
      mimeType: file.type || "application/octet-stream",
    });
    return NextResponse.json(uploaded, { status: uploaded.ok ? 200 : 400 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    settlement_id?: string;
    worker_id?: string;
    note?: string;
    service_id?: string;
    commission_percent?: number;
    amount?: number;
    method?: SettlementMethod;
    transaction_ref?: string;
    proof_path?: string;
    visit_charge_amount?: number;
    visit_commission_amount?: number;
    visit_worker_earning?: number;
    grace_period_hours?: number;
    settlement_timezone?: string;
    approved_payout_methods?: string[];
    booking_id?: string;
    reason?: string;
    idempotency_key?: string;
    direction?: FinanceDirection;
    effect?: "increase" | "reverse";
    payout_id?: string;
  };

  if (body.action === "verify" || body.action === "reject") {
    const result = await reviewWorkerSettlement(supabase, {
      settlementId: String(body.settlement_id ?? ""),
      approve: body.action === "verify",
      adminId,
      note: body.note ?? null,
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  if (body.action === "record_payout") {
    const result = await recordHomigoPayout(supabase, {
      workerId: String(body.worker_id ?? ""),
      settlementId: String(body.settlement_id ?? ""),
      amount: Number(body.amount ?? 0),
      method: (body.method ?? "upi") as SettlementMethod,
      transactionRef: String(body.transaction_ref ?? ""),
      adminId,
      proofPath: body.proof_path ?? null,
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  if (body.action === "refund") {
    if (!body.idempotency_key) {
      return NextResponse.json({ ok: false, error: "idempotency_key_required" }, { status: 400 });
    }
    const result = await refundBookingCollection(supabase, {
      bookingId: String(body.booking_id ?? ""),
      amount: Number(body.amount ?? 0),
      reason: String(body.reason ?? body.note ?? ""),
      adminId,
      idempotencyKey: String(body.idempotency_key),
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  if (body.action === "adjust") {
    if (!body.idempotency_key) {
      return NextResponse.json({ ok: false, error: "idempotency_key_required" }, { status: 400 });
    }
    const result = await applyFinanceAdjustment(supabase, {
      workerId: String(body.worker_id ?? ""),
      bookingId: body.booking_id ?? null,
      settlementId: body.settlement_id ?? null,
      direction: (body.direction ?? "worker_owes_homigo") as FinanceDirection,
      amount: Number(body.amount ?? 0),
      reason: String(body.reason ?? body.note ?? ""),
      adminId,
      idempotencyKey: String(body.idempotency_key),
      effect: body.effect === "reverse" ? "reverse" : "increase",
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  if (body.action === "fail_payout") {
    const result = await failWorkerPayout(supabase, {
      payoutId: String(body.payout_id ?? ""),
      reason: String(body.reason ?? body.note ?? ""),
      adminId,
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  if (body.action === "manual_settlement") {
    const result = await recordManualCashSettlement(supabase, {
      settlementId: String(body.settlement_id ?? ""),
      amount: Number(body.amount ?? 0),
      method: (body.method ?? "upi") as SettlementMethod,
      transactionRef: String(body.transaction_ref ?? ""),
      adminId,
      note: String(body.note ?? ""),
      proofPath: body.proof_path ?? null,
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  if (body.action === "set_rule") {
    const serviceId = String(body.service_id ?? "");
    const percent = Number(body.commission_percent);
    if (!serviceId || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      return NextResponse.json({ ok: false, error: "invalid_rule" }, { status: 400 });
    }
    const now = new Date().toISOString();
    await supabase
      .from("service_commission_rules")
      .update({ effective_to: now, is_active: false })
      .eq("service_id", serviceId)
      .eq("is_active", true)
      .is("effective_to", null);
    const { data, error } = await supabase
      .from("service_commission_rules")
      .insert({
        service_id: serviceId,
        commission_percent: percent,
        effective_from: now,
        is_active: true,
        notes: "Admin updated commission rule",
      })
      .select("*")
      .maybeSingle();
    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    await supabase.from("finance_audit_logs").insert({
      actor_type: "admin",
      actor_id: adminId,
      action: "commission_rule_updated",
      entity_type: "service",
      entity_id: serviceId,
      after_json: { commission_percent: percent },
    });
    return NextResponse.json({ ok: true, rule: data });
  }

  if (body.action === "set_settings") {
    const current = await loadFinanceSettings(supabase);
    const requestedMethods = Array.isArray(body.approved_payout_methods)
      ? body.approved_payout_methods.map((item) => String(item).toLowerCase())
      : (current.approved_payout_methods ?? ["upi", "bank_transfer"]);
    const approved = [...new Set(requestedMethods.filter((item) => item === "upi" || item === "bank_transfer"))];
    const next = {
      visit_charge_amount: Number(body.visit_charge_amount ?? current.visit_charge_amount),
      visit_commission_amount: Number(body.visit_commission_amount ?? current.visit_commission_amount),
      visit_worker_earning: Number(body.visit_worker_earning ?? current.visit_worker_earning),
      grace_period_hours: Number(body.grace_period_hours ?? current.grace_period_hours),
      settlement_timezone: String(body.settlement_timezone ?? current.settlement_timezone),
      approved_payout_methods: approved,
      updated_at: new Date().toISOString(),
    };
    if (next.visit_commission_amount + next.visit_worker_earning !== next.visit_charge_amount) {
      return NextResponse.json({ ok: false, error: "visit_split_mismatch" }, { status: 400 });
    }
    const { error } = await supabase.from("finance_settings").update(next).eq("id", 1);
    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    await supabase.from("finance_settings_versions").insert({
      settings_json: next,
      changed_by: adminId,
    });
    await supabase.from("finance_audit_logs").insert({
      actor_type: "admin",
      actor_id: adminId,
      action: "finance_settings_updated",
      entity_type: "finance_settings",
      after_json: next,
    });
    return NextResponse.json({ ok: true, settings: next });
  }

  return NextResponse.json({ ok: false, error: "unknown_action" }, { status: 400 });
}
