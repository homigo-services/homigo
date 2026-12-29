# Customer flow

Customers are identified by WhatsApp mobile. `normalizeWhatsAppMobile` in `parser.ts` strips formatting. `src/lib/whatsapp/customer.ts` finds or creates `customers`. A new row gets `source` related to WhatsApp and `preferred_language` once the language step finishes. There is no password.

`whatsapp_conversations` is one row per mobile. `context` holds the in-progress booking. `booking_id` and `service_request_id` point at the current job when those rows exist.

## Journey

Implemented in `src/lib/whatsapp/booking-flow.ts` unless noted.

| Step | State or phase | What Homigo does |
|---|---|---|
| Greeting and language | `language_selection` | Asks language if not confirmed. |
| Service | `service_selection` | List of 5 services, ids `svc:{index}`. Typed numbers still work. |
| Problem | phase `problem_description`, state stays `service_selection` | `ASK_PROBLEM` in `booking-messages.ts`. Stored on context. If the service message already looks like a problem, this question is skipped. A PIN sent here is kept and no problem is invented. |
| Address and PIN | `address_collection`, `pincode_collection` | Order does not matter. Valid service PIN is not cleared by a later area. |
| Saved address | phase `confirm_saved_address` | Buttons `saved:yes` / `saved:no`. |
| Captured address | phase `confirm_captured_address` | Buttons `address:yes` / `address:no`. |
| Date and slot | `date_selection`, `slot_selection` | Window is today through today+7 (`HOMIGO_BOOKING_DATE_WINDOW_DAYS`). |
| Rate | `rate_card_confirmation` | Buttons `rate:yes` / `rate:no`. Price ₹1,000. |
| Create request | inside booking flow | Inserts `service-request`. `original_message` includes the problem when one was collected (`serviceRequestOriginalMessage`). |
| Worker search | `worker_assignment` | Matching and offers. Status questions do not change the address. |
| Assigned | `booking_confirmed` and booking row | Customer WhatsApp notice. |
| Completion | `service_completion` | Customer receives completion OTP on WhatsApp and tells the worker. |
| Cash | payment pending then `completed` | Worker confirms ₹1,000. Customer is notified. |
| Cancel | `cancelled` | `handleCancelBooking` when cancel intent matches. |

Interrupted chats resume from the saved state until 24 hours of customer inactivity, which resets the FSM and keeps the customer profile.

## Address fields

| Field | Where it lives |
|---|---|
| Name | `customers.name`. Chat does not run a separate name step in the current FSM. |
| Flat | `customers.flat_number` and context `booking_flat_number`. |
| Building | `customers.building_name` when the column exists, and context. |
| Area | `customers.area`, context `booking_area`. |
| PIN | `customers.pincode`, context `booking_pincode`. |
| Landmark | `customers.landmark`. |
| City / state | Columns added in migration 019. Chat treats Palghar as the service city. |
| Street | Not a dedicated column. It remains inside `address_line` if the extractor produced one. |

PIN rules: `src/lib/whatsapp/pincode-validate.ts` and `data/palghar-service-pincodes.json`.

- The file's `pincodes` array is exactly `["401404"]`.
- `record_count` is 1. The file says this is Palghar city / municipal council, not the district list.
- Excluded examples in the file include Vasai `401201`, Virar `401303`, Boisar `401501`, and others.
- `400001` is not in the allowlist, so `isHomigoServiceAreaPincode("400001")` is false.
- `410501` is not in the file. It is not accepted.
- A prompt that says "40 PIN codes" and "410501 is accepted" does not match this repository. The admin settings page also says PIN 401404 only.

Invalid locations stay outside service. Homigo asks again or says the area is not served. It does not create a worker offer for a non-allowlisted PIN.

A valid PIN is cleared only when area and PIN are a real mismatch (`area_mismatch`) or a Homigo city name is paired with a non-service PIN. Saying Palghar after 401404 keeps 401404. An icebreaker or "I already sent the PIN" does not clear it.

## Booking history and status

Customers do not get a website history. They ask in chat. Worker-status questions use `WORKER_QUERY` and must not start a second booking. Admin sees history at `/admin/bookings` and `/admin/customers/[id]`.

## APIs the customer never calls

The customer path is only the webhook plus outbound Graph calls. Admin APIs under `/api/customers` are for the dashboard.

## Notifications

Language-specific strings are in `booking-messages.ts`, `completion-messages.ts`, and `src/lib/customers/messages.ts`. Delivery is WhatsApp. SMS fallback is off.
