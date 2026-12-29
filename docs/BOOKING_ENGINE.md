# Booking engine

Two layers:

1. WhatsApp conversation state (`WhatsappConversationState` in `src/lib/whatsapp/types.ts`).
2. Database `booking.booking_status` (`BookingStatus` in `src/lib/bookings/types.ts`).

Do not invent extra booking statuses. The TypeScript union also allows `string` because older rows may contain other values. The named statuses are `pending`, `assigned`, `in_progress`, `completed`, `cancelled`.

Service request status is typed only as `"new" | string` in `src/lib/service-requests/types.ts`. Other values exist in the database and were not fully enumerated from a live schema dump.

Offer statuses are exact: `pending`, `accepted`, `rejected`, `expired`, `cancelled`.

## Conversation states

`language_selection`, `alternate_mobile_confirmation`, `service_selection`, `rate_card_confirmation`, `date_selection`, `slot_selection`, `address_collection`, `pincode_collection`, `booking_confirmation`, `worker_assignment`, `booking_confirmed`, `service_in_progress`, `service_completion`, `payment_pending`, `completed`, `cancelled`, `reschedule`.

Phases inside JSON include `booking`, `problem_description`, `confirm_saved_address`, `confirm_captured_address`, `confirm_address_consistency`, `awaiting_rate_confirmation`, `worker_matching_pending`, and `ready`.

## Who moves which state

| Change | Who | Function | Conditions | Writes | Notice |
|---|---|---|---|---|---|
| Collect service, problem, address, date | Customer WhatsApp | `handleBookingFlow` | FSM guards in `fsm-guards.ts` | conversation context, customer location | next question |
| Create service request | System after rate accept | booking flow create | service, area, service PIN, date, slot | `service-request` | customer |
| Create booking | System | booking queries | request exists | `booking` status `pending` | customer |
| Offer workers | System | `matching.ts` | service area match | `worker_service_offers` pending | workers |
| Accept | Worker | `offer-actions.ts` | offer pending, not expired | offer accepted, booking `assigned`, `worker_id` | customer |
| Reject | Worker | offer route DELETE | offer belongs to worker | offer `rejected` | next batch if implemented in matching |
| Expire offer | Cron | expire-worker-offers route | `expires_at` passed | offer `expired` | none to customer until matching continues |
| Start visit | Worker or status patch | worker booking route | assigned worker | `in_progress` when that route sets it | varies |
| Completion OTP | Worker | `requestCompletionOtp` | assigned, not already verified | hash, expiry, attempts | WhatsApp to customer |
| Verify OTP | Worker | `verifyCompletionOtp` | hash match, not expired, attempts left | `otp_verified` | worker UI |
| Cash close | Worker | `confirmCashPayment` | cash mode, otp verified, not already completed | payment status, `booking_status` completed | customer WhatsApp |
| Cancel | Customer phrase or admin PATCH | `handleCancelBooking` or admin booking PATCH | cancel intent or admin | conversation `cancelled`, booking when one exists | customer |
| Online pay | Not used in pilot | `complete_booking_after_online_payment` | cash-only flag off and a real or mock payment | booking, payment, request | customer |

Invalid transitions return error codes (`invalid_booking_state`, `otp_not_verified`, `worker_not_assigned`) instead of writing.

## Diagram

```mermaid
stateDiagram-v2
  [*] --> pending: booking row created
  pending --> assigned: worker accepts
  assigned --> in_progress: visit starts
  in_progress --> completed: OTP verified and cash confirmed
  pending --> cancelled: cancel before assign
  assigned --> cancelled: cancel when allowed
  completed --> [*]
  cancelled --> [*]
```

`in_progress` is a real status in the type. Not every WhatsApp path sets it before completion. Check `src/app/api/worker/bookings/[id]/route.ts` before assuming a visit always passes through it.

## Failure cases

- Outside PIN: no request is created for service.
- No worker: conversation stays in worker assignment. Offers expire. Customer is not assigned.
- Duplicate webhook: second delivery does not create a second request.
- Delayed webhook: ignored, first write stands.
- Cash before OTP: `otp_not_verified`, no close.
- Second cash confirm: `already_completed` or `alreadyCompleted: true`.

## Data the worker sees

`service-request.original_message` is the service line plus the problem when `problem_description` was collected. There is no separate problem column.
