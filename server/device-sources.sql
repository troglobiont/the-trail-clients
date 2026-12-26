begin;
create or replace function public.trail_device_sources(
  p_client text, p_provider text default null, p_enabled boolean default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  uid uuid := auth.uid();
  athlete text;
  result jsonb;
begin
  select p.client_id into athlete
  from trail_private.polar_sync p
  join trail_private.suunto_sync u on u.owner=p.owner and u.client_id=p.client_id
  join trail_private.sync_accounts a on a.owner=p.owner
  join trail_private.sync_state s on s.owner=p.owner
  where p.owner=uid and (p_client is null or p_client=p.client_id)
    and s.data#>>array['clients',p.client_id,'athlete','trainingPeaksId']='4587882'
    and s.data#>>array['clients',p.client_id,'role']='Клиент'
    and coalesce(s.data#>>array['clients',p.client_id,'mergedInto'],'')='';
  if athlete is null then
    raise exception 'device-access-denied' using errcode='42501';
  end if;
  if p_provider is not null or p_enabled is not null then
    if p_provider is null or p_enabled is null or p_provider not in ('polar','suunto') then
      raise exception 'invalid-source' using errcode='22023';
    end if;
    -- The existing claim functions respect next_check. Preserve tokens, history and cursors.
    if p_provider='polar' then
      update trail_private.polar_sync set next_check=case when p_enabled then null else 'infinity'::timestamptz end
        where owner=uid and client_id=athlete and coalesce(leased_until,'-infinity')<=now();
    else
      update trail_private.suunto_sync set next_check=case when p_enabled then null else 'infinity'::timestamptz end
        where owner=uid and client_id=athlete and coalesce(leased_until,'-infinity')<=now();
    end if;
    if not found then raise exception 'sync-in-progress' using errcode='PT409'; end if;
  end if;
  select jsonb_build_object('clientId',athlete,'sources',jsonb_build_array(
    jsonb_build_object('provider','polar','connected',c.credentials is not null,
      'enabled',p.next_check is distinct from 'infinity'::timestamptz,'lastSuccess',p.last_success,
      'issue',p.issue),
    jsonb_build_object('provider','suunto','connected',a.credentials is not null,
      'enabled',u.next_check is distinct from 'infinity'::timestamptz,'lastSuccess',u.last_success,
      'issue',case when u.next_check>now() and isfinite(u.next_check) then 'retry' end)
    )) into result
  from trail_private.polar_sync p
  join trail_private.suunto_sync u using(owner)
  join public.trail_polar_connections c using(owner,polar_user_id)
  join public.trail_suunto_pilot a using(owner)
  where p.owner=uid and p.client_id=athlete and u.client_id=athlete;
  return result;
end;
$$;
revoke all on function public.trail_device_sources(text,text,boolean) from public,anon,authenticated;
grant execute on function public.trail_device_sources(text,text,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
