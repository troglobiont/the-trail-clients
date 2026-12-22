begin;
-- The authenticated web gateway supplies the verified Auth user and current session.
create or replace function public.trail_athlete_portal_knowledge(p_user uuid,p_session uuid,p_section text default null,p_id text default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare principal trail_private.athlete_portal_grants:=trail_private.athlete_portal_principal(p_user,p_session);
begin
  return trail_private.knowledge_read(principal.owner,'athlete',principal.client_id,p_section,p_id);
end;
$$;
revoke all on function public.trail_athlete_portal_knowledge(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.trail_athlete_portal_knowledge(uuid,uuid,text,text) to service_role;
commit;
