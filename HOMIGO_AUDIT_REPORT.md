# Homigo â€” Repository Audit Report

**Date:** 25 Sep 2026
**Scope:** Read-only audit. Application code, env, Supabase production records, live WhatsApp, à¤•à¤¿à¤‚à¤µà¤¾ real payments **touch à¤•à¥‡à¤²à¥‡ à¤¨à¤¾à¤¹à¥€à¤¤**.
**Source of truth:** à¤¯à¤¾ repo à¤®à¤§à¥€à¤² actual code.
**Test note:** Offline unit suites à¤¯à¤¾ audit à¤®à¤§à¥à¤¯à¥‡ run à¤•à¥‡à¤²à¥à¤¯à¤¾. Live webhook / DB / Razorpay E2E **à¤¯à¤¾ turn à¤®à¤§à¥à¤¯à¥‡ run à¤•à¥‡à¤²à¥à¤¯à¤¾ à¤¨à¤¾à¤¹à¥€à¤¤**. Tests pass â‰  production ready.

---

## A. HOMIGO ARCHITECTURE

### Stack
- **Next.js 16** App Router + **TypeScript** + **React 19**
- **Supabase/PostgreSQL** (`createSupabaseServiceClient` â€” service role; browser à¤¸à¤¾à¤ à¥€ `@supabase/ssr` + anon key)
- WhatsApp Cloud API webhook
- Razorpay UPI (webhook + optional mock)
- SMS/OTP (Twilio / MSG91 / mock)
- Vercel cron: `vercel.json` â†’ `/api/cron/expire-worker-offers` every 5 minutes

### à¤®à¥à¤–à¥à¤¯ folders
| Path | Role |
|---|---|
| `src/app/api/whatsapp/webhook/` | Meta GET verify + POST inbound |
| `src/app/api/payments/razorpay/` | Webhook + dev-only `mock-pay` |
| `src/app/api/worker/` | Worker OTP login, offers, bookings |
| `src/app/api/admin/` | Admin session/logout |
| `src/app/api/cron/` | Offer expiry |
| `src/app/api/health/` | Public health (secrets à¤¨à¤¾à¤¹à¥€à¤¤) |
| `src/app/api/dev/` | Dev-only seed/reset/simulator APIs |
| `src/app/admin/` | Admin UI |
| `src/app/worker/` | Worker UI |
| `src/app/dev/whatsapp-simulator/` | Local simulator (prod à¤®à¤§à¥à¤¯à¥‡ 404) |
| `src/lib/whatsapp/` | FSM, extract, validation, messages, AI layer |
| `src/lib/workers/` | Matching, offers, WhatsApp worker replies |
| `src/lib/payments/` | Razorpay + UPI complete |
| `src/lib/auth/` | Admin/worker session policy |
| `src/lib/bookings/` | Booking queries, OTP, cash complete |
| `supabase/migrations/` | 001â€“020 (workers, WhatsApp, payments, sessions) |
| `data/palghar-service-pincodes.json` | Palghar city PIN whitelist |
| `scripts/` | Tests, seeds, env validation |

### Request / data flow (actual)
```
Meta POST /api/whatsapp/webhook
  â†’ verifyWhatsAppWebhookSignature (prod à¤®à¤§à¥à¤¯à¥‡ required)
  â†’ parseWhatsAppWebhook
  â†’ tryClaimWebhookEvent (whatsapp_processed_events)
  â†’ handleIncomingTextMessage
      â†’ withConversationLock
      â†’ worker WhatsApp offer/OTP (dual-role)
      â†’ applyConversationInactivityIfNeeded (24h)
      â†’ state router (language / booking FSM / payment / completion)
  â†’ handleBookingFlow â†’ understandCustomerMessage (optional AI)
      â†’ extractBookingIntent + classifyCustomerIntent
      â†’ Palghar PIN / address / date / slot validators
      â†’ persist customer + conversation context
      â†’ rate card â†’ startWorkerMatchingWithNotifications
```

### Key functions
- `POST` / `GET` â€” `src/app/api/whatsapp/webhook/route.ts`
- `handleIncomingTextMessage`, `processIncomingTextMessage` â€” `src/lib/whatsapp/handler.ts`
- `handleBookingFlow`, `applyExtractedIntent`, `continueFromKnownData` â€” `src/lib/whatsapp/booking-flow.ts`
- `extractBookingIntent` â€” `src/lib/whatsapp/intent-extract.ts`
- `understandCustomerMessage` â€” `src/lib/whatsapp/understand-message.ts`
- `isHomigoServiceAreaPincode` â€” `src/lib/whatsapp/pincode-validate.ts`
- `validateBookingLocation` â€” `src/lib/whatsapp/address-validate.ts`
- `validateBookingDateAndSlot` â€” `src/lib/whatsapp/slots.ts`
- `matchWorkersForServiceRequest` â€” `src/lib/workers/matching.ts`
- `markBookingPaymentCompleted` â€” `src/lib/payments/upi-payment.ts`
- `parsePaymentModeSelection` â€” `src/lib/whatsapp/payment-mode.ts`

---

## B. CUSTOMER BOOKING FLOW

**Prompt à¤®à¤§à¥€à¤² expected order** à¤†à¤£à¤¿ **code à¤®à¤§à¥€à¤² actual order à¤µà¥‡à¤—à¤³à¥‡ à¤†à¤¹à¥‡à¤¤.** Code à¤¹à¤¾ final truth.

### Actual step-by-step

1. **Inbound WhatsApp text** (unsupported types â†’ `handleUnsupportedMessageType`).
2. **Language** â€” new user: `language_selection`. `parseLanguageSelection` = `1`/`marathi`, `2`/`hindi`, `3`/`english`. Language confirm à¤¹à¥‹à¤ˆà¤ªà¤°à¥à¤¯à¤‚à¤¤ booking FSM à¤®à¤§à¥à¤¯à¥‡ à¤œà¤¾à¤¤ à¤¨à¤¾à¤¹à¥€; extract fields context à¤®à¤§à¥à¤¯à¥‡ store à¤¹à¥‹à¤Š à¤¶à¤•à¤¤à¤¾à¤¤ à¤ªà¤£ language menu à¤ªà¤°à¤¤ à¤¯à¥‡à¤¤à¥‹.
3. **Service** â€” `service_selection`. Catalog (`HOMIGO_BOOKING_SERVICE_NAMES`): AC Technician, Electrician, Plumber, Carpenter, Motor Technician. Numbered menu **à¤•à¤¿à¤‚à¤µà¤¾** NL name/alias.
4. **Location** â€” `address_collection` / `pincode_collection`. Area + PIN + flat/building. Saved-address confirm phases: `confirm_saved_address`, `confirm_address_consistency`.
5. **Palghar serviceability** â€” à¤«à¤•à¥à¤¤ PIN **`401404`**. `401xxx` prefix rule **à¤¨à¤¾à¤¹à¥€**. Vasai `401201`, New Panvel `410501` = out of service.
6. **Date** â€” `date_selection`. Menu 1=today, 2=tomorrow, 3=custom. NL: today/tomorrow/udya/weekday. Timezone: `Asia/Kolkata`. Window: today â€¦ today+7.
7. **Slot** â€” `slot_selection`. Slots 1â€“5 = 2 hours; **slot 6 = `18:00-19:00` (1 hour)** â€” expected â€œà¤¸à¤°à¥à¤µ slots 2-hourâ€ à¤¶à¥€ mismatch.
8. **Rate card** â€” `rate_card_confirmation`. Accept (`1` / NL yes) â†’ matching. Reject (`2` / NL no). Language reset à¤¹à¥‹à¤¤ à¤¨à¤¾à¤¹à¥€. Address/service change à¤¯à¤¾ step à¤µà¤° supported.
9. **Worker matching** â€” `worker_assignment`. Batches of 3, offer TTL 30 min, cron expires offers.
10. **Booking confirmed** â€” `booking_confirmed` (`booking-confirmation.ts`). Worker details customer à¤²à¤¾. **à¤¯à¤¾ step à¤µà¤° payment collect à¤¹à¥‹à¤¤ à¤¨à¤¾à¤¹à¥€.**
11. **Service in progress** â€” `service_in_progress`.
12. **Completion OTP** â€” worker request OTP; customer WhatsApp/SMS verify.
13. **Payment selection** â€” `service_completion` phase `payment_selection`. Cash / UPI (`1`/`cash` à¤•à¤¿à¤‚à¤µà¤¾ `2`/`upi` + NL phrases).
14. **Payment pending** â€” cash wait / Razorpay link.
15. **Completed** â€” à¤«à¤•à¥à¤¤ verified Razorpay webhook à¤•à¤¿à¤‚à¤µà¤¾ cash-complete path.

### Prompt vs code
| Expected | Actual |
|---|---|
| Confirmation à¤¨à¤‚à¤¤à¤° à¤²à¤—à¥‡à¤š payment | Payment **service completion OTP à¤¨à¤‚à¤¤à¤°** |
| Area+PIN â†’ full address â†’ date | FSM location à¤†à¤§à¥€, à¤®à¤— date/slot, à¤®à¤— rate card |
| `booking_confirmation` state | Types à¤®à¤§à¥à¤¯à¥‡ à¤†à¤¹à¥‡ à¤ªà¤£ **orphan** â€” dedicated handler à¤¨à¤¾à¤¹à¥€ (`fsm-guards.ts` `ORPHAN_CONVERSATION_STATES`) |
| Maid / bathroom cleaning | Extract à¤¹à¥‹à¤¤à¥‹ (`Maid`) à¤ªà¤£ catalog à¤®à¤§à¥à¤¯à¥‡ **à¤¨à¤¾à¤¹à¥€** â†’ `service_id` à¤®à¤¿à¤³à¤¤ à¤¨à¤¾à¤¹à¥€ |

**Status:** Core FSM **IMPLEMENTED â€” NOT E2E VERIFIED** (live WhatsAppâ†’workerâ†’Razorpay à¤¯à¤¾ audit à¤®à¤§à¥à¤¯à¥‡ à¤¨à¤¾à¤¹à¥€).

---

## C. WORKER FLOW

1. Admin approve worker (`workers.status`).
2. Matching: same service + `workerMatchesCustomerServiceArea` (Palghar PIN/area).
3. Offer batch (`worker_service_offers`), WhatsApp notify (`notify-offer.ts` / `worker-whatsapp.ts`).
4. Accept/reject: token links `/api/workers/offers/[token]` à¤•à¤¿à¤‚à¤µà¤¾ worker app `/api/worker/offers`.
5. First accept wins (`014_worker_offer_acceptance.sql` / `offer-acceptance.ts`).
6. Worker app: OTP login (`/api/worker/auth/request-otp`, `verify-otp`), session cookie, idle 15m / absolute 8h (`session-config.ts`).
7. Active bookings `/worker/bookings`; request completion OTP; cash confirm routes exist (`/api/workers/bookings/[bookingId]/confirm-cash`).
8. Cron `/api/cron/expire-worker-offers` + `CRON_SECRET` Bearer.

**Status:** Matching + OTP + sessions **IMPLEMENTED â€” NOT E2E VERIFIED**. Dual-role (same number customer+worker) handler à¤®à¤§à¥à¤¯à¥‡ special-cased.

---

## D. ADMIN FLOW

- UI: `/admin` dashboard, bookings, customers, service-requests, workers, rate-cards, payments, reports, settings.
- Auth: Supabase Auth user **+** `admin_sessions` hashed cookie (`middleware.ts`). Idle/absolute timeout.
- APIs: `requireAdminApiAccess` â€” live admin session **à¤•à¤¿à¤‚à¤µà¤¾** `ADMIN_API_SECRET` (`x-admin-secret` / Bearer) machine scripts à¤¸à¤¾à¤ à¥€ (`admin-session.ts`).
- Worker import: `WORKERS_IMPORT_SECRET`.
- Visibility: booking/customer/worker/payment pages à¤†à¤¹à¥‡à¤¤.

**Status:** UI + session lock **IMPLEMENTED â€” NOT E2E VERIFIED** (à¤¯à¤¾ audit à¤®à¤§à¥à¤¯à¥‡ browser login à¤¨à¤¾à¤¹à¥€).

---

## E. PAYMENT FLOW

1. Mode select: `parsePaymentModeSelection` â€” `1`/`cash`, `2`/`upi`, plus NL (`Online payment karaycha ahe`, `Pay online`, `Google Pay`, `Cash ne dein`). Questions (`Payment kasa karaycha?`) â†’ clarification menu, **selection à¤¨à¤¾à¤¹à¥€**.
2. UPI: `initiateUpiPaymentForBooking` â†’ Razorpay payment link.
3. Success: `POST /api/payments/razorpay/webhook`
   - Signature: `verifyRazorpayWebhookSignature` (prod / non-mock)
   - Dedupe: `payment_webhook_events` unique `(provider, event_id)` code `23505`
   - Then `markBookingPaymentCompleted`
4. Mock pay: `/api/payments/razorpay/mock-pay` â€” **production à¤®à¤§à¥à¤¯à¥‡ 403**.
5. `RAZORPAY_MOCK_MODE` production à¤®à¤§à¥à¤¯à¥‡ ignore (`isRazorpayMockModeEnabled`).
6. AI / customer text **payment_status=completed à¤¸à¥‡à¤Ÿ à¤•à¤°à¤¤ à¤¨à¤¾à¤¹à¥€**. `PAYMENT_CONFIRMATION` â†’ FAQ `PAYMENT_QUERY`.

**Refund / cancel-payment:** repo à¤®à¤§à¥à¤¯à¥‡ refund API **NOT IMPLEMENTED**.
**Status:** Webhook path **IMPLEMENTED â€” NOT E2E VERIFIED** (real Razorpay à¤¨à¤¾à¤¹à¥€).

---

## F. DATABASE

### Migrations in this repo (001â€“020)
Workers, documents, rate cards, WhatsApp conversations + processed events, worker offers, worker sessions, SMS inbound, login OTPs, `booking_online_payments`, `payment_webhook_events`, admin sessions, customer address components, conversation `last_activity_at` / `expires_at`.

### Core booking tables
`customers`, `service-request`, `booking` **à¤¯à¤¾ repo à¤šà¥à¤¯à¤¾ CREATE TABLE migrations à¤®à¤§à¥à¤¯à¥‡ à¤¨à¤¾à¤¹à¥€à¤¤** (009 à¤¤à¥à¤¯à¤¾à¤‚à¤¨à¤¾ â€œexistingâ€ à¤®à¤¾à¤¨à¤¤à¥‡). Relationships code à¤®à¤§à¥à¤¯à¥‡: customer â†’ service-request â†’ booking â†’ worker; booking â†’ `booking_online_payments`.

### RLS
- WhatsApp / worker / payment / session tables: RLS **enabled**; policies à¤¬à¤¹à¥à¤¤à¥‡à¤• service-role oriented.
- `customers` / `booking` / `service-request` RLS **à¤¯à¤¾ repo à¤®à¤§à¥à¤¯à¥‡ define à¤¨à¤¾à¤¹à¥€** â†’ remote schema **NOT VERIFIED**.

### Seed
- SQL catalog seed **NOT IMPLEMENTED** in migrations.
- JS seeds: `scripts/seed-homigo-booking-test-data.mjs`, `scripts/seed-panvel-plumber-workers.mjs` (test/dev).

### Indexes
Booking customer/worker/status/date; service-request customer/status; customers area/pincode; payment webhook uniqueness.

---

## G. WHATSAPP

| Topic | Finding |
|---|---|
| Webhook GET | `hub.verify_token` vs `WHATSAPP_WEBHOOK_VERIFY_TOKEN` |
| Webhook POST | Prod à¤®à¤§à¥à¤¯à¥‡ `WHATSAPP_APP_SECRET` + `x-hub-signature-256` mandatory |
| Parser | `parseWhatsAppWebhook`, `normalizeWhatsAppMobile` |
| Idempotency | `tryClaimWebhookEvent` â€” duplicate skip |
| Lock | `withConversationLock` â€” context lock, 30s TTL, poll |
| FSM | Deterministic; AI optional hints only |
| Timeout | 24h sliding `last_activity_at` + `expires_at`. Reset **booking rows delete à¤•à¤°à¤¤ à¤¨à¤¾à¤¹à¥€**, à¤ªà¤£ conversation `booking_id` unlink à¤•à¤°à¤¤à¥‡ |
| Protected states | Payment/confirmed states à¤¸à¤¾à¤ à¥€ inactivity skip **à¤¨à¤¾à¤¹à¥€** â€” 24h à¤¨à¤‚à¤¤à¤° `payment_pending` à¤¸à¥à¤¦à¥à¤§à¤¾ `service_selection` à¤µà¤° reset à¤¹à¥‹à¤Š à¤¶à¤•à¤¤à¥‡ |
| AI | Optional OpenAI-compatible; `WHATSAPP_AI_UNDERSTANDING=true` + key. Default off. Timeout 2500ms. Language/payment states à¤µà¤° call à¤¨à¤¾à¤¹à¥€ |
| Language re-ask | PIN/rate-card à¤¨à¤‚à¤¤à¤° language menu **à¤ªà¥à¤¨à¥à¤¹à¤¾ à¤¨à¤¾à¤¹à¥€** (confirmed language). New user à¤²à¤¾ à¤ªà¤¹à¤¿à¤²à¥à¤¯à¤¾à¤‚à¤¦à¤¾ menu à¤¹à¤µà¤¾ |

---

## H. VALIDATION

| Field | Rule (code) |
|---|---|
| Service | Catalog + aliases. Cleaning/Maid bookable à¤¨à¤¾à¤¹à¥€ |
| Area | Specific locality; broad â€œNavi Mumbaiâ€ / â€œPanvelâ€ alone reject (`broad_area`) |
| PIN | 6-digit Indian + Maharashtra check + **Palghar whitelist `401404` only** (`data/palghar-service-pincodes.json`) |
| Address | Visit details (flat + building); garbage `qbcd` / `1234` reject |
| Date | IST, past reject, 7-day window, stale schedule recovery |
| Slot | Started/past slots reject (`validateBookingDateAndSlot`) |
| Rate card | Active card, accept/reject; invalid â†’ `INVALID_RATE_CARD_REPLY` |
| Mid-flow change | Service / address / PIN / date / slot / cancel / back supported (partial) |

---

## I. TESTING

### à¤¯à¤¾ audit à¤®à¤§à¥à¤¯à¥‡ run (offline, no live API)

| Command | Result |
|---|---|
| `npm run test:whatsapp:fsm` | **132/132 passed** |
| `npm run test:whatsapp:intent` | **100/100 passed** |
| `npm run test:whatsapp:location` | **59/59 passed** |
| `npm run test:whatsapp:address-change` | **45/45 passed** |
| `npm run test:whatsapp:understanding` | **26/26 passed** |
| `npm run test:whatsapp:natural-booking` | **64/64 passed** |
| `npm run test:whatsapp:payment-selection` | **15/15 passed** |
| `npm run test:pincode` | **53/53 passed** |
| `npm run test:palghar:district` | **16/16 passed** |
| `npm run test:address` | **34/34 passed** |
| `npm run test:session` | **15/15 passed** |
| `npm run test:location:snapshot` | **14/14 passed** |
| `npm run test:whatsapp:routing` | **21/21 passed** |

**FAIL à¤¨à¤¾à¤¹à¥€** à¤¯à¤¾ offline set à¤®à¤§à¥à¤¯à¥‡.

### Unexecuted (localhost / Supabase / payments à¤²à¤¾à¤—à¤¤à¤¾à¤¤)
`test:whatsapp`, `test:whatsapp:booking`, `test:whatsapp:e2e`, `test:whatsapp:input`, `test:whatsapp:hardening`, `test:conversation:inactivity`, `test:booking:*` (live), `test:service:completion:payment`, `test:cash:completion`, `test:homigo:production`, `test:worker:*` (à¤¬à¤¹à¥à¤¤à¥‡à¤•), `test:workers`.

**Coverage gaps:** Live Meta webhook, real Razorpay, concurrent two-message race, worker accept under load, admin UI, inactivity vs `payment_pending`.
**Flaky risk:** Shared-session live WhatsApp scripts (input/hardening/inactivity) à¤ªà¥‚à¤°à¥à¤µà¥€ session pollution à¤¨à¥‡ fail à¤à¤¾à¤²à¥‡ à¤¹à¥‹à¤¤à¥‡ â€” **à¤¯à¤¾ turn à¤®à¤§à¥à¤¯à¥‡ re-run à¤¨à¤¾à¤¹à¥€**.
**Isolation:** Offline suites DB à¤µà¤¾à¤ªà¤°à¤¤ à¤¨à¤¾à¤¹à¥€à¤¤. Live suites shared test mobile à¤µà¤¾à¤ªà¤°à¤¤à¤¾à¤¤.

---

## J. CURRENT DEFECTS

| # | File / function | Issue | Actual vs expected | Severity | Recommended fix (apply à¤•à¤°à¥‚ à¤¨à¤•à¤¾) |
|---|---|---|---|---|---|
| 1 | `conversation-inactivity.ts` `resetExpiredConversation` | 24h à¤¨à¤‚à¤¤à¤° **à¤¸à¤°à¥à¤µ** FSM states reset, `booking_id` unlink | Expected: confirmed/payment/in-progress wipe à¤¨à¤•à¥‹ | **HIGH** | Terminal states skip à¤•à¤°à¤¾; booking row intact à¤ à¥‡à¤µà¤¾ |
| 2 | `README.md` | Stale docs: Kothrud/`411038`, â€œworker matching not implementedâ€ | Code à¤†à¤¤à¤¾ Palghar-only + matching à¤†à¤¹à¥‡ | **MEDIUM** | README production truth à¤¶à¥€ align à¤•à¤°à¤¾ |
| 3 | `homigo-services.ts` / `intent-extract.ts` | Bathroom cleaning â†’ Maid, catalog à¤¬à¤¾à¤¹à¥‡à¤° | User book à¤ªà¥‚à¤°à¥à¤£ à¤•à¤°à¥‚ à¤¶à¤•à¤¤ à¤¨à¤¾à¤¹à¥€ | **MEDIUM** | Explicit â€œservice à¤¨à¤¾à¤¹à¥€â€ reply à¤•à¤¿à¤‚à¤µà¤¾ catalog decision |
| 4 | `slots.ts` `TIME_SLOTS[5]` | Slot 6 = 1 hour | Prompt à¤®à¥à¤¹à¤£à¤¤à¥‡ 2-hour slots | **LOW** | Product confirm: 18â€“20 à¤•à¤¿à¤‚à¤µà¤¾ 1h evening à¤ à¥‡à¤µà¤¾ |
| 5 | `intent-extract.ts` | `nako udya, Saturdayâ€¦` â†’ area `Nako` leak à¤¹à¥‹à¤Š à¤¶à¤•à¤¤à¥‡ | Conversational word area à¤¨à¤¸à¤¾à¤µà¥€ | **LOW** | `nako` stop-list |
| 6 | `types.ts` / `fsm-guards.ts` | `booking_confirmation`, `alternate_mobile_confirmation`, `reschedule` orphan | Heal à¤¹à¥‹à¤¤à¥‡; dedicated flow à¤¨à¤¾à¤¹à¥€ | **MEDIUM** | States use à¤•à¤°à¤¾ à¤•à¤¿à¤‚à¤µà¤¾ deprecate |
| 7 | `handler.ts` language_selection | NL booking text language menu block à¤•à¤°à¤¤à¥‡ | Full NL booking expected | **MEDIUM** | Safe language skip à¤«à¤•à¥à¤¤ explicit language tokens |
| 8 | Payments | Refunds à¤¨à¤¾à¤¹à¥€à¤¤ | Failed/duplicate capture à¤¨à¤‚à¤¤à¤° money-back path à¤¨à¤¾à¤¹à¥€ | **HIGH** (ops) | Manual runbook + later refund API |
| 9 | README / product | Payment confirmation à¤¨à¤‚à¤¤à¤° à¤¨à¤¾à¤¹à¥€, OTP à¤¨à¤‚à¤¤à¤° à¤†à¤¹à¥‡ | Stakeholder expectation mismatch | **MEDIUM** | Docs/training update |
| 10 | Live test isolation | Shared WhatsApp test mobile | Parallel suites à¤à¤•à¤®à¥‡à¤•à¤¾à¤‚à¤¨à¤¾ à¤¤à¥‹à¤¡à¤¤à¤¾à¤¤ | **MEDIUM** | Unique mobile per suite |

---

## K. PRODUCTION BLOCKERS

### BLOCKER
- Production env complete à¤¨à¤¾à¤¹à¥€ à¤¤à¥‹à¤µà¤° go-live à¤¨à¤•à¥‹: `npm run validate:production-env` (`NODE_ENV=production`) â€” `REQUIRED` list à¤®à¤§à¥à¤¯à¥‡ WhatsApp, Razorpay webhook secret, `CRON_SECRET`, `ADMIN_API_SECRET`, `WORKERS_IMPORT_SECRET`, `SMS_PROVIDER`, Supabase, `NEXT_PUBLIC_APP_URL`.
- Mock flags prod à¤®à¤§à¥à¤¯à¥‡ `true` à¤…à¤¸à¤¤à¥€à¤² à¤¤à¤° validator fail (`WHATSAPP_MOCK_SEND`, `SMS_MOCK_SEND`, `RAZORPAY_MOCK_MODE`).
- Meta webhook HTTPS + verify token + app secret prod POST à¤µà¤° mandatory.
- à¤•à¤¿à¤®à¤¾à¤¨ 1 approved Palghar (`401404`) worker **à¤ªà¥à¤°à¤¤à¥à¤¯à¥‡à¤•** live service à¤¸à¤¾à¤ à¥€ â€” à¤¨à¤¾à¤¹à¥€à¤¤à¤° matching `worker_not_found`.
- Active rate cards à¤ªà¥à¤°à¤¤à¥à¤¯à¥‡à¤• catalog service à¤¸à¤¾à¤ à¥€.

### HIGH
- Inactivity reset `payment_pending` / `booking_confirmed` conversation unlink à¤•à¤°à¥‚ à¤¶à¤•à¤¤à¥‡.
- Refund/chargeback process **NOT IMPLEMENTED**.
- `customers`/`booking` RLS à¤¯à¤¾ repo à¤®à¤§à¥à¤¯à¥‡ à¤¦à¤¿à¤¸à¤¤ à¤¨à¤¾à¤¹à¥€ â€” service-role leak surface **NOT VERIFIED**.
- Live E2E (WhatsApp â†’ OTP â†’ Razorpay) à¤¯à¤¾ audit à¤®à¤§à¥à¤¯à¥‡ unverified.
- CORS/rate-limit WhatsApp/Razorpay routes à¤µà¤° **NOT IMPLEMENTED** (Meta retries + abuse).

### MEDIUM
- README/simulator examples non-Palghar (Kothrud) â€” ops confusion.
- Language menu new users à¤¸à¤¾à¤ à¥€ NL booking à¤¥à¤¾à¤‚à¤¬à¤µà¤¤à¥‡.
- Cleaning extract vs catalog gap.
- Orphan FSM states.
- Shared-session live tests flaky.

### LOW
- Slot 6 duration 1h.
- `nako` area leak.
- AI default off â€” deterministic path à¤ªà¥à¤°à¥‡à¤¸à¥‡ à¤†à¤¹à¥‡.
- Health check `ok` à¤¸à¤¾à¤ à¥€ WhatsApp/Razorpay **critical à¤¨à¤¾à¤¹à¥€à¤¤** (`health/route.ts` â€” à¤«à¤•à¥à¤¤ supabase, cron, app_url, no mock warnings).

---

## L. ALREADY WORKING

Rework à¤•à¤°à¥‚ à¤¨à¤•à¤¾ (code-traced + offline tests):

- Deterministic booking FSM + conversation lock + webhook claim
- Palghar PIN whitelist **à¤«à¤•à¥à¤¤ 401404**
- Address quality (broad / garbage reject)
- Address-change + OOS recovery + `awaiting_new_location`
- IST date/slot validation + stale schedule recovery
- Rate-card accept/reject without language reset
- Optional AI grounded extract; AI cannot write payment
- NL payment mode select vs payment-question clarification
- Area stop-list (`maza`, `available`, payment words)
- Time extract houseNumber pollute à¤¨à¤•à¥‹ (`sakali 10 vajta`)
- FAQ service-availability resume (AC + Palghar only)
- Razorpay signature + event dedupe + mock-pay prod lockdown
- Admin/worker session idle/absolute timeout
- Dev routes `devOnlyJsonResponse` â†’ prod 404
- Cron secret on offer expiry
- Health endpoint secrets expose à¤•à¤°à¤¤ à¤¨à¤¾à¤¹à¥€

---

## M. NOT VERIFIED

Code à¤†à¤¹à¥‡, live/E2E à¤¬à¤¾à¤•à¥€:

- Real Meta inbound/outbound delivery
- Worker accept race (à¤¦à¥‹à¤¨ workers à¤à¤•à¤¾à¤š à¤µà¥‡à¤³à¥€)
- Completion OTP SMS delivery (Twilio/MSG91)
- Razorpay live capture + link open
- Cash completion ops path
- Admin UI end-to-end
- Inactivity vs in-progress booking
- Concurrent inbound messages (lock stress)
- Remote DB RLS on `customers` / `booking`
- Vercel cron actually firing in deployed env
- AI live model quality (EN/HI/MR)

Label: **IMPLEMENTED â€” NOT E2E VERIFIED**

---

## N. MISSING

- **Refunds / payment cancel API** â€” NOT IMPLEMENTED
- **HTTP rate limiting / CORS policy** on public webhooks â€” NOT IMPLEMENTED
- **SQL seed** for services/rate cards/admin â€” NOT IMPLEMENTED (JS seeds à¤«à¤•à¥à¤¤)
- **Base schema migrations** for `customers` / `booking` / `service-request` â€” à¤¯à¤¾ repo à¤®à¤§à¥à¤¯à¥‡ à¤¨à¤¾à¤¹à¥€à¤¤
- **Bathroom/home cleaning** as bookable service â€” NOT IMPLEMENTED
- **New-user full NL booking without language menu** â€” NOT IMPLEMENTED
- **`booking_confirmation` / `reschedule` / `alternate_mobile` dedicated handlers** â€” NOT IMPLEMENTED (orphan heal à¤«à¤•à¥à¤¤)
- **Customer payment immediately after booking confirm** â€” NOT IMPLEMENTED (design: pay after job OTP)
- **401xxx district service area** â€” NOT IMPLEMENTED (city PIN only)
- **Observability** (Sentry/PagerDuty) â€” NOT IMPLEMENTED in repo
- **Customer-facing web booking app** â€” WhatsApp-first; public site `src/app/page.tsx` marketing/entry à¤«à¤•à¥à¤¤

---

## O. FINAL GO-LIVE PLAN

Dependency order. à¤ªà¥à¤°à¤¤à¥à¤¯à¥‡à¤• step à¤ªà¥‚à¤°à¥à¤£ à¤à¤¾à¤²à¥à¤¯à¤¾à¤¶à¤¿à¤µà¤¾à¤¯ à¤ªà¥à¤¢à¥‡ à¤œà¤¾à¤Š à¤¨à¤•à¤¾.

1. **Env freeze**
   Action: `NODE_ENV=production node scripts/validate-production-env.mjs` (à¤•à¤¿à¤‚à¤µà¤¾ `npm run validate:production-env` with `NODE_ENV=production`).
   Files: `scripts/validate-production-env.mjs`.
   Expected: missing/forbidden = 0.
   Next: secrets Vercel à¤®à¤§à¥à¤¯à¥‡ set (values à¤¯à¤¾ report à¤®à¤§à¥à¤¯à¥‡ à¤¨à¤¾à¤¹à¥€à¤¤).

2. **Migrations apply (staging first)**
   Action: Supabase staging à¤µà¤° 001â€“020 apply; remote à¤µà¤° `customers`/`booking` RLS review.
   Files: `supabase/migrations/*.sql`.
   Test: staging `\d` / dashboard.
   Expected: conversations, offers, payment_webhook_events, admin_sessions columns exist.
   Next: prod migration à¤«à¤•à¥à¤¤ staging green à¤¨à¤‚à¤¤à¤°.

3. **Catalog + workers + rate cards**
   Action: 5 catalog services, Palghar `401404` approved workers, active rate cards.
   Files: admin UI / `seed-homigo-booking-test-data.mjs` (staging only).
   Test: `npm run test:pincode`, `npm run test:palghar:district`.
   Expected: `401404` valid; `410501` outside.

4. **Offline regression gate**
   Action: section I à¤®à¤§à¥€à¤² à¤¸à¤°à¥à¤µ offline npm scripts.
   Expected: zero FAIL.
   Next: staging deploy.

5. **Staging deploy + health**
   Action: Vercel staging; `GET /api/health`.
   Files: `src/app/api/health/route.ts`.
   Expected: `ok: true`, `warnings: []`, `razorpay_configured` / `whatsapp_configured` true.
   Next: webhook wiring.

6. **Meta + Razorpay staging webhooks**
   Action: WhatsApp GET verify; POST signature; Razorpay webhook URL + secret.
   Files: `src/app/api/whatsapp/webhook/route.ts`, `src/app/api/payments/razorpay/webhook/route.ts`.
   Test: Meta challenge 200; invalid signature 401; duplicate event `{duplicate:true}`.
   Expected: no mock flags.

7. **Staging booking E2E (Palghar only)**
   Action: Simulator à¤•à¤¿à¤‚à¤µà¤¾ test number: language â†’ AC/Plumber â†’ Palghar `401404` + flat/building â†’ date/slot â†’ rate accept â†’ worker accept â†’ OTP â†’ UPI test / cash.
   Commands: `npm run test:whatsapp:e2e`, `test:homigo:production` **à¤«à¤•à¥à¤¤ staging + mock/test keys**.
   Expected: booking_confirmed â†’ payment complete à¤«à¤•à¥à¤¤ webhook/cash path à¤¨à¥‡.
   Next: inactivity + negative cases.

8. **Negative / safety pass**
   Action: empty/gibberish/5-digit PIN/OOS PIN/cancel/change address/duplicate webhook.
   Test: `test:whatsapp:hardening`, `test:whatsapp:input` **isolated mobiles**.
   Expected: no crash; Palghar whitelist hold; payment not marked paid from text.

9. **Inactivity policy decision**
   Action: confirm whether 24h reset `payment_pending` à¤µà¤° à¤šà¤¾à¤²à¥‚ à¤ à¥‡à¤µà¤¾à¤¯à¤šà¥‡.
   File: `conversation-inactivity.ts`.
   Expected: product sign-off. Fix **à¤¯à¤¾ audit à¤¨à¤‚à¤¤à¤°à¤šà¥à¤¯à¤¾ phase** à¤®à¤§à¥à¤¯à¥‡ (à¤†à¤¤à¤¾ code change à¤¨à¤¾à¤¹à¥€).

10. **Cron live check**
    Action: Vercel cron logs; `CRON_SECRET` Bearer.
    File: `vercel.json`, `src/app/api/cron/expire-worker-offers/route.ts`.
    Expected: expired offers process; unauthorized 401.

11. **Ops runbook**
    Action: refunds manual (Razorpay dashboard), worker-not-found, OOS messaging.
    Expected: on-call knows payment is post-OTP.

12. **Production cutover**
    Action: prod env validate â†’ migrate â†’ workers/rate cards â†’ Meta/Razorpay prod URLs â†’ one controlled live booking in Palghar.
    Expected: health 200; first real booking complete; no mock routes used.
    **Stop** à¤œà¤° webhook signature fail, matching empty, à¤•à¤¿à¤‚à¤µà¤¾ payment complete without Razorpay/cash verify.

---

## Negative scenarios (code path exists?)

| Scenario | Handled in code? |
|---|---|
| Empty / whitespace | Yes â€” UNKNOWN / keep step |
| Gibberish / `qbcd` | Yes â€” address reject |
| Numbers only / 5â€“7 digit PIN | Yes â€” `invalidPincode` |
| Invalid MH PIN / non-serviceable | Yes â€” Maharashtra + Palghar whitelist |
| Serviceable PIN + wrong area | Partial â€” `validateAreaAndPincode` / mismatch |
| Broad address (Navi Mumbai / Panvel alone) | Yes â€” `broad_area` |
| Duplicate WhatsApp webhook | Yes â€” `tryClaimWebhookEvent` |
| Repeated button | Yes â€” idempotent-ish menu re-entry |
| Out-of-order / old message | Partial â€” extract out-of-order; Meta timestamp reorder **à¤¨à¤¾à¤¹à¥€** |
| Stale session 24h | Yes reset â€” à¤ªà¤£ payment states unprotected |
| Past / stale date or started slot | Yes â€” `validateBookingDateAndSlot` + recovery |
| Unavailable worker | Yes â€” batches + `worker_not_found` |
| Invalid rate-card choice | Yes |
| Payment failure | Partial â€” link pending; auto-retry/refund **à¤¨à¤¾à¤¹à¥€** |
| Duplicate payment webhook | Yes â€” `payment_webhook_events` |
| Invalid payment webhook | Yes â€” signature 401 |
| Mid-flow change service/address/date | Partial â€” implemented + unit tested |
| Restart booking | Greeting no longer wipes active booking; inactivity does |
| Cancel / change address / date / service | Yes (intents + handlers) |

---

**Audit complete. Application code à¤¯à¤¾ task à¤®à¤§à¥à¤¯à¥‡ à¤¬à¤¦à¤²à¤²à¤¾ à¤¨à¤¾à¤¹à¥€. Report file: `HOMIGO_AUDIT_REPORT.md`.**
