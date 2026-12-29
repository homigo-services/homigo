export type AreaKind = "main" | "sub" | "society" | "colony";
export type AreaVerificationStatus = "approved" | "pending" | "rejected";

export interface LocationCity {
  id: string;
  stateName: string;
  cityName: string;
  isActive: boolean;
}

export interface LocationPincode {
  id: string;
  cityId: string;
  pincode: string;
  isActive: boolean;
  isServiceable: boolean;
}

export interface LocationArea {
  id: string;
  cityId: string;
  parentAreaId: string | null;
  name: string;
  kind: AreaKind;
  isActive: boolean;
  isServiceable: boolean;
  verificationStatus: AreaVerificationStatus;
  pincodes: string[];
  aliases?: string[];
}

export interface AreaVerificationRequest {
  id: string;
  customerId: string | null;
  serviceRequestId: string | null;
  cityId: string | null;
  pincode: string;
  enteredName: string;
  parentAreaId: string | null;
  status: "pending" | "approved" | "rejected";
  rejectionReason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface AreaVerificationAudit {
  id: string;
  requestId: string;
  action: "submitted" | "approved" | "rejected";
  actor: string;
  reason: string | null;
  createdAt: string;
}

export interface WorkerAreaApproval {
  workerId: string;
  areaId: string;
  isActive: boolean;
}
