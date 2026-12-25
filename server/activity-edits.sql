begin;
create table if not exists trail_private.activity_edits (
  owner uuid not null references trail_private.sync_accounts(owner) on delete cascade,
  source text not null check (source in ('polar','suunto')),
  workout_key text not null,
  display_type text check (display_type in ('Прогулка','Бег','Велосипед','Поход','Плавание','Трейл','Скандинавская ходьба','Беговая дорожка','Другое')),
  hidden boolean not null default false,
  primary key (owner,source,workout_key)
);
alter table trail_private.activity_edits enable row level security;
revoke all on trail_private.activity_edits from public,anon,authenticated;

create or replace function public.trail_activity_edit(p_polar text,p_suunto text,p_type text,p_hidden boolean)
returns void language plpgsql security definer set search_path='' as $$
declare
  uid uuid := auth.uid();
  client_p text;
  client_s text;
  changed int;
begin
  if uid is null or not exists(select 1 from trail_private.sync_accounts where owner=uid) then
    raise exception 'Access denied' using errcode='42501';
  end if;
  if (p_polar is null and p_suunto is null) or p_hidden is null or (p_hidden and p_type is not null) then
    raise exception 'Invalid change';
  end if;
  if p_polar is not null then
    select client_id into strict client_p from trail_private.polar_workouts where owner=uid and workout_key=p_polar;
  end if;
  if p_suunto is not null then
    select client_id into strict client_s from trail_private.suunto_workouts where owner=uid and workout_key=p_suunto;
  end if;
  if client_p is not null and client_s is not null and client_p<>client_s then
    raise exception 'Different athletes';
  end if;
  insert into trail_private.activity_edits(owner,source,workout_key,display_type,hidden)
  select uid,source,workout_key,p_type,p_hidden
  from (values ('polar',p_polar),('suunto',p_suunto)) as ids(source,workout_key)
  where workout_key is not null
  on conflict(owner,source,workout_key) do update
    set display_type=excluded.display_type, hidden=excluded.hidden
    where not activity_edits.hidden;
  get diagnostics changed = row_count;
  if changed <> num_nonnulls(p_polar,p_suunto) then raise exception 'Card already removed'; end if;
end $$;
revoke all on function public.trail_activity_edit(text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.trail_activity_edit(text,text,text,boolean) to authenticated;

create or replace function public.trail_polar_calendar()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('issue',(select issue from trail_private.polar_sync where owner=auth.uid()),
    'workouts',coalesce(jsonb_agg(jsonb_build_object('id',w.workout_key,'clientId',w.client_id,'start',w.started_at,
      'sport',w.sport,'detail',w.detail,'maxBpm',w.max_bpm,'calories',w.calories,'load',w.load,'note',w.note,
      'offset',w.offset_minutes,'seconds',w.seconds,'meters',w.meters,'bpm',w.bpm,'displayType',e.display_type)
      order by w.started_at desc),'[]'::jsonb))
  from trail_private.polar_workouts w
  left join trail_private.activity_edits e on e.owner=w.owner and e.source='polar' and e.workout_key=w.workout_key
  where w.owner=auth.uid() and e.hidden is not true
    and exists(select 1 from trail_private.sync_accounts where owner=auth.uid());
$$;
create or replace function public.trail_suunto_calendar()
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',w.workout_key,'clientId',w.client_id,'start',w.started_at,
    'activity',w.activity,'note',w.note,'offset',w.offset_minutes,'seconds',w.seconds,'meters',w.meters,'bpm',w.bpm,
    'displayType',e.display_type) order by w.started_at desc),'[]'::jsonb)
  from trail_private.suunto_workouts w
  left join trail_private.activity_edits e on e.owner=w.owner and e.source='suunto' and e.workout_key=w.workout_key
  where w.owner=auth.uid() and e.hidden is not true
    and exists(select 1 from trail_private.sync_accounts where owner=auth.uid());
$$;
notify pgrst,'reload schema';
commit;
