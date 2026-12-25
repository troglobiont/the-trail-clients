begin;
create table public.trail_suunto_pilot (
  owner uuid primary key references auth.users(id) on delete cascade,
  state_hash text unique,
  expires_at timestamptz,
  credentials jsonb
);
alter table public.trail_suunto_pilot enable row level security;
revoke all on public.trail_suunto_pilot from public, anon, authenticated;
grant select, insert, update, delete on public.trail_suunto_pilot to service_role;
commit;
