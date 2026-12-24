-- Installed only in the isolated athlete beta. Admissions are provisioned separately.
begin;
create table if not exists trail_private.beta_superadmin (
  owner uuid primary key references trail_private.sync_accounts(owner),
  athlete_user uuid unique not null references auth.users(id),
  email text not null
);
create table if not exists trail_private.beta_admissions (
  owner uuid not null references trail_private.beta_superadmin(owner),
  email text primary key check (email=lower(btrim(email))),
  client_id text,
  athlete_user uuid unique references auth.users(id) on delete cascade,
  first_seen timestamptz,
  last_seen timestamptz,
  last_code_at timestamptz,
  request text check (request in ('contact','access','link')),
  message text,
  resolved_at timestamptz
);
alter table trail_private.beta_superadmin enable row level security;
alter table trail_private.beta_admissions enable row level security;
revoke all on trail_private.beta_superadmin,trail_private.beta_admissions from public,anon,authenticated;

create or replace function public.trail_athlete_portal_beta_allowed(p_email text)
returns text language sql stable security definer set search_path='' as $$
  select case when exists(select 1 from trail_private.beta_superadmin where email=p_email
       and public.trail_athlete_portal_invited(p_email)) then 'existing'
    when exists(select 1 from trail_private.beta_admissions where email=p_email
      and (resolved_at is null or client_id is not null)) then
      case when exists(select 1 from auth.users where lower(email)=p_email and email_confirmed_at is not null)
        then 'existing' else 'new' end
    else null end;
$$;

create or replace function public.trail_athlete_portal_beta_reserve(p_email text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update trail_private.beta_admissions set last_code_at=clock_timestamp()
    where email=p_email and public.trail_athlete_portal_beta_allowed(p_email)='new'
      and (last_code_at is null or last_code_at<clock_timestamp()-interval '1 minute');
  return found;
end $$;

create or replace function trail_private.beta_actor(p_user uuid,p_session uuid)
returns text language plpgsql stable security definer set search_path='' as $$
declare address text;
begin
  select lower(u.email) into address from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=p_user and s.id=p_session and u.email_confirmed_at is not null and u.deleted_at is null
      and (s.not_after is null or s.not_after>now())
      and not exists(select 1 from trail_private.sync_accounts where owner=u.id);
  if address is null then raise exception 'portal-forbidden' using errcode='42501'; end if;
  return address;
end $$;

create or replace function trail_private.beta_admin(p_user uuid,p_session uuid)
returns uuid language plpgsql stable security definer set search_path='' as $$
declare admin_owner uuid;
begin
  select owner into admin_owner from trail_private.beta_superadmin
    where athlete_user=p_user and email=trail_private.beta_actor(p_user,p_session);
  if admin_owner is null or (trail_private.athlete_portal_principal(p_user,p_session)).owner<>admin_owner
    then raise exception 'portal-forbidden' using errcode='42501'; end if;
  return admin_owner;
end $$;

create or replace function public.trail_athlete_portal_beta_state(p_user uuid,p_session uuid,p_login boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  address text:=trail_private.beta_actor(p_user,p_session);
  a trail_private.beta_admissions;
  g trail_private.athlete_portal_grants;
begin
  if exists(select 1 from trail_private.beta_superadmin where athlete_user=p_user and email=address) then
    perform trail_private.beta_admin(p_user,p_session);
    return '{"mode":"athlete","admin":true}'::jsonb;
  end if;
  select * into a from trail_private.beta_admissions where email=address for update;
  if not found or (a.athlete_user is not null and a.athlete_user<>p_user) then
    raise exception 'portal-forbidden' using errcode='42501';
  end if;
  if p_login then
    update trail_private.beta_admissions set athlete_user=p_user,first_seen=coalesce(first_seen,now()),last_seen=now()
      where email=address;
  elsif a.athlete_user is null then raise exception 'portal-forbidden' using errcode='42501';
  end if;
  if exists(select 1 from trail_private.athlete_portal_grants where athlete_user=p_user) then
    g:=trail_private.athlete_portal_principal(p_user,p_session);
    if g.owner<>a.owner or g.client_id is distinct from a.client_id then
      raise exception 'portal-forbidden' using errcode='42501';
    end if;
    return '{"mode":"athlete"}'::jsonb;
  end if;
  if a.resolved_at is not null then raise exception 'portal-forbidden' using errcode='42501'; end if;
  return jsonb_build_object('mode',case when a.client_id is null then 'lead' else 'pending' end,
    'email',address,'request',a.request);
end $$;

create or replace function public.trail_athlete_portal_beta_request(p_user uuid,p_session uuid,p_kind text,p_message text)
returns boolean language plpgsql security definer set search_path='' as $$
declare actor jsonb:=public.trail_athlete_portal_beta_state(p_user,p_session,false);
begin
  if not ((actor->>'mode'='lead' and p_kind in ('contact','link')) or (actor->>'mode'='pending' and p_kind='access'))
    or p_message is null or length(p_message)>500 or (p_kind<>'access' and btrim(p_message)='')
    then raise exception 'portal-forbidden' using errcode='42501'; end if;
  update trail_private.beta_admissions set request=p_kind,message=btrim(p_message)
    where athlete_user=p_user and resolved_at is null and request is null;
  return found;
end $$;

create or replace function public.trail_athlete_portal_beta_leads(p_user uuid,p_session uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare admin_owner uuid:=trail_private.beta_admin(p_user,p_session);
begin
  return jsonb_build_object('leads',coalesce((
    select jsonb_agg(jsonb_build_object('id',a.athlete_user,'email',a.email,'request',a.request,'message',a.message,
      'lastSeen',a.last_seen,'clientId',a.client_id) order by a.last_seen desc)
    from trail_private.beta_admissions a where a.owner=admin_owner and a.first_seen is not null and a.resolved_at is null
      and not exists(select 1 from trail_private.athlete_portal_grants g where g.athlete_user=a.athlete_user)
  ),'[]'::jsonb),'cards',coalesce((
    select jsonb_agg(jsonb_build_object('id',c.key,'name',c.value->>'name','email',a.email) order by c.value->>'name')
    from trail_private.sync_state s cross join lateral jsonb_each(s.data->'clients') c
    join trail_private.beta_admissions a on a.owner=s.owner and a.client_id=c.key
    where s.owner=admin_owner and c.value->>'role'='Клиент' and coalesce(c.value->>'mergedInto','')=''
  ),'[]'::jsonb));
end $$;

-- A successful decision always requires a fresh sign-in. The client ID stays stable on a change of address.
create or replace function public.trail_athlete_portal_beta_decide(
  p_user uuid,p_session uuid,p_target uuid,p_client text,p_name text,p_confirmed boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  admin_owner uuid:=trail_private.beta_admin(p_user,p_session);
  a trail_private.beta_admissions;
  doc jsonb;
  card_id text;
  card jsonb;
begin
  if p_confirmed is not true then return false; end if;
  select data into strict doc from trail_private.sync_state where owner=admin_owner for update;
  select * into a from trail_private.beta_admissions
    where owner=admin_owner and athlete_user=p_target and resolved_at is null and first_seen is not null for update;
  if not found or not exists(select 1 from auth.users where id=p_target and lower(email)=a.email
    and email_confirmed_at is not null and deleted_at is null) then return false; end if;
  if exists(select 1 from trail_private.athlete_portal_grants where athlete_user=p_target) then return false; end if;
  if a.client_id is not null and a.request='access' and p_client=a.client_id then
    card_id:=a.client_id;
  elsif a.client_id is null and a.request='link' and p_client is not null then
    card_id:=p_client;
    if not exists(select 1 from trail_private.beta_admissions where owner=admin_owner and client_id=card_id)
      or exists(select 1 from trail_private.beta_superadmin b join trail_private.athlete_portal_grants g
        on g.athlete_user=b.athlete_user where g.owner=admin_owner and g.client_id=card_id) then return false; end if;
    update trail_private.athlete_portal_grants set revoked_at=clock_timestamp()
      where owner=admin_owner and client_id=card_id and revoked_at is null;
    update trail_private.beta_admissions set client_id=null,resolved_at=clock_timestamp()
      where owner=admin_owner and client_id=card_id;
  elsif a.client_id is null and a.request='contact' and p_client is null then
    if p_name is null or length(btrim(p_name)) not between 2 and 180 or exists (
      select 1 from jsonb_each(doc->'clients') c where lower(btrim(c.value->>'name'))=lower(btrim(p_name))
        or lower(c.value#>>'{profile,email}')=a.email) then return false; end if;
    card_id:='client-'||gen_random_uuid()::text;
    card:=jsonb_build_object('id',card_id,'name',btrim(p_name),'role','Клиент','status','Активный',
      'aliases','[]'::jsonb,'features','[]'::jsonb,'rules','[]'::jsonb,'camps','[]'::jsonb,'format','Уточнить',
      'group','Уточнить','personal','unknown','basis','Сейчас плана нет','level','Обычное','context','');
  else return false;
  end if;
  card:=coalesce(card,doc#>array['clients',card_id]);
  if card->>'role' is distinct from 'Клиент' or coalesce(card->>'mergedInto','')<>'' then
    raise exception 'portal-forbidden' using errcode='42501';
  end if;
  card:=jsonb_set(card,'{profile}',coalesce(card->'profile','{}'::jsonb)||jsonb_build_object('email',a.email));
  update trail_private.sync_state set data=jsonb_set(doc,array['clients',card_id],card),revision=revision+1,updated_at=now()
    where owner=admin_owner;
  update trail_private.beta_admissions set client_id=card_id,resolved_at=clock_timestamp() where email=a.email;
  insert into trail_private.athlete_portal_grants(athlete_user,owner,client_id) values(p_target,admin_owner,card_id);
  return true;
end $$;

revoke all on function trail_private.beta_actor(uuid,uuid),trail_private.beta_admin(uuid,uuid)
  from public,anon,authenticated;
revoke all on function public.trail_athlete_portal_beta_allowed(text),public.trail_athlete_portal_beta_reserve(text),
  public.trail_athlete_portal_beta_state(uuid,uuid,boolean),public.trail_athlete_portal_beta_request(uuid,uuid,text,text),
  public.trail_athlete_portal_beta_leads(uuid,uuid),public.trail_athlete_portal_beta_decide(uuid,uuid,uuid,text,text,boolean)
  from public,anon,authenticated;
grant execute on function public.trail_athlete_portal_beta_allowed(text),public.trail_athlete_portal_beta_reserve(text),
  public.trail_athlete_portal_beta_state(uuid,uuid,boolean),public.trail_athlete_portal_beta_request(uuid,uuid,text,text),
  public.trail_athlete_portal_beta_leads(uuid,uuid),public.trail_athlete_portal_beta_decide(uuid,uuid,uuid,text,text,boolean)
  to service_role;
notify pgrst,'reload schema';
commit;
