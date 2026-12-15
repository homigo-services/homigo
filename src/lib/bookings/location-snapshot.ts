import { parseAddressComponents } from "@/lib/whatsapp/address-validate";
import type { Customer } from "@/lib/customers/types";
import type { ServiceRequest } from "@/lib/service-requests/types";

export type BookingLocationSource =
  | "service_request"
  | "customer_profile_fallback";

export interface BookingLocationSnapshot {
  area: string | null;
  pincode: string | null;
  address: string | null;
  flat_number: string | null;
  building_name: string | null;
  landmark: string | null;
  source: BookingLocationSource;
}

function blank(value: string | null | undefined): string | null {
  const trimmed = String(value ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hasServiceRequestSnapshot(sr: ServiceRequest | null): sr is ServiceRequest {
  return Boolean(sr && (blank(sr.area) || blank(sr.pincode) || blank(sr.address)));
}

/**
 * Canonical visit location for a completed/in-flight booking.
 * When a service-request snapshot exists, customer profile must not win.
 */
export function resolveBookingLocationSnapshot(
  sr: ServiceRequest | null,
  customer: Customer | null,
): BookingLocationSnapshot {
  if (hasServiceRequestSnapshot(sr)) {
    const parsed = parseAddressComponents({
      area: sr.area,
      pincode: sr.pincode,
      addressLine: sr.address,
    });
    return {
      area: blank(sr.area),
      pincode: blank(sr.pincode),
      address: blank(sr.address),
      flat_number: parsed.flatNumber,
      building_name: parsed.buildingName,
      landmark: parsed.landmark,
      source: "service_request",
    };
  }

  const parsed = parseAddressComponents({
    area: customer?.area,
    pincode: customer?.pincode,
    addressLine: customer?.address_line,
    flatNumber: customer?.flat_number,
    buildingName: customer?.building_name,
    landmark: customer?.landmark,
  });
  return {
    area: blank(customer?.area),
    pincode: blank(customer?.pincode),
    address: blank(customer?.address_line),
    flat_number: parsed.flatNumber ?? blank(customer?.flat_number),
    building_name: parsed.buildingName ?? blank(customer?.building_name),
    landmark: parsed.landmark ?? blank(customer?.landmark),
    source: "customer_profile_fallback",
  };
}

export function displayRecorded(value: string | null | undefined): string {
  return blank(value) ?? "Not recorded";
}
