begin;
create table if not exists trail_private.beta_suunto (
  owner uuid primary key references trail_private.beta_superadmin(owner),
  email_hash text not null, enabled boolean not null default true
);
alter table trail_private.beta_suunto enable row level security;
revoke all on trail_private.beta_suunto from public,anon,authenticated;

-- Only a verified email matching the pre-approved digest may claim the second card.
create or replace function public.trail_athlete_portal_suunto_invite(p_email text)
returns boolean language plpgsql security definer set search_path='' as $$
declare v trail_private.beta_suunto;
begin
  select * into v from trail_private.beta_suunto where enabled
    and email_hash=encode(extensions.digest(lower(trim(p_email)),'sha256'),'hex');
  if not found then return false; end if;
  insert into trail_private.beta_admissions(owner,email,client_id)
    values(v.owner,p_email,'client-33') on conflict do nothing;
  return exists(select 1 from trail_private.beta_admissions where owner=v.owner and email=p_email
    and client_id='client-33' and resolved_at is null);
end $$;

create or replace function public.trail_athlete_portal_suunto_claim(p_user uuid,p_session uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare address text:=trail_private.beta_actor(p_user,p_session);
  v trail_private.beta_suunto;
begin
  select x.* into v from trail_private.beta_suunto x
    join trail_private.beta_admissions a using(owner)
    where x.enabled and x.email_hash=encode(extensions.digest(address,'sha256'),'hex')
      and a.email=address and a.athlete_user=p_user and a.client_id='client-33' and a.resolved_at is null
      and a.first_seen is not null for update of a;
  if not found then return false; end if;
  if not exists(select 1 from trail_private.sync_state where owner=v.owner
      and data#>>'{clients,client-33,athlete,trainingPeaksId}'='5274785'
      and data#>>'{clients,client-33,status}'='Активный') then return false; end if;
  insert into trail_private.athlete_portal_grants(athlete_user,owner,client_id,granted_at)
    select p_user,v.owner,'client-33',created_at from auth.sessions where id=p_session and user_id=p_user;
  if not found then return false; end if;
  update trail_private.beta_admissions set resolved_at=now() where email=address;
  return true;
end $$;

create or replace function public.trail_athlete_portal_suunto_actor(p_user uuid,p_session uuid,p_enabled boolean default null)
returns text language plpgsql security definer set search_path='' as $$
declare g trail_private.athlete_portal_grants:=trail_private.athlete_portal_principal(p_user,p_session);
  address text:=trail_private.beta_actor(p_user,p_session);
begin
  if g.client_id='client-a2d7c56f-5dcb-4c19-a456-80adf1468e56'
    and trail_private.beta_admin(p_user,p_session)=g.owner then
    if p_enabled is not null then
      update trail_private.beta_suunto set enabled=p_enabled where owner=g.owner;
    end if;
    return 'owner';
  end if;
  if p_enabled is null and g.client_id='client-33' and exists(
    select 1 from trail_private.beta_suunto x join trail_private.beta_admissions a using(owner)
    where x.owner=g.owner and x.enabled and a.athlete_user=p_user and a.client_id=g.client_id
      and a.email=address and x.email_hash=encode(extensions.digest(address,'sha256'),'hex')
  ) then return 'athlete'; end if;
  return null;
end $$;

create or replace function public.trail_athlete_portal_suunto_enabled(p_owner uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from trail_private.beta_suunto x join trail_private.athlete_portal_grants g using(owner)
    join trail_private.beta_admissions a using(owner) join auth.users u on u.id=g.athlete_user
    where x.owner=p_owner and x.enabled and g.client_id='client-33' and g.revoked_at is null
      and a.athlete_user=g.athlete_user and a.client_id=g.client_id and a.email=lower(u.email)
      and u.email_confirmed_at is not null and u.deleted_at is null
      and x.email_hash=encode(extensions.digest(a.email,'sha256'),'hex'));
$$;

create or replace function public.trail_athlete_portal_suunto_admin(p_user uuid,p_session uuid)
returns jsonb language sql stable security definer set search_path='' as $
  select jsonb_build_object('enabled',x.enabled,'joined',public.trail_athlete_portal_suunto_enabled(x.owner))
    from trail_private.beta_suunto x where owner=trail_private.beta_admin(p_user,p_session);
$;

revoke all on function public.trail_athlete_portal_suunto_admin(uuid,uuid),
  public.trail_athlete_portal_suunto_invite(text),
  public.trail_athlete_portal_suunto_claim(uuid,uuid),public.trail_athlete_portal_suunto_actor(uuid,uuid,boolean),
  public.trail_athlete_portal_suunto_enabled(uuid) from public,anon,authenticated;
grant execute on function public.trail_athlete_portal_suunto_admin(uuid,uuid),
  public.trail_athlete_portal_suunto_invite(text),
  public.trail_athlete_portal_suunto_claim(uuid,uuid),public.trail_athlete_portal_suunto_actor(uuid,uuid,boolean),
  public.trail_athlete_portal_suunto_enabled(uuid) to service_role;
notify pgrst,'reload schema';
commit;
