begin;
create table if not exists trail_private.suunto_web (
  owner uuid primary key references trail_private.suunto_sync(owner),
  client_id text not null check(client_id='client-33'),
  bridge_hash text not null,
  pending text, pending_until timestamptz, consent_at timestamptz,
  credentials jsonb, user_hash text, cursor_ms bigint, last_success timestamptz,
  next_check timestamptz, issue text, lease uuid, leased_until timestamptz,
  workouts jsonb not null default '{}'::jsonb
);
alter table trail_private.suunto_web enable row level security;
revoke all on trail_private.suunto_web from public,anon,authenticated;

create or replace function public.trail_suunto_web(p_owner uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  w trail_private.suunto_web;
  result jsonb;
  actor text:=p_data->>'actor';
  point timestamptz:=clock_timestamp();
begin
  select v.* into strict w from trail_private.suunto_web v
    join trail_private.sync_state s using(owner)
    join trail_private.suunto_sync a using(owner)
    where v.owner=p_owner and s.data#>>array['clients',a.client_id,'athlete','trainingPeaksId']='4587882'
      and s.data#>>array['clients',v.client_id,'athlete','trainingPeaksId']='5274785'
      and s.data#>>array['clients',v.client_id,'status']='Активный'
      and coalesce(s.data#>>array['clients',v.client_id,'mergedInto'],'')=''
    for update of v;
  if p_action not in ('redeem','attach') and w.bridge_hash is distinct from p_data->>'digest' then
    raise exception 'access-denied' using errcode='42501';
  end if;
  if p_action='read' and actor='owner' then
    select jsonb_build_object('connected',p.credentials is not null,'lastSuccess',a.last_success,
      'paused',a.next_check='infinity'::timestamptz,'workouts',coalesce((
      select jsonb_agg(jsonb_build_object('start',x.started_at,'activity',x.activity,
        'seconds',x.seconds,'meters',x.meters,'bpm',x.bpm) order by x.started_at desc)
      from trail_private.suunto_workouts x where x.owner=a.owner and x.client_id=a.client_id
        and x.started_at>= (p_data->>'week')::date-1 and x.started_at< (p_data->>'week')::date+8
    ),'[]'::jsonb)) into result from trail_private.suunto_sync a
    join public.trail_suunto_pilot p using(owner) where a.owner=p_owner;
    return result;
  end if;
  if actor is distinct from 'athlete' then raise exception 'access-denied' using errcode='42501'; end if;
  if p_action='read' then
    return jsonb_build_object('connected',w.credentials is not null,'lastSuccess',w.last_success,'issue',w.issue,
      'workouts',coalesce((select jsonb_agg(x.value order by x.value->>'start' desc)
        from jsonb_each(w.workouts) x where (x.value->>'start')::timestamptz >= (p_data->>'week')::date-1
        and (x.value->>'start')::timestamptz < (p_data->>'week')::date+8),'[]'::jsonb));
  elsif p_action='start' then
    if w.credentials is not null and w.issue is null then return null; end if;
    update trail_private.suunto_web set pending=p_data->>'state',pending_until=point+interval '10 minutes',
      consent_at=point where owner=p_owner;
  elsif p_action='redeem' then
    if w.pending is null or w.pending is distinct from p_data->>'state' or w.pending_until<=point then return null; end if;
    update trail_private.suunto_web set pending=null,pending_until=null,lease=gen_random_uuid(),
      leased_until=point+interval '1 minute' where owner=p_owner returning lease into w.lease;
    return jsonb_build_object('lease',w.lease,'ownerCredentials',(select credentials from public.trail_suunto_pilot where owner=p_owner));
  elsif p_action='attach' then
    if w.lease is null or w.lease::text is distinct from p_data->>'lease' or w.leased_until<=point
      or w.consent_at is null or (w.user_hash is not null and w.user_hash is distinct from p_data->>'userHash') then return null; end if;
    update trail_private.suunto_web set credentials=p_data->'credentials',user_hash=p_data->>'userHash',
      cursor_ms=coalesce(cursor_ms,(extract(epoch from point)*1000)::bigint),issue=null,
      next_check=null,lease=null,leased_until=null where owner=p_owner;
  elsif p_action='disconnect' then
    update trail_private.suunto_web set credentials=null,consent_at=null,lease=null,leased_until=null,
      pending=null,pending_until=null,issue=null,next_check=null,workouts='{}'::jsonb,
      last_success=null,cursor_ms=null,user_hash=null where owner=p_owner;
  elsif p_action='claim' then
    if w.credentials is null or w.consent_at is null or w.leased_until>point or w.next_check>point then return null; end if;
    update trail_private.suunto_web set lease=gen_random_uuid(),leased_until=point+interval '3 minutes'
      where owner=p_owner returning lease into w.lease;
    return jsonb_build_object('lease',w.lease,'credentials',w.credentials,'cursor',w.cursor_ms,'userHash',w.user_hash);
  elsif p_action='finish' then
    if w.lease is null or w.lease::text is distinct from p_data->>'lease' or w.leased_until<=point or w.consent_at is null then return null; end if;
    update trail_private.suunto_web set credentials=coalesce(p_data->'credentials',credentials),
      issue=p_data->>'issue',lease=null,leased_until=null,
      last_success=case when p_data->>'issue' is null then point else last_success end,
      next_check=point+make_interval(secs=>coalesce((p_data->>'retry')::integer,1800)),
      cursor_ms=greatest(cursor_ms,(p_data->>'cursor')::bigint),
      workouts=workouts||coalesce(p_data->'workouts','{}'::jsonb) where owner=p_owner;
  else raise invalid_parameter_value;
  end if;
  return 'true'::jsonb;
end $$;
revoke all on function public.trail_suunto_web(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.trail_suunto_web(uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
