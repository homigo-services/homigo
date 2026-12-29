# Payment architecture

The Palghar pilot collects ₹1,000 cash after the completion OTP. Online payment code remains in the repo and is switched off.

## Cash path (active)

| Item | Detail |
|---|---|
| Amount | `HOMIGO_CASH_PAYMENT_AMOUNT = 1000` in `src/lib/whatsapp/homigo-services.ts` |
| Gate | `isCashOnlyPilotEnabled()` is true in production always, and true elsewhere unless `HOMIGO_CASH_ONLY_PILOT=false` |
| Who confirms | Assigned worker, `src/lib/bookings/cash-payment-completion.ts` |
| Required | `otp_verified`, cash payment mode, booking not already completed, worker matches `booking.worker_id` |
| Route | `POST /api/workers/bookings/[bookingId]/confirm-cash` and the rewrite from `/api/worker/bookings/:id/confirm-cash` |
| Result | Payment recorded, booking closed, customer WhatsApp |
| Duplicate | Returns already-completed without a second charge |

UPI amount `HOMIGO_UPI_PAYMENT_AMOUNT = 990` is defined for a ₹10 discount. The pilot must not offer that choice. `src/lib/whatsapp/payment-mode.ts` and the payment-selection tests cover hiding UPI.

## Razorpay path (present, not the pilot)

| Piece | File |
|---|---|
| Config and HMAC | `src/lib/payments/razorpay.ts` `verifyRazorpayWebhookSignature` |
| Orders and capture lifecycle | `src/lib/payments/lifecycle.ts` |
| Eligibility | `src/lib/payments/eligibility.ts` |
| Webhook | `POST /api/payments/razorpay/webhook` |
| Idempotency | `payment_webhook_events` |
| Rows | `booking_online_payments` including `expires_at` from migration 021 |
| Atomic complete | SQL function `complete_booking_after_online_payment` |
| Mock only | `GET /api/payments/razorpay/mock-pay`, `POST /api/payments/razorpay/mock-simulate` |
| Expiry cron | `/api/cron/expire-pending-payments` |

Mock mode is on when `RAZORPAY_MOCK_MODE=true` and `NODE_ENV` is not production. Mock ids are prefixed in `src/lib/payments/mock-ids.ts`. Live keys are `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`. Do not call live Razorpay from tests.

Refunds: no refund function was found in `src/lib/payments`. Treat refunds as not implemented.

## What was not done

No live payment was created while writing this document. No webhook was posted to Razorpay.
