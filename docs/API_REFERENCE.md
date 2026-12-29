# API reference

All routes live under `src/app/api`. Handlers are `route.ts` exports. Auth is summarized from the module that owns the route. Re-read the handler before exposing a route. Dev routes must stay behind `src/lib/dev/guard.ts`.

## WhatsApp and health

| Method | Path | Role |
|---|---|---|
| GET | `/api/whatsapp/webhook` | Meta verify challenge. |
| POST | `/api/whatsapp/webhook` | Messages and statuses. |
| GET | `/api/health` | Process health. |
| POST | `/api/sms/webhook/inbound` | Inbound SMS log. Unused by the pilot. |

## Admin session and data

| Method | Path | Role |
|---|---|---|
| GET, POST, HEAD | `/api/admin/auth/session` | Read or create admin session. |
| POST | `/api/admin/auth/logout` | Revoke admin session. |
| POST | `/api/admin/ops/recover` | Ops recovery helper. |
| GET, POST | `/api/bookings` | List or create bookings. |
| GET, PATCH | `/api/bookings/[id]` | One booking. |
| GET, POST | `/api/customers` | List or create customers. |
| GET, PATCH | `/api/customers/[id]` | One customer. |
| GET, POST | `/api/service-requests` | List or create requests. |
| GET, PATCH | `/api/service-requests/[id]` | One request. |
| GET, POST | `/api/rate-cards` | List or create rate cards. |
| GET, PATCH | `/api/rate-cards/[id]` | One rate card. |
| GET, POST | `/api/workers/import` | Worker import. |
| POST | `/api/workers/import/admin` | Admin import path. |
| GET, PATCH, DELETE | `/api/workers/[id]` | Worker record. |
| PUT | `/api/workers/[id]/services` | Replace worker services. |
| POST | `/api/workers/[id]/documents` | Attach a document. |
| PATCH | `/api/workers/[id]/documents/[documentId]` | Review a document. |
| POST | `/api/workers/documents/upload` | Upload file. |

## Worker app

| Method | Path | Role |
|---|---|---|
| POST | `/api/worker/auth/request-otp` | Send login OTP. |
| POST | `/api/worker/auth/verify-otp` | Create worker session. |
| POST | `/api/worker/auth/logout` | End session. |
| GET | `/api/worker/me` | Current worker. |
| GET | `/api/worker/offers` | Pending offers. |
| POST, DELETE | `/api/worker/offers/[id]` | Accept or reject. |
| GET | `/api/worker/bookings` | Assigned bookings. |
| POST | `/api/worker/bookings/[id]` | Status, OTP, or cash, depending on action. |
| GET, POST | `/api/workers/offers/[token]` | Token accept page API. |
| POST | `/api/workers/bookings/[bookingId]/request-completion-otp` | Start completion OTP. |
| POST | `/api/workers/bookings/[bookingId]/confirm-cash` | Cash close. |

`next.config.ts` rewrites:

- `/api/worker/bookings/:id/request-completion-otp` → `?action=request-completion-otp`
- `/api/worker/bookings/:id/verify-completion-otp` → `?action=verify-completion-otp`
- `/api/worker/bookings/:id/confirm-cash` → `?action=confirm-cash`

## Payments and cron

| Method | Path | Role |
|---|---|---|
| POST | `/api/payments/razorpay/webhook` | Online payment events. Pilot does not use live charges. |
| GET | `/api/payments/razorpay/mock-pay` | Mock checkout. Non-production. |
| POST | `/api/payments/razorpay/mock-simulate` | Mock webhook. Non-production. |
| GET, POST | `/api/cron/expire-worker-offers` | Expire offers. Requires cron auth. |
| GET, POST | `/api/cron/expire-pending-payments` | Expire unpaid online attempts. |

## Dev only

These exist for local fixtures. They are not product APIs.

`/api/dev/whatsapp/config`, `/status`, `/reset`

`/api/dev/workers/match`, `/start-matching`, `/request-completion-otp`, `/confirm-cash`, `/seed-homigo-booking`, `/seed-panvel`

## Errors

Webhook POST usually returns HTTP 200 `{ success: true }` even when a single message fails, after marking the event failed, so Meta does not retry forever. Signature failure is 401. Missing production app secret is 503. Admin and worker routes return JSON `{ success: false, message }` with 4xx when the session or body is invalid. Read each route for the exact status.

## Next operation

After a customer webhook succeeds, the next expected event is another customer message or a status webhook. After worker accept, the next customer-visible event is the assignment WhatsApp. After completion OTP request, the next step is the worker typing the code. After cash confirm, the booking is closed.
