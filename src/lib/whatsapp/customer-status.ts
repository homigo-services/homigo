/**
 * Customer-facing booking labels. These follow actual backend states.
 * Booking Accepted is used only after a worker is assigned.
 * Partner on the Way is unused: Homigo has no travelling event.
 */

import type { CustomerPreferredLanguage } from "@/lib/customers/types";

export type CustomerFacingStatus =
  | "request_received"
  | "finding_partner"
  | "booking_accepted"
  | "partner_on_the_way"
  | "service_in_progress"
  | "completed"
  | "partner_unavailable"
  | "cancelled";

const LABELS: Record<CustomerPreferredLanguage, Record<CustomerFacingStatus, string>> = {
  en: {
    request_received: "Request Received",
    finding_partner: "Finding a Service Partner",
    booking_accepted: "Booking Accepted",
    partner_on_the_way: "Partner on the Way",
    service_in_progress: "Service in Progress",
    completed: "Completed",
    partner_unavailable: "Partner Unavailable",
    cancelled: "Cancelled",
  },
  mr: {
    request_received: "विनंती मिळाली",
    finding_partner: "सेवा भागीदार शोधत आहोत",
    booking_accepted: "बुकिंग स्वीकारली",
    partner_on_the_way: "भागीदार मार्गावर आहे",
    service_in_progress: "सेवा सुरू आहे",
    completed: "पूर्ण",
    partner_unavailable: "भागीदार उपलब्ध नाही",
    cancelled: "रद्द",
  },
  hi: {
    request_received: "अनुरोध मिल गया",
    finding_partner: "सेवा साथी ढूँढ रहे हैं",
    booking_accepted: "बुकिंग स्वीकार हुई",
    partner_on_the_way: "साथी रास्ते में है",
    service_in_progress: "सेवा चल रही है",
    completed: "पूर्ण",
    partner_unavailable: "साथी उपलब्ध नहीं",
    cancelled: "रद्द",
  },
};

export function customerFacingStatus(input: {
  kind: "request" | "booking";
  status: string;
  workerId?: string | null;
}): CustomerFacingStatus {
  const status = input.status.trim().toLowerCase();
  if (status === "cancelled" || status === "canceled") return "cancelled";
  if (status === "completed") return "completed";
  if (status === "worker_not_found" || status === "no_workers") {
    return "partner_unavailable";
  }
  if (input.kind === "booking") {
    if (status === "in_progress") return "service_in_progress";
    if (status === "assigned" || Boolean(input.workerId)) return "booking_accepted";
    if (status === "pending") return "finding_partner";
    return "request_received";
  }
  if (status === "assigned") return "booking_accepted";
  if (status === "new" || status === "pending" || status === "matching") {
    return "finding_partner";
  }
  return "request_received";
}

export function customerFacingStatusLabel(
  lang: CustomerPreferredLanguage,
  input: {
    kind: "request" | "booking";
    status: string;
    workerId?: string | null;
  },
): string {
  return LABELS[lang][customerFacingStatus(input)];
}

export function findingPartnerStatusLabel(lang: CustomerPreferredLanguage): string {
  return LABELS[lang].finding_partner;
}

export function bookingAcceptedStatusLabel(lang: CustomerPreferredLanguage): string {
  return LABELS[lang].booking_accepted;
}
