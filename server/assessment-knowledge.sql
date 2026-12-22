begin;
-- Earned test material is scoped to a confirmed attempt on this athlete's card.
create or replace function trail_private.athlete_confirmed_assessments(p_owner uuid,p_person text)
returns jsonb language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.key,'day',r.value->>'day',
    'testId',a->>'testId','title',a->>'title','label',a->>'label','value',a->>'value',
    'unit',a->>'unit','note',a->>'note','workingValue',a->>'workingValue') order by r.value->>'day' desc,r.key),'[]'::jsonb)
  from trail_private.sync_state s cross join lateral jsonb_each(coalesce(s.data->'records','{}'::jsonb)) r
  cross join lateral (select r.value->'assessment' as a) attempt
  where s.owner=p_owner and trail_private.knowledge_subject_valid(p_owner,'athlete',p_person)
    and r.value->>'clientId'=p_person and r.value->>'kind'='journal' and a->>'schemaVersion'='1'
    and a->>'status'='confirmed' and a->>'confirmedBy'='owner-coach' and coalesce(a->>'confirmedAt','')<>''
    and coalesce(btrim(a->>'value'),'')<>'' and coalesce(btrim(a->>'label'),'')<>''
    and exists(select 1 from trail_private.knowledge_catalog k where k.section='assessment' and k.material_id=a->>'testId');
$$;
revoke all on function trail_private.athlete_confirmed_assessments(uuid,text) from public,anon,authenticated;
create or replace function trail_private.knowledge_read(p_owner uuid,p_role text,p_person text,p_section text,p_id text)
returns jsonb language plpgsql stable set search_path='' as $$
declare decision jsonb; result jsonb; professional text; mentor boolean:=p_role='coach'; earned jsonb; earned_count integer:=0;
begin
  decision:=trail_private.knowledge_decision(p_owner,p_role,p_person);
  if p_role='athlete' and trail_private.knowledge_subject_valid(p_owner,p_role,p_person) then
    earned:=trail_private.athlete_confirmed_assessments(p_owner,p_person);
    select count(distinct value->>'testId') into earned_count from jsonb_array_elements(earned);
    if p_section='assessment' then
      if earned_count=0 or (p_id is not null and not exists(select 1 from jsonb_array_elements(earned) where value->>'testId'=p_id)) then
        return jsonb_build_object('allowed',false,'reason','test-not-confirmed');
      end if;
      decision:=jsonb_build_object('allowed',true,'reason','confirmed-test');
    end if;
  end if;
  if decision->>'allowed' is distinct from 'true' then return decision;end if;
  if p_section is null then return decision||jsonb_build_object('coach',mentor,'assessmentCount',earned_count);end if;
  if p_section not in ('training','assessment','principles') then return decision||jsonb_build_object('missing',true);end if;
  if p_id is null then
    select coalesce(jsonb_agg(jsonb_build_object('id',material_id,'title',material->>'title','category',material->>'category','tags',material->'tags') order by position),'[]') into result
      from trail_private.knowledge_catalog k where section=p_section and
      (p_role<>'athlete' or p_section<>'assessment' or exists(select 1 from jsonb_array_elements(earned) where value->>'testId'=k.material_id));
    return decision||jsonb_build_object('items',result,'coach',mentor);
  end if;
  select material into result from trail_private.knowledge_catalog where section=p_section and material_id=p_id;
  if mentor then select body into professional from trail_private.knowledge_materials where section=p_section and material_id=p_id;end if;
  if result is null and (not mentor or professional is null) then return decision||jsonb_build_object('missing',true);end if;
  return decision||jsonb_build_object('material',result,'professional',professional,'coach',mentor);
end;
$$;
commit;
