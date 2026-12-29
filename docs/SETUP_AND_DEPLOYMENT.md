# Setup and deployment

There is no Docker compose file and no local Supabase CLI config in the repo. A new developer uses Node, npm, and a Supabase project they are allowed to use.

## Prerequisites

- Node.js 20 or newer (types target Node 20; Next 16 may require a current Node 20 or 22).
- npm (lockfile v3 style via `package-lock.json`).
- A Supabase project URL and keys, or fixture mode.
- For real WhatsApp: a Meta app, phone number id, token, and a public HTTPS webhook. ngrok is a local tunnel, not part of the repo.

## Install

```bash
npm install
```

Do not add packages for a normal setup.

## Environment

Copy the variable names from [TECH_STACK.md](TECH_STACK.md) into `.env.local`. Never commit that file. `ALLOW_REMOTE_SUPABASE` must be true before the server will use a non-local Supabase URL. That guard is in `src/lib/env/dev-safety.ts`.

## Migrations

SQL files are in `supabase/migrations`. `npm run dev` does not apply them. Apply with the Supabase SQL editor or CLI only after approval. Migrations 018 and 021 are commented as manual. If `building_name` or `expires_at` errors appear in the server log, 019 or 020 is not visible to the API schema cache.

## Commands

| Command | Effect |
|---|---|
| `npm run dev` | Next dev on port 3000. WhatsApp, SMS, and Razorpay mocked. Safe default. |
| `npm run dev:live-test` | WhatsApp mock off. SMS and Razorpay still mocked. Sends real WhatsApp replies when a webhook arrives. |
| `npm run dev:fixture` | UI on port 3020 against a dummy Supabase URL. No real data. |
| `npm run build` | Production compile. |
| `npm run start` | Serves the build. Does not force mocks. Production mock flags in code stay off regardless of env. |
| `npm run lint` | `biome check`. |
| `npm run validate:production-env` | Checks required production variables. |
| `npm run setup:admin` | Creates an admin user. Writes Supabase. Needs approval. |
| `npm run setup:workers` | Worker env helper. Read the script before running. |

Test commands are in [TESTING_GUIDE.md](TESTING_GUIDE.md).

## WhatsApp webhook

1. Run the server.
2. Expose port 3000 with an HTTPS tunnel if Meta cannot reach the machine.
3. In the Meta app, set the callback to `https://<host>/api/whatsapp/webhook`.
4. Use the verify token that matches `WHATSAPP_WEBHOOK_VERIFY_TOKEN`.
5. Subscribe to messages and message statuses.
6. Confirm `GET` returns the hub challenge and `POST` returns `{ success: true }`.

`WHATSAPP_APP_SECRET` should be set before any public tunnel. Without it, non-production skips signature checks.

## Deploy

`vercel.json` registers crons every 5 minutes for offer expiry and pending payment expiry. The host must set the same env vars as production and must set `NODE_ENV=production`. Cron requests must include the secret `src/lib/cron/auth.ts` expects.

This document does not name the production URL. It was not opened.

## Common failures

| Symptom | Cause |
|---|---|
| Boot throws `assertNonProductionMocksEnabled` | `next dev` was started with mocks turned off and without `HOMIGO_LIVE_WHATSAPP_TEST`. Use `npm run dev` or `npm run dev:live-test`. |
| Webhook 200 and no phone reply | `WHATSAPP_MOCK_SEND=true`. Look for `[whatsapp:mock]`. |
| `expires_at` or `building_name` schema cache error | Migration 019 or 020 not applied. Chat still runs using context JSON. |
| Graph 401 | Access token or phone number id. |
| Customer gets the old reply after a code change | The previous `next dev` process is still running. Restart it. |
| `Could not find the 'expires_at' column` | Same as the migration gap. Not a crash. |

## Production start

```bash
npm run build
npm run start
```

Set real env vars in the host. Do not set mock flags. The runtime ignores them when `NODE_ENV=production`, and the production env validator should reject unsafe combinations. Run `npm run validate:production-env` before a launch. It was not run for this document.
