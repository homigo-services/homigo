# Technology stack

Versions below come from `package.json` and `package-lock.json` as inspected on 16 December 2026. No packages were added for this documentation.

## Runtime and framework

| Technology | Version | Why Homigo uses it | Where |
|---|---|---|---|
| Node.js | `@types/node` is `^20`. The repo has no `engines` field. | Next.js 16 runs on Node. | Server routes, scripts. |
| Next.js | `16.2.12` exact | App Router for pages and API routes. | `src/app`, `next.config.ts` |
| React / React DOM | `19.2.4` exact | Admin and worker UI. | `src/app/**/page.tsx`, `src/components` |
| TypeScript | lock `5.9.3` (`^5` in package.json) | Typed booking, worker, and webhook code. | `tsconfig.json`, `src/**` |
| npm | lockfile `package-lock.json` | Installs the small dependency set. | Root |

If Next.js fails to boot, every page and webhook fails. Check `npm run dev` output and `src/instrumentation.ts`, which calls `assertLocalDevSafety` before the server accepts traffic.

## Data

| Technology | Version | Role |
|---|---|---|
| Supabase JS | `@supabase/supabase-js` `2.112.0` | Server queries with the service role. Browser client where used. |
| Supabase SSR | `@supabase/ssr` `^0.12.4` (declared range) | Cookie-based admin auth in `src/proxy.ts`. |
| PostgreSQL | Hosted by Supabase. Version was not queried. | All persistent data. |
| SQL migrations | `supabase/migrations/001` through `021`. Numbers `015` is absent. | Schema changes. Not auto-applied by `npm run dev`. |

`src/lib/supabase-server.ts` creates the service client. `src/lib/supabase.ts` is the browser-oriented client. If `SUPABASE_SERVICE_ROLE_KEY` is missing, webhook handling returns success to Meta without processing (see webhook route) or throws on other routes. Never print those keys.

## UI

| Technology | Version | Role |
|---|---|---|
| Tailwind CSS | lock `4.3.3` | Utility classes on admin and worker pages. |
| `@tailwindcss/postcss` | `^4` | PostCSS integration. |

There is no component library such as MUI or shadcn in `package.json`.

## WhatsApp, SMS, payments

These are HTTP APIs, not npm packages.

| Integration | Code | Pilot status |
|---|---|---|
| Meta WhatsApp Cloud API | `src/lib/whatsapp/client.ts`, `config.ts` | Active for customer chat and worker login OTP when mock send is off. |
| Meta webhooks | `src/app/api/whatsapp/webhook/route.ts` | Active. |
| SMS (Twilio / MSG91) | `src/lib/sms/client.ts`, `src/lib/sms/dlt-templates.ts` | Disabled. `getSmsProvider()` returns `none` in production for Twilio. MSG91 sends only when selected and fallback is enabled. |
| Razorpay | `src/lib/payments/razorpay.ts` | Code present. Cash-only pilot skips live charges. Mock routes exist under `src/app/api/payments/razorpay/`. |

Graph version defaults inside the WhatsApp client. Do not log the access token or phone number id.

## Quality tools

| Tool | Version | Command |
|---|---|---|
| Biome | `2.2.0` | `npm run lint` (`biome check`), `npm run format` |
| Tests | No Jest, Vitest, or Playwright dependency | Node scripts in `scripts/`, listed in `package.json` |
| Build | Next.js | `npm run build`, `npm run start` |

## Environment configuration

Local secrets live in `.env.local`, which is not documented here and must not be committed. Important names, without values:

- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ALLOW_REMOTE_SUPABASE`
- `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID` or `WABA_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`
- `WHATSAPP_MOCK_SEND`, `SMS_MOCK_SEND`, `RAZORPAY_MOCK_MODE`, `HOMIGO_LIVE_WHATSAPP_TEST`, `HOMIGO_SMS_FALLBACK`, `SMS_PROVIDER`
- `HOMIGO_CASH_ONLY_PILOT` (non-production opt-out only)
- `WHATSAPP_AI_UNDERSTANDING` and related AI keys (must stay unset for the pilot)
- Cron auth used by `src/lib/cron/auth.ts`

`npm run dev` forces WhatsApp, SMS, and Razorpay mocks via `cross-env`. `npm run dev:live-test` turns only the WhatsApp mock off. Production (`NODE_ENV=production`) ignores mock flags in `src/lib/env/runtime.ts`.

`scripts/validate-production-env.mjs` checks production env shape. It was not executed for this document.

## Deployment

`vercel.json` schedules two cron paths. There is no Dockerfile and no `supabase/config.toml` in the repo. Hosting is assumed to be a Node host that can run `next start` and receive Meta webhooks. The exact production host account was not inspected.

## What breaks if a piece fails

| Failure | Effect |
|---|---|
| Next server down | Meta retries webhooks. Customers get no reply. |
| Supabase down | Webhook logs supabase init failure and still returns HTTP 200 in the current route, so Meta may not retry. Booking state does not change. |
| WhatsApp token invalid | Inbound still processes; outbound `sendWhatsAppText` fails. Customer sees silence. |
| PIN file missing or empty | No PIN is a service PIN. Every address is outside the area. |
| Cron not running | Offers and pending online payments expire late. Cash bookings do not depend on the payment cron. |
