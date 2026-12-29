# Architecture

Homigo is one Next.js application. WhatsApp is the customer product. Admin and worker UIs are internal tools in the same process. Postgres is hosted on Supabase. The server uses the service role for booking writes. The browser never holds that key.

## System

```mermaid
flowchart LR
  Customer[Customer WhatsApp] --> Meta[Meta Cloud API]
  Meta --> Webhook["POST /api/whatsapp/webhook"]
  WorkerApp[Worker pages] --> Api[Next.js route handlers]
  AdminApp[Admin pages] --> Api
  Webhook --> Lib["src/lib booking and chat"]
  Api --> Lib
  Lib --> Supabase[(Supabase Postgres)]
  Lib --> Meta
  Cron[Vercel cron] --> Api
```

Boundaries:

- Application code: `src/`.
- External providers: Meta Graph API, optional SMS, optional Razorpay. Pilot uses Meta only.
- Database: Supabase tables. The app does not open a raw `pg` connection. It uses `@supabase/supabase-js`.

## Frontend

Pages are React Server or Client Components under `src/app`. Admin layout is `src/components/admin/AdminShell.tsx`. Worker pages call `/api/worker/*`. There is no global client store. Each page fetches its API.

`src/proxy.ts` runs before protected pages. It hashes the session cookie, loads `admin_sessions` or `worker_sessions`, and redirects to login when the session is missing, revoked, idle, or past the absolute timeout (`src/lib/auth/session-policy.ts`).

## API

Route handlers in `src/app/api` are the HTTP boundary. They validate the caller, then call `src/lib`. The full list is [API_REFERENCE.md](API_REFERENCE.md).

## Backend business logic

| Area | Directory |
|---|---|
| WhatsApp conversation | `src/lib/whatsapp/` |
| Customers | `src/lib/customers/` |
| Bookings and completion OTP | `src/lib/bookings/` |
| Workers, matching, offers | `src/lib/workers/` |
| Payments | `src/lib/payments/` |
| Notifications | `src/lib/notifications/`, `src/lib/customers/notify.ts`, `src/lib/workers/notify-offer.ts` |
| Env safety | `src/lib/env/` |
| Admin sessions | `src/lib/auth/` |

`src/instrumentation.ts` runs once on server start: local mock safety, and a log line when live WhatsApp test mode is on.

## WhatsApp path

```mermaid
sequenceDiagram
  participant C as Customer
  participant M as Meta
  participant W as webhook/route.ts
  participant H as handler.ts
  participant B as booking-flow.ts
  participant D as Supabase
  C->>M: text, button, or list
  M->>W: POST JSON
  W->>W: signature in production
  W->>W: parseWhatsAppWebhook
  W->>D: tryClaimWebhookEvent
  W->>H: handleIncomingTextMessage
  H->>D: load conversation and lock
  H->>B: understand and step the FSM
  B->>D: patch customer, context, request, booking
  B->>M: sendWhatsAppText or buttons or list
```

Details: [WHATSAPP_ARCHITECTURE.md](WHATSAPP_ARCHITECTURE.md) and [SMART_CHAT_ENGINE.md](SMART_CHAT_ENGINE.md).

## Booking and worker lifecycle

```mermaid
stateDiagram-v2
  [*] --> Collecting: WhatsApp FSM
  Collecting --> ServiceRequest: rate card accepted
  ServiceRequest --> Offers: worker matching
  Offers --> Assigned: worker accepts
  Assigned --> OtpVerified: completion OTP
  OtpVerified --> Completed: cash confirm
  Collecting --> Cancelled: customer cancel
  Offers --> Cancelled: no worker
```

Database booking statuses are only the strings in `src/lib/bookings/types.ts`: `pending`, `assigned`, `in_progress`, `completed`, `cancelled`, plus any legacy string already stored. The WhatsApp FSM uses a longer list in `src/lib/whatsapp/types.ts`. Do not treat those as the same enum.

## OTP lifecycle

```mermaid
flowchart TD
  A[Worker login] --> B[worker_login_otps hash]
  B --> C[WhatsApp to worker]
  D[Assigned worker requests completion OTP] --> E[booking.completion_otp_hash]
  E --> F[WhatsApp to customer]
  F --> G[Worker submits code]
  G --> H[otp_verified true]
```

There is no booking-creation OTP. See [OTP_AND_NOTIFICATIONS.md](OTP_AND_NOTIFICATIONS.md).

## Notification lifecycle

Customer and worker sends go through `src/lib/notifications/whatsapp-first.ts` or `src/lib/whatsapp/client.ts`. Attempts are recorded in `notification_records` when the caller writes that table. A Graph response means Meta accepted the message. Delivery and read receipts come back later as webhook `statuses` and update rows only when the provider message id matches (`src/lib/whatsapp/apply-delivery-status.ts`). `ignored: 1` in logs means no matching notification row. That is expected for many conversational replies whose mock id is `mock_whatsapp` or whose id was not stored.

## Payment lifecycle

```mermaid
flowchart TD
  Done[otp_verified and assigned worker] --> Cash[confirm cash ₹1000]
  Cash --> Closed[booking completed]
  Online[Razorpay order and webhook] --> Rpc[complete_booking_after_online_payment]
  Rpc --> Closed
  Pilot[cash-only pilot] -.->|blocks| Online
```

See [PAYMENT_ARCHITECTURE.md](PAYMENT_ARCHITECTURE.md).

## Frontend to backend

Browser `fetch("/api/bookings")` hits the route, which uses the service client or the session user. WhatsApp does not use the browser. Meta calls the webhook directly.

## Backend to Supabase

Routes and libs call `.from("table")`. Quoted table `service-request` is used from the service-request queries. RLS is enabled on worker and conversation tables created in migrations. The service role bypasses RLS. Browser anon access is limited to policies in the SQL files. Legacy tables `customers`, `booking`, `service-request`, and `services` are not created in this repo, so their original RLS is not visible here.
