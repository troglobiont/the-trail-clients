begin;
create table if not exists trail_private.athlete_portal_notices (
  id text primary key check (id ~ '^[a-f0-9]{64}$'),
  owner uuid not null references trail_private.sync_accounts(owner) on delete cascade,
  athlete_user uuid not null references auth.users(id) on delete cascade,
  grant_time timestamptz not null,
  subject text not null check (length(subject) <= 160),
  body text not null check (length(body) <= 1600),
  created_at timestamptz not null default now(),
  next_attempt timestamptz not null default now(),
  attempts integer not null default 0,
  delivered_at timestamptz
);
alter table trail_private.athlete_portal_notices enable row level security;
revoke all on trail_private.athlete_portal_notices from public,anon,authenticated;

create or replace function public.trail_athlete_portal_calendar_input(p_owner uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('revision',s.revision,'data',jsonb_build_object(
    'clients',s.data->'clients','tasks',s.data->'tasks','services',s.data->'services'
  ),'calendar',case when c.owner is not null then jsonb_build_object(
    'from',c.from_day,'through',c.through_day,'events',c.events,'checkedAt',c.checked_at
  ) end,'grants',(select coalesce(jsonb_agg(jsonb_build_object('user',g.athlete_user,'clientId',g.client_id,'grantedAt',g.granted_at)),'[]'::jsonb)
    from trail_private.athlete_portal_grants g where g.owner=p_owner and g.revoked_at is null))
  from trail_private.sync_state s left join trail_private.athlete_portal_calendars c on c.owner=s.owner where s.owner=p_owner;
$$;

create or replace function public.trail_athlete_portal_calendar_commit(p_owner uuid,p_revision bigint,p_previous timestamptz,
  p_from date,p_through date,p_events jsonb,p_notices jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  revision_now bigint;
  previous_now timestamptz;
begin
  select revision into strict revision_now from trail_private.sync_state where owner=p_owner for update;
  select checked_at into previous_now from trail_private.athlete_portal_calendars where owner=p_owner;
  if revision_now<>p_revision or previous_now is distinct from p_previous then return false; end if;
  if jsonb_typeof(p_notices) is distinct from 'array' or jsonb_array_length(p_notices)>500 then raise invalid_parameter_value; end if;
  insert into trail_private.athlete_portal_calendars(owner,from_day,through_day,events,checked_at)
  values(p_owner,p_from,p_through,p_events,clock_timestamp()) on conflict(owner) do update
  set from_day=excluded.from_day,through_day=excluded.through_day,events=excluded.events,checked_at=excluded.checked_at;
  insert into trail_private.athlete_portal_notices(id,owner,athlete_user,grant_time,subject,body)
    select n->>'id',p_owner,g.athlete_user,g.granted_at,n->>'subject',n->>'body' from jsonb_array_elements(p_notices) n
    join trail_private.athlete_portal_grants g on g.athlete_user=(n->>'user')::uuid and g.owner=p_owner
      and g.revoked_at is null and g.granted_at=(n->>'grantedAt')::timestamptz
    on conflict(id) do nothing;
  return true;
end;
$$;

create or replace function public.trail_athlete_portal_notices_claim(p_owner uuid)
returns jsonb language sql security definer set search_path = '' as $$
  with candidate as (
    select n.id,u.email
    from trail_private.athlete_portal_notices n
    join trail_private.athlete_portal_grants g on g.athlete_user=n.athlete_user and g.owner=n.owner
      and g.revoked_at is null and g.granted_at=n.grant_time
    join auth.users u on u.id=n.athlete_user and u.deleted_at is null and u.email_confirmed_at is not null
    where n.owner=p_owner and n.delivered_at is null and n.next_attempt<=now()
      and n.attempts<6 and n.created_at>now()-interval '20 hours'
    order by n.created_at limit 12 for update of n skip locked
  ), leased as (
    update trail_private.athlete_portal_notices n set attempts=n.attempts+1,next_attempt=now()+interval '5 minutes'
    from candidate c where c.id=n.id returning n.id,c.email,n.subject,n.body
  )
  select coalesce(jsonb_agg(to_jsonb(leased)),'[]'::jsonb) from leased;
$$;

create or replace function public.trail_athlete_portal_notices_complete(p_owner uuid,p_notice text,p_delivered boolean)
returns boolean language sql security definer set search_path = '' as $$
  with finished as (
    update trail_private.athlete_portal_notices set delivered_at=case when p_delivered then now() else null end
    where id=p_notice and owner=p_owner and delivered_at is null and attempts>0 returning id
  ) select exists(select 1 from finished);
$$;

revoke all on function public.trail_athlete_portal_calendar_input(uuid),
  public.trail_athlete_portal_calendar_commit(uuid,bigint,timestamptz,date,date,jsonb,jsonb),
  public.trail_athlete_portal_notices_claim(uuid),public.trail_athlete_portal_notices_complete(uuid,text,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.trail_athlete_portal_calendar_input(uuid),
  public.trail_athlete_portal_calendar_commit(uuid,bigint,timestamptz,date,date,jsonb,jsonb),
  public.trail_athlete_portal_notices_claim(uuid),public.trail_athlete_portal_notices_complete(uuid,text,boolean)
  to service_role;
commit;
