-- Paystack payment records used by the Next.js webhook.
-- Apply manually in Supabase SQL editor (or via a migration).
create table if not exists public.payments (
  id                      uuid        not null default gen_random_uuid(),
  reference               text        not null,
  amount                  bigint      not null,
  currency                text        not null,
  status                  text        not null default 'pending',
  paystack_transaction_id bigint,
  paid_at                 timestamptz,
  primary key (id),
  constraint payments_reference_key unique (reference)
);

-- The application accesses this table with the Supabase service-role key.
alter table public.payments enable row level security;
