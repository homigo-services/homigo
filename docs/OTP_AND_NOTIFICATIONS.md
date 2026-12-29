# OTP and notifications

There is no customer booking OTP. Two OTP flows exist.

## A. Worker login OTP

| Item | Value |
|---|---|
| Code | `src/lib/workers/auth.ts` |
| Route | `POST /api/worker/auth/request-otp`, `POST /api/worker/auth/verify-otp` |
| Storage | `worker_login_otps.otp_hash` |
| TTL | 10 minutes (`OTP_TTL_MINUTES`) |
| Requests | 5 per hour per worker |
| Attempts | 5 (`MAX_OTP_ATTEMPTS`) |
| Delivery | `sendWorkerLoginWhatsAppFirst` in `src/lib/notifications/whatsapp-first.ts` |
| SMS | Only if `isSmsFallbackEnabled()` and WhatsApp did not succeed. Pilot keeps `HOMIGO_SMS_FALLBACK` unset. |
| Providers | `src/lib/sms/client.ts`: `none`, `mock`, `twilio`, `msg91`. Production forces Twilio to `none`. Mock when `SMS_MOCK_SEND=true` outside production. |

The plaintext OTP is returned to the client only as `devOtp` when not production and the send was mocked.

## B. Customer completion OTP

| Item | Value |
|---|---|
| Code | `src/lib/bookings/completion-otp.ts`, `completion-otp-request.ts`, `completion-otp-verify.ts` |
| Routes | Worker booking actions in `next.config.ts` rewrites and `src/app/api/workers/bookings/[bookingId]/request-completion-otp/route.ts` |
| Storage | `booking.completion_otp_hash`, `otp_generated_at`, `otp_expires_at`, `otp_attempts` |
| Do not use | `booking.service_completion_otp` for the numeric code |
| Length | 6 digits, `randomInt` |
| TTL | 10 minutes |
| Attempts | 5 |
| Hash | SHA-256, compared with `timingSafeEqual` |
| Delivery | `sendWhatsAppText` to the customer mobile |
| Verify | Worker submits the code the customer reads aloud |

Errors include `booking_not_found`, `worker_not_assigned`, `invalid_booking_state`, `already_verified`, `expired`, `too_many_attempts`, `invalid_otp`, `otp_not_delivered`.

## Notification events

| Event | Condition | Channel |
|---|---|---|
| Next booking question | Every successful chat step | WhatsApp text, or buttons/list with text fallback |
| Worker offer | Matching created a pending offer | `src/lib/workers/notify-offer.ts` |
| Customer assigned | Worker accept succeeds | `src/lib/workers/customer-notify.ts` |
| Completion OTP | Worker request succeeds and booking is eligible | WhatsApp to customer |
| Cash received | `confirmCashPayment` succeeds | `notifyCustomerWhatsAppAndSms`, SMS still gated |
| Online payment paid | Razorpay webhook and RPC, only when cash-only is off | `src/lib/payments/customer-paid-notify.ts` |

`notification_records` stores channel, ids, and errors. Mock sends use marker `mocked` and ids `mock_whatsapp` / `mock_sms` (`src/lib/env/runtime.ts`). Delivery webhooks update a row only when the provider id matches. Conversational replies often log `ignored: 1` because no notification row was written for that wamid.

## Security

- Hashes at rest, not the OTP.
- Attempt caps.
- Expiry checked before compare.
- Completion OTP is not a login secret. Anyone who can read the customer's WhatsApp can read it. That is the intended handoff to the worker at the door.
- Do not log the OTP.
