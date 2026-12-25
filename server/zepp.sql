-- Owner-only pilot. Provision the single owner row only after documented consent.
begin;
create table trail_private.zepp_connection (
  owner uuid primary key references trail_private.sync_accounts(owner),
  client_id text not null, approval_ref text not null check(length(trim(approval_ref))>0),
  consent_at timestamptz not null, state_hash text, expires_at timestamptz,
  user_id text unique, credentials jsonb, connected_at timestamptz
);
create table trail_private.zepp_queue (
  owner uuid references trail_private.zepp_connection(owner), user_id text, summary_id text,
  secret jsonb, received_at timestamptz not null default now(), attempts int not null default 0,
  due_at timestamptz default now(), lease uuid, result jsonb, client_id text not null,
  primary key(user_id,summary_id)
);
alter table trail_private.zepp_connection enable row level security;
alter table trail_private.zepp_queue enable row level security;
revoke all on trail_private.zepp_connection,trail_private.zepp_queue from public,anon,authenticated;
create function public.trail_zepp_start(p_owner uuid,p_state text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update trail_private.zepp_connection c set state_hash=p_state,expires_at=now()+interval '10 min'
    where owner=p_owner and credentials is null and exists(select 1 from trail_private.sync_state s
      where s.owner=p_owner and s.data#>>array['clients',c.client_id,'athlete','trainingPeaksId']='4587882'
      and coalesce(s.data#>>array['clients',c.client_id,'mergedInto'],'')='');
  return found;
end $$;
create function public.trail_zepp_consume(p_owner uuid,p_state text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update trail_private.zepp_connection set state_hash=null,expires_at=null where owner=p_owner and state_hash=p_state and expires_at>now();
  return found;
end $$;
create function public.trail_zepp_bind(p_owner uuid,p_user text,p_credentials jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update trail_private.zepp_connection set user_id=p_user,credentials=p_credentials,connected_at=now()
    where owner=p_owner and credentials is null and (user_id is null or user_id=p_user);
  return found;
end $$;
create function public.trail_zepp_disconnect(p_owner uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare old jsonb;
begin
  select credentials into old from trail_private.zepp_connection where owner=p_owner for update;
  update trail_private.zepp_connection set credentials=null,state_hash=null,expires_at=null where owner=p_owner;
  update trail_private.zepp_queue set secret=null,lease=null where owner=p_owner and secret is not null;
  return old;
end $$;
create function public.trail_zepp_enqueue(p_owner uuid,p_items jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare c trail_private.zepp_connection; item jsonb;
begin
  select * into c from trail_private.zepp_connection where owner=p_owner for update;
  if c.credentials is null then return; end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if item->>'user' is distinct from c.user_id then continue; end if;
    if item ? 'revoked' then
      if (item->>'revoked')::bigint>=extract(epoch from c.connected_at)*1000 then
        perform public.trail_zepp_disconnect(p_owner);
        return;
      end if;
    else
      insert into trail_private.zepp_queue(owner,user_id,summary_id,secret,client_id)
        values(p_owner,c.user_id,item->>'id',item->'secret',c.client_id) on conflict do nothing;
    end if;
  end loop;
end $$;
create function public.trail_zepp_claim(p_owner uuid,p_key text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c trail_private.zepp_connection; task jsonb;
begin
  if not exists(select 1 from vault.decrypted_secrets where name='trail_zepp_job' and decrypted_secret=p_key)
    then raise exception 'forbidden' using errcode='42501'; end if;
  select * into c from trail_private.zepp_connection where owner=p_owner for update;
  if c.credentials is null then return null; end if;
  update trail_private.zepp_queue set secret=null,lease=null where owner=p_owner and secret is not null
    and received_at<now()-interval '24 hours';
  if exists(select 1 from trail_private.zepp_queue where owner=p_owner and lease is not null and due_at>now()) then return null; end if;
  update trail_private.zepp_queue set lease=gen_random_uuid(),due_at=now()+interval '3 minutes',attempts=attempts+1
    where owner=p_owner and summary_id=(select summary_id from trail_private.zepp_queue where owner=p_owner
      and secret is not null and due_at<=now() order by due_at limit 1)
    returning jsonb_build_object('lease',lease,'credentials',c.credentials,'id',summary_id,'secret',secret) into task;
  return task;
end $$;
create function public.trail_zepp_refresh(p_owner uuid,p_lease uuid,p_credentials jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update trail_private.zepp_connection set credentials=p_credentials where owner=p_owner and credentials is not null
    and exists(select 1 from trail_private.zepp_queue where owner=p_owner and lease=p_lease);
  return found;
end $$;
create function public.trail_zepp_finish(p_owner uuid,p_lease uuid,p_summary jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update trail_private.zepp_queue set result=p_summary,lease=null,
    secret=case when p_summary is not null or attempts>=8 then null else secret end,
    due_at=now()+make_interval(mins=>power(2,attempts)::int)
    where owner=p_owner and lease=p_lease and secret is not null;
  return found and p_summary is not null;
end $$;
create function public.trail_zepp_calendar()
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(result||jsonb_build_object('clientId',client_id,'id',summary_id)
    order by result->>'start' desc),'[]'::jsonb) from trail_private.zepp_queue
    where owner=auth.uid() and result is not null;
$$;
do $$ declare fn regprocedure; begin
  foreach fn in array array['public.trail_zepp_start(uuid,text)'::regprocedure,'public.trail_zepp_consume(uuid,text)'::regprocedure,
    'public.trail_zepp_bind(uuid,text,jsonb)'::regprocedure,'public.trail_zepp_disconnect(uuid)'::regprocedure,
    'public.trail_zepp_enqueue(uuid,jsonb)'::regprocedure,'public.trail_zepp_claim(uuid,text)'::regprocedure,
    'public.trail_zepp_refresh(uuid,uuid,jsonb)'::regprocedure,'public.trail_zepp_finish(uuid,uuid,jsonb)'::regprocedure,
    'public.trail_zepp_calendar()'::regprocedure] loop
    execute format('revoke all on function %s from public,anon,authenticated',fn);
    execute format('grant execute on function %s to %s',fn,case when fn='public.trail_zepp_calendar()'::regprocedure then 'authenticated' else 'service_role' end);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
