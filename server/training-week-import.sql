begin;

create or replace function trail_private.training_peaks_meta_valid(meta jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  spec record;
begin
  if jsonb_typeof(meta) is distinct from 'object'
    or coalesce(meta->>'cardType','') not in ('workout','note','event')
    or coalesce(meta->>'visibility','') not in ('published','hidden')
    or (meta - array['cardType','sport','visibility','duration','startTime','preActivityComments','descriptionLinks','commentLinks','planned','builder','details'])<>'{}'::jsonb
    or coalesce(jsonb_typeof(meta->'sport'),'') not in ('string','null') or coalesce(length(meta->>'sport'),0)>100
    or coalesce(jsonb_typeof(meta->'duration'),'') not in ('string','null') or coalesce(length(meta->>'duration'),0)>40
    or coalesce(jsonb_typeof(meta->'startTime'),'') not in ('string','null') or coalesce(length(meta->>'startTime'),0)>40
    or jsonb_typeof(meta->'preActivityComments') is distinct from 'string' or length(meta->>'preActivityComments')>20000 then
    return false;
  end if;
  for spec in select * from (values
    ('descriptionLinks',array['label','url'],100,4096),('commentLinks',array['label','url'],100,4096),
    ('planned',array['name','value','unit'],50,500),('builder',array['name','prescription','zone','details'],300,2000),
    ('details',array['name','value'],100,5000)
  ) v(field, keys, max_rows, max_length)
  loop
    if jsonb_typeof(meta->spec.field) is distinct from 'array' then return false; end if;
    if jsonb_array_length(meta->spec.field)>spec.max_rows or exists (
      select 1 from jsonb_array_elements(meta->spec.field) item
      where jsonb_typeof(item) is distinct from 'object' or (item-spec.keys)<>'{}'::jsonb
        or exists(select 1 from unnest(spec.keys) k where jsonb_typeof(item->k) is distinct from 'string' or length(item->>k)>spec.max_length)
    ) then return false; end if;
  end loop;
  return true;
end;
$$;
revoke all on function trail_private.training_peaks_meta_valid(jsonb) from public, anon, authenticated;

create or replace function public.trail_training_week_import(p_weeks jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  roster jsonb;
  source jsonb;
  incoming jsonb;
  previous trail_private.training_week_publications%rowtype;
  matched_id text;
  match_count integer;
  start_day date;
  checked timestamptz;
  result jsonb := '[]'::jsonb;
begin
  if uid is null or not exists (select 1 from trail_private.sync_accounts where owner=uid) then
    raise exception 'training-week-forbidden' using errcode='42501';
  end if;
  if jsonb_typeof(p_weeks) is distinct from 'array' or jsonb_array_length(p_weeks) not between 1 and 12
    or octet_length(p_weeks::text)>2097152 then
    raise exception 'training-week-import-invalid' using errcode='22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(uid::text,2719));
  select data->'clients' into roster from trail_private.sync_state where owner=uid for update;
  for source in select value from jsonb_array_elements(p_weeks)
  loop
    begin
      if jsonb_typeof(source) is distinct from 'object' or source->>'format' is distinct from 'the-trail-athlete-training-week'
        or coalesce(source->'schemaVersion','null'::jsonb) not in ('1'::jsonb,'2'::jsonb) or source ? 'coachPreview'
        or coalesce(source->>'athleteId','') !~ '^[0-9]{1,24}$'
        or coalesce(source->>'weekStart','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        or coalesce(source->>'checkedAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$'
        or jsonb_typeof(source->'sessions') is distinct from 'array' then
        raise invalid_parameter_value;
      end if;
      start_day := (source->>'weekStart')::date;
      checked := (source->>'checkedAt')::timestamptz;
      if extract(isodow from start_day)<>1 or jsonb_array_length(source->'sessions')>100
        or (select count(distinct s->>'id') from jsonb_array_elements(source->'sessions') s)<>jsonb_array_length(source->'sessions')
        or (select count(*) from jsonb_array_elements(source->'sessions') s where s->>'kind'='weekly-report')>1
        or exists (
          select 1 from jsonb_array_elements(source->'sessions') s
          where jsonb_typeof(s) is distinct from 'object'
            or coalesce(s->>'id','') !~ (case when source->>'schemaVersion'='2' then '^(note-|event-)?[0-9]{1,24}$' else '^[0-9]{1,24}$' end)
            or coalesce(s->>'day','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
            or (s->>'day')::date not between start_day and start_day+6
            or jsonb_typeof(s->'title') is distinct from 'string' or length(btrim(s->>'title')) not between 1 and 180
            or jsonb_typeof(s->'description') is distinct from 'string' or length(s->>'description')>(case when source->>'schemaVersion'='2' then 30000 else 10000 end)
            or (s ? 'kind' and coalesce(s->>'kind','') not in ('weekly-report','external'))
            or (source->>'schemaVersion'='1' and s->>'kind'='weekly-report' and (s->>'day')::date<>start_day+6)
            or (s ? 'calendarEventId' and (s ? 'kind' or coalesce(s->>'calendarEventId','') !~ '^[A-Za-z0-9_-]+$'
                or length(s->>'calendarEventId')>300))
            or (s ? 'exerciseGuides' and (s ? 'kind' or jsonb_typeof(s->'exerciseGuides') is distinct from 'array'))
            or (s - array['id','day','title','description','kind','calendarEventId','exerciseGuides','trainingPeaks'])<>'{}'::jsonb
            or (source->>'schemaVersion'='1' and s ? 'trainingPeaks')
            or (source->>'schemaVersion'='2' and (
              not trail_private.training_peaks_meta_valid(s->'trainingPeaks')
              or (s#>>'{trainingPeaks,cardType}'='workout' and s->>'id' !~ '^[0-9]{1,24}$')
              or (s#>>'{trainingPeaks,cardType}' in ('note','event') and (s->>'id' !~ ('^'||(s#>>'{trainingPeaks,cardType}')||'-[0-9]{1,24}$') or s->>'kind' is distinct from 'external'))
            ))
        ) or exists (
          select 1 from jsonb_array_elements(source->'sessions') s
          cross join lateral jsonb_array_elements(s->'exerciseGuides') g
          where g not in ('"kickstand-rdl"'::jsonb,'"step"'::jsonb,'"seated-calf-raise"'::jsonb,'"farmer-carry"'::jsonb,'"deadbug"'::jsonb)
        ) or exists (
          select 1 from jsonb_array_elements(source->'sessions') s
          where jsonb_array_length(s->'exerciseGuides') <>
            (select count(distinct g) from jsonb_array_elements(s->'exerciseGuides') g)
        ) then
        raise invalid_parameter_value;
      end if;

      select count(*),min(key) into match_count,matched_id
        from jsonb_each(roster) where value->>'role'='Клиент' and value->>'status'='Активный'
          and coalesce(value->>'mergedInto','')='' and value#>>'{athlete,trainingPeaksId}'=source->>'athleteId';
      if match_count<>1 then
        result := result||to_jsonb(case when match_count=0 then 'unmatched' else 'ambiguous' end::text);
        continue;
      end if;

      incoming := jsonb_build_object('format',source->'format','schemaVersion',source->'schemaVersion','athleteId',source->'athleteId',
        'weekStart',source->'weekStart','checkedAt',source->'checkedAt','sessions',source->'sessions');
      select * into previous from trail_private.training_week_publications p
        where p.owner=uid and p.client_id=matched_id and p.week_start=start_day for update;
      if found then
        if previous.prepared->>'athleteId' is distinct from source->>'athleteId' then
          result := result||'"stale"'::jsonb;
          continue;
        end if;
        if previous.prepared->>'schemaVersion'='2' and source->>'schemaVersion'<>'2' then
          result := result||'"protected"'::jsonb;
          continue;
        end if;
        -- Keep the illustrations added in Clients when the same workout is imported again.
        incoming := jsonb_set(incoming,'{sessions}',coalesce((
          select jsonb_agg(case when s ? 'exerciseGuides' or s ? 'kind' then s else s||coalesce((
            select jsonb_build_object('exerciseGuides',old->'exerciseGuides')
            from jsonb_array_elements(coalesce(previous.prepared->'sessions',previous.published->'sessions')) old
            where old->>'id'=s->>'id' and old->>'title'=s->>'title' and old ? 'exerciseGuides' limit 1
          ),'{}'::jsonb) end order by ord)
          from jsonb_array_elements(source->'sessions') with ordinality as items(s,ord)
        ),'[]'::jsonb));
        if previous.prepared->'sessions'=incoming->'sessions' and previous.prepared->>'schemaVersion'=incoming->>'schemaVersion'
          and previous.published is not null and previous.published->'sessions'=trail_private.training_week_visible(incoming)->'sessions' then
          result := result||'"unchanged"'::jsonb;
          continue;
        end if;
        if previous.prepared->>'coachPreview'='true' then
          result := result||'"protected"'::jsonb;
          continue;
        end if;
        if previous.prepared_at>=checked then
          result := result||'"stale"'::jsonb;
          continue;
        end if;
      end if;
      if octet_length(incoming::text)>131072 then raise invalid_parameter_value; end if;

      insert into trail_private.training_week_publications as p(
        owner,client_id,week_start,prepared_at,prepared,published_at,published
      ) values(uid,matched_id,start_day,checked,incoming,checked,trail_private.training_week_visible(incoming))
      on conflict on constraint training_week_publications_pkey do update
        set prepared_at=excluded.prepared_at,prepared=excluded.prepared,
          published_at=excluded.published_at,published=excluded.published
        where p.prepared_at<excluded.prepared_at
          and p.prepared->>'athleteId'=excluded.prepared->>'athleteId'
          and p.prepared->>'coachPreview' is distinct from 'true';
      if found then result := result||'"published"'::jsonb;
      else result := result||'"stale"'::jsonb;
      end if;
    exception when data_exception or check_violation then
      result := result||'"invalid"'::jsonb;
    end;
  end loop;
  return result;
end;
$$;

revoke all on function public.trail_training_week_import(jsonb) from public, anon, authenticated;
grant execute on function public.trail_training_week_import(jsonb) to authenticated;

commit;
