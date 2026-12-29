import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getConversationByMobile,
  updateConversation,
  type ConversationContext,
} from "./conversation";
import { noteOperationalGap } from "./message-log";
import { normalizeWhatsAppMobile } from "./parser";
import { WebhookOwnershipLost } from "./webhook-lease";

const LOCK_TTL_MS = 30_000;
const MAX_LOCK_ATTEMPTS = 25;
const LOCK_POLL_MS = 80;
const processLocks = new Map<string, { lockId: string; at: number }>();

function holdProcessLock(mobile: string, lockId: string): boolean {
  const current = processLocks.get(mobile);
  if (current && current.lockId !== lockId && Date.now() - current.at < LOCK_TTL_MS) {
    return false;
  }
  processLocks.set(mobile, { lockId, at: Date.now() });
  return true;
}

function releaseProcessLock(mobile: string, lockId: string): void {
  const current = processLocks.get(mobile);
  if (current?.lockId === lockId) processLocks.delete(mobile);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function lockRpcMissing(message: string): boolean {
  return /schema cache|does not exist|could not find the function/i.test(message);
}

async function tryAtomicClaim(
  supabase: SupabaseClient,
  conversationId: string,
  lockId: string,
): Promise<"acquired" | "busy" | "unavailable" | "failed"> {
  const { data, error } = await supabase.rpc("claim_whatsapp_conversation_lock", {
    p_conversation_id: conversationId,
    p_lock_id: lockId,
    p_now: new Date().toISOString(),
    p_ttl_seconds: Math.round(LOCK_TTL_MS / 1000),
  });
  if (error) {
    if (lockRpcMissing(error.message)) return "unavailable";
    return "failed";
  }
  return data === true ? "acquired" : "busy";
}

/** DB-backed per-mobile lock. Uses an atomic SQL claim when migration 023 is present. */
export async function acquireConversationLock(
  supabase: SupabaseClient,
  rawMobile: string,
  lockId: string,
): Promise<{ acquired: boolean; conversationId: string | null; error: string | null }> {
  const mobile = normalizeWhatsAppMobile(rawMobile);
  let atomicUnavailable = false;

  for (let attempt = 0; attempt < MAX_LOCK_ATTEMPTS; attempt += 1) {
    const existing = await getConversationByMobile(supabase, mobile);
    if (existing.error) {
      return { acquired: false, conversationId: null, error: existing.error };
    }

    if (!existing.data) {
      if (!holdProcessLock(mobile, lockId)) {
        await sleep(LOCK_POLL_MS);
        continue;
      }
      return { acquired: true, conversationId: null, error: null };
    }

    if (!atomicUnavailable) {
      const claim = await tryAtomicClaim(supabase, existing.data.id, lockId);
      if (claim === "acquired") {
        return { acquired: true, conversationId: existing.data.id, error: null };
      }
      if (claim === "busy") {
        await sleep(LOCK_POLL_MS);
        continue;
      }
      if (claim === "failed") {
        return { acquired: false, conversationId: null, error: "Conversation lock failed" };
      }
      atomicUnavailable = true;
      noteOperationalGap("CONVERSATION_LOCK_SCHEMA_MISSING");
    }

    if (!holdProcessLock(mobile, lockId)) {
      await sleep(LOCK_POLL_MS);
      continue;
    }
    return { acquired: true, conversationId: existing.data.id, error: null };
  }

  return { acquired: false, conversationId: null, error: "Lock acquisition timeout" };
}

export async function releaseConversationLock(
  supabase: SupabaseClient,
  rawMobile: string,
  lockId: string,
): Promise<void> {
  const mobile = normalizeWhatsAppMobile(rawMobile);
  releaseProcessLock(mobile, lockId);
  const existing = await getConversationByMobile(supabase, mobile);
  if (!existing.data) return;

  const ctx = existing.data.context as ConversationContext;
  if (ctx.processing_lock !== lockId) return;

  const next: ConversationContext = { ...ctx };
  delete next.processing_lock;
  delete next.processing_lock_at;

  try {
    const updated = await updateConversation(supabase, existing.data.id, { context: next });
    if (updated.error) return;
  } catch (err) {
    if (err instanceof WebhookOwnershipLost) return;
    throw err;
  }
}

export async function withConversationLock<T>(
  supabase: SupabaseClient,
  rawMobile: string,
  lockId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const lock = await acquireConversationLock(supabase, rawMobile, lockId);
  if (!lock.acquired) {
    throw new Error(lock.error ?? "Could not acquire conversation lock");
  }

  try {
    return await fn();
  } finally {
    await releaseConversationLock(supabase, rawMobile, lockId);
  }
}
