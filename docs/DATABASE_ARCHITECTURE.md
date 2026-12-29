# Database architecture

The hosted database was not queried for this document. Column lists for tables created in `supabase/migrations` come from those SQL files. Column lists for older tables come from TypeScript interfaces and later `ALTER TABLE` statements. Where those sources disagree with a live schema cache error, both are recorded.

## Tables created or altered in this repo

| Table | Created in | Purpose |
|---|---|---|
| `workers` | 001 | Worker profile. Column `"Full name"`. |
| `worker_services` | 001, altered 002 | Worker ↔ `services`. |
| `worker_documents` | 001 / 005 | Document files and review. |
| `service_rate_cards` | 010 | Price rows. |
| `worker_service_offers` | 011 | Offer batches and accept tokens. |
| `whatsapp_conversations` | 012, altered 020 | FSM state and JSON context. |
| `whatsapp_processed_events` | 013 | Webhook idempotency. Primary key `message_id`. |
| `worker_sessions` | 016, altered 018 | Worker cookie sessions. |
| `notification_records` | 016, altered 021 | Send attempts. Worker id became nullable. Customer and booking ids added. |
| `sms_inbound_events` | 016 | Inbound SMS log. |
| `worker_login_otps` | 017 | Hashed worker login codes. |
| `booking_online_payments` | 017, altered 021 | Online attempts and `expires_at`. |
| `payment_webhook_events` | 017 | Razorpay idempotency. |
| `admin_sessions` | 018 | Admin cookie sessions. Role check is `admin`. |

## Tables used but not created here

These are referenced by code and by migration 009 indexes. Their original `CREATE TABLE` is not in the repo.

| Table | Evidence |
|---|---|
| `customers` | `src/lib/customers/types.ts`. Migration 019 adds `flat_number`, `building_name`, `city`, `state`. |
| `booking` | `src/lib/bookings/types.ts`. Migration 009 adds OTP hash columns. Legacy names: `sevice_request_id`, `Payment_mode`. |
| `service-request` | Hyphenated name. `src/lib/service-requests/types.ts`. |
| `services` | Read by `service-menu.ts` and rate-card queries. |

## Relationships

```mermaid
erDiagram
  customers ||--o{ whatsapp_conversations : mobile
  customers ||--o{ service-request : customer_id
  customers ||--o{ booking : customer_id
  service-request ||--o{ booking : sevice_request_id
  service-request ||--o{ worker_service_offers : service_request_id
  workers ||--o{ worker_service_offers : worker_id
  workers ||--o{ worker_services : worker_id
  services ||--o{ worker_services : service_id
  workers ||--o{ booking : worker_id
  booking ||--o{ booking_online_payments : booking_id
  workers ||--o{ worker_login_otps : worker_id
  workers ||--o{ worker_sessions : worker_id
  notification_records }o--|| workers : worker_id
  notification_records }o--|| customers : customer_id
```

`booking` links to `service-request` through the misspelled column `sevice_request_id`. Application code uses that spelling. Do not "fix" it without a migration and a code change together.

## Migrations 018–021

| File | Purpose | Apply state |
|---|---|---|
| `018_admin_sessions_and_timeouts.sql` | `worker_sessions.last_activity_at`. New `admin_sessions`. Comment says manual execution only. RLS enabled. | Not queried live. |
| `019_customer_address_components.sql` | `customers.flat_number`, `building_name`, `city`, `state`. | On 16 December 2026 the live-test server logged that `building_name` was missing from the schema cache. Treat 019 as not visible to PostgREST at that time. Not re-checked since. |
| `020_conversation_activity_expiry.sql` | `whatsapp_conversations.last_activity_at` and `expires_at`. | Same session logged `expires_at` missing. Code falls back to context `customer_expires_at`. |
| `021_phase2_customer_notifications_payments.sql` | Customer/booking columns on `notification_records`, payment `expires_at`, function `complete_booking_after_online_payment`. Comment says staging until launch. | Not queried. `scripts/apply-migration-021-staging.mjs` exists and must not be run without approval. |

Earlier migrations 001–014 and 016–017 create the worker module, rate cards, offers, conversations, processed events, sessions, notifications, login OTPs, and online payment tables. There is no `015` file.

## Constraints and functions worth knowing

- `admin_sessions.role` must be `admin`.
- `notification_records_actor_present`: worker id or customer id required (021).
- `whatsapp_processed_events.message_id` is the idempotency key.
- Offers store `accept_token_hash`, not a raw token.
- OTP tables store hashes. Completion OTP hash is SHA-256 in `completion-otp.ts`. Worker login uses `hashValue` in `auth.ts`.
- RPC `complete_booking_after_online_payment` is `SECURITY DEFINER`. It is the online-payment transaction. Cash completion does not call it.
- Indexes added in 009 cover booking customer, worker, status, date, and customer area/PIN.

## RLS

RLS is enabled in SQL for workers, worker services, worker documents, rate cards, offers, conversations, processed events, worker sessions, notification records, sms inbound, login OTPs, online payments, payment webhook events, and admin sessions. Policies in 001 and 007 are admin-oriented select/insert/update. Service-role clients bypass RLS. A full policy listing belongs in the SQL files. Do not assume customer tables have the same policies; their original policies are not in this repo.

## Flows mapped to tables

| Flow | Tables |
|---|---|
| Customer chat | `customers`, `whatsapp_conversations`, `whatsapp_processed_events` |
| Booking | `service-request`, `booking`, `service_rate_cards` |
| Worker | `workers`, `worker_services`, `worker_service_offers`, `worker_sessions` |
| Login OTP | `worker_login_otps` |
| Completion OTP | columns on `booking` |
| Notification | `notification_records` |
| Online payment | `booking_online_payments`, `payment_webhook_events` |

## Transaction boundaries

Most booking steps are separate `.update()` calls. A crash can leave conversation state ahead of the customer row. The online payment function updates booking, payment, and service request together. Cash confirmation is a sequence in `cash-payment-completion.ts` and is idempotent when already completed.
