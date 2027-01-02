-- Paystack payments table matching the live Supabase table.
-- Apply manually in the Supabase SQL editor (or via a migration).
create table if not exists public.payments (
  id                      uuid        primary key default gen_random_uuid(),
  order_id                uuid,
  provider                text        not null default 'paystack',
  provider_reference      text        not null unique,
  amount                  numeric     not null,
  currency                text        not null default 'GHS',
  status                  text        not null default 'pending',
  verified_at             timestamptz,
  raw_payload             jsonb,
  created_at              timestamptz not null default now(),
  paystack_transaction_id bigint,
  paid_at                 timestamptz
);

-- The application accesses this table with the Supabase service-role key.
alter table public.payments enable row level security;
