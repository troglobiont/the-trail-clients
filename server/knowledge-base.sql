begin;
create table if not exists trail_private.knowledge_materials (
  section text not null, material_id text not null, title text not null, body text not null,
  primary key (section, material_id)
);
alter table trail_private.knowledge_materials enable row level security;
revoke all on trail_private.knowledge_materials from public, anon, authenticated;
create or replace function public.trail_knowledge_coach(p_section text, p_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  if auth.uid() is null or not exists (select 1 from trail_private.sync_accounts where owner = auth.uid()) then
    raise exception 'Knowledge access denied' using errcode = '42501';
  end if;
  select jsonb_build_object('id', material_id, 'title', title, 'body', body) into result
    from trail_private.knowledge_materials where section = p_section and material_id = p_id;
  return result;
end;
$$;
revoke all on function public.trail_knowledge_coach(text,text) from public, anon;
grant execute on function public.trail_knowledge_coach(text,text) to authenticated;
commit;
