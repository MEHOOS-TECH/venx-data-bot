# Venx Data Bot

WhatsApp data-reseller bot built with Next.js (App Router) + TypeScript, deployed on Vercel.

Integrations: Baileys (WhatsApp, via a separate worker), DataBossHub Partner API v1 (data supplier), Paystack (payments), Supabase (database).

## Architecture

- **Next.js app (Vercel):** web UI and `/api/health`. It no longer talks to WhatsApp directly.
- **WhatsApp worker (`worker/`):** a separate always-on Node process that holds the Baileys socket. It links WhatsApp by QR, stores its auth session in Supabase (`whatsapp_auth_state`) so it survives restarts, reconnects automatically on disconnect, and handles inbound messages: upserts the customer and conversation, records the event, and replies using `replyFor` from `lib/bot.ts`.
- **Outbox:** the worker polls `outbox_messages` itself, claims one queued row at a time, sends it over the socket, and marks it sent, queued for retry, or failed after 5 attempts. There is no cron route and no HTTP send endpoint.

The worker must run on a host that keeps a long-lived process (not Vercel serverless), e.g. Railway, Render, Fly.io, or a small VPS. Only the Next.js app is deployed to Vercel.

## Setup

```bash
cp .env.example .env.local   # fill in locally if needed
npm install
npm run dev
```

The project builds even with no environment variables set; runtime features that need them will fail gracefully.

## Worker

```bash
cd worker
npm install
# apply worker/schema.sql in the Supabase SQL editor once
npm start        # prints a QR code on first run; scan it with WhatsApp
```

The worker needs `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `WA_SESSION_NAME` (defaults to `default`), and optionally `PORT` (defaults to `8080`). It exposes only a read-only `GET /health` endpoint for host health checks.

## Environment variables (add in Vercel)

| Variable | Purpose |
| --- | --- |
| `DATABOSSHUB_API_KEY` | DataBossHub Partner API key |
| `DATABOSSHUB_BASE_URL` | DataBossHub API base URL (default `https://bbhubportal.com/api/v1`) |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key (server-side only) |
| `ADMIN_PHONE_NUMBERS` | Admin WhatsApp numbers |
| `PAYMENT_PROVIDER` | Payment provider (default `paystack`) |
| `PAYSTACK_SECRET_KEY` | Paystack secret key |
| `PROFIT_MODE` | Pricing profit mode |
| `DEFAULT_PROFIT` | Default profit margin |
| `NEXT_PUBLIC_APP_URL` | Public app URL |

Worker-only variables (set on the worker host): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `WA_SESSION_NAME`, `PORT`.

## Routes

- `GET /api/health` — health check, returns `{ ok: true }`
