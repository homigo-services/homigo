# Homigo master context

This is the entry point for a developer who has never seen Homigo. The application source is the source of truth. These documents describe the repository as inspected on 16 December 2026. They do not prove that every path has been executed on a phone or against the hosted database.

## What Homigo is

Homigo is a WhatsApp-first home-services pilot for Palghar city, Maharashtra. A customer messages a WhatsApp Business number. Homigo identifies the service, the problem, the address, and a date, then offers the job to a matching worker. The worker accepts in a worker app. After the visit, the customer tells the worker a completion code. The worker confirms cash of ₹1,000. The booking closes.

There is no separate customer website for booking. The customer interface is WhatsApp. Admin and worker screens are Next.js pages in this repository.

## Who uses it

| User | How they use Homigo |
|---|---|
| Customer | Sends WhatsApp text, or taps a button or list. Never logs into the website to book. |
| Worker | Logs in with a WhatsApp OTP, sees offers, accepts or rejects, requests a completion OTP, confirms cash. |
| Administrator | Signs in with Supabase email/password plus an admin session cookie. Manages workers, bookings, customers, rate cards, and payments. |

## Business model in the current pilot

- Five services: AC Technician, Electrician, Plumber, Carpenter, Motor Technician (`src/lib/whatsapp/homigo-services.ts`).
- Listed price ₹1,000. Cash collection is ₹1,000 after a verified completion OTP.
- UPI (₹990) and Razorpay exist in code and are turned off by the cash-only pilot (`isCashOnlyPilotEnabled` in `src/lib/env/runtime.ts`). Production always forces cash-only.
- Service area is PIN **401404** only (`data/palghar-service-pincodes.json`). This is Palghar city, not the Palghar district.
- No customer booking OTP. The only customer OTP is the completion OTP, sent on WhatsApp.
- Worker login OTP is sent on WhatsApp. SMS fallback is off unless `HOMIGO_SMS_FALLBACK=true`. Production validation rejects that flag.
- Conversation understanding is deterministic. An optional OpenAI-compatible client exists in `src/lib/whatsapp/ai-understanding-client.ts` and stays off unless `WHATSAPP_AI_UNDERSTANDING=true` and an API key are set. Do not turn that on without explicit approval. It must not decide PIN validity, price, or assignment.

## How a booking moves

1. Customer message hits `POST /api/whatsapp/webhook`.
2. The handler locks the conversation, loads context, and runs the deterministic booking flow.
3. After service, problem, address, PIN, date, slot, and rate confirmation, Homigo creates a `service-request` and then a `booking`.
4. Worker matching writes `worker_service_offers` in batches of 3.
5. A worker accepts. The customer is notified on WhatsApp.
6. The assigned worker requests a completion OTP. Homigo sends it to the customer on WhatsApp.
7. The worker submits the code. `booking.otp_verified` becomes true.
8. The worker confirms cash. `booking_status` becomes `completed` and `payment_status` becomes paid/completed according to `src/lib/bookings/cash-payment-completion.ts`.

Conversation state (WhatsApp FSM) and booking status (database) are different. See [BOOKING_ENGINE.md](BOOKING_ENGINE.md).

## Words used in this repository

| Word | Meaning in Homigo |
|---|---|
| Frontend | React pages under `src/app` that run in the browser: admin, worker, manual-test. |
| Backend | TypeScript that runs on the Node server: `src/app/api/**/route.ts` and `src/lib/**`. |
| API | An HTTP route under `src/app/api`. The WhatsApp webhook is an API. |
| Database | Hosted Postgres accessed through Supabase. Tables live in schema `public`. |
| Webhook | An HTTP call Meta or Razorpay makes into Homigo. Homigo does not poll WhatsApp for new messages. |
| Authentication | Proving who the caller is: admin password, worker OTP, Meta verify token, cron secret. |
| Authorization | What that caller may do: admin session cookie, worker session cookie, service-role database access. |
| Middleware | `src/proxy.ts` (Next.js 16 proxy). It checks admin and worker session cookies before pages load. `src/middleware.ts` is deleted. |
| Server-side | Webhook handling, booking writes, OTP hashing. The customer never sees the database. |
| Client-side | Admin and worker pages fetch `/api/...` from the browser. |
| Third-party | Meta WhatsApp Cloud API, Supabase, and optional SMS or Razorpay. SMS and Razorpay are disabled in the pilot. |
| Background processing | Vercel cron hits `/api/cron/expire-worker-offers` and `/api/cron/expire-pending-payments` every 5 minutes (`vercel.json`). |
| State management | WhatsApp state is a row in `whatsapp_conversations` plus a JSON `context`. It is not Redux or React context. |
| Database transaction | Most writes are separate Supabase calls. Online payment completion uses the SQL function `complete_booking_after_online_payment` (migration 021). Cash completion is application code, not that function. |
| Idempotency | `whatsapp_processed_events.message_id` is unique, so a retried webhook does not run the booking flow twice. Notification rows also store provider message ids. |

Example: the customer sends `401404`. That is not a React state update. Meta posts JSON to the webhook. The server extracts the PIN, checks it against `data/palghar-service-pincodes.json`, writes `customers.pincode` and conversation context, then calls the WhatsApp API with the next question.

## Document map

| Document | What it answers |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | How UI, API, database, WhatsApp, workers, and payments connect. |
| [TECH_STACK.md](TECH_STACK.md) | Versions and why each tool is here. |
| [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md) | Folders and the important files. |
| [CUSTOMER_FLOW.md](CUSTOMER_FLOW.md) | WhatsApp booking from greeting to closure. |
| [WORKER_FLOW.md](WORKER_FLOW.md) | Login, offers, OTP, cash. |
| [ADMIN_FLOW.md](ADMIN_FLOW.md) | Admin screens and what is only a display. |
| [WHATSAPP_ARCHITECTURE.md](WHATSAPP_ARCHITECTURE.md) | Meta webhook, send, buttons, lists, statuses. |
| [SMART_CHAT_ENGINE.md](SMART_CHAT_ENGINE.md) | Deterministic language and intent rules. |
| [BOOKING_ENGINE.md](BOOKING_ENGINE.md) | Statuses and transitions. |
| [DATABASE_ARCHITECTURE.md](DATABASE_ARCHITECTURE.md) | Tables, migrations 018–021, relationships. |
| [OTP_AND_NOTIFICATIONS.md](OTP_AND_NOTIFICATIONS.md) | Worker login OTP and completion OTP. |
| [PAYMENT_ARCHITECTURE.md](PAYMENT_ARCHITECTURE.md) | Cash pilot and dormant Razorpay. |
| [SECURITY_AND_RELIABILITY.md](SECURITY_AND_RELIABILITY.md) | Auth, RLS, webhooks, races. |
| [TESTING_GUIDE.md](TESTING_GUIDE.md) | Scripts and what was actually run. |
| [SETUP_AND_DEPLOYMENT.md](SETUP_AND_DEPLOYMENT.md) | How to run the app. |
| [API_REFERENCE.md](API_REFERENCE.md) | HTTP routes. |
| [KNOWN_ISSUES.md](KNOWN_ISSUES.md) | Bugs and schema gaps. |
| [FEATURE_STATUS.md](FEATURE_STATUS.md) | Implemented versus not verified. |

## Rules that must not change without an explicit product decision

- Service PIN allowlist is the JSON file. Today it contains only `401404`.
- Do not add a customer booking OTP.
- Do not enable SMS, MSG91, Twilio, Razorpay, or UPI for the pilot.
- Do not send real WhatsApp messages, edit hosted rows, run production migrations, change secrets, commit, push, or deploy unless the user asks for that specific action.
- Do not connect a paid AI provider.
- Cash is ₹1,000 and only after `otp_verified` and the assigned worker confirms it.
