# Project structure

Inspected from the repository tree. `.next/` and `node_modules/` are generated and are not source. There is no `src/hooks/` directory and no `src/utils/` directory. Shared helpers live in `src/lib/`.

## Root

| Path | Role |
|---|---|
| `package.json` | Scripts and dependencies. |
| `package-lock.json` | Locked versions. |
| `tsconfig.json` | TypeScript. Path alias `@/*` → `src/*`. |
| `next.config.ts` | Fixture dist dir, dev origins, worker booking rewrites. |
| `vercel.json` | Two cron schedules. |
| `src/proxy.ts` | Session gate. Replaces deleted `src/middleware.ts`. |
| `src/instrumentation.ts` | Boot-time mock safety. |
| `data/palghar-service-pincodes.json` | The only service-area allowlist. |
| `supabase/migrations/` | SQL 001–014 and 016–021. No 015 file. |
| `scripts/` | Node tests and setup scripts. Not a Jest suite. |
| `docs/` | This documentation. |
| `.cursor/rules/` | Persistent agent rules. |
| `HOMIGO_AUDIT_REPORT.md` | Older audit note. Not this document set. |

## `src/app` pages

| Route | File | Used by |
|---|---|---|
| `/` | `src/app/page.tsx` | Public landing. |
| `/admin`, `/admin/login` | `src/app/admin/` | Operators. |
| `/admin/bookings`, `/admin/bookings/[id]` | bookings pages | Booking list and detail. |
| `/admin/customers`, `/admin/customers/[id]` | customer pages | Customer records. |
| `/admin/workers`, `/admin/workers/[id]` | worker pages | Worker records and documents. |
| `/admin/service-requests`, `[id]` | service request pages | Pre-booking requests. |
| `/admin/payments`, `[id]`, `new` | payment pages | Payment records. |
| `/admin/rate-cards` | rate card page | Prices. |
| `/admin/reports` | reports page | Counts from bookings and workers. |
| `/admin/settings` | settings page | Read-only pilot rules. No save. |
| `/worker`, `/worker/login`, `/offers`, `/bookings`, `/profile` | `src/app/worker/` | Worker app. |
| `/dev/whatsapp-simulator` | simulator page | Local fixture chat. |
| `/manual-test`, `/manual-test/customer` | manual test pages | UI walkthroughs. |

`src/app/layout.tsx` wraps the tree. `src/components/admin/AdminShell.tsx` and `AdminHeader.tsx` frame admin pages. `src/components/dev/FixtureBanner.tsx` shows when fixture mode is on.

## `src/app/api`

Every route file is listed in [API_REFERENCE.md](API_REFERENCE.md). Grouping:

- `api/whatsapp/webhook` — Meta inbound.
- `api/bookings`, `api/customers`, `api/service-requests`, `api/rate-cards` — admin data.
- `api/worker/*` — worker session APIs.
- `api/workers/*` — admin worker management and offer-token pages.
- `api/payments/razorpay/*` — dormant online payments.
- `api/cron/*` — expiry jobs.
- `api/admin/auth`, `api/admin/ops/recover` — admin session and recovery.
- `api/dev/*` — local-only helpers. Guarded by `src/lib/dev/guard.ts`.
- `api/sms/webhook/inbound` — inbound SMS. Pilot does not rely on it.
- `api/health` — process health.

## `src/lib` modules

Actively used means a route, page, or another lib imports them. Legacy means an older path that is still imported or kept for a disabled provider.

### WhatsApp (`src/lib/whatsapp/`)

| File | Responsibility |
|---|---|
| `handler.ts` | Inbound entry: delay check, lock, route to booking or worker. |
| `parser.ts` | Meta payload → text, button, or list. |
| `webhook-signature.ts`, `webhook-payload.ts` | Signature and payload helpers. |
| `client.ts` | Graph send for text, buttons, lists. Mock short-circuit. Text fallback. |
| `config.ts` | Token and phone number id resolution. |
| `interactive.ts` | Button and list payloads and scoped reply ids. |
| `conversation.ts` | Load, patch, claim processed events. |
| `conversation-lock.ts` | One inbound at a time per conversation. |
| `conversation-context.ts` | JSON context fields. |
| `conversation-inactivity.ts` | 24h reset and delayed-message gate. |
| `context-builders.ts` | Next context after a step. |
| `booking-flow.ts` | FSM steps from language through worker assignment. |
| `booking-intent.ts` | Cancel, saved address, side questions. |
| `booking-messages.ts` | Reply copy in en, mr, hi. |
| `booking-confirmation.ts`, `booking-context.ts` | Confirmation copy and booking context helpers. |
| `understand-message.ts` | Normalize, deterministic extract, optional AI. |
| `intent-extract.ts` | Entities: service, area, PIN, date, slot, yes/no. |
| `address-change-intent.ts` | Icebreaker, PIN-already, problem, arrival question. |
| `address-validate.ts` | Flat, building, area quality. |
| `location-correction.ts` | Merge address without dropping a valid PIN. |
| `pincode-validate.ts` | Maharashtra PIN shape and Palghar allowlist. |
| `input-classify.ts`, `fsm-guards.ts`, `routing.ts` | Classification and guards. |
| `service-menu.ts`, `homigo-services.ts`, `slots.ts` | Catalog, price, dates. |
| `messages.ts`, `customer.ts` | Smaller message and customer helpers. |
| `payment-mode.ts`, `service-completion-flow.ts`, `completion-messages.ts` | Payment and completion copy. |
| `apply-delivery-status.ts`, `delivery-status.ts` | Status webhooks. |
| `worker-assigned.ts` | Customer notice after assignment. |
| `ai-understanding-client.ts`, `ai-understanding-types.ts` | Optional model. Off by default. |
| `debug-log.ts`, `types.ts` | Logs and FSM types. |

`booking-flow.ts` is the orchestrator. It calls extract, merge, Supabase, and the sender. The sender calls Graph or returns a mock id.

### Other libs

| Directory | Calls / called by |
|---|---|
| `src/lib/bookings/` | Queries, rate card snapshot, completion OTP, cash close. Called by worker routes and WhatsApp completion. |
| `src/lib/workers/` | Auth, matching, offers, documents, import. Called by `/api/worker` and `/api/workers`. |
| `src/lib/customers/` | Queries, language, notify. Called by booking flow and cash completion. |
| `src/lib/payments/` | Razorpay, eligibility, online lifecycle, UPI helper. Cash path is in bookings. |
| `src/lib/notifications/whatsapp-first.ts` | WhatsApp then optional SMS. Called by worker OTP and customer notify. |
| `src/lib/sms/` | Provider switch. Pilot stays on `none` or mock. |
| `src/lib/auth/` | Admin session, cookies, token hash, secret compare. |
| `src/lib/env/` | Mock and cash-only flags. Called everywhere that sends. |
| `src/lib/service-requests/` | Request queries and matching summary. |
| `src/lib/rate-cards/` | Price rows. |
| `src/lib/admin/` | Ops recovery. |
| `src/lib/cron/auth.ts` | Cron secret check. |
| `src/lib/dev/` | Fixture data and dev route guards. Not for production traffic. |
| `src/lib/cn.ts` | Class name helper for UI. |

## Scripts

`scripts/*.mjs` are the test and setup entry points named in `package.json`. `scripts/register-ts-resolve.mjs` lets Node import TypeScript. `scripts/apply-migration-021-staging.mjs` can apply SQL to a database. Do not run it without approval. Seed scripts write Supabase. Do not run them against production.

## Active versus unused

- `src/middleware.ts` is deleted. `src/proxy.ts` is the active gate.
- AI understanding files are compiled but inactive unless env flags are set.
- Razorpay and SMS modules are compiled and covered by tests. The pilot does not call them for live money or live SMS.
- Panvel seed code (`seed-panvel-plumber-workers.ts`) is a dev fixture, not the Palghar production area.
