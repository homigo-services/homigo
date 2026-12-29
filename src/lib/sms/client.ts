import {
  isProductionRuntime,
  isSmsMockSendEnabled,
  MOCK_SMS_PROVIDER_MESSAGE_ID,
} from "@/lib/env/runtime";

export type SmsProvider = "none" | "mock" | "twilio" | "msg91";

export interface SmsSendResult {
  ok: boolean;
  mocked?: boolean;
  messageId?: string;
  error?: string;
}

export function getSmsProvider(): SmsProvider {
  if (isSmsMockSendEnabled()) return "mock";
  const raw = (process.env.SMS_PROVIDER ?? "none").trim().toLowerCase();
  if (raw === "mock") {
    // Never silently mock in production even if SMS_PROVIDER=mock is set.
    return isProductionRuntime() ? "none" : "mock";
  }
  if (raw === "twilio") {
    // Palghar production is India-only. Twilio is never a live provider there.
    return isProductionRuntime() ? "none" : "twilio";
  }
  if (raw === "msg91") return raw;
  return "none";
}

export function isSmsMockEnabled(): boolean {
  return getSmsProvider() === "mock" || isSmsMockSendEnabled();
}

function normalizeMobile(mobile: string): string {
  const digits = mobile.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

async function sendViaTwilio(to: string, body: string): Promise<SmsSendResult> {
  const sid = process.env.SMS_TWILIO_ACCOUNT_SID;
  const token = process.env.SMS_TWILIO_AUTH_TOKEN;
  const from = process.env.SMS_TWILIO_FROM_NUMBER;

  if (!sid || !token || !from) {
    return { ok: false, error: "Twilio SMS credentials not configured" };
  }

  const auth = Buffer.from(`${sid}:${token}`).toString("base64");
  const params = new URLSearchParams({ To: `+${normalizeMobile(to)}`, From: from, Body: body });

  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });

  const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
  if (!res.ok) {
    return { ok: false, error: json.message ?? `Twilio HTTP ${res.status}` };
  }
  return { ok: true, messageId: json.sid };
}

async function sendMsg91Flow(
  to: string,
  templateEnvName: string,
  variables: Record<string, string>,
): Promise<SmsSendResult> {
  const authKey = process.env.SMS_MSG91_AUTH_KEY?.trim();
  const templateId = process.env[templateEnvName]?.trim();
  if (!authKey || !templateId) {
    return { ok: false, error: `MSG91 template not configured (${templateEnvName})` };
  }

  const res = await fetch("https://control.msg91.com/api/v5/flow", {
    method: "POST",
    headers: { authkey: authKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      template_id: templateId,
      short_url: "0",
      recipients: [{ mobiles: normalizeMobile(to), ...variables }],
    }),
  });

  if (!res.ok) {
    return { ok: false, error: `MSG91 flow HTTP ${res.status}` };
  }
  return { ok: true, messageId: `msg91_flow_${Date.now()}` };
}

/** DLT template SMS. Never uses free-text v2/sendsms. */
export async function sendSmsTemplate(
  to: string,
  templateEnvName: string,
  variables: Record<string, string>,
): Promise<SmsSendResult> {
  if (getSmsProvider() === "mock" || isSmsMockSendEnabled()) {
    console.log("[sms:mock]", { template: templateEnvName, provider: "none" });
    return { ok: true, mocked: true, messageId: MOCK_SMS_PROVIDER_MESSAGE_ID };
  }
  if (getSmsProvider() !== "msg91") {
    return { ok: false, error: "SMS provider not configured (set SMS_PROVIDER=msg91)" };
  }
  return sendMsg91Flow(to, templateEnvName, variables);
}

/**
 * Worker login OTP only. Never uses Twilio, WhatsApp, or the notification SMS body.
 * Production always uses the MSG91 OTP API. Mock short-circuits before any network call.
 */
export async function sendWorkerLoginOtp(to: string, otp: string): Promise<SmsSendResult> {
  if (getSmsProvider() === "mock" || isSmsMockSendEnabled()) {
    console.log("[sms:mock]", { length: String(otp).length, provider: "none" });
    return { ok: true, mocked: true, messageId: MOCK_SMS_PROVIDER_MESSAGE_ID };
  }

  const authKey = process.env.SMS_MSG91_AUTH_KEY?.trim();
  const templateId = process.env.SMS_MSG91_OTP_TEMPLATE_ID?.trim();
  if (!authKey || !templateId) {
    return { ok: false, error: "MSG91 OTP template not configured" };
  }

  const res = await fetch("https://control.msg91.com/api/v5/otp", {
    method: "POST",
    headers: { authkey: authKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      template_id: templateId,
      mobile: normalizeMobile(to),
      otp,
    }),
  });

  if (!res.ok) {
    return { ok: false, error: `MSG91 OTP HTTP ${res.status}` };
  }
  return { ok: true, messageId: `msg91_otp_${Date.now()}` };
}

/**
 * Legacy free-text entry. Mock still short-circuits for local tests.
 * Live MSG91 never uses v2/sendsms; callers must use sendSmsTemplate.
 */
export async function sendSmsText(to: string, body: string): Promise<SmsSendResult> {
  const provider = getSmsProvider();

  if (provider === "mock" || isSmsMockSendEnabled()) {
    console.log("[sms:mock]", { length: body.length, provider: "none" });
    return { ok: true, mocked: true, messageId: MOCK_SMS_PROVIDER_MESSAGE_ID };
  }

  if (provider === "twilio") return sendViaTwilio(to, body);

  return {
    ok: false,
    error: "Free-text SMS is disabled. Set an MSG91 DLT template id and use sendSmsTemplate.",
  };
}
