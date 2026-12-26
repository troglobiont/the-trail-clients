begin;
create table if not exists trail_private.suunto_plan_links (
  owner uuid not null, client_id text not null, week_start date not null,
  activity text not null check(activity ~ '^[a-f0-9]{64}$'),
  plan_id text, automatic boolean not null,
  updated_at timestamptz not null default now(),
  primary key(owner,client_id,week_start,activity),
  unique(owner,client_id,plan_id)
);
alter table trail_private.suunto_plan_links enable row level security;
revoke all on trail_private.suunto_plan_links from public,anon,authenticated;

create or replace function public.trail_athlete_portal_suunto_links(
  p_user uuid,p_session uuid,p_week date,p_changes jsonb,p_auto boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  g trail_private.athlete_portal_grants:=trail_private.athlete_portal_principal(p_user,p_session);
  change jsonb;
  target text;
begin
  if public.trail_athlete_portal_suunto_actor(p_user,p_session) is null then
    raise exception 'access-denied' using errcode='42501';
  end if;
  if extract(isodow from p_week)<>1 then raise invalid_parameter_value; end if;
  for change in select * from jsonb_array_elements(p_changes) loop
    target:=change->>'plan';
    if target is not null and not exists(
      select 1 from trail_private.training_week_publications p
      join trail_private.sync_state s using(owner)
      cross join lateral jsonb_array_elements(p.published->'sessions') w
      where p.owner=g.owner and p.client_id=g.client_id and p.week_start=p_week
        and p.published->>'athleteId'=s.data #>> array['clients',g.client_id,'athlete','trainingPeaksId']
        and s.data #>> array['clients',g.client_id,'status']='Активный'
        and target=p_week::text||'.'||(w->>'id') and not (w ? 'kind')
        and w#>>'{trainingPeaks,visibility}' is distinct from 'hidden'
        and w->>'day' <= (now() at time zone 'Europe/Belgrade')::date::text
    ) then raise exception 'unknown-plan' using errcode='P0002'; end if;
    insert into trail_private.suunto_plan_links as l(owner,client_id,week_start,activity,plan_id,automatic)
      values(g.owner,g.client_id,p_week,change->>'activity',target,p_auto)
      on conflict(owner,client_id,week_start,activity) do update
        set plan_id=excluded.plan_id,automatic=false,updated_at=now()
        where not p_auto and (l.plan_id,l.automatic) is distinct from (excluded.plan_id,false);
  end loop;
  return coalesce((select jsonb_agg(jsonb_build_object('activity',activity,'plan',plan_id,'auto',automatic))
    from trail_private.suunto_plan_links where owner=g.owner and client_id=g.client_id and week_start=p_week),'[]'::jsonb);
exception when unique_violation then raise exception 'occupied' using errcode='23505';
end $$;
revoke all on function public.trail_athlete_portal_suunto_links(uuid,uuid,date,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.trail_athlete_portal_suunto_links(uuid,uuid,date,jsonb,boolean) to service_role;
notify pgrst,'reload schema';
commit;
