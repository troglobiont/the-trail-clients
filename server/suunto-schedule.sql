-- Run after deploying trail-suunto and applying suunto-import.sql in Clients.
select cron.schedule('trail-suunto-owner','7,37 * * * *',$job$
  select net.http_post(
    url:='https://hguyopotuhgxoxjivztd.supabase.co/functions/v1/trail-suunto/workouts/sync',
    headers:=jsonb_build_object('Content-Type','application/json','x-suunto-job',decrypted_secret),
    timeout_milliseconds:=90000)
  from vault.decrypted_secrets where name='trail_suunto_job'
$job$);
