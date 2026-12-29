import type { SupabaseClient } from "@supabase/supabase-js";
import { isProductionRuntime, MOCK_WHATSAPP_PROVIDER_MESSAGE_ID } from "@/lib/env/runtime";
import {
  buildWhatsAppButtonPayload,
  buildWhatsAppListPayload,
  type WhatsAppReplyButton,
  type WhatsAppListRow,
} from "./interactive";
import {
  assertWhatsappConfig,
  isWhatsappMockSendEnabled,
  WHATSAPP_GRAPH_API_VERSION,
} from "./config";
import { recordOutboundFromScope } from "./message-log";
import {
  beginWhatsAppEffect,
  currentWebhookLease,
  customerReplyEffectKey,
  finishWhatsAppEffect,
  markWebhookDeliveryAmbiguous,
} from "./webhook-lease";

function rememberOutbound(
  body: string,
  outcome: "accepted" | "rejected" | "failed",
  providerMessageId?: string | null,
): void {
  void recordOutboundFromScope({ body, outcome, providerMessageId }).catch(() => undefined);
}

export interface SendWhatsAppTextResult {
  ok: boolean;
  mocked?: boolean;
  messageId?: string;
  error?: string;
  statusCode?: number;
  /** The provider result was not definite. Do not send this effect again. */
  ambiguous?: boolean;
}

/**
 * Send a WhatsApp text message via Meta Graph API (server-only).
 * Set WHATSAPP_MOCK_SEND=true to skip outbound HTTP (local tests).
 */
export function classifyWhatsAppProviderResult(result: {
  ok: boolean;
  statusCode?: number;
  error?: string;
}): "sent" | "failed" | "ambiguous" {
  if (result.ok) return "sent";
  if (/not configured/i.test(result.error ?? "")) return "failed";
  if (result.statusCode !== undefined && result.statusCode >= 400 && result.statusCode < 500) {
    return "failed";
  }
  return "ambiguous";
}

async function settleReplyEffect(
  gateKey: string | null,
  result: SendWhatsAppTextResult,
): Promise<SendWhatsAppTextResult> {
  const ctx = currentWebhookLease();
  if (!gateKey || !ctx) return result;
  const outcome = classifyWhatsAppProviderResult(result);
  if (outcome === "sent") {
    if (result.messageId) {
      await ctx.supabase.rpc("note_whatsapp_effect_accepted", {
        p_key: gateKey,
        p_token: ctx.token,
        p_provider_message_id: result.messageId,
      });
    }
    const finished = await finishWhatsAppEffect(ctx.supabase, gateKey, "sent", result.messageId ?? null);
    if (!finished) {
      markWebhookDeliveryAmbiguous();
      return { ok: false, error: "delivery_unconfirmed", messageId: result.messageId, ambiguous: true };
    }
  } else if (outcome === "failed") {
    await finishWhatsAppEffect(ctx.supabase, gateKey, "failed", null);
  } else {
    markWebhookDeliveryAmbiguous();
  }
  return result;
}

async function deliverCustomerReply(
  body: string,
  send: () => Promise<SendWhatsAppTextResult>,
): Promise<SendWhatsAppTextResult> {
  const key = customerReplyEffectKey(body);
  const ctx = currentWebhookLease();
  if (!key || !ctx) return send();
  const gate = await beginWhatsAppEffect(ctx.supabase, { key, kind: "customer_reply" });
  if (gate.action === "unavailable") {
    markWebhookDeliveryAmbiguous();
    return { ok: false, error: "outbox_unavailable" };
  }
  if (gate.action === "skip") {
    if (!gate.providerMessageId) {
      markWebhookDeliveryAmbiguous();
      return { ok: false, error: "delivery_unconfirmed" };
    }
    return { ok: true, messageId: gate.providerMessageId };
  }
  if (gate.action !== "send") return send();
  return settleReplyEffect(gate.key, await send());
}

async function sendWhatsAppTextNow(
  to: string,
  body: string,
): Promise<SendWhatsAppTextResult> {
  if (isWhatsappMockSendEnabled()) {
    console.log("[whatsapp:mock]", { length: body.length, provider: "none" });
    return { ok: true, mocked: true, messageId: MOCK_WHATSAPP_PROVIDER_MESSAGE_ID };
  }

  let accessToken: string;
  let phoneNumberId: string;

  try {
    ({ accessToken, phoneNumberId } = assertWhatsappConfig());
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "WhatsApp not configured",
    };
  }

  const url = `https://graph.facebook.com/${WHATSAPP_GRAPH_API_VERSION}/${phoneNumberId}/messages`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: to.replace(/\D/g, ""),
        type: "text",
        text: { body },
      }),
    });

    const payload = (await response.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number };
    };

    if (!response.ok) {
      const safeMessage =
        payload.error?.message ?? `Meta API returned HTTP ${response.status}`;
      console.error("[whatsapp] send failed:", {
        status: response.status,
        code: payload.error?.code,
        message: safeMessage,
      });
      rememberOutbound(body, "rejected", null);
      return {
        ok: false,
        error: safeMessage,
        statusCode: response.status,
      };
    }

    const messageId = payload.messages?.[0]?.id;
    console.log("[whatsapp] meta accepted", {
      status: response.status,
      messageId: messageId ?? null,
    });
    rememberOutbound(body, "accepted", messageId);
    return {
      ok: true,
      messageId,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network error";
    console.error("[whatsapp] send error:", message);
    rememberOutbound(body, "failed", null);
    return { ok: false, error: message };
  }
}

export async function sendWhatsAppText(
  to: string,
  body: string,
  options?: { outbox?: boolean },
): Promise<SendWhatsAppTextResult> {
  if (options?.outbox === false) return sendWhatsAppTextNow(to, body);
  return deliverCustomerReply(body, () => sendWhatsAppTextNow(to, body));
}

/**
 * One durable outbox row per idempotency key.
 * A previous sending row without a provider id is not sent again.
 */
export async function deliverDurableWhatsApp(input: {
  supabase: SupabaseClient;
  key: string;
  kind: string;
  send: () => Promise<SendWhatsAppTextResult>;
}): Promise<SendWhatsAppTextResult> {
  const gate = await beginWhatsAppEffect(input.supabase, { key: input.key, kind: input.kind });
  if (gate.action === "unavailable") {
    return { ok: false, error: "outbox_unavailable" };
  }
  if (gate.action === "skip") {
    if (gate.status === "sent" || gate.providerMessageId) {
      return { ok: true, messageId: gate.providerMessageId ?? undefined };
    }
    return { ok: false, error: "delivery_unconfirmed", ambiguous: true };
  }
  const result = await input.send();
  const outcome = classifyWhatsAppProviderResult(result);
  if (outcome === "sent") {
    if (result.messageId) {
      const token = currentWebhookLease()?.token ?? "notification";
      await input.supabase.rpc("note_whatsapp_effect_accepted", {
        p_key: input.key,
        p_token: token,
        p_provider_message_id: result.messageId,
      });
    }
    const finished = await finishWhatsAppEffect(
      input.supabase,
      input.key,
      "sent",
      result.messageId ?? null,
    );
    if (!finished) {
      return {
        ok: false,
        error: "delivery_unconfirmed",
        ambiguous: true,
        messageId: result.messageId,
      };
    }
    return result;
  }
  if (outcome === "failed") {
    await finishWhatsAppEffect(input.supabase, input.key, "failed", null);
    return result;
  }
  markWebhookDeliveryAmbiguous();
  return { ...result, ok: false, ambiguous: true, error: result.error ?? "delivery_unconfirmed" };
}

async function sendWhatsAppTemplate(
  to: string,
  template: { name: string; language: string; bodyParameters: string[] },
): Promise<SendWhatsAppTextResult> {
  let accessToken: string;
  let phoneNumberId: string;
  try {
    ({ accessToken, phoneNumberId } = assertWhatsappConfig());
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "WhatsApp not configured" };
  }

  try {
    const response = await fetch(
      `https://graph.facebook.com/${WHATSAPP_GRAPH_API_VERSION}/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: to.replace(/\D/g, ""),
          type: "template",
          template: {
            name: template.name,
            language: { code: template.language },
            components: [
              {
                type: "body",
                parameters: template.bodyParameters.map((text) => ({ type: "text", text })),
              },
            ],
          },
        }),
      },
    );
    const payload = (await response.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string };
    };
    if (!response.ok) {
      return {
        ok: false,
        error: payload.error?.message ?? `Meta API returned HTTP ${response.status}`,
        statusCode: response.status,
      };
    }
    return { ok: true, messageId: payload.messages?.[0]?.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

/**
 * Completion OTP may be sent days after the last customer message, outside Meta's
 * 24-hour session window. Production requires an approved template. Local tests
 * without that template keep the session text path.
 */
export async function sendCompletionOtpWhatsApp(
  to: string,
  textBody: string,
  otp: string,
): Promise<SendWhatsAppTextResult> {
  if (isWhatsappMockSendEnabled()) {
    return { ok: true, mocked: true, messageId: MOCK_WHATSAPP_PROVIDER_MESSAGE_ID };
  }
  const name = process.env.WHATSAPP_COMPLETION_OTP_TEMPLATE_NAME?.trim();
  const language = process.env.WHATSAPP_COMPLETION_OTP_TEMPLATE_LANGUAGE?.trim();
  if (name && language) {
    return sendWhatsAppTemplate(to, { name, language, bodyParameters: [otp] });
  }
  if (isProductionRuntime()) {
    return {
      ok: false,
      error:
        "WHATSAPP_COMPLETION_OTP_TEMPLATE_NAME and WHATSAPP_COMPLETION_OTP_TEMPLATE_LANGUAGE are required outside the 24-hour session window",
    };
  }
  return sendWhatsAppText(to, textBody);
}

/**
 * Worker offers go to people who may not have messaged Homigo in the last 24 hours.
 * Production requires an approved utility template. Local tests can use session text.
 */
export async function sendWorkerOfferWhatsApp(
  to: string,
  textBody: string,
  variables: { service: string; area: string; date: string; slot: string; ref: string },
): Promise<SendWhatsAppTextResult> {
  if (isWhatsappMockSendEnabled()) {
    return { ok: true, mocked: true, messageId: MOCK_WHATSAPP_PROVIDER_MESSAGE_ID };
  }
  const name = process.env.WHATSAPP_WORKER_OFFER_TEMPLATE_NAME?.trim();
  const language = process.env.WHATSAPP_WORKER_OFFER_TEMPLATE_LANGUAGE?.trim();
  if (name && language) {
    return sendWhatsAppTemplate(to, {
      name,
      language,
      bodyParameters: [
        variables.service,
        variables.area,
        variables.date,
        variables.slot,
        variables.ref,
      ],
    });
  }
  if (isProductionRuntime()) {
    return {
      ok: false,
      error:
        "WHATSAPP_WORKER_OFFER_TEMPLATE_NAME and WHATSAPP_WORKER_OFFER_TEMPLATE_LANGUAGE are required outside the 24-hour session window",
    };
  }
  return sendWhatsAppText(to, textBody, { outbox: false });
}

async function postWhatsAppPayload(
  to: string,
  payload: Record<string, unknown>,
): Promise<SendWhatsAppTextResult> {
  if (isWhatsappMockSendEnabled()) {
    console.log("[whatsapp:mock]", {
      length: JSON.stringify(payload).length,
      provider: "none",
      kind: payload.type ?? "text",
    });
    return { ok: true, mocked: true, messageId: MOCK_WHATSAPP_PROVIDER_MESSAGE_ID };
  }

  let accessToken: string;
  let phoneNumberId: string;
  try {
    ({ accessToken, phoneNumberId } = assertWhatsappConfig());
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "WhatsApp not configured",
    };
  }

  try {
    const response = await fetch(
      `https://graph.facebook.com/${WHATSAPP_GRAPH_API_VERSION}/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...payload, to: to.replace(/\D/g, "") }),
      },
    );
    const body = (await response.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number };
    };
    if (!response.ok) {
      return {
        ok: false,
        error: body.error?.message ?? `Meta API returned HTTP ${response.status}`,
        statusCode: response.status,
      };
    }
    return { ok: true, messageId: body.messages?.[0]?.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

/** Reply buttons. If buttons cannot be sent, the numbered fallback is used. */
async function sendWhatsAppButtonsNow(
  to: string,
  body: string,
  buttons: WhatsAppReplyButton[],
  fallbackBody?: string,
): Promise<SendWhatsAppTextResult> {
  const fallback = fallbackBody?.trim() ? fallbackBody : body;
  const payload = buildWhatsAppButtonPayload(body, buttons);
  if (!payload) return sendWhatsAppTextNow(to, fallback);
  const sent = await postWhatsAppPayload(to, payload);
  if (sent.ok) {
    rememberOutbound(fallback, "accepted", sent.messageId);
    return sent;
  }
  if (!sent.statusCode) {
    rememberOutbound(fallback, "failed", null);
    return sent;
  }
  rememberOutbound(fallback, "rejected", null);
  return sendWhatsAppTextNow(to, fallback);
}

export async function sendWhatsAppButtons(
  to: string,
  body: string,
  buttons: WhatsAppReplyButton[],
  fallbackBody?: string,
  options?: { outbox?: boolean },
): Promise<SendWhatsAppTextResult> {
  const effect = fallbackBody?.trim() ? fallbackBody : body;
  if (options?.outbox === false) {
    return sendWhatsAppButtonsNow(to, body, buttons, fallbackBody);
  }
  return deliverCustomerReply(effect, () =>
    sendWhatsAppButtonsNow(to, body, buttons, fallbackBody),
  );
}

/** Service list. The interactive body has no numbers. The fallback keeps them. */
async function sendWhatsAppListNow(
  to: string,
  body: string,
  buttonLabel: string,
  rows: WhatsAppListRow[],
  sectionTitle = "Services",
  fallbackBody?: string,
): Promise<SendWhatsAppTextResult> {
  const fallback = fallbackBody?.trim() ? fallbackBody : body;
  const payload = buildWhatsAppListPayload(body, buttonLabel, rows, sectionTitle);
  if (!payload) return sendWhatsAppTextNow(to, fallback);
  const sent = await postWhatsAppPayload(to, payload);
  if (sent.ok) {
    rememberOutbound(fallback, "accepted", sent.messageId);
    return sent;
  }
  if (!sent.statusCode) {
    rememberOutbound(fallback, "failed", null);
    return sent;
  }
  rememberOutbound(fallback, "rejected", null);
  return sendWhatsAppTextNow(to, fallback);
}

export async function sendWhatsAppList(
  to: string,
  body: string,
  buttonLabel: string,
  rows: WhatsAppListRow[],
  sectionTitle = "Services",
  fallbackBody?: string,
): Promise<SendWhatsAppTextResult> {
  const effect = fallbackBody?.trim() ? fallbackBody : body;
  return deliverCustomerReply(effect, () =>
    sendWhatsAppListNow(to, body, buttonLabel, rows, sectionTitle, fallbackBody),
  );
}

/** Login OTPs require an approved Meta Authentication template outside the service window. */
export async function sendWorkerLoginOtpWhatsApp(to: string, otp: string): Promise<SendWhatsAppTextResult> {
  if (isWhatsappMockSendEnabled()) {
    return { ok: true, mocked: true, messageId: MOCK_WHATSAPP_PROVIDER_MESSAGE_ID };
  }
  const templateName = process.env.WHATSAPP_WORKER_AUTH_TEMPLATE_NAME?.trim();
  const languageCode = process.env.WHATSAPP_WORKER_AUTH_TEMPLATE_LANGUAGE?.trim();
  if (!templateName || !languageCode) {
    return { ok: false, error: "Approved WhatsApp Authentication template is not configured (WHATSAPP_WORKER_AUTH_TEMPLATE_NAME and WHATSAPP_WORKER_AUTH_TEMPLATE_LANGUAGE required)" };
  }
  let accessToken: string;
  let phoneNumberId: string;
  try { ({ accessToken, phoneNumberId } = assertWhatsappConfig()); }
  catch (err) { return { ok: false, error: err instanceof Error ? err.message : "WhatsApp not configured" }; }
  try {
    const response = await fetch(`https://graph.facebook.com/${WHATSAPP_GRAPH_API_VERSION}/${phoneNumberId}/messages`, {
      method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: to.replace(/\D/g, ""), type: "template", template: { name: templateName, language: { code: languageCode }, components: [{ type: "body", parameters: [{ type: "text", text: otp }] }, { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: otp }] }] } }),
    });
    const payload = await response.json().catch(() => ({})) as { messages?: Array<{ id?: string }>; error?: { message?: string } };
    if (!response.ok) return { ok: false, error: payload.error?.message ?? `Meta API returned HTTP ${response.status}`, statusCode: response.status };
    return { ok: true, messageId: payload.messages?.[0]?.id };
  } catch (err) { return { ok: false, error: err instanceof Error ? err.message : "Network error" }; }
}
