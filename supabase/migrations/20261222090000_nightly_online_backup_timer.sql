-- Nightly online backup timer.
--
-- Every 3 minutes between 02:00 and 05:59 (Ghana time = UTC) the database asks the
-- backup-admin function to back up ONE pharmacy that has no automatic backup from the
-- last 20 hours. Each pharmacy therefore gets its own short run.
--
-- The timer needs three values stored in Supabase Vault. They are set once by the owner
-- (never in this repository, which is public):
--   backup_cron_url      the backup-admin function address
--   backup_cron_anon_key the project's public (anon) key, so the function gateway accepts the call
--   backup_cron_secret   a random secret, also set as the BACKUP_CRON_SECRET function secret
-- Until all three exist the timer does nothing.
--
-- Rollback: select cron.unschedule('nightly-online-backup');
--           drop function public.trigger_nightly_online_backup();

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.trigger_nightly_online_backup()
returns void
language plpgsql
security definer
set search_path = public, extensions, vault, net
as $$
declare
  v_url text;
  v_key text;
  v_secret text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'backup_cron_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'backup_cron_anon_key';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'backup_cron_secret';

  if coalesce(v_url, '') = '' or coalesce(v_key, '') = '' or coalesce(v_secret, '') = '' then
    raise notice 'Nightly online backup is not set up yet (missing Vault values).';
    return;
  end if;

  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_key,
      'x-backup-cron-secret', v_secret
    ),
    body := jsonb_build_object('action', 'run_scheduled_backups'),
    timeout_milliseconds := 120000
  );
end;
$$;

revoke all on function public.trigger_nightly_online_backup() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'nightly-online-backup') then
    perform cron.unschedule('nightly-online-backup');
  end if;
  perform cron.schedule(
    'nightly-online-backup',
    '*/3 2-5 * * *',
    'select public.trigger_nightly_online_backup()'
  );
end;
$$;
