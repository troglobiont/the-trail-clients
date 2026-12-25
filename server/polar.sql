begin;

create table if not exists public.trail_polar_pending (
  owner uuid primary key references auth.users(id) on delete cascade,
  state_hash text not null unique,
  expires_at timestamptz not null
);

create table if not exists public.trail_polar_connections (
  owner uuid primary key references auth.users(id) on delete cascade,
  polar_user_id bigint not null unique,
  credentials jsonb not null,
  unique (owner, polar_user_id)
);

alter table public.trail_polar_pending enable row level security;
alter table public.trail_polar_connections enable row level security;
revoke all on public.trail_polar_pending, public.trail_polar_connections from public, anon, authenticated;
grant select, insert, update, delete on public.trail_polar_pending, public.trail_polar_connections to service_role;

commit;
