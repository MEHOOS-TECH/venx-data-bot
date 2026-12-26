# Venx Data Bot

WhatsApp data-reseller bot built with Next.js (App Router) + TypeScript, deployed on Vercel.

Integrations: WasenderAPI (WhatsApp), DataBossHub Partner API v1 (data supplier), Paystack (payments), Supabase (database).

## Setup

```bash
cp .env.example .env.local   # fill in locally if needed
npm install
npm run dev
```

The project builds even with no environment variables set; runtime features that need them will fail gracefully.

## Environment variables (add in Vercel)

| Variable | Purpose |
| --- | --- |
| `WASENDER_API_KEY` | WasenderAPI authentication |
| `WASENDER_SESSION_ID` | WasenderAPI WhatsApp session |
| `WASENDER_WEBHOOK_SECRET` | Webhook signature secret |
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

## Routes

- `GET /api/health` — health check, returns `{ ok: true }`
- `POST /api/webhook/whatsapp` — WhatsApp webhook placeholder (501)
