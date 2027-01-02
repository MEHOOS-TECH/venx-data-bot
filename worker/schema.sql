-- Baileys auth state, kept in Supabase so the WhatsApp session survives restarts.
-- Applied once in the Supabase SQL editor (or via a migration).
create table if not exists public.whatsapp_auth_state (
  session    text        not null,
  key        text        not null,
  value      jsonb       not null,
  updated_at timestamptz not null default now(),
  primary key (session, key)
);

-- The worker uses the service-role key, so RLS is not needed for it.
alter table public.whatsapp_auth_state enable row level security;
