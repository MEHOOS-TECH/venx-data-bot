alter table public.conversations
  add column if not exists state text;
