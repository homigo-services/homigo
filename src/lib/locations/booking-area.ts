import { isSpecificArea } from "@/lib/whatsapp/address-validate";
import {
  isHomigoServiceAreaName,
  isHomigoServiceAreaPincode,
  isOutsideHomigoLocality,
} from "@/lib/whatsapp/pincode-validate";
import {
  findApprovedArea,
  isPendingAreaName,
  listMainAreas,
  listSubAreas,
  resolvePincode,
  submitAreaVerification,
} from "./catalog";
import { areaBlocksWorkerAssignment } from "./matching";

export function catalogCityForPincode(pincode: string): string | null {
  return resolvePincode(pincode)?.city.cityName ?? null;
}

export function bookingAreaAllowed(
  area: string,
  pincode: string,
  city: string,
): boolean {
  const name = area.trim();
  if (!name || !isHomigoServiceAreaPincode(pincode)) return false;
  if (isOutsideHomigoLocality(name)) return false;
  if (isHomigoServiceAreaName(name)) return true;
  if (findApprovedArea(pincode, name)) return true;
  if (isPendingAreaName(pincode, name)) return true;
  return Boolean(isHomigoServiceAreaName(city) && isSpecificArea(name));
}

export function assignmentHoldReason(
  area: string,
  pincode: string,
  verificationStatus?: string | null,
): "pending_verification" | null {
  if (verificationStatus === "pending" || verificationStatus === "rejected") {
    return "pending_verification";
  }
  if (areaBlocksWorkerAssignment(area, pincode)) return "pending_verification";
  return null;
}

export function submitOtherArea(input: {
  customerId?: string | null;
  pincode: string;
  enteredName: string;
  parentAreaId?: string | null;
}) {
  return submitAreaVerification(input);
}

export function mainAreasForPin(pincode: string) {
  return listMainAreas(pincode);
}

export function subAreasForParent(parentAreaId: string, pincode: string) {
  return listSubAreas(parentAreaId, pincode);
}
