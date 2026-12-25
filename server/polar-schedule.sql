-- Run after deploying trail-polar and applying polar-import.sql in Clients.
select cron.schedule('trail-polar-owner','18,48 * * * *',$job$
  select net.http_post(
    url:='https://hguyopotuhgxoxjivztd.supabase.co/functions/v1/trail-polar/exercises/sync',
    headers:=jsonb_build_object('Content-Type','application/json','x-polar-job',decrypted_secret),
    timeout_milliseconds:=90000)
  from vault.decrypted_secrets where name='trail_polar_job'
$job$);
