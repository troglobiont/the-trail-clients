begin;
create extension if not exists pg_cron;
create extension if not exists pg_net;
create table if not exists trail_private.polar_sync (
  owner uuid primary key references public.trail_polar_connections(owner),
  polar_user_id bigint not null, foreign key(owner,polar_user_id) references public.trail_polar_connections(owner,polar_user_id),
  client_id text not null,
  since timestamptz, issue text,
  lease uuid, leased_until timestamptz,
  last_success timestamptz, next_check timestamptz
);
create table if not exists trail_private.polar_workouts (
  owner uuid references trail_private.polar_sync(owner),
  client_id text not null, workout_key text not null, note text,
  started_at timestamptz not null, sport text not null, detail text, uploaded timestamptz not null, max_bpm integer, calories numeric, load numeric, offset_minutes integer,
  seconds numeric not null check(seconds>0), meters numeric check(meters>=0),
  bpm integer check(bpm between 1 and 300),
  primary key(owner,workout_key)
);

alter table trail_private.polar_sync enable row level security;
alter table trail_private.polar_workouts enable row level security;
revoke all on trail_private.polar_sync,trail_private.polar_workouts from public,anon,authenticated;
insert into trail_private.polar_sync(owner,polar_user_id,client_id)
select p.owner,p.polar_user_id,c.key from public.trail_polar_connections p join trail_private.sync_state s using(owner)
cross join lateral jsonb_each(s.data->'clients') c
where p.credentials is not null and c.key='client-d2c23202-0685-423b-8f9b-6839442bca28' and c.value#>>'{athlete,trainingPeaksId}'='4587882'
  and c.value->>'role'='Клиент' and coalesce(c.value->>'mergedInto','')=''
on conflict do nothing;
do $$ begin
  if (select count(*) from trail_private.polar_sync)<>1 then raise exception 'Check owner mapping'; end if;
  if not exists(select 1 from vault.secrets where name='trail_polar_job') then
    perform vault.create_secret(gen_random_uuid()::text||gen_random_uuid()::text,'trail_polar_job');
  end if;
end $$;
create or replace function public.trail_polar_claim(p_owner uuid,p_key text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare claimed jsonb;
begin
  if not exists(select 1 from vault.decrypted_secrets where name='trail_polar_job' and decrypted_secret=p_key)
    then raise exception 'forbidden' using errcode='42501'; end if;
  update trail_private.polar_sync set lease=gen_random_uuid(),leased_until=now()+interval '3 minutes'
    where owner=p_owner and coalesce(leased_until,'-infinity')<=now() and coalesce(next_check,'-infinity')<=now()
    returning jsonb_build_object('lease',lease,'since',since) into claimed;
  return claimed;
end $$;
create or replace function public.trail_polar_finish(p_owner uuid,p_lease uuid,p_rows jsonb,p_issue text,p_retry integer)
returns integer language plpgsql security definer set search_path='' as $$
declare target trail_private.polar_sync; written integer:=0;
begin
  select * into strict target from trail_private.polar_sync where owner=p_owner and lease=p_lease and leased_until>now() for update;
  if p_issue is null then
    if not exists(select 1 from trail_private.sync_state s where s.owner=p_owner
      and s.data#>>array['clients',target.client_id,'athlete','trainingPeaksId']='4587882'
      and coalesce(s.data#>>array['clients',target.client_id,'mergedInto'],'')='') then raise exception 'Invalid mapping'; end if;
    insert into trail_private.polar_workouts(owner,client_id,workout_key,started_at,sport,detail,uploaded,max_bpm,calories,load,offset_minutes,seconds,meters,bpm)
    select p_owner,target.client_id,x.key,x.start,x.sport,x.detail,x.uploaded,x.max_bpm,x.calories,x.load,x.offset_minutes,x.seconds,x.meters,x.bpm
    from jsonb_to_recordset(p_rows) x(key text,start timestamptz,sport text,detail text,uploaded timestamptz,max_bpm int,calories numeric,load numeric,offset_minutes int,seconds numeric,meters numeric,bpm int)
    on conflict(owner,workout_key) do update set started_at=excluded.started_at,sport=excluded.sport,detail=excluded.detail,uploaded=excluded.uploaded,max_bpm=excluded.max_bpm,calories=excluded.calories,load=excluded.load,
      offset_minutes=excluded.offset_minutes,seconds=excluded.seconds,meters=excluded.meters,bpm=excluded.bpm
    where (polar_workouts.started_at,polar_workouts.sport,polar_workouts.detail,polar_workouts.uploaded,polar_workouts.max_bpm,polar_workouts.calories,polar_workouts.load,polar_workouts.offset_minutes,polar_workouts.seconds,polar_workouts.meters,polar_workouts.bpm)
      is distinct from (excluded.started_at,excluded.sport,excluded.detail,excluded.uploaded,excluded.max_bpm,excluded.calories,excluded.load,excluded.offset_minutes,excluded.seconds,excluded.meters,excluded.bpm);
    get diagnostics written=row_count;
  end if;
  update trail_private.polar_sync set lease=null,leased_until=null,
    since=coalesce(since,(select min(uploaded) from trail_private.polar_workouts where owner=p_owner)),issue=p_issue,
    last_success=case when p_issue is null then now() else last_success end,
    next_check=now()+make_interval(secs=>coalesce(p_retry,0)) where owner=p_owner;
  return written;
end $$;
create or replace function public.trail_polar_calendar()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('issue',(select issue from trail_private.polar_sync where owner=auth.uid()),'workouts',coalesce(jsonb_agg(jsonb_build_object('id',w.workout_key,'clientId',w.client_id,'start',w.started_at,
    'sport',w.sport,'detail',w.detail,'maxBpm',w.max_bpm,'calories',w.calories,'load',w.load,'note',w.note,'offset',w.offset_minutes,'seconds',w.seconds,'meters',w.meters,'bpm',w.bpm)
    order by w.started_at desc),'[]'::jsonb))
  from trail_private.polar_workouts w where w.owner=auth.uid()
    and exists(select 1 from trail_private.sync_accounts where owner=auth.uid());
$$;
revoke all on function public.trail_polar_claim(uuid,text),public.trail_polar_finish(uuid,uuid,jsonb,text,integer),public.trail_polar_calendar() from public,anon,authenticated;
grant execute on function public.trail_polar_claim(uuid,text),public.trail_polar_finish(uuid,uuid,jsonb,text,integer) to service_role;
grant execute on function public.trail_polar_calendar() to authenticated;
notify pgrst,'reload schema';
commit;
