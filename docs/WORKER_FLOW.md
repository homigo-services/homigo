# Worker flow

Workers are rows in `public.workers`. The display name column is `"Full name"` because the original import kept the Google Form header. Mobile is `mobile_number`. Status is `active`, `inactive`, `pending`, or `rejected`.

## Registration

There is no public self-signup page in the worker app. Admins create or import workers:

- `/admin/workers` and `/api/workers/[id]`
- `/api/workers/import` and `/api/workers/import/admin`
- Documents: `/api/workers/[id]/documents` and `src/lib/workers/documents.ts`
- Services: `/api/workers/[id]/services` writes `worker_services` against `public.services`

A worker must be active to receive a login OTP (`findWorkerByMobile` in `src/lib/workers/auth.ts`).

## Login OTP

1. `POST /api/worker/auth/request-otp`
2. `requestWorkerOtp` inserts `worker_login_otps` with a hash, 10-minute expiry, max 5 requests per hour, max 5 verify attempts.
3. `sendWorkerLoginWhatsAppFirst` sends the code on WhatsApp. SMS is used only when `HOMIGO_SMS_FALLBACK=true` and WhatsApp did not deliver.
4. `POST /api/worker/auth/verify-otp` checks the hash and creates `worker_sessions`.
5. The browser stores the worker cookie. `src/proxy.ts` checks it on `/worker` pages.

Dev responses may include `devOtp` only outside production when the send was mocked.

## Offers and assignment

After the customer accepts the rate card, `src/lib/workers/matching.ts` and `batch-matching.ts` pick workers. `workerMatchesCustomerServiceArea` requires a Palghar-city worker PIN or area when the customer PIN is a service PIN.

`WORKER_BATCH_SIZE` is 3. Rows go to `worker_service_offers` with status `pending`, an expiry, and `accept_token_hash`.

The worker can:

- `POST /api/worker/offers/[id]` to accept
- `DELETE /api/worker/offers/[id]` to reject
- Open `/api/workers/offers/[token]` for the token link (`offer-accept-page.ts`)

Accept writes the booking worker, sets offer `accepted`, and notifies the customer (`src/lib/workers/customer-notify.ts`). Other pending offers for that request are cancelled or left to expiry. Exact row updates are in `offer-actions.ts` and `offer-acceptance.ts`.

Cron `POST /api/cron/expire-worker-offers` expires old offers every 5 minutes on Vercel. A local ticker runs only when both WhatsApp and SMS mocks are on (`shouldRunLocalOfferExpiryTicker`). Live-test mode skips that ticker. The log line is `[local-offer-expiry] skipped`.

## Completion

1. Assigned worker calls `POST /api/workers/bookings/[bookingId]/request-completion-otp` or the rewritten `/api/worker/bookings/[id]/request-completion-otp`.
2. `completion-otp-request.ts` checks assignment and booking state, stores `completion_otp_hash` (SHA-256), sets `otp_expires_at` to 10 minutes, resets attempts.
3. The plaintext code is sent to the customer with `sendWhatsAppText`. It is not stored in `service_completion_otp` (that legacy column is a timestamp-like field and must stay unused for the code).
4. Worker submits the code. `completion-otp.ts` allows 5 failures, then `too_many_attempts`.
5. On success `otp_verified` is true.
6. `POST .../confirm-cash` calls `cash-payment-completion.ts`. Errors include `otp_not_verified`, `worker_not_assigned`, and `already_completed`.

## Concurrency

- Two workers accepting one offer: the accept path must treat a non-pending offer as lost. Read `offer-actions.ts` before changing it. A race can still exist if two updates are not conditional. That file is the place to verify `status = pending` on update.
- Duplicate offers to the same worker in one batch should be prevented by the matching query. Re-running matching without cancelling old rows can duplicate offers. Cron expiry is the backstop.
- A worker cannot complete a booking they are not assigned to (`worker_not_assigned`).
- Customer chat during `worker_assignment` must not create a second booking from a status question.

## What was not re-tested for this document

Offer accept, reject, OTP delivery, and cash close were not executed against the hosted database while writing these docs. Offline payment and FSM scripts were run earlier on 16 December 2026. See [TESTING_GUIDE.md](TESTING_GUIDE.md).
