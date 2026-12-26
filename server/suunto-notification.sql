begin;
create or replace function public.trail_suunto_notification(p_owner uuid,p_owner_match boolean,p_user_hash text,p_workout jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare
  started timestamptz:=(p_workout->>'start')::timestamptz;
  workout_id text:=p_workout->>'key';
begin
  if p_owner_match then
    insert into trail_private.suunto_workouts(owner,client_id,workout_key,started_at,activity,offset_minutes,seconds,meters,bpm)
      select s.owner,s.client_id,workout_id,started,(p_workout->>'activity')::integer,(p_workout->>'offset_minutes')::integer,
        (p_workout->>'seconds')::numeric,(p_workout->>'meters')::numeric,(p_workout->>'bpm')::integer
      from trail_private.suunto_sync s join trail_private.sync_state d using(owner)
      join public.trail_suunto_pilot a using(owner)
      where s.owner=p_owner and a.credentials is not null and s.next_check is distinct from 'infinity'::timestamptz
        and d.data#>>array['clients',s.client_id,'athlete','trainingPeaksId']='4587882'
        and coalesce(d.data#>>array['clients',s.client_id,'mergedInto'],'')=''
        and started>='2026-12-25T15:41:20+01:00'::timestamptz
      on conflict(owner,workout_key) do nothing;
  else
    update trail_private.suunto_web w set workouts=w.workouts||jsonb_build_object(workout_id,p_workout-'key'-'offset_minutes')
      from trail_private.sync_state d where w.owner=p_owner and d.owner=w.owner
        and w.user_hash=p_user_hash and w.credentials is not null and w.consent_at is not null
        and started>=w.consent_at-interval '1 day' and not (w.workouts ? workout_id)
        and d.data#>>array['clients',w.client_id,'athlete','trainingPeaksId']='5274785'
        and d.data#>>array['clients',w.client_id,'status']='Активный'
        and coalesce(d.data#>>array['clients',w.client_id,'mergedInto'],'')='';
  end if;
  if found then return 'stored'; end if;
  return 'ignored';
end $$;
revoke all on function public.trail_suunto_notification(uuid,boolean,text,jsonb) from public,anon,authenticated;
grant execute on function public.trail_suunto_notification(uuid,boolean,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
