/**
 * Meta status webhooks. `sent` means Meta accepted the message, not that the
 * phone received it. An offline handset stays accepted until Meta reports
 * delivered, read, or failed. This does not send a second message.
 */

export type DeliveryRank = "none" | "accepted" | "delivered" | "read" | "failed";

export interface StoredDelivery {
  status?: string | null;
  errorMessage?: string | null;
}

export interface IncomingDelivery {
  status: string;
  timestamp?: string | null;
  errorCode?: string | null;
}

export interface DeliveryUpdate {
  status: "sent" | "failed";
  errorMessage: string;
  failedAt: string | null;
}

const SUCCESS_RANK: Record<string, DeliveryRank> = {
  sent: "accepted",
  accepted: "accepted",
  delivered: "delivered",
  read: "read",
};

function rankWeight(rank: DeliveryRank): number {
  switch (rank) {
    case "read":
      return 4;
    case "delivered":
      return 3;
    case "accepted":
      return 2;
    case "failed":
      return 1;
    default:
      return 0;
  }
}

export function readStoredDelivery(row: StoredDelivery): {
  rank: DeliveryRank;
  timestamp: number;
} {
  const message = String(row.errorMessage ?? "");
  const match = /^meta:(accepted|delivered|read|failed):(\d+)/.exec(message);
  if (match) {
    const kind = match[1];
    const timestamp = Number(match[2]) || 0;
    if (kind === "failed") return { rank: "failed", timestamp };
    if (kind === "read") return { rank: "read", timestamp };
    if (kind === "delivered") return { rank: "delivered", timestamp };
    return { rank: "accepted", timestamp };
  }
  if (message === "mocked" || message.startsWith("mock")) {
    return { rank: "none", timestamp: 0 };
  }
  if (String(row.status ?? "") === "failed") return { rank: "failed", timestamp: 0 };
  if (String(row.status ?? "") === "sent") return { rank: "accepted", timestamp: 0 };
  return { rank: "none", timestamp: 0 };
}

/** Returns null when the event must not change the stored row. */
export function decideDeliveryUpdate(
  current: StoredDelivery,
  incoming: IncomingDelivery,
): DeliveryUpdate | null {
  const normalized = incoming.status.trim().toLowerCase();
  const incomingRank: DeliveryRank =
    normalized === "failed" ? "failed" : (SUCCESS_RANK[normalized] ?? "none");
  if (incomingRank === "none") return null;

  const stored = readStoredDelivery(current);
  if (stored.rank === "none" && String(current.errorMessage ?? "") === "mocked") return null;

  const incomingTs = Number(incoming.timestamp ?? "") || 0;
  if (stored.timestamp && incomingTs && incomingTs < stored.timestamp) return null;

  if (stored.rank === "read" && incomingRank !== "read") return null;
  if (stored.rank === "delivered" && (incomingRank === "accepted" || incomingRank === "failed")) {
    return null;
  }
  if (stored.rank === incomingRank && stored.timestamp === incomingTs && stored.timestamp !== 0) {
    return null;
  }
  if (
    stored.rank === incomingRank &&
    rankWeight(stored.rank) >= rankWeight(incomingRank) &&
    !incomingTs
  ) {
    return null;
  }

  const stamp = incomingTs || stored.timestamp || 0;
  if (incomingRank === "failed") {
    const code = String(incoming.errorCode ?? "unknown").replace(/[^\d]/g, "") || "unknown";
    return {
      status: "failed",
      errorMessage: `meta:failed:${stamp}:${code}`,
      failedAt: stamp ? new Date(stamp * 1000).toISOString() : new Date().toISOString(),
    };
  }

  const label = incomingRank === "read" ? "read" : incomingRank === "delivered" ? "delivered" : "accepted";
  return {
    status: "sent",
    errorMessage: `meta:${label}:${stamp}`,
    failedAt: null,
  };
}

export interface ParsedDeliveryStatus {
  id: string;
  status: string;
  timestamp: string;
  errorCode: string | null;
}

export function parseDeliveryStatuses(statuses: unknown[]): ParsedDeliveryStatus[] {
  const parsed: ParsedDeliveryStatus[] = [];
  for (const item of statuses) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = String(row.id ?? "").trim();
    const status = String(row.status ?? "").trim().toLowerCase();
    if (!id || !status) continue;
    const errors = Array.isArray(row.errors) ? row.errors : [];
    const first = errors[0] as Record<string, unknown> | undefined;
    const errorCode = first?.code != null ? String(first.code) : null;
    parsed.push({
      id,
      status,
      timestamp: String(row.timestamp ?? ""),
      errorCode,
    });
  }
  return parsed;
}
