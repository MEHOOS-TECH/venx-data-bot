-- Apply manually in Supabase SQL Editor; this migration is not applied by the app.
alter table public.payments
  add column if not exists order_status text,
  add column if not exists databosshub_reference text,
  add column if not exists beneficiary text;
