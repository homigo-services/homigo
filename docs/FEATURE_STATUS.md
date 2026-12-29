# Feature status

Statuses mean:

- **IMPLEMENTED AND VERIFIED** — code exists and a local test or build that covers it was executed on 16 December 2026. Still not a handset proof.
- **IMPLEMENTED BUT NOT VERIFIED** — code exists. Not executed for this document.
- **PARTIALLY IMPLEMENTED** — a slice works and a slice is missing or behind a flag.
- **NOT IMPLEMENTED** — no product path.
- **UNKNOWN** — could not be confirmed without hosted access.

| Feature | Status | Evidence | Missing check |
|---|---|---|---|
| WhatsApp text inbound | IMPLEMENTED BUT NOT VERIFIED | `webhook/route.ts`, `handler.ts` | Handset after the latest restart |
| Deterministic intent | IMPLEMENTED AND VERIFIED | hybrid, intent, understanding scripts | Novel sentences outside the lists |
| Problem description step | IMPLEMENTED AND VERIFIED | hybrid test for leak text; `handleProblemDescription` | Full multi-message handset |
| PIN 401404 allowlist | IMPLEMENTED AND VERIFIED | JSON file and pincode tests in the location suite | Hosted worker match |
| 40-PIN district list | NOT IMPLEMENTED | File has one PIN | Conflicts with any doc that says 40 |
| Buttons and lists | IMPLEMENTED AND VERIFIED | `interactive.ts`, hybrid tests | Meta delivery of the payload |
| Text fallback if Graph rejects interactive | IMPLEMENTED BUT NOT VERIFIED | `client.ts` branch | A forced Graph error |
| Delayed and duplicate webhooks | IMPLEMENTED AND VERIFIED | address-change and hybrid tests | Live Meta retry |
| Worker login OTP on WhatsApp | IMPLEMENTED BUT NOT VERIFIED | `workers/auth.ts` | Handset login |
| SMS / MSG91 / Twilio | PARTIALLY IMPLEMENTED | `sms/client.ts` | Must stay off |
| Customer booking OTP | NOT IMPLEMENTED | No route or column use for it | Do not add |
| Completion OTP | IMPLEMENTED BUT NOT VERIFIED | `completion-otp.ts` | Worker app against hosted booking |
| Cash ₹1000 after OTP | IMPLEMENTED AND VERIFIED | payment-selection tests and `cash-payment-completion.ts` | Live worker confirm |
| Razorpay / UPI | PARTIALLY IMPLEMENTED | payments lib, disabled by cash-only flag | Do not activate |
| Refunds | NOT IMPLEMENTED | No refund module | |
| Worker matching and offers | IMPLEMENTED BUT NOT VERIFIED | `matching.ts`, `offers.ts` | Hosted accept/reject |
| Admin bookings, workers, customers | IMPLEMENTED BUT NOT VERIFIED | pages and routes | Browser pass not done for this doc |
| Admin reports | PARTIALLY IMPLEMENTED | Counts from booking list | Not a real report product |
| Admin PIN management | NOT IMPLEMENTED | Settings page is read-only | |
| AI chat | NOT IMPLEMENTED as the product path | Client exists, flag default off | Do not enable |
| Migrations 019 and 020 on host | UNKNOWN | SQL exists; schema cache errors were logged | Read-only schema check needs approval |
| Production deploy | UNKNOWN | `vercel.json` exists | Host was not inspected |

Verified here means the local commands in [TESTING_GUIDE.md](TESTING_GUIDE.md). It does not mean a customer phone, a worker phone, or the hosted database was exercised for this documentation pass.
