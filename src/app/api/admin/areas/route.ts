import { NextResponse } from "next/server";
import { requireAdminApiAccess } from "@/lib/auth/admin-session";
import {
  addArea,
  addCity,
  addPincode,
  approveWorkerArea,
  listAreaAudit,
  listAreaRequests,
  listCities,
  listPendingAreaRequests,
  listWorkerAreaApprovals,
  reviewAreaRequest,
  snapshotCatalog,
  updateArea,
} from "@/lib/locations/catalog";

export async function GET(request: Request) {
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;
  const catalog = snapshotCatalog();
  return NextResponse.json({
    success: true,
    persistence: "local-memory",
    hostedWrites: false,
    cities: listCities(),
    pincodes: catalog.pincodes,
    areas: catalog.areas,
    pending: listPendingAreaRequests(),
    requests: listAreaRequests(),
    audit: listAreaAudit(),
    workerApprovals: listWorkerAreaApprovals(),
  });
}

export async function POST(request: Request) {
  const denied = await requireAdminApiAccess(request);
  if (denied) return denied;

  const body = (await request.json()) as {
    action?: string;
    stateName?: string;
    cityName?: string;
    cityId?: string;
    pincode?: string;
    areaName?: string;
    parentAreaId?: string | null;
    areaId?: string;
    requestId?: string;
    reason?: string;
    workerId?: string;
    serviceable?: boolean;
    active?: boolean;
  };

  if (body.action === "add_city" && body.stateName && body.cityName) {
    return NextResponse.json({
      success: true,
      city: addCity(body.stateName, body.cityName),
    });
  }
  if (body.action === "add_pincode" && body.cityId && body.pincode) {
    return NextResponse.json({
      success: true,
      pincode: addPincode(body.cityId, body.pincode, body.serviceable ?? false),
    });
  }
  if (
    body.action === "add_area" &&
    body.cityId &&
    body.areaName &&
    body.pincode
  ) {
    return NextResponse.json({
      success: true,
      area: addArea({
        cityId: body.cityId,
        name: body.areaName,
        parentAreaId: body.parentAreaId,
        pincode: body.pincode,
        serviceable: body.serviceable ?? true,
      }),
    });
  }
  if (body.action === "update_area" && body.areaId) {
    const area = updateArea(body.areaId, {
      name: body.areaName,
      isActive: body.active,
      isServiceable: body.serviceable,
    });
    if (!area) {
      return NextResponse.json(
        { success: false, message: "Area not found" },
        { status: 404 },
      );
    }
    return NextResponse.json({ success: true, area });
  }
  if (body.action === "approve" && body.requestId) {
    const reviewed = reviewAreaRequest({
      requestId: body.requestId,
      decision: "approved",
      actor: "admin",
      serviceable: body.serviceable ?? true,
    });
    if (!reviewed) {
      return NextResponse.json(
        { success: false, message: "Request cannot be approved" },
        { status: 400 },
      );
    }
    return NextResponse.json({
      success: true,
      request: reviewed,
      audit: listAreaAudit(reviewed.id),
    });
  }
  if (body.action === "reject" && body.requestId) {
    const reviewed = reviewAreaRequest({
      requestId: body.requestId,
      decision: "rejected",
      actor: "admin",
      reason: body.reason,
    });
    if (!reviewed) {
      return NextResponse.json(
        {
          success: false,
          message: "Rejection requires a pending request and a reason",
        },
        { status: 400 },
      );
    }
    return NextResponse.json({
      success: true,
      request: reviewed,
      audit: listAreaAudit(reviewed.id),
    });
  }
  if (body.action === "approve_worker_area" && body.workerId && body.areaId) {
    return NextResponse.json({
      success: true,
      approval: approveWorkerArea(body.workerId, body.areaId),
    });
  }

  return NextResponse.json(
    { success: false, message: "Unknown area action" },
    { status: 400 },
  );
}
