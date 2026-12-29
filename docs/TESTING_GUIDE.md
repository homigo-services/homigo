# Testing guide

Homigo tests are Node scripts in `scripts/`, invoked by `npm run test:*`. There is no Jest or Playwright dependency. A passing script is not a WhatsApp handset test and not a hosted-database test unless the script name and its own header say it connects.

## Historical numbers

Older notes mention main tests 29/29, booking tests 77/77, phase 3 tests 30/30, and e2e tests 15/15. Those commands were not re-run for this documentation. Do not treat them as the current result.

## Executed on 16 December 2026 in this working tree

These ran during the implementation session the same day, before this documentation was written. They were not repeated while writing docs. All are local and offline. They do not call Graph or write hosted Supabase.

| Command | Result |
|---|---|
| `npm run test:whatsapp:hybrid` | 18/18 passed |
| `npm run test:whatsapp:location` | 78/78 passed |
| `npm run test:whatsapp:address-change` | 54/54 passed |
| `npm run test:whatsapp:natural-booking` | 74/74 passed |
| `npm run test:whatsapp:intent` | 103/103 passed |
| `npm run test:whatsapp:understanding` | 28/28 passed |
| `npm run test:whatsapp:payment-selection` | 20/20 passed |
| `npm run test:whatsapp:fsm` | 190/190 passed |
| `npx tsc --noEmit` | passed |
| `npm run build` | passed (Next.js 16.2.12, 56 pages) |

`npm run lint` was run on a subset of WhatsApp files and reported existing Biome format and style findings. It was not a clean full-repo lint.

## What each important script checks

| Script | Verifies | Needs server or database |
|---|---|---|
| `test:whatsapp:hybrid` | Phrases, buttons, lists, problem text, delayed button | No |
| `test:whatsapp:location` | PIN and address merge order | No |
| `test:whatsapp:address-change` | Icebreaker, PIN already sent, delayed webhook | No |
| `test:whatsapp:intent` / `natural-booking` / `understanding` | Extract and classify | No |
| `test:whatsapp:fsm` | State guards and copy | No |
| `test:whatsapp:payment-selection` | Cash shown, UPI hidden | No |
| `test:pincode` / `test:palghar:district` | PIN file behavior | No |
| `test:dev:safety` | Mock and live-test boot rules | No |
| `test:notification:mock-safety` | Mock ids do not look like live sends | No |
| `test:cash:completion` / `test:service:completion:payment` | OTP and cash rules with mocks | Script-dependent. Read the file before running. They set mock env. |
| `test:whatsapp:e2e` | End-to-end webhook against a running app | Yes. Can touch data. |
| `test:whatsapp:booking` | Booking flow script | Yes. Do not run casually. |
| `test:conversation:inactivity` | Inactivity against Supabase | Yes. |
| `test:phase2:staging-e2e`, `test:phase3:staging-e2e`, `test:phase4:staging` | Staging projects | Hosted. Needs approval. |
| `test:isolated:db` | Isolated database lifecycle | Its own database. Read before running. |

Mock configuration for local dev is `WHATSAPP_MOCK_SEND`, `SMS_MOCK_SEND`, and `RAZORPAY_MOCK_MODE`. `npm run dev` sets all three. Live WhatsApp testing uses `npm run dev:live-test`, which still mocks SMS and Razorpay.

## How to tell test kinds apart

| Kind | Signal |
|---|---|
| Local unit | Imports `src/lib` and asserts return values. No `createSupabaseServiceClient`. |
| Simulated webhook | Builds a Meta JSON body and calls the parser or route with mocks. |
| Integration | Reads or writes Supabase. |
| Handset | A real phone and Graph. Not covered by the table of passed commands above. |
| Hosted database | Explicit staging URL. Not run for this document. |
