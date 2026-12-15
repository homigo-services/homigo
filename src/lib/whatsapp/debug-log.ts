/** Safe structured WhatsApp debug logging — never log secrets. */

export type WaDebugStage =
  | "IN"
  | "ROUTE"
  | "STATE"
  | "STATE-AFTER"
  | "BRANCH"
  | "OUT"
  | "DATE"
  | "INTENT"
  | "MERGED"
  | "MISSING"
  | "NEXT";

export interface WaDebugPayload {
  messageId?: string;
  mobile?: string;
  actor?: "customer" | "worker";
  state?: string;
  stateBefore?: string;
  stateAfter?: string;
  phase?: string;
  handler?: string;
  branch?: string;
  textPreview?: string;
  duplicate?: boolean;
  replied?: boolean;
  error?: string;
  collecting_field?: string;
  service_id?: string;
  service_date?: string;
  service_request_id?: string;
  contextSummary?: string;
  parsed_date?: string;
  is_past?: boolean;
  intent?: string;
  extracted?: string;
  missing?: string;
  next_step?: string;
}

function redactMobile(mobile: string | undefined): string | undefined {
  if (!mobile) return undefined;
  const digits = mobile.replace(/\D/g, "");
  if (digits.length <= 4) return "****";
  return `****${digits.slice(-4)}`;
}

function summarizeContext(ctx: Record<string, unknown> | undefined): string | undefined {
  if (!ctx) return undefined;
  const keys = [
    "phase",
    "collecting_field",
    "service_id",
    "service_date",
    "service_request_id",
    "whatsapp_onboarding_started",
    "language_confirmed_at",
  ];
  const parts: string[] = [];
  for (const k of keys) {
    if (ctx[k] !== undefined && ctx[k] !== null && ctx[k] !== "") {
      parts.push(`${k}=${String(ctx[k]).slice(0, 24)}`);
    }
  }
  return parts.length > 0 ? parts.join(",") : "{}";
}

export function waDebug(stage: WaDebugStage, payload: WaDebugPayload): void {
  const safe = {
    ...payload,
    mobile: redactMobile(payload.mobile),
    textPreview: payload.textPreview?.slice(0, 32),
    contextSummary: payload.contextSummary,
  };
  console.log(`[WA-${stage}]`, JSON.stringify(safe));
}

export function waContextSnapshot(ctx: Record<string, unknown> | undefined): string {
  return summarizeContext(ctx) ?? "{}";
}

/** Server-only conversation trace — never sent to WhatsApp users. */
export function homigoFlowLog(input: {
  customerId?: string;
  messageId?: string;
  currentState?: string;
  savedLanguage?: string;
  incoming?: string;
  nextState?: string;
}): void {
  console.log(
    [
      "[HOMIGO FLOW]",
      `customerId: ${input.customerId ?? "unknown"}`,
      `messageId: ${input.messageId ?? "unknown"}`,
      `currentState: ${input.currentState ?? "unknown"}`,
      `language: ${input.savedLanguage ?? "unknown"}`,
      `incoming: ${(input.incoming ?? "").slice(0, 80)}`,
      `nextState: ${input.nextState ?? "pending"}`,
    ].join(" "),
  );
}
