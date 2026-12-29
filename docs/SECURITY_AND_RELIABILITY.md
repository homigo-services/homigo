# Security and reliability

This is a code reading, not a penetration test. No policies were changed.

## Authentication and roles

| Actor | Mechanism | Authorization |
|---|---|---|
| Admin | Supabase password, then `admin_sessions` cookie | `src/proxy.ts` plus admin routes |
| Worker | WhatsApp OTP, then `worker_sessions` cookie | Worker routes check the session worker id against the booking |
| Customer | Possession of the WhatsApp number | No login. The webhook trusts Meta's signature in production. |
| Cron | Shared secret in `src/lib/cron/auth.ts` | Expire routes |
| Server | `SUPABASE_SERVICE_ROLE_KEY` | Bypasses RLS |

Session idle and absolute timeouts are in `src/lib/auth/session-policy.ts`. Expired sessions are revoked.

## Webhooks

- WhatsApp: HMAC SHA-256 of the raw body with `WHATSAPP_APP_SECRET` when in production, or when the secret and header are both present. Local dev without the secret skips verification. That is a local risk if the dev port is exposed.
- Razorpay: HMAC in `verifyRazorpayWebhookSignature`.
- Compare secrets with `src/lib/auth/secret-compare.ts` (`secretsEqual`), not `===`, for the verify token.

## Data access

- Service role on the server can read every row. Do not import `createSupabaseServiceClient` into client components.
- RLS exists for worker and conversation tables created in migrations. Legacy `customers` and `booking` policies are not in the repo. Unknown until the live project is inspected with approval.
- OTP hashes, offer token hashes, and session token hashes are stored. Plain completion OTP exists only in the WhatsApp message.
- Logs in the webhook path are written to mask mobiles (`****` last four) in several `[WA-*]` lines. Older lines may still print a short customer id. Do not add full phones or tokens.

## Input and SQL

Supabase client calls use parameters, not string-concatenated SQL, except migrations. Chat text is stored and echoed in messages. It is not executed. PIN checks require six digits and the allowlist.

## Rate, concurrency, idempotency

| Risk | Mitigation | Gap |
|---|---|---|
| Webhook retry | `whatsapp_processed_events` unique message id | Failed events can be reclaimed. A bug that returns success before the write will not retry. |
| Double booking from two messages | Conversation lock | Lock is context JSON, not a database advisory lock. A crashed lock can block or be overwritten. Read `conversation-lock.ts` before changing it. |
| Double offer accept | Status should be conditional | Confirm the update filters `status=pending` in `offer-actions.ts` before relying on it. |
| OTP brute force | 5 attempts, 10 minutes | 6 digits is enough against that cap. |
| Delayed Meta replay | 15-minute grace versus last activity | A message delayed less than 15 minutes still applies. |
| Payment double capture | Payment webhook event id and cash already-completed check | Online path unused in the pilot. |
| Graph rate limit | None in app | Burst sends can fail. |

## Logging and secrets

`src/lib/env/dev-safety.ts` refuses to boot non-production if mocks are off, unless live WhatsApp test mode is set and SMS plus Razorpay stay mocked. Production is not blocked by that guard.

Never print `.env.local`. Never commit it.

## Risks that are real today

- Local webhook without `WHATSAPP_APP_SECRET` accepts unsigned posts.
- Schema cache misses for `building_name` and `expires_at` mean address building and inactivity columns may not persist on the hosted project until migrations 019 and 020 are applied with approval.
- Service role in dev routes under `src/app/api/dev` can seed data if the guard is bypassed. `src/lib/dev/guard.ts` must stay on those routes.
- Optional AI path can send customer text to an external API if the env flag is turned on.
