begin;

create table if not exists trail_private.athlete_portal_grants (
  athlete_user uuid primary key references auth.users(id) on delete cascade,
  owner uuid not null references trail_private.sync_accounts(owner) on delete cascade,
  client_id text not null,
  granted_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz,
  check (client_id ~ '^[A-Za-z0-9_-]{1,180}$')
);
create unique index if not exists athlete_portal_active_card on trail_private.athlete_portal_grants(owner, client_id)
  where revoked_at is null;

create table if not exists trail_private.athlete_portal_calendars (
  owner uuid primary key references trail_private.sync_accounts(owner) on delete cascade,
  from_day date not null,
  through_day date not null,
  events jsonb not null,
  checked_at timestamptz not null default now(),
  check (through_day >= from_day and through_day - from_day < 100),
  check (jsonb_typeof(events) = 'array' and octet_length(events::text) < 1048576)
);

create table if not exists trail_private.athlete_portal_results (
  owner uuid not null references trail_private.sync_accounts(owner) on delete cascade,
  client_id text not null,
  week_start date not null,
  workout_id text not null,
  status text not null check (status in ('completed','partial','skipped')),
  comment text not null check (length(comment) <= 800),
  updated_at timestamptz not null default now(),
  primary key (owner, client_id, week_start, workout_id)
);

alter table trail_private.athlete_portal_grants enable row level security;
alter table trail_private.athlete_portal_calendars enable row level security;
alter table trail_private.athlete_portal_results enable row level security;
revoke all on trail_private.athlete_portal_grants, trail_private.athlete_portal_calendars,
  trail_private.athlete_portal_results from public, anon, authenticated;

-- A binding survives revocation so the same auth identity cannot silently move to another card.
create or replace function public.trail_athlete_portal_access(p_client_id text, p_email text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  who uuid := auth.uid();
  person jsonb;
  account uuid;
begin
  select s.data #> array['clients',p_client_id] into person
    from trail_private.sync_state s where s.owner = who;
  if who is null or person->>'role' is distinct from 'Клиент' or coalesce(person->>'mergedInto','')<>'' then
    raise exception 'portal-forbidden' using errcode='42501';
  end if;
  if p_email is null then
    update trail_private.athlete_portal_grants set revoked_at=clock_timestamp()
      where owner=who and client_id=p_client_id and revoked_at is null;
    return found;
  end if;
  select u.id into strict account from auth.users u where lower(u.email)=lower(btrim(p_email))
    and u.deleted_at is null and not exists (select 1 from trail_private.sync_accounts a where a.owner=u.id);
  insert into trail_private.athlete_portal_grants(athlete_user,owner,client_id)
    values(account,who,p_client_id)
  on conflict (athlete_user) do update set revoked_at=null,granted_at=clock_timestamp()
    where athlete_portal_grants.owner=who and athlete_portal_grants.client_id=p_client_id
      and athlete_portal_grants.revoked_at is not null;
  if found then return true; end if;
  return exists (select 1 from trail_private.athlete_portal_grants g where g.athlete_user=account
    and g.owner=who and g.client_id=p_client_id and g.revoked_at is null);
exception when no_data_found or too_many_rows then
  raise exception 'portal-account-not-found' using errcode='22023';
end;
$$;

create or replace function public.trail_athlete_portal_access_status(p_client_id text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  who uuid := auth.uid();
  result jsonb;
begin
  if who is null or not exists(select 1 from trail_private.sync_accounts where owner=who) then
    raise exception 'portal-forbidden' using errcode='42501';
  end if;
  select jsonb_build_object('email',u.email,'grantedAt',g.granted_at) into result
    from trail_private.athlete_portal_grants g join auth.users u on u.id=g.athlete_user
    where g.owner=who and g.client_id=p_client_id and g.revoked_at is null;
  return result;
end;
$$;

create or replace function trail_private.athlete_portal_principal(p_user uuid,p_session uuid)
returns trail_private.athlete_portal_grants language plpgsql stable set search_path = '' as $$
declare
  result trail_private.athlete_portal_grants;
begin
  select g.* into result from trail_private.athlete_portal_grants g
    join auth.sessions a on a.id=p_session and a.user_id=g.athlete_user and a.created_at>=g.granted_at
    join trail_private.sync_state s on s.owner=g.owner
    where g.athlete_user=p_user and g.revoked_at is null
      and (a.not_after is null or a.not_after > now())
      and s.data #>> array['clients',g.client_id,'role']='Клиент'
      and coalesce(s.data #>> array['clients',g.client_id,'mergedInto'],'')='';
  if result.athlete_user is null then raise exception 'portal-forbidden' using errcode='42501'; end if;
  return result;
end;
$$;

create or replace function public.trail_athlete_portal_invited(p_email text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.users u join trail_private.athlete_portal_grants g on g.athlete_user=u.id
    join trail_private.sync_state s on s.owner=g.owner
    where lower(u.email)=lower(btrim(p_email)) and u.deleted_at is null and g.revoked_at is null
      and s.data #>> array['clients',g.client_id,'role']='Клиент'
      and coalesce(s.data #>> array['clients',g.client_id,'mergedInto'],'')=''
  );
$$;

-- Internal inputs to the trusted gateway. The public browser endpoint projects these again.
create or replace function public.trail_athlete_portal_source(p_user uuid,p_session uuid,p_week date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  g trail_private.athlete_portal_grants := trail_private.athlete_portal_principal(p_user,p_session);
  d jsonb;
  rev bigint;
  weeks jsonb;
  reports jsonb;
  agenda jsonb;
  scoped_clients jsonb;
  scoped_tasks jsonb;
  scoped_services jsonb;
  scoped_operations jsonb;
  scoped_records jsonb;
  scoped_events jsonb;
  scoped_ledger jsonb;
begin
  if p_week is null or extract(isodow from p_week)<>1 then raise invalid_parameter_value; end if;
  select data,revision into strict d,rev from trail_private.sync_state where owner=g.owner;
  select jsonb_agg(p.published order by p.week_start) into weeks
    from trail_private.training_week_publications p
    where p.owner=g.owner and p.client_id=g.client_id and p.published is not null
      and p.week_start>=p_week and p.week_start<=p_week+7
      and p.published->>'athleteId'=d #>> array['clients',g.client_id,'athlete','trainingPeaksId'];
  select jsonb_agg(jsonb_build_object('weekStart',r.week_start,'workoutId',r.workout_id,'status',r.status,
    'comment',r.comment,'updatedAt',r.updated_at)) into reports from trail_private.athlete_portal_results r
    where r.owner=g.owner and r.client_id=g.client_id and r.week_start between p_week and p_week+7;
  select jsonb_object_agg(k,jsonb_strip_nulls(jsonb_build_object(
    'id',k,'name',v->'name','status',v->'status','role',v->'role','teamRole',v->'teamRole',
    'coachId',v->'coachId','mergedInto',v->'mergedInto',
    'aliases',case when k=g.client_id then v->'aliases' end,
    'athlete',case when k=g.client_id then jsonb_build_object('trainingPeaksId',v#>'{athlete,trainingPeaksId}') end,
    'teamAdmin',case when v->>'role'='Тренер' then jsonb_build_object(
      'visible',v#>'{teamAdmin,visible}','clientAccess',v#>'{teamAdmin,clientAccess}',
      'assignedClientIds',case when v#>'{teamAdmin,assignedClientIds}' ? g.client_id
        then jsonb_build_array(g.client_id) else '[]'::jsonb end
    ) end
  ))) into scoped_clients from jsonb_each(coalesce(d->'clients','{}'::jsonb)) as c(k,v)
  where k=g.client_id or (v->>'role'='Тренер' and coalesce(v->>'mergedInto','')='');

  select coalesce(jsonb_object_agg(k,v),'{}'::jsonb) into scoped_tasks
    from jsonb_each(coalesce(d->'tasks','{}'::jsonb)) as t(k,v) where v->>'clientId'=g.client_id
      and (v->>'kind'='athlete-question' or v ? 'calendarEvent');
  select coalesce(jsonb_object_agg(k,v-'note'),'{}'::jsonb) into scoped_services
    from jsonb_each(coalesce(d->'services','{}'::jsonb)) as a(k,v) where v->>'clientId'=g.client_id;
  select coalesce(jsonb_object_agg(k,(v - 'note' - 'payer' - 'allocations') ||
    case when v->>'kind'='payment' then jsonb_build_object('allocations',a.allocations,
      'portalShare',case when jsonb_array_length(v->'allocations') > jsonb_array_length(a.allocations)
        then a.share else v->'amount' end) else '{}'::jsonb end),'{}'::jsonb) into scoped_operations
    from jsonb_each(coalesce(d->'operations','{}'::jsonb)) as o(k,v)
    cross join lateral (
      select coalesce(jsonb_agg(i),'[]'::jsonb) as allocations, to_jsonb(coalesce(sum((i->>'part')::bigint),0)) as share
      from jsonb_array_elements(coalesce(v->'allocations','[]'::jsonb)) i where scoped_services ? (i->>'serviceId')
    ) a where scoped_services ? (v->>'serviceId') or a.allocations<>'[]'::jsonb or v#>>'{advance,clientId}'=g.client_id;
  select coalesce(jsonb_object_agg(k,v),'{}'::jsonb) into scoped_records
    from jsonb_each(coalesce(d->'records','{}'::jsonb)) as r(k,v)
      where v->>'clientId'=g.client_id and v->>'kind'='athlete-question';
  select coalesce(jsonb_object_agg(k,v-'note'),'{}'::jsonb) into scoped_events
    from jsonb_each(coalesce(d->'events','{}'::jsonb)) as e(k,v) where v->>'clientId'=g.client_id
      and v->>'type' in ('client-movement','account-debt-adjustment','personal-calendar-completed');
  select coalesce(jsonb_agg(l-'note'-'detail'-'name'),'[]'::jsonb) into scoped_ledger
    from jsonb_array_elements(coalesce(d#>'{ledger,import,rows}','[]'::jsonb)) l
    where l->'owners'=jsonb_build_array(g.client_id);

  select jsonb_build_object('from',from_day,'through',through_day,'checkedAt',checked_at,'events',
    (select coalesce(jsonb_agg(e),'[]'::jsonb) from jsonb_array_elements(events) e
      where e->>'kind'='group' or e->>'clientId'=g.client_id or (
        coalesce(e->>'clientId','')='' and exists(select 1 from jsonb_each(scoped_tasks) t
          where t.value#>>'{calendarEvent,id}'=e->>'id' and t.value#>>'{calendarEvent,cancelled}' is distinct from 'true')
        and not exists(select 1 from jsonb_each(coalesce(d->'tasks','{}'::jsonb)) t
          where t.value#>>'{calendarEvent,id}'=e->>'id' and t.value->>'clientId' is distinct from g.client_id)
      ))) into agenda from trail_private.athlete_portal_calendars where owner=g.owner;
  return jsonb_build_object('clientId',g.client_id,'revision',rev,'weeks',coalesce(weeks,'[]'::jsonb),
    'results',coalesce(reports,'[]'::jsonb),'calendar',agenda,
    'data',jsonb_build_object('clients',scoped_clients,'tasks',scoped_tasks,'records',scoped_records,
      'events',scoped_events,'services',scoped_services,'operations',scoped_operations,
      'ledger',jsonb_build_object('import',jsonb_build_object('rows',scoped_ledger))));
end;
$$;

create or replace function public.trail_athlete_portal_result(p_user uuid,p_session uuid,p_week date,
  p_workout text,p_status text,p_comment text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g trail_private.athlete_portal_grants := trail_private.athlete_portal_principal(p_user,p_session);
  saved trail_private.athlete_portal_results;
begin
  if not exists(select 1 from trail_private.training_week_publications p
    join trail_private.sync_state s on s.owner=p.owner
    cross join lateral jsonb_array_elements(p.published->'sessions') w
    where p.owner=g.owner and p.client_id=g.client_id and p.week_start=p_week
      and p.published->>'athleteId'=s.data #>> array['clients',g.client_id,'athlete','trainingPeaksId']
      and s.data #>> array['clients',g.client_id,'status']='Активный'
      and w->>'id'=p_workout and not (w ? 'kind')
      and w->>'day' <= (clock_timestamp() at time zone 'Europe/Belgrade')::date::text)
  then raise exception 'portal-workout-not-found' using errcode='P0002'; end if;
  insert into trail_private.athlete_portal_results as r(owner,client_id,week_start,workout_id,status,comment)
    values(g.owner,g.client_id,p_week,p_workout,p_status,btrim(p_comment))
    on conflict(owner,client_id,week_start,workout_id) do update
      set status=excluded.status,comment=excluded.comment,updated_at=clock_timestamp()
      where (r.status,r.comment) is distinct from (excluded.status,excluded.comment)
    returning r.* into saved;
  if not found then
    select r.* into strict saved from trail_private.athlete_portal_results r
      where r.owner=g.owner and r.client_id=g.client_id and r.week_start=p_week and r.workout_id=p_workout;
  end if;
  return jsonb_build_object('status',saved.status,'comment',saved.comment,'updatedAt',saved.updated_at);
end;
$$;

-- Apply only new journal and ToDo records built by the existing Clients model, under its revision lock.
create or replace function public.trail_athlete_portal_question(p_user uuid,p_session uuid,p_revision bigint,
  p_record jsonb,p_task jsonb,p_events jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  g trail_private.athlete_portal_grants := trail_private.athlete_portal_principal(p_user,p_session);
  d jsonb;
  rev bigint;
  evt jsonb;
  record_id text := p_record->>'id';
  task_id text := p_task->>'id';
begin
  select data,revision into strict d,rev from trail_private.sync_state where owner=g.owner for update;
  if rev <> p_revision then return false; end if;
  if record_id is null or task_id is null or record_id !~ '^[A-Za-z0-9_-]{1,180}$'
    or task_id !~ '^[A-Za-z0-9_-]{1,180}$'
    or p_record->>'clientId' is distinct from g.client_id or p_task->>'clientId' is distinct from g.client_id
    or p_record->>'kind' is distinct from 'athlete-question' or p_task->>'kind' is distinct from 'athlete-question'
    or p_task->>'sourceRecordId' is distinct from record_id or d->'records' ? record_id or d->'tasks' ? task_id
    or jsonb_typeof(p_events) is distinct from 'array' or jsonb_array_length(p_events) <> 2 then
    raise invalid_parameter_value;
  end if;
  d := jsonb_set(d,'{records}',coalesce(d->'records','{}'::jsonb) || jsonb_build_object(record_id,p_record));
  d := jsonb_set(d,'{tasks}',coalesce(d->'tasks','{}'::jsonb) || jsonb_build_object(task_id,p_task));
  d := jsonb_set(d,'{events}',coalesce(d->'events','{}'::jsonb));
  for evt in select value from jsonb_array_elements(p_events) loop
    if evt->>'clientId' is distinct from g.client_id or evt->>'id' is null then raise invalid_parameter_value; end if;
    d := jsonb_set(d,array['events',evt->>'id'],evt);
  end loop;
  update trail_private.sync_state set data=d,revision=rev+1,updated_at=clock_timestamp() where owner=g.owner;
  return true;
end;
$$;

create or replace function public.trail_athlete_portal_coach_results(p_client_id text,p_week date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  who uuid := auth.uid();
  found_rows jsonb;
begin
  if who is null or not exists(select 1 from trail_private.sync_accounts where owner=who) then
    raise exception 'portal-forbidden' using errcode='42501';
  end if;
  select jsonb_agg(jsonb_build_object('workoutId',r.workout_id,'status',r.status,
    'comment',r.comment,'updatedAt',r.updated_at)) into found_rows
    from trail_private.athlete_portal_results r
    where r.owner=who and r.client_id=p_client_id and r.week_start=p_week;
  return coalesce(found_rows,'[]'::jsonb);
end;
$$;

revoke all on function public.trail_athlete_portal_access(text,text),public.trail_athlete_portal_access_status(text),
  public.trail_athlete_portal_coach_results(text,date)
  from public,anon,authenticated;
grant execute on function public.trail_athlete_portal_access(text,text),public.trail_athlete_portal_access_status(text),
  public.trail_athlete_portal_coach_results(text,date)
  to authenticated;
revoke all on function public.trail_athlete_portal_invited(text),public.trail_athlete_portal_source(uuid,uuid,date),
  public.trail_athlete_portal_result(uuid,uuid,date,text,text,text),
  public.trail_athlete_portal_question(uuid,uuid,bigint,jsonb,jsonb,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.trail_athlete_portal_invited(text),public.trail_athlete_portal_source(uuid,uuid,date),
  public.trail_athlete_portal_result(uuid,uuid,date,text,text,text),
  public.trail_athlete_portal_question(uuid,uuid,bigint,jsonb,jsonb,jsonb) to service_role;

commit;
