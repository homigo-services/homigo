import type { Customer } from "@/lib/customers/types";
import { isServiceLikeLocationToken, validateBookingLocation } from "./address-validate";
import type { ConversationContext } from "./conversation-context";
import { isValidIndianPincode } from "./slots";

export interface BookingContextSnapshot {
  service: string | null;
  category: string | null;
  date: string | null;
  time_slot: string | null;
  area: string | null;
  pincode: string | null;
  full_address: string | null;
  address_source: string | null;
  customer_name: string | null;
  current_step: string;
  missing_fields: string[];
  confirmation_status: string | null;
}

export type MissingBookingField =
  | "service"
  | "area"
  | "pincode"
  | "flat"
  | "building"
  | "date"
  | "slot";

function pending(value: string | null | undefined): boolean {
  return !value?.trim() || value.trim().toLowerCase() === "pending";
}

/** Customer row plus conversation pending fragments — pending is fallback only. */
export function mergeCustomerWithContext(
  customer: Customer,
  ctx?: ConversationContext,
): Customer {
  const override = Boolean(ctx?.booking_location_active);
  const bookingArea =
    typeof ctx?.booking_area === "string" && ctx.booking_area.trim()
      ? ctx.booking_area
      : "pending";
  const profileArea = isServiceLikeLocationToken(customer.area) ? "pending" : customer.area;
  return {
    ...customer,
    area: override
      ? isServiceLikeLocationToken(bookingArea)
        ? "pending"
        : bookingArea
      : profileArea,
    pincode: override
      ? (typeof ctx?.booking_pincode === "string" && ctx.booking_pincode.trim()
          ? ctx.booking_pincode
          : "pending")
      : customer.pincode,
    address_line: override
      ? (typeof ctx?.booking_address_line === "string" && ctx.booking_address_line.trim()
          ? ctx.booking_address_line
          : "")
      : customer.address_line,
    flat_number:
      (override && typeof ctx?.booking_flat_number === "string"
        ? ctx.booking_flat_number
        : undefined) ??
      customer.flat_number ??
      (typeof ctx?.pending_flat_number === "string" ? ctx.pending_flat_number : undefined),
    building_name:
      (override && typeof ctx?.booking_building_name === "string"
        ? ctx.booking_building_name
        : undefined) ??
      customer.building_name ??
      (typeof ctx?.pending_building_name === "string" ? ctx.pending_building_name : undefined),
    city:
      (typeof ctx?.booking_city === "string" && ctx.booking_city.trim()
        ? ctx.booking_city
        : undefined) ?? customer.city,
  };
}

export function locationInputFromCustomer(
  customer: Customer,
  ctx?: ConversationContext,
) {
  const merged = mergeCustomerWithContext(customer, ctx);
  return {
    area: merged.area,
    pincode: merged.pincode,
    addressLine: merged.address_line,
    landmark: merged.landmark,
    flatNumber: merged.flat_number,
    buildingName: merged.building_name,
    city: merged.city,
  };
}

export function formatWaFieldLine(input: {
  service?: string | null;
  area?: string | null;
  pincode?: string | null;
  flat?: string | null;
  building?: string | null;
  date?: string | null;
  slot?: string | null;
}): string {
  return [
    `service=${input.service ?? ""}`,
    `area=${input.area ?? ""}`,
    `pincode=${input.pincode ?? ""}`,
    `flat=${input.flat ?? ""}`,
    `building=${input.building ?? ""}`,
    `date=${input.date ?? ""}`,
    `slot=${input.slot ?? ""}`,
  ].join(" ");
}

export function mergedBookingFieldsLine(input: {
  ctx: ConversationContext;
  customer: Customer;
}): string {
  const loc = validateBookingLocation(locationInputFromCustomer(input.customer, input.ctx));
  return formatWaFieldLine({
    service: input.ctx.service_name ? String(input.ctx.service_name) : null,
    area: loc.area,
    pincode: loc.pincode,
    flat: loc.components.flatNumber,
    building: loc.components.buildingName,
    date: input.ctx.service_date ? String(input.ctx.service_date) : null,
    slot: input.ctx.preferred_time_slot ? String(input.ctx.preferred_time_slot) : null,
  });
}

/** First-missing-field engine over customer + conversation fragments. */
export function computeMissingBookingFields(input: {
  ctx: ConversationContext;
  customer: Customer;
}): MissingBookingField[] {
  const loc = validateBookingLocation(locationInputFromCustomer(input.customer, input.ctx));
  const missing: MissingBookingField[] = [];
  if (!input.ctx.service_id) missing.push("service");
  if (loc.gaps.includes("missing_area") || loc.gaps.includes("broad_area")) {
    missing.push("area");
  }
  if (
    loc.gaps.includes("missing_pincode") ||
    loc.gaps.includes("invalid_pincode") ||
    loc.gaps.includes("not_maharashtra_pincode") ||
    loc.gaps.includes("pincode_area_mismatch") ||
    loc.gaps.includes("outside_service_area")
  ) {
    missing.push("pincode");
  }
  if (loc.gaps.includes("missing_flat")) missing.push("flat");
  if (loc.gaps.includes("missing_building")) missing.push("building");
  if (!input.ctx.service_date) missing.push("date");
  if (!input.ctx.preferred_time_slot) missing.push("slot");
  return [...new Set(missing)];
}

/** View over existing conversation + customer rows — no new tables. */
export function snapshotBookingContext(input: {
  state: string;
  ctx: ConversationContext;
  customer: Customer;
}): BookingContextSnapshot {
  const loc = validateBookingLocation(locationInputFromCustomer(input.customer, input.ctx));
  const unique = computeMissingBookingFields({
    ctx: input.ctx,
    customer: input.customer,
  });

  return {
    service: input.ctx.service_name ? String(input.ctx.service_name) : null,
    category: input.ctx.service_name ? String(input.ctx.service_name) : null,
    date: input.ctx.service_date ? String(input.ctx.service_date) : null,
    time_slot: input.ctx.preferred_time_slot
      ? String(input.ctx.preferred_time_slot)
      : null,
    area: loc.area,
    pincode: loc.pincode,
    full_address: pending(input.customer.address_line)
      ? null
      : input.customer.address_line,
    address_source: input.ctx.address_source
      ? String(input.ctx.address_source)
      : null,
    customer_name: input.customer.name || null,
    current_step: input.state,
    missing_fields: unique,
    confirmation_status:
      input.state === "rate_card_confirmation"
        ? "awaiting_confirmation"
        : input.state === "worker_assignment"
          ? "accepted"
          : null,
  };
}

export function extractedFieldsSummary(extracted: {
  serviceName?: string;
  dateIso?: string;
  slot?: { value: string } | null;
  area?: string;
  pincode?: string;
  addressLine?: string;
  houseNumber?: string;
  buildingName?: string;
  yesNo?: string;
}): Record<string, string> {
  const out: Record<string, string> = {};
  if (extracted.serviceName) out.service = extracted.serviceName;
  if (extracted.dateIso) out.date = extracted.dateIso;
  if (extracted.slot?.value) out.time_slot = extracted.slot.value;
  if (extracted.area) out.area = extracted.area;
  if (extracted.pincode && isValidIndianPincode(extracted.pincode)) {
    out.pincode = extracted.pincode;
  }
  if (extracted.addressLine) out.full_address = "present";
  if (extracted.houseNumber) out.flat = extracted.houseNumber;
  if (extracted.buildingName) out.building = extracted.buildingName;
  if (extracted.yesNo) out.yesNo = extracted.yesNo;
  return out;
}
