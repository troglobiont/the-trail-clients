begin;
-- Keep both editions outside distributable assets.
create table if not exists trail_private.knowledge_catalog (
  section text not null, material_id text not null, position integer not null, material jsonb not null,
  primary key (section,material_id)
);
create table if not exists trail_private.knowledge_rules (
  owner uuid not null references trail_private.sync_accounts(owner) on delete cascade,
  audience text not null check(audience in ('coach','athlete')),
  subject text not null,
  allowed boolean not null,
  primary key (owner,audience,subject)
);
alter table trail_private.knowledge_catalog enable row level security;
alter table trail_private.knowledge_rules enable row level security;
revoke all on trail_private.knowledge_catalog,trail_private.knowledge_rules from public,anon,authenticated;
-- The existing owner-coach identifier is the leading coach, scoped to the authenticated owner.
insert into trail_private.knowledge_rules(owner,audience,subject,allowed)
select owner,'coach','owner-coach',true from trail_private.sync_accounts
on conflict do nothing;

create or replace function trail_private.knowledge_subject_valid(p_owner uuid,p_role text,p_person text)
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from trail_private.sync_state s where s.owner=p_owner and (
    (p_role='coach' and p_person='owner-coach') or
    (p_person is not null and p_person<>'*' and coalesce(s.data #>> array['clients',p_person,'mergedInto'],'')='' and
      ((p_role='coach' and s.data #>> array['clients',p_person,'role']='Тренер'
        and coalesce(s.data #>> array['clients',p_person,'teamRole'],'')<>'Организатор') or
       (p_role='athlete' and s.data #>> array['clients',p_person,'role']='Клиент')))
  ));
$$;
create or replace function trail_private.knowledge_decision(p_owner uuid,p_role text,p_person text)
returns jsonb language plpgsql stable set search_path='' as $$
declare answer boolean;
begin
  if not coalesce(trail_private.knowledge_subject_valid(p_owner,p_role,p_person),false) then
    return jsonb_build_object('allowed',false,'reason','unknown');
  end if;
  select allowed into answer from trail_private.knowledge_rules where owner=p_owner and audience=p_role and subject=p_person;
  if found then return jsonb_build_object('allowed',answer,'reason','individual'); end if;
  select allowed into answer from trail_private.knowledge_rules where owner=p_owner and audience=p_role and subject='*';
  if found then return jsonb_build_object('allowed',answer,'reason','role');end if;
  return jsonb_build_object('allowed',false,'reason','default');
end;
$$;
create or replace function trail_private.knowledge_read(p_owner uuid,p_role text,p_person text,p_section text,p_id text)
returns jsonb language plpgsql stable set search_path='' as $$
declare decision jsonb; result jsonb; professional text; mentor boolean:=p_role='coach';
begin
  decision:=trail_private.knowledge_decision(p_owner,p_role,p_person);
  if decision->>'allowed' is distinct from 'true' then return decision;end if;
  if p_section is null then return decision;end if;
  if p_section not in ('training','assessment','principles') then return decision||jsonb_build_object('missing',true);end if;
  if p_id is null then
    select coalesce(jsonb_agg(jsonb_build_object('id',material_id,'title',material->>'title','category',material->>'category','tags',material->'tags') order by position),'[]') into result
      from trail_private.knowledge_catalog where section=p_section;
    return decision||jsonb_build_object('items',result,'coach',mentor);
  end if;
  select material into result from trail_private.knowledge_catalog where section=p_section and material_id=p_id;
  if mentor then select body into professional from trail_private.knowledge_materials where section=p_section and material_id=p_id;end if;
  if result is null and (not mentor or professional is null) then return decision||jsonb_build_object('missing',true);end if;
  return decision||jsonb_build_object('material',result,'professional',professional,'coach',mentor);
end;
$$;
-- Only the verified owner can request a preview for an existing card. It never authenticates a separate athlete/coach session.
create or replace function public.trail_knowledge_preview(p_role text,p_person text,p_section text default null,p_id text default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare who uuid:=auth.uid();
begin
  if who is null or not exists(select 1 from trail_private.sync_accounts where owner=who) then raise exception 'knowledge-forbidden' using errcode='42501';end if;
  return trail_private.knowledge_read(who,p_role,p_person,p_section,p_id);
end;
$$;
create or replace function public.trail_knowledge_admin(p_role text default null,p_person text default null,p_decision text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare who uuid:=auth.uid(); rules jsonb;
begin
  if who is null or not exists(select 1 from trail_private.sync_accounts where owner=who) then raise exception 'knowledge-forbidden' using errcode='42501';end if;
  if p_decision is not null then
    if p_role is null or p_role not in ('coach','athlete') or p_person is null or p_decision not in ('allow','deny','inherit')
      or (p_person<>'*' and not trail_private.knowledge_subject_valid(who,p_role,p_person)) then raise exception 'knowledge-invalid-rule' using errcode='22023';end if;
    if p_decision='inherit' then delete from trail_private.knowledge_rules where owner=who and audience=p_role and subject=p_person;
    else
      insert into trail_private.knowledge_rules(owner,audience,subject,allowed) values(who,p_role,p_person,p_decision='allow')
      on conflict(owner,audience,subject) do update set allowed=excluded.allowed;
    end if;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('role',audience,'person',subject,'allowed',allowed) order by audience,subject),'[]') into rules
    from trail_private.knowledge_rules where owner=who;
  return rules;
end;
$$;
-- Disable the previous owner-only RPC, which was not aware of the selected role.
revoke all on function public.trail_knowledge_coach(text,text) from public,anon,authenticated;
revoke all on function public.trail_knowledge_preview(text,text,text,text),public.trail_knowledge_admin(text,text,text) from public,anon;
grant execute on function public.trail_knowledge_preview(text,text,text,text),public.trail_knowledge_admin(text,text,text) to authenticated;
commit;
