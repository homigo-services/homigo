/**
 * Local location catalog. Seeded with Palghar city, PIN 401404, and the
 * agreed Palghar localities. Hosted Supabase is not written by this module.
 */

import type {
  AreaKind,
  AreaVerificationAudit,
  AreaVerificationRequest,
  LocationArea,
  LocationCity,
  LocationPincode,
  WorkerAreaApproval,
} from "./types";

function key(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function id(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

const cities: LocationCity[] = [];
const pincodes: LocationPincode[] = [];
const areas: LocationArea[] = [];
const requests: AreaVerificationRequest[] = [];
const audits: AreaVerificationAudit[] = [];
const workerApprovals: WorkerAreaApproval[] = [];

export function resetLocationCatalog(): void {
  cities.length = 0;
  pincodes.length = 0;
  areas.length = 0;
  requests.length = 0;
  audits.length = 0;
  workerApprovals.length = 0;
  seedPalgharCity();
}

export const PALGHAR_LOCALITIES: Array<{
  id: string;
  name: string;
  aliases: string[];
}> = [
  { id: "area-palghar-west", name: "Palghar West", aliases: ["Palghar West"] },
  { id: "area-palghar-east", name: "Palghar East", aliases: ["Palghar East"] },
  { id: "area-alyali", name: "Alyali", aliases: ["Alyali"] },
  { id: "area-tembhode", name: "Tembhode", aliases: ["Tembhode"] },
  {
    id: "area-vevur",
    name: "Vevur / Vevoor",
    aliases: ["Vevur", "Vevoor", "Vevur / Vevoor"],
  },
  {
    id: "area-navli",
    name: "Navli / Navali",
    aliases: ["Navli", "Navali", "Navli / Navali"],
  },
  {
    id: "area-lokmanya-nagar",
    name: "Lokmanya Nagar",
    aliases: ["Lokmanya Nagar"],
  },
  { id: "area-gothanpur", name: "Gothanpur", aliases: ["Gothanpur"] },
  { id: "area-gholvira", name: "Gholvira", aliases: ["Gholvira"] },
];

function areaMatchesName(area: LocationArea, name: string): boolean {
  const wanted = key(name);
  if (key(area.name) === wanted) return true;
  return (area.aliases ?? []).some((alias) => key(alias) === wanted);
}

export function seedPalgharCity(): void {
  let city = cities.find((row) => key(row.cityName) === "palghar");
  if (!city) {
    city = {
      id: "city-palghar",
      stateName: "Maharashtra",
      cityName: "Palghar",
      isActive: true,
    };
    cities.push(city);
  }
  if (!pincodes.some((row) => row.pincode === "401404")) {
    pincodes.push({
      id: "pin-401404",
      cityId: city.id,
      pincode: "401404",
      isActive: true,
      isServiceable: true,
    });
  }
  for (const locality of PALGHAR_LOCALITIES) {
    const existing = areas.find(
      (area) =>
        area.id === locality.id ||
        (area.cityId === city.id &&
          area.parentAreaId === null &&
          areaMatchesName(area, locality.name)),
    );
    if (existing) {
      if (!existing.pincodes.includes("401404"))
        existing.pincodes.push("401404");
      existing.aliases = [
        ...new Set([...(existing.aliases ?? []), ...locality.aliases]),
      ];
      continue;
    }
    areas.push({
      id: locality.id,
      cityId: city.id,
      parentAreaId: null,
      name: locality.name,
      kind: "main",
      isActive: true,
      isServiceable: true,
      verificationStatus: "approved",
      pincodes: ["401404"],
      aliases: [...locality.aliases],
    });
  }
}

seedPalgharCity();

export function listCities(): LocationCity[] {
  return cities.filter((city) => city.isActive);
}

export function resolvePincode(pincode: string): {
  city: LocationCity;
  pin: LocationPincode;
} | null {
  const pin = pincodes.find(
    (row) =>
      row.pincode === pincode.trim() && row.isActive && row.isServiceable,
  );
  if (!pin) return null;
  const city = cities.find((row) => row.id === pin.cityId && row.isActive);
  if (!city) return null;
  return { city, pin };
}

export function addCity(stateName: string, cityName: string): LocationCity {
  const existing = cities.find(
    (city) =>
      key(city.stateName) === key(stateName) &&
      key(city.cityName) === key(cityName),
  );
  if (existing) return existing;
  const city: LocationCity = {
    id: id("city"),
    stateName: stateName.trim(),
    cityName: cityName.trim(),
    isActive: true,
  };
  cities.push(city);
  return city;
}

export function addPincode(
  cityId: string,
  pincode: string,
  serviceable = false,
): LocationPincode {
  const existing = pincodes.find((row) => row.pincode === pincode.trim());
  if (existing) return existing;
  const row: LocationPincode = {
    id: id("pin"),
    cityId,
    pincode: pincode.trim(),
    isActive: true,
    isServiceable: serviceable,
  };
  pincodes.push(row);
  return row;
}

export function addArea(input: {
  cityId: string;
  name: string;
  kind?: AreaKind;
  parentAreaId?: string | null;
  pincode: string;
  serviceable?: boolean;
}): LocationArea {
  const parentAreaId = input.parentAreaId ?? null;
  const existing = areas.find(
    (area) =>
      area.cityId === input.cityId &&
      area.parentAreaId === parentAreaId &&
      areaMatchesName(area, input.name),
  );
  if (existing) {
    if (!existing.pincodes.includes(input.pincode))
      existing.pincodes.push(input.pincode);
    return existing;
  }
  const area: LocationArea = {
    id: id("area"),
    cityId: input.cityId,
    parentAreaId,
    name: input.name.trim(),
    kind: input.kind ?? (parentAreaId ? "sub" : "main"),
    isActive: true,
    isServiceable: input.serviceable ?? true,
    verificationStatus: "approved",
    pincodes: [input.pincode],
  };
  areas.push(area);
  return area;
}

export function updateArea(
  areaId: string,
  patch: Partial<
    Pick<LocationArea, "name" | "isActive" | "isServiceable" | "kind">
  >,
): LocationArea | null {
  const area = areas.find((row) => row.id === areaId);
  if (!area) return null;
  if (patch.name) area.name = patch.name.trim();
  if (patch.isActive !== undefined) area.isActive = patch.isActive;
  if (patch.isServiceable !== undefined)
    area.isServiceable = patch.isServiceable;
  if (patch.kind) area.kind = patch.kind;
  return area;
}

export function listMainAreas(pincode: string): LocationArea[] {
  return areas.filter(
    (area) =>
      area.parentAreaId === null &&
      area.isActive &&
      area.verificationStatus === "approved" &&
      area.pincodes.includes(pincode),
  );
}

export function listSubAreas(
  parentAreaId: string,
  pincode: string,
): LocationArea[] {
  return areas.filter(
    (area) =>
      area.parentAreaId === parentAreaId &&
      area.isActive &&
      area.verificationStatus === "approved" &&
      area.pincodes.includes(pincode),
  );
}

export function findApprovedArea(
  pincode: string,
  name: string,
): LocationArea | null {
  return (
    areas.find(
      (area) =>
        area.isActive &&
        area.verificationStatus === "approved" &&
        area.isServiceable &&
        area.pincodes.includes(pincode) &&
        areaMatchesName(area, name),
    ) ?? null
  );
}

export function submitAreaVerification(input: {
  customerId?: string | null;
  pincode: string;
  enteredName: string;
  parentAreaId?: string | null;
}): AreaVerificationRequest {
  const existing = requests.find(
    (row) =>
      row.status === "pending" &&
      row.pincode === input.pincode &&
      key(row.enteredName) === key(input.enteredName) &&
      (row.customerId ?? null) === (input.customerId ?? null),
  );
  if (existing) return existing;
  const resolved = resolvePincode(input.pincode);
  const request: AreaVerificationRequest = {
    id: id("avr"),
    customerId: input.customerId ?? null,
    serviceRequestId: null,
    cityId: resolved?.city.id ?? null,
    pincode: input.pincode,
    enteredName: input.enteredName.trim(),
    parentAreaId: input.parentAreaId ?? null,
    status: "pending",
    rejectionReason: null,
    reviewedBy: null,
    reviewedAt: null,
    createdAt: new Date().toISOString(),
  };
  requests.push(request);
  audits.push({
    id: id("audit"),
    requestId: request.id,
    action: "submitted",
    actor: input.customerId ?? "customer",
    reason: null,
    createdAt: request.createdAt,
  });
  return request;
}

export function attachRequestToServiceRequest(
  requestId: string,
  serviceRequestId: string,
): void {
  const request = requests.find((row) => row.id === requestId);
  if (request) request.serviceRequestId = serviceRequestId;
}

export function listPendingAreaRequests(): AreaVerificationRequest[] {
  return requests.filter((row) => row.status === "pending");
}

export function listAreaRequests(): AreaVerificationRequest[] {
  return [...requests];
}

export function listAreaAudit(requestId?: string): AreaVerificationAudit[] {
  return requestId
    ? audits.filter((row) => row.requestId === requestId)
    : [...audits];
}

export function reviewAreaRequest(input: {
  requestId: string;
  decision: "approved" | "rejected";
  actor: string;
  reason?: string;
  serviceable?: boolean;
}): AreaVerificationRequest | null {
  const request = requests.find((row) => row.id === input.requestId);
  if (!request || request.status !== "pending") return null;
  if (input.decision === "rejected" && !input.reason?.trim()) return null;
  request.status = input.decision;
  request.reviewedBy = input.actor;
  request.reviewedAt = new Date().toISOString();
  request.rejectionReason =
    input.decision === "rejected" ? String(input.reason ?? "").trim() : null;
  if (input.decision === "approved" && request.cityId) {
    addArea({
      cityId: request.cityId,
      name: request.enteredName,
      parentAreaId: request.parentAreaId,
      pincode: request.pincode,
      serviceable: input.serviceable ?? true,
    });
  }
  audits.push({
    id: id("audit"),
    requestId: request.id,
    action: input.decision,
    actor: input.actor,
    reason: request.rejectionReason,
    createdAt: request.reviewedAt,
  });
  return request;
}

export function approveWorkerArea(
  workerId: string,
  areaId: string,
): WorkerAreaApproval {
  const existing = workerApprovals.find(
    (row) => row.workerId === workerId && row.areaId === areaId,
  );
  if (existing) {
    existing.isActive = true;
    return existing;
  }
  const row = { workerId, areaId, isActive: true };
  workerApprovals.push(row);
  return row;
}

export function listWorkerAreaApprovals(): WorkerAreaApproval[] {
  return workerApprovals.filter((row) => row.isActive);
}

export function areaApprovalsConfigured(
  areaName: string,
  pincode: string,
): boolean {
  const area = findApprovedArea(pincode, areaName);
  if (!area) return false;
  return workerApprovals.some((row) => row.isActive && row.areaId === area.id);
}

export function workerApprovedForArea(
  workerId: string,
  areaName: string,
  pincode: string,
): boolean {
  const area = findApprovedArea(pincode, areaName);
  if (!area) return false;
  return workerApprovals.some(
    (row) =>
      row.isActive && row.workerId === workerId && row.areaId === area.id,
  );
}

export function isPendingAreaName(pincode: string, name: string): boolean {
  return requests.some(
    (row) =>
      row.status === "pending" &&
      row.pincode === pincode &&
      key(row.enteredName) === key(name),
  );
}

export function snapshotCatalog() {
  return {
    cities: [...cities],
    pincodes: [...pincodes],
    areas: [...areas],
    requests: [...requests],
    audits: [...audits],
    workerApprovals: [...workerApprovals],
  };
}
