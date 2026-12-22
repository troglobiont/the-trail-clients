begin;
create or replace function public.trail_athlete_portal_confirmed_assessments(p_user uuid,p_session uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare principal trail_private.athlete_portal_grants:=trail_private.athlete_portal_principal(p_user,p_session);
begin
  return trail_private.athlete_confirmed_assessments(principal.owner,principal.client_id);
end;
$$;
revoke all on function public.trail_athlete_portal_confirmed_assessments(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.trail_athlete_portal_confirmed_assessments(uuid,uuid) to service_role;
commit;
