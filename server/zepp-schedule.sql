-- Install only after a verified grant, a successful OAuth callback and deployment.
begin;
do $$ begin
  if (select count(*) from trail_private.zepp_connection where credentials is not null)<>1 then
    raise exception 'Owner authorization required';
  end if;
  if not exists(select 1 from vault.secrets where name='trail_zepp_job') then
    perform vault.create_secret(gen_random_uuid()::text||gen_random_uuid()::text,'trail_zepp_job');
  end if;
end $$;
select cron.schedule('trail-zepp-owner','* * * * *',$job$
  select net.http_post(
    url:='https://hguyopotuhgxoxjivztd.supabase.co/functions/v1/trail-zepp/workouts/sync',
    headers:=jsonb_build_object('Content-Type','application/json','x-zepp-job',decrypted_secret),
    timeout_milliseconds:=90000)
  from vault.decrypted_secrets where name='trail_zepp_job'
    and exists(select 1 from trail_private.zepp_queue where secret is not null and due_at<=now())
$job$);
commit;
