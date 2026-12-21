begin;

-- Published TrainingPeaks events are selected starts. Hidden cards and notes
-- never enter the client's goals. The owner document remains authoritative.
create or replace function trail_private.training_event_goals(p_owner uuid,p_client_id text,p_week jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare
  doc jsonb;
  original jsonb;
  client jsonb;
  item jsonb;
  race jsonb;
  race_key text;
  race_count integer;
  goal_key text;
  goal jsonb;
  day text;
  title text;
  title_key text;
  distance text;
  distance_match text[];
  now_text text := to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  changed integer:=0;
begin
  if p_week->>'schemaVersion' is distinct from '2' then return 0; end if;
  select data into doc from trail_private.sync_state where owner=p_owner for update;
  client:=doc#>array['clients',p_client_id];
  if client->>'role' is distinct from 'Клиент' or client->>'status' is distinct from 'Активный'
    or coalesce(client->>'mergedInto','')<>'' or client#>>'{athlete,trainingPeaksId}' is distinct from p_week->>'athleteId' then return 0; end if;
  original:=doc;
  doc:=jsonb_set(doc,'{goals}',coalesce(doc->'goals','{}'::jsonb));
  doc:=jsonb_set(doc,'{events}',coalesce(doc->'events','{}'::jsonb));
  for item in select value from jsonb_array_elements(p_week->'sessions')
    where value#>>'{trainingPeaks,cardType}'='event' and value#>>'{trainingPeaks,visibility}'='published'
      and value->>'day'>=(now() at time zone 'Europe/Belgrade')::date::text
  loop
    day:=item->>'day'; title:=btrim(item->>'title');
    title_key:=lower(regexp_replace(translate(title,'ŠšČčĆćŽžĐđ','SsCcCcZzDd'),'[^[:alnum:]]','','g'));
    if title_key='' then continue; end if;
    -- Only exact edition matches are reused; a similarly named race on a
    -- different day is a separate edition. Never choose among ambiguous IDs.
    select count(*),min(r->>'id') into race_count,race_key from (
      select distinct on (value#>>'{race,id}') value->'race' r
      from jsonb_each(doc->'events') where value->>'type'='race-defined'
      order by value#>>'{race,id}',value->>'at' desc
    ) races where r->>'date'=day and lower(regexp_replace(translate(r->>'name','ŠšČčĆćŽžĐđ','SsCcCcZzDd'),'[^[:alnum:]]','','g'))=title_key;
    if race_count>1 then continue; end if;
    -- Distance is taken only from the explicit event name (e.g. Ušće 5K).
    distance_match:=regexp_match(title,'(?:^|[[:space:]])([0-9]+(?:[.,][0-9]+)?)[[:space:]]*(?:km|k|км)(?:$|[[:space:]])','i');
    distance:=case when distance_match is null then null else distance_match[1]||' км' end;
    if race_key is null then race_key:='race-tp-'||day||'-'||md5(title_key); end if;
    select key,value into goal_key,goal from jsonb_each(doc->'goals')
      where value->>'clientId'=p_client_id and (value->>'sourceEventId'=item->>'id' or value->>'raceId'=race_key)
      order by (value->>'sourceEventId'=item->>'id') desc nulls last,key limit 1;
    if goal is not null and goal->>'deletedAt' is not null then continue; end if;
    if race_count=0 then
      race:=jsonb_build_object('id',race_key,'name',title,'date',day,'distances',case when distance is null then '[]'::jsonb else jsonb_build_array(distance) end);
      doc:=jsonb_set(doc,array['events','event-'||race_key],jsonb_build_object('id','event-'||race_key,'type','race-defined','clientId',null,'entityId',race_key,'at',now_text,'race',race));
    end if;
    if goal is null then
      goal_key:='goal-tp-'||md5(p_client_id||':'||(item->>'id'));
      goal:=jsonb_build_object('id',goal_key,'clientId',p_client_id,'title',title,'status','Согласовано','type','race','raceStage','selected','raceId',race_key,'distance',distance,'sourceRecordId',null,'createdAt',now_text,'updatedAt',now_text,'deletedAt',null,'source','TrainingPeaks','sourceEventId',item->>'id','sourceEventDate',day,'sourceEventDescription',item->>'description');
      doc:=jsonb_set(doc,array['events','event-'||goal_key],jsonb_build_object('id','event-'||goal_key,'type','goal-created','clientId',p_client_id,'entityId',goal_key,'at',now_text,'source','TrainingPeaks'));
    else
      -- Keep the coach's status, registration, title and other manual edits.
      goal:=goal||jsonb_build_object('source','TrainingPeaks','sourceEventId',item->>'id','sourceEventDate',day,'sourceEventDescription',item->>'description');
      if goal->>'type'='race' and goal->>'raceId' like 'race-tp-%' then goal:=goal||jsonb_build_object('raceId',race_key); end if;
    end if;
    if doc#>array['goals',goal_key] is distinct from goal then
      doc:=jsonb_set(doc,array['goals',goal_key],goal||jsonb_build_object('updatedAt',now_text)); changed:=changed+1;
    end if;
  end loop;
  if doc is distinct from original then
    update trail_private.sync_state set data=doc,revision=revision+1,updated_at=now() where owner=p_owner;
  end if;
  return changed;
end;
$$;
revoke all on function trail_private.training_event_goals(uuid,text,jsonb) from public,anon,authenticated;

create or replace function trail_private.training_event_goals_on_publish()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform trail_private.training_event_goals(new.owner,new.client_id,new.published);
  return new;
end;
$$;
revoke all on function trail_private.training_event_goals_on_publish() from public,anon,authenticated;
drop trigger if exists training_event_goals_on_publish on trail_private.training_week_publications;
create trigger training_event_goals_on_publish after insert or update of published on trail_private.training_week_publications
for each row execute function trail_private.training_event_goals_on_publish();

-- Reconcile already published upcoming cards, in the same owner document.
do $$
declare week record;
begin
  for week in select owner,client_id,published from trail_private.training_week_publications
    where published is not null and week_start+6 >= (now() at time zone 'Europe/Belgrade')::date
  loop
    perform trail_private.training_event_goals(week.owner,week.client_id,week.published);
  end loop;
end;
$$;
commit;
