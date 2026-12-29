import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase-server";
import {
  handleIncomingTextMessage,
  handleUnsupportedMessageType,
} from "@/lib/whatsapp/handler";
import { releaseConversationLock } from "@/lib/whatsapp/conversation-lock";
import {
  markWebhookEventFailed,
  markWebhookEventProcessed,
  tryClaimWebhookEvent,
} from "@/lib/whatsapp/conversation";
import { recordWhatsAppDeliveryStatuses } from "@/lib/whatsapp/apply-delivery-status";
import { normalizeWhatsAppMobile, parseWhatsAppWebhook } from "@/lib/whatsapp/parser";
import { secretsEqual } from "@/lib/auth/secret-compare";
import { verifyWhatsAppWebhookSignature } from "@/lib/whatsapp/webhook-signature";
import {
  logWebhookRpcFailure,
  runWithWebhookLease,
  sanitizeWebhookLog,
  webhookDeliveryIsAmbiguous,
  WebhookOwnershipLost,
  WebhookRpcError,
} from "@/lib/whatsapp/webhook-lease";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ParsedWhatsAppMessage } from "@/lib/whatsapp/parser";
import type { HandleMessageResult } from "@/lib/whatsapp/handler";

type WebhookIngestDeps = {
  createClient?: () => SupabaseClient;
  handleText?: (
    supabase: SupabaseClient,
    message: ParsedWhatsAppMessage,
  ) => Promise<HandleMessageResult>;
  handleUnsupported?: (mobile: string) => Promise<HandleMessageResult>;
};

async function markProcessedOrRetry(
  supabase: SupabaseClient,
  messageId: string,
  token?: string | null,
): Promise<{ error: string | null }> {
  let last: { error: string | null } = { error: "processed mark was not attempted" };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    last = await markWebhookEventProcessed(supabase, messageId, token);
    if (!last.error || last.error === "ownership_lost") return last;
  }
  return last;
}

function payloadHash(body: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(body))
    .digest("hex")
    .slice(0, 32);
}

/** Meta webhook verification (GET). */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode !== "subscribe" || !challenge) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const webhookVerifyToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim();
  if (!webhookVerifyToken || !token || !secretsEqual(token, webhookVerifyToken)) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  return new NextResponse(challenge, { status: 200 });
}

/** Meta webhook events (POST). */
export async function POST(request: Request) {
  return ingestWhatsAppWebhook(request);
}

export async function ingestWhatsAppWebhook(
  request: Request,
  deps: WebhookIngestDeps = {},
): Promise<Response> {
  const rawBody = await request.text();
  const appSecret = process.env.WHATSAPP_APP_SECRET?.trim();
  const signature = request.headers.get("x-hub-signature-256");

  const signatureRequired =
    process.env.NODE_ENV === "production" ||
    process.env.ALLOW_REMOTE_SUPABASE === "true" ||
    process.env.HOMIGO_LIVE_WHATSAPP_TEST === "true";

  if (signatureRequired) {
    if (!appSecret) {
      console.error("[whatsapp] WHATSAPP_APP_SECRET missing while signature verification is required");
      return NextResponse.json({ success: false, error: "not_configured" }, { status: 503 });
    }
    if (!verifyWhatsAppWebhookSignature(rawBody, signature, appSecret)) {
      return NextResponse.json({ success: false, error: "invalid_signature" }, { status: 401 });
    }
  } else if (appSecret && signature) {
    if (!verifyWhatsAppWebhookSignature(rawBody, signature, appSecret)) {
      return NextResponse.json({ success: false, error: "invalid_signature" }, { status: 401 });
    }
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody) as unknown;
  } catch {
    return NextResponse.json({ success: true });
  }

  const parsed = parseWhatsAppWebhook(body);

  if (parsed.messages.length === 0 && parsed.statuses.length === 0) {
    return NextResponse.json({ success: true });
  }

  let supabase: SupabaseClient;
  try {
    supabase = (deps.createClient ?? createSupabaseServiceClient)();
  } catch (err) {
    console.error(
      "[whatsapp] supabase init failed:",
      err instanceof Error ? err.message : "unknown",
    );
    return NextResponse.json({ success: false, error: "retry" }, { status: 500 });
  }

  if (parsed.statuses.length > 0) {
    try {
      const delivery = await recordWhatsAppDeliveryStatuses(supabase, parsed.statuses);
      console.log("[whatsapp] delivery status", {
        updated: delivery.updated,
        ignored: delivery.ignored,
      });
    } catch (err) {
      console.error(
        "[whatsapp] delivery status update failed:",
        err instanceof Error ? err.message : "unknown",
      );
    }
  }

  // `sent` is Meta accept, not handset delivery. An offline phone is not retried here.
  if (parsed.messages.length === 0) {
    return NextResponse.json({ success: true });
  }

  const hash = payloadHash(body);
  let retryableFailure = false;

  for (const message of parsed.messages) {
    if (!message.messageId) continue;

    const claim = await tryClaimWebhookEvent(supabase, {
      messageId: message.messageId,
      eventType: message.type,
      whatsappMobile: normalizeWhatsAppMobile(message.from),
      payloadHash: hash,
    });

    if (claim.duplicate) {
      console.log("[whatsapp] duplicate webhook skipped:", message.messageId);
      continue;
    }

    if (claim.busy || claim.error || !claim.claimed) {
      console.error("[whatsapp] idempotency claim not ready:", claim.error ?? "busy");
      retryableFailure = true;
      continue;
    }

    const handleText = deps.handleText ?? handleIncomingTextMessage;
    const handleUnsupported = deps.handleUnsupported ?? handleUnsupportedMessageType;

    const work = async () => {
      try {
      if (!message.textBody && message.type !== "location") {
        await handleUnsupported(message.from);
        if (webhookDeliveryIsAmbiguous()) {
          console.error("[whatsapp] delivery unconfirmed:", message.messageId);
          retryableFailure = true;
          return;
        }
        if (claim.pending) {
          const marked = await markProcessedOrRetry(supabase, message.messageId, claim.token);
          if (marked.error) {
            console.error("[whatsapp] processed mark failed:", marked.error);
            retryableFailure = true;
          }
        }
        return;
      }

      const result = await handleText(supabase, message);

      if (webhookDeliveryIsAmbiguous()) {
        console.error("[whatsapp] delivery unconfirmed:", message.messageId);
        retryableFailure = true;
        return;
      }

      if (result.error) {
        const marked = await markWebhookEventFailed(
          supabase,
          message.messageId,
          result.error,
          claim.token,
        );
        if (marked.error) {
          console.error("[whatsapp] failed mark failed:", marked.error);
        }
        retryableFailure = true;
        return;
      }
      if (claim.pending) {
        const marked = await markProcessedOrRetry(supabase, message.messageId, claim.token);
        if (marked.error) {
          console.error("[whatsapp] processed mark failed:", marked.error);
          retryableFailure = true;
        }
      }
      } catch (err) {
        try {
          await releaseConversationLock(supabase, message.from, message.messageId);
        } catch (releaseErr) {
          if (!(releaseErr instanceof WebhookOwnershipLost)) {
            const text = releaseErr instanceof Error ? releaseErr.message : "lock release failed";
            console.error("[whatsapp] lock release failed:", sanitizeWebhookLog(text));
          }
        }
        throw err;
      }
    };

    try {
      if (claim.token) {
        await runWithWebhookLease(supabase, message.messageId, claim.token, work);
      } else {
        await work();
      }
    } catch (err) {
      const reason =
        err instanceof WebhookRpcError
          ? sanitizeWebhookLog(`${err.code ?? ""} ${err.message}`.trim())
          : err instanceof WebhookOwnershipLost
            ? "ownership_lost"
            : sanitizeWebhookLog(err instanceof Error ? err.message : "Handler error");
      if (err instanceof WebhookRpcError) {
        logWebhookRpcFailure(message.messageId, err);
      } else if (err instanceof WebhookOwnershipLost) {
        console.error("[whatsapp] ownership lost:", message.messageId);
      } else {
        console.error("[whatsapp] message handler error:", reason);
      }
      if (claim.token) {
        const marked = await markWebhookEventFailed(
          supabase,
          message.messageId,
          reason,
          claim.token,
        );
        if (marked.error && marked.error !== "ownership_lost") {
          console.error("[whatsapp] failed mark failed:", sanitizeWebhookLog(marked.error));
        }
      } else if (!(err instanceof WebhookOwnershipLost)) {
        const marked = await markWebhookEventFailed(supabase, message.messageId, reason, null);
        if (marked.error) {
          console.error("[whatsapp] failed mark failed:", sanitizeWebhookLog(marked.error));
        }
      }
      retryableFailure = true;
    }
  }

  if (retryableFailure) {
    return NextResponse.json({ success: false, error: "retry" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
