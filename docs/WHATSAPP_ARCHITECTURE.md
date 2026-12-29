# WhatsApp architecture

Homigo uses the WhatsApp Business Cloud API (Meta Graph). There is no WhatsApp Business app session and no third-party BSP npm package. The server sends HTTPS requests and receives webhooks.

## Identifiers

Stored in environment variables, never in source:

| Name | Use |
|---|---|
| Phone number id | Graph path `/{phone-number-id}/messages`. |
| Access token | `Authorization: Bearer` on Graph. |
| Webhook verify token | `GET` hub challenge. Compared with `secretsEqual`. |
| App secret | `X-Hub-Signature-256` in production. If it is absent outside production, signature check is skipped when no signature header is sent. |
| Business account id | Resolved from `WHATSAPP_BUSINESS_ACCOUNT_ID` or `WABA_ID` in `src/lib/whatsapp/config.ts`. |

## Incoming versus outgoing

| Stage | How you know | Code |
|---|---|---|
| Message received | `POST /api/whatsapp/webhook` parsed a `messages[]` item | `parser.ts` |
| Message processed | `whatsapp_processed_events` claimed and handler returned | `conversation.ts` `tryClaimWebhookEvent` |
| Outbound request started | `sendWhatsAppText` / buttons / list | `client.ts` |
| Meta accepted | Graph HTTP 200 and a `wamid` | client return value |
| Delivered or read | Later webhook `statuses` | `apply-delivery-status.ts` |
| Failed at Meta | status `failed` | same delivery module |

`sent` from the send API is acceptance, not handset delivery. The webhook comment in `route.ts` says an offline phone is not retried there.

Mock mode (`WHATSAPP_MOCK_SEND=true` and not production) logs a mock send and returns `messageId: "mock_whatsapp"` without calling Graph.

## Webhook POST order

File: `src/app/api/whatsapp/webhook/route.ts`.

1. Read raw body.
2. In production, require app secret and a valid signature. Otherwise 503 or 401.
3. Outside production, verify only when both secret and signature are present.
4. JSON parse. Invalid JSON returns `{ success: true }` so Meta stops retrying a bad body.
5. `parseWhatsAppWebhook`.
6. Statuses are recorded even when there is no message.
7. Each message id is claimed. Duplicate ids are logged and skipped. Unique constraint `23505` is the duplicate signal inside `tryClaimWebhookEvent`.
8. Empty `textBody` goes to `handleUnsupportedMessageType`.
9. Otherwise `handleIncomingTextMessage`.
10. Handler errors mark the event failed so a later retry can reclaim it. A handled message with no error stays claimed.

`GET` answers the hub challenge only when `hub.mode=subscribe` and the verify token matches.

## Message types

`parser.ts` sets `inputKind` to `text`, `button`, or `list`. Interactive `textBody` is the title, then the id. Typed text stays `inputKind: "text"` with `choiceId` null.

Buttons and lists are built in `interactive.ts` and sent by `client.ts`. Limits enforced in the builder: 3 reply buttons, button title 20 characters, list row title 24, up to 10 rows. Homigo has 5 services, so services use a list (`svc:0` …) rather than 5 buttons.

Scoped ids, accepted only for the open question:

| Id | Accepted when |
|---|---|
| `address:yes` / `address:no` | phase `confirm_captured_address` or `confirm_address_consistency` |
| `saved:yes` / `saved:no` | phase `confirm_saved_address` |
| `rate:yes` / `rate:no` | state `rate_card_confirmation` or phase `awaiting_rate_confirmation` |
| `svc:{index}` | state `service_selection` |

A mismatched id gets `unmatchedChoiceReply` and does not change the booking. Typed `1`, `Ho`, or `Nahi` are not treated as button ids.

If the payload is invalid or Graph returns an error, `client.ts` falls back to `sendWhatsAppText` with the same body. If mock mode returns success, the text fallback is not also sent.

## Handler gates

`handleIncomingTextMessage` in `handler.ts`:

1. Resolve or create the customer and conversation.
2. If the message timestamp is more than 15 minutes older than last customer activity (`DELAYED_INBOUND_GRACE_MS` in `conversation-inactivity.ts`), claim it and do not change state. This stops a late icebreaker from overwriting a later booking.
3. Refresh activity only after that check.
4. `withConversationLock` so two messages for one customer do not interleave.
5. 24-hour inactivity (`CONVERSATION_INACTIVITY_MS`) resets the FSM, not the customer row.
6. Resolve interactive choice before booking logic.
7. Worker-only messages are routed only when the text is not a customer menu or PIN.

## 24-hour window, templates, rate limits

Meta's customer-care window is a platform rule: after 24 hours without a user message, businesses must use a template. Homigo's own 24-hour rule resets the conversation FSM. The code path that sends most replies uses session text, buttons, and lists, not a template catalog. Template submission to Meta was not found as a managed template registry in this repo. If a reply is sent outside Meta's window, Graph rejects it. That rejection is a send failure in `client.ts`, not a Homigo booking error.

Graph rate limits are Meta's. This repo does not implement a token bucket. Duplicate protection is the message-id claim, not a rate limiter.

## Troubleshooting

| Symptom | What to check |
|---|---|
| Customer sends, no reply | Is the server the process Meta can reach? Is `WHATSAPP_MOCK_SEND` true? Look for `[whatsapp:mock]` versus a Graph error. Webhook 200 does not mean a reply was sent. |
| Processed but no send | Handler returned `replied: false` for a delayed message, or `sendWhatsAppText` failed. Search logs for the message id suffix, not the full phone. |
| Meta rejects | Button title length, list size, token, phone number id, or 24-hour window. Client falls back to text when the interactive payload fails. |
| Wrong reply | State and phase in `[WA-STATE]`. Intent is logged as `[WA-INTENT]` only on paths that reach that log. Early returns in `worker_assignment` can skip it. |
| Duplicate replies | Same message id should be skipped. Two different ids with the same text are two messages. |
| Context lost | 24h inactivity reset, or a new booking path that calls `stripBookingContextFields`. `expires_at` column may be missing; context then stores `customer_expires_at`. |

Do not answer a customer by calling Graph from a debug script unless the user approved a real send.
