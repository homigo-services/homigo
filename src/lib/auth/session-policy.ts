import {
  getSessionAbsoluteTimeoutMs,
  getSessionIdleTimeoutMs,
} from "./session-config";

export type SessionExpiryReason = "missing" | "revoked" | "idle" | "absolute";

export interface SessionTimestamps {
  createdAt: string | Date;
  lastActivityAt: string | Date | null | undefined;
  revokedAt?: string | Date | null;
  now?: Date;
}

export type SessionEvaluation =
  | { ok: true }
  | { ok: false; reason: SessionExpiryReason };

function toTime(value: string | Date | null | undefined): number | null {
  if (value == null) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

export function evaluateSession(input: SessionTimestamps): SessionEvaluation {
  if (input.revokedAt) {
    return { ok: false, reason: "revoked" };
  }

  const createdAt = toTime(input.createdAt);
  if (createdAt == null) {
    return { ok: false, reason: "missing" };
  }

  const now = input.now?.getTime() ?? Date.now();
  const lastActivityAt = toTime(input.lastActivityAt) ?? createdAt;

  if (now - createdAt >= getSessionAbsoluteTimeoutMs()) {
    return { ok: false, reason: "absolute" };
  }

  if (now - lastActivityAt >= getSessionIdleTimeoutMs()) {
    return { ok: false, reason: "idle" };
  }

  return { ok: true };
}

export function isExpiredSessionReason(
  reason: SessionExpiryReason,
): reason is "idle" | "absolute" {
  return reason === "idle" || reason === "absolute";
}
