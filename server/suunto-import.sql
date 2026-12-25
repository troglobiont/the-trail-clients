begin;
create extension if not exists pg_cron;
create extension if not exists pg_net;
create table if not exists trail_private.suunto_sync (
  owner uuid primary key references public.trail_suunto_pilot(owner),
  client_id text not null,
  cursor_ms bigint not null default 0,
  lease uuid, leased_until timestamptz,
  last_success timestamptz, next_check timestamptz
);
create table if not exists trail_private.suunto_workouts (
  owner uuid references trail_private.suunto_sync(owner),
  client_id text not null, workout_key text not null, note text,
  started_at timestamptz not null, activity integer not null, offset_minutes integer,
  seconds numeric not null check(seconds>0), meters numeric check(meters>=0),
  bpm integer check(bpm between 1 and 300),
  primary key(owner,workout_key)
);
alter table trail_private.suunto_workouts add column if not exists note text;
alter table trail_private.suunto_sync enable row level security;
alter table trail_private.suunto_workouts enable row level security;
revoke all on trail_private.suunto_sync,trail_private.suunto_workouts from public,anon,authenticated;
insert into trail_private.suunto_sync(owner,client_id)
select p.owner,c.key from public.trail_suunto_pilot p join trail_private.sync_state s using(owner)
cross join lateral jsonb_each(s.data->'clients') c
where p.credentials is not null and c.value#>>'{athlete,trainingPeaksId}'='4587882'
  and c.value->>'role'='Клиент' and coalesce(c.value->>'mergedInto','')=''
on conflict do nothing;
do $$ begin
  if (select count(*) from trail_private.suunto_sync)<>1 then raise exception 'Check owner mapping'; end if;
  if not exists(select 1 from vault.secrets where name='trail_suunto_job') then
    perform vault.create_secret(gen_random_uuid()::text||gen_random_uuid()::text,'trail_suunto_job');
  end if;
end $$;
create or replace function public.trail_suunto_claim(p_owner uuid,p_key text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare claimed jsonb;
begin
  if not exists(select 1 from vault.decrypted_secrets where name='trail_suunto_job' and decrypted_secret=p_key)
    then raise exception 'forbidden' using errcode='42501'; end if;
  update trail_private.suunto_sync set lease=gen_random_uuid(),leased_until=now()+interval '3 minutes'
    where owner=p_owner and coalesce(leased_until,'-infinity')<=now() and coalesce(next_check,'-infinity')<=now()
    returning jsonb_build_object('lease',lease,'cursor',cursor_ms) into claimed;
  return claimed;
end $$;
create or replace function public.trail_suunto_finish(p_owner uuid,p_lease uuid,p_cursor bigint,p_rows jsonb,p_retry integer)
returns integer language plpgsql security definer set search_path='' as $$
declare target trail_private.suunto_sync; written integer:=0;
begin
  select * into strict target from trail_private.suunto_sync where owner=p_owner and lease=p_lease and leased_until>now() for update;
  if p_retry is null then
    if p_cursor<target.cursor_ms or not exists(select 1 from trail_private.sync_state s where s.owner=p_owner
      and s.data#>>array['clients',target.client_id,'athlete','trainingPeaksId']='4587882'
      and coalesce(s.data#>>array['clients',target.client_id,'mergedInto'],'')='') then raise exception 'Invalid mapping'; end if;
    insert into trail_private.suunto_workouts(owner,client_id,workout_key,started_at,activity,offset_minutes,seconds,meters,bpm)
    select p_owner,target.client_id,x.key,x.start,x.activity,x.offset_minutes,x.seconds,x.meters,x.bpm
    from jsonb_to_recordset(p_rows) x(key text,start timestamptz,activity int,offset_minutes int,seconds numeric,meters numeric,bpm int)
    on conflict(owner,workout_key) do update set started_at=excluded.started_at,activity=excluded.activity,
      offset_minutes=excluded.offset_minutes,seconds=excluded.seconds,meters=excluded.meters,bpm=excluded.bpm
    where (suunto_workouts.started_at,suunto_workouts.activity,suunto_workouts.offset_minutes,suunto_workouts.seconds,suunto_workouts.meters,suunto_workouts.bpm)
      is distinct from (excluded.started_at,excluded.activity,excluded.offset_minutes,excluded.seconds,excluded.meters,excluded.bpm);
    get diagnostics written=row_count;
  end if;
  update trail_private.suunto_sync set lease=null,leased_until=null,
    cursor_ms=case when p_retry is null then p_cursor else cursor_ms end,
    last_success=case when p_retry is null then now() else last_success end,
    next_check=now()+make_interval(secs=>coalesce(p_retry,0)) where owner=p_owner;
  return written;
end $$;
create or replace function public.trail_suunto_calendar()
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',w.workout_key,'clientId',w.client_id,'start',w.started_at,
    'activity',w.activity,'note',w.note,'offset',w.offset_minutes,'seconds',w.seconds,'meters',w.meters,'bpm',w.bpm)
    order by w.started_at desc),'[]'::jsonb)
  from trail_private.suunto_workouts w where w.owner=auth.uid()
    and exists(select 1 from trail_private.sync_accounts where owner=auth.uid());
$$;
revoke all on function public.trail_suunto_claim(uuid,text),public.trail_suunto_finish(uuid,uuid,bigint,jsonb,integer),public.trail_suunto_calendar() from public,anon,authenticated;
grant execute on function public.trail_suunto_claim(uuid,text),public.trail_suunto_finish(uuid,uuid,bigint,jsonb,integer) to service_role;
grant execute on function public.trail_suunto_calendar() to authenticated;
notify pgrst,'reload schema';
commit;
