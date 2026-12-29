# Admin flow

## Authentication

Admin login uses Supabase Auth email and password (`signInWithPassword`, described in migration 018). `POST /api/admin/auth/session` creates `admin_sessions` with a hashed token and the `admin` role. The cookie is checked by `src/proxy.ts`. Idle and absolute timeouts revoke the row. `POST /api/admin/auth/logout` clears it.

This is separate from worker OTP.

## Screens

| Screen | Route | Backend | Notes |
|---|---|---|---|
| Dashboard | `/admin` | admin page data helpers | Summary links. |
| Bookings | `/admin/bookings`, `/admin/bookings/[id]` | `GET/PATCH /api/bookings` | Status, worker, payment fields. |
| Customers | `/admin/customers`, `[id]` | `/api/customers` | Profile and address fields the columns support. |
| Workers | `/admin/workers`, `[id]` | `/api/workers/[id]` | Status, services, documents. |
| Service requests | `/admin/service-requests`, `[id]` | `/api/service-requests` | Includes `original_message`. |
| Rate cards | `/admin/rate-cards` | `/api/rate-cards` | `service_rate_cards`. |
| Payments | `/admin/payments`, `[id]`, `new` | payment queries and booking fields | Cash pilot. Creating a Razorpay charge from this UI is not the live path. |
| Reports | `/admin/reports` | `GET /api/bookings` and worker list | In-browser totals. Not a warehouse. |
| Settings | `/admin/settings` | none | Read-only text: PIN 401404, WhatsApp only, cash ₹1,000, no booking OTP. |
| Recovery | no dedicated page found | `POST /api/admin/ops/recover` | `src/lib/admin/ops-recovery.ts`. |

## Not implemented as a product feature

- Admin editing of the PIN allowlist. The list is a JSON file in the repo, not a settings form.
- Service category tree. Services are rows in `public.services` plus the five WhatsApp names.
- Settings save, backup, or export. The page says those buttons are absent on purpose.
- A customer booking OTP admin toggle.

## Authorization

Admin API routes must require the admin session. When changing a route, confirm it does not trust the anon key alone. The service role is used on the server after the session check. Worker session cookies must not pass admin checks.

UI fixture mode (`HOMIGO_UI_FIXTURE`) points some pages at fake data and a dummy Supabase URL so screens can render without the hosted project. It is not production.
