import {
  areaApprovalsConfigured,
  findApprovedArea,
  isPendingAreaName,
  resolvePincode,
  workerApprovedForArea,
} from "./catalog";

function locationKey(value: string | null | undefined): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function areaBlocksWorkerAssignment(
  area: string,
  pincode: string,
): boolean {
  if (isPendingAreaName(pincode, area)) return true;
  const approved = findApprovedArea(pincode, area);
  if (approved && !approved.isServiceable) return true;
  return false;
}

function workerCoversApprovedCityLocality(
  workerArea: string,
  customerArea: string,
  customerPin: string,
): boolean {
  const resolved = resolvePincode(customerPin);
  if (!resolved) return false;
  if (!findApprovedArea(customerPin, customerArea)) return false;
  return workerArea === locationKey(resolved.city.cityName);
}

/**
 * Worker assignment rules:
 * - Pending or unserviceable areas never match.
 * - If worker-area approvals exist for the area, only approved workers match.
 * - Otherwise both PIN and area must match exactly. PIN alone is never enough.
 * - A worker registered to the PIN city may also cover an approved locality
 *   of that same city and PIN. A locality worker still matches only that locality.
 */
export function workerEligibleForBookingArea(
  worker: { id?: string; area?: string | null; pincode?: string | null },
  customer: { area: string; pincode: string },
): boolean {
  if (areaBlocksWorkerAssignment(customer.area, customer.pincode)) return false;
  if (areaApprovalsConfigured(customer.area, customer.pincode)) {
    return (
      Boolean(worker.id) &&
      workerApprovedForArea(String(worker.id), customer.area, customer.pincode)
    );
  }
  const workerPin = String(worker.pincode ?? "").trim();
  const customerPin = String(customer.pincode ?? "").trim();
  const workerArea = locationKey(worker.area);
  const customerArea = locationKey(customer.area);
  if (
    !workerPin ||
    !customerPin ||
    workerPin !== customerPin ||
    !workerArea ||
    !customerArea
  ) {
    return false;
  }
  if (workerArea === customerArea) return true;
  return workerCoversApprovedCityLocality(
    workerArea,
    customer.area,
    customerPin,
  );
}
