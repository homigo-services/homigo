import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export const WEBHOOK_LEASE_SECONDS = 45;

export class WebhookOwnershipLost extends Error {
  constructor() {
    super("webhook_ownership_lost");
    this.name = "WebhookOwnershipLost";
  }
}

/** Database/PostgREST failure. This is not a lost claim token. */
export class WebhookRpcError extends Error {
  readonly code: string | null;
  readonly details: string | null;
  readonly hint: string | null;

  constructor(error: {
    message?: string;
    code?: string;
    details?: string | null;
    hint?: string | null;
  }) {
    super(error.message || "webhook rpc failed");
    this.name = "WebhookRpcError";
    this.code = error.code ?? null;
    this.details = error.details ?? null;
    this.hint = error.hint ?? null;
  }
}

/** Drop phones, JWTs, and UUID claim tokens before a log line. */
export function sanitizeWebhookLog(value: string): string {
  return value
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, "[redacted]")
    .replace(/bearer\s+\S+/gi, "bearer [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\b\d{8,}\b/g, "[redacted]")
    .slice(0, 300);
}

export function logWebhookRpcFailure(messageId: string, error: WebhookRpcError): void {
  console.error("[whatsapp] rpc failed", {
    messageId,
    code: error.code,
    message: sanitizeWebhookLog(error.message),
    details: sanitizeWebhookLog(error.details ?? ""),
    hint: sanitizeWebhookLog(error.hint ?? ""),
  });
}

type LeaseContext = {
  supabase: SupabaseClient;
  messageId: string;
  token: string;
  lost: boolean;
  ambiguous: boolean;
};

const leaseStorage = new AsyncLocalStorage<LeaseContext>();

export function isWebhookRpcMissing(message: string): boolean {
  return /schema cache|does not exist|could not find the function/i.test(message);
}

export function currentWebhookLease(): LeaseContext | null {
  return leaseStorage.getStore() ?? null;
}

export async function claimWebhookLease(
  supabase: SupabaseClient,
  input: {
    messageId: string;
    eventType?: string;
    whatsappMobile?: string;
    payloadHash?: string;
  },
): Promise<
  | {
      handled: true;
      claimed: boolean;
      duplicate: boolean;
      busy: boolean;
      pending: boolean;
      token: string | null;
      error: string | null;
    }
  | { handled: false }
> {
  if (typeof supabase.rpc !== "function") return { handled: false };
  const token = randomUUID();
  const { data, error } = await supabase.rpc("claim_whatsapp_webhook_event", {
    p_message_id: input.messageId,
    p_token: token,
    p_now: new Date().toISOString(),
    p_lease_seconds: WEBHOOK_LEASE_SECONDS,
    p_event_type: input.eventType ?? "message",
    p_mobile: input.whatsappMobile ?? null,
    p_payload_hash: input.payloadHash ?? null,
  });
  if (error) {
    if (isWebhookRpcMissing(error.message)) return { handled: false };
    return {
      handled: true,
      claimed: false,
      duplicate: false,
      busy: false,
      pending: false,
      token: null,
      error: error.message,
    };
  }
  const result = String((data as { result?: string } | null)?.result ?? "");
  if (result === "claimed" || result === "reclaimed") {
    return {
      handled: true,
      claimed: true,
      duplicate: false,
      busy: false,
      pending: true,
      token,
      error: null,
    };
  }
  if (result === "duplicate") {
    return {
      handled: true,
      claimed: false,
      duplicate: true,
      busy: false,
      pending: false,
      token: null,
      error: null,
    };
  }
  return {
    handled: true,
    claimed: false,
    duplicate: false,
    busy: true,
    pending: false,
    token: null,
    error: null,
  };
}

export async function renewWebhookLease(
  supabase: SupabaseClient,
  messageId: string,
  token: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc("renew_whatsapp_webhook_lease", {
    p_message_id: messageId,
    p_token: token,
    p_now: new Date().toISOString(),
    p_lease_seconds: WEBHOOK_LEASE_SECONDS,
  });
  if (error) {
    if (isWebhookRpcMissing(error.message)) return false;
    return true;
  }
  return data === true;
}

export async function finishWebhookLease(
  supabase: SupabaseClient,
  messageId: string,
  token: string,
  status: "processed" | "failed",
  errorMessage?: string,
): Promise<{ error: string | null }> {
  const { data, error } = await supabase.rpc("finish_whatsapp_webhook_event", {
    p_message_id: messageId,
    p_token: token,
    p_status: status,
    p_error: errorMessage ?? null,
  });
  if (error) return { error: error.message };
  if (data !== true) return { error: "ownership_lost" };
  return { error: null };
}

export async function runWithWebhookLease<T>(
  supabase: SupabaseClient,
  messageId: string,
  token: string,
  fn: () => Promise<T>,
): Promise<T> {
  const ctx: LeaseContext = { supabase, messageId, token, lost: false, ambiguous: false };
  const timer = setInterval(() => {
    void renewWebhookLease(supabase, messageId, token).then((ok) => {
      if (!ok) ctx.lost = true;
    });
  }, 10_000);
  timer.unref?.();
  try {
    return await leaseStorage.run(ctx, fn);
  } finally {
    clearInterval(timer);
  }
}

export async function assertWebhookLease(): Promise<void> {
  const ctx = currentWebhookLease();
  if (!ctx || ctx.lost) {
    if (ctx) throw new WebhookOwnershipLost();
    return;
  }
  const ok = await renewWebhookLease(ctx.supabase, ctx.messageId, ctx.token);
  if (!ok) {
    ctx.lost = true;
    throw new WebhookOwnershipLost();
  }
}

export type EffectGate =
  | { action: "unavailable" }
  | { action: "send"; key: string; recordId: string | null }
  | {
      action: "skip";
      recordId: string | null;
      providerMessageId: string | null;
      status: string | null;
    };

export function webhookDeliveryIsAmbiguous(): boolean {
  return currentWebhookLease()?.ambiguous === true;
}

export function markWebhookDeliveryAmbiguous(): void {
  const ctx = currentWebhookLease();
  if (ctx) ctx.ambiguous = true;
}

export function parseRpcObject(data: unknown): Record<string, unknown> | null {
  if (typeof data === "string") {
    try {
      return JSON.parse(data) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  if (data && typeof data === "object") return data as Record<string, unknown>;
  return null;
}

export async function beginWhatsAppEffect(
  supabase: SupabaseClient,
  input: { key: string; kind: string; recordId?: string | null },
): Promise<EffectGate> {
  const ctx = currentWebhookLease();
  if (ctx?.lost) throw new WebhookOwnershipLost();
  if (typeof supabase.rpc !== "function") return { action: "unavailable" };
  const { data, error } = await supabase.rpc("begin_whatsapp_effect", {
    p_key: input.key,
    p_kind: input.kind,
    p_inbound: ctx?.messageId ?? null,
    p_token: ctx?.token ?? "notification",
    p_record_id: input.recordId ?? null,
  });
  if (error) {
    if (isWebhookRpcMissing(error.message)) return { action: "unavailable" };
    throw new Error(error.message);
  }
  const row = parseRpcObject(data);
  const action = String(row?.action ?? "");
  if (action === "lost") throw new WebhookOwnershipLost();
  if (action === "skip") {
    const providerMessageId = typeof row?.provider_message_id === "string" ? row.provider_message_id : null;
    if (row?.status === "sending" && !providerMessageId) markWebhookDeliveryAmbiguous();
    return {
      action: "skip",
      recordId: typeof row?.record_id === "string" ? row.record_id : null,
      providerMessageId,
      status: typeof row?.status === "string" ? row.status : null,
    };
  }
  return {
    action: "send",
    key: input.key,
    recordId: typeof row?.record_id === "string" ? row.record_id : input.recordId ?? null,
  };
}

export async function finishWhatsAppEffect(
  supabase: SupabaseClient,
  key: string,
  status: "sent" | "failed",
  providerMessageId?: string | null,
): Promise<boolean> {
  const ctx = currentWebhookLease();
  if (typeof supabase.rpc !== "function") return false;
  const { data, error } = await supabase.rpc("finish_whatsapp_effect", {
    p_key: key,
    p_token: ctx?.token ?? "notification",
    p_status: status,
    p_provider_message_id: providerMessageId ?? null,
  });
  if (error) return false;
  return data === true;
}

export function customerReplyEffectKey(body: string): string | null {
  const ctx = currentWebhookLease();
  if (!ctx) return null;
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 16);
  return `reply:${ctx.messageId}:${hash}`;
}

export async function reservedServiceRequestId(supabase: SupabaseClient): Promise<string | null> {
  const ctx = currentWebhookLease();
  if (!ctx) return null;
  const gate = await beginWhatsAppEffect(supabase, {
    key: `service-request:${ctx.messageId}`,
    kind: "service_request",
    recordId: randomUUID(),
  });
  if (gate.action === "unavailable") return null;
  return gate.recordId;
}
