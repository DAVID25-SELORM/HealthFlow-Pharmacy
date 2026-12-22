-- A pharmacy is now backed up in many short steps (a few thousand rows each) instead of one long
-- run, because a big pharmacy ran out of server time in one go. The nightly timer therefore runs
-- every minute between 02:00 and 05:59 (Ghana time = UTC); each call does one step for one pharmacy.
--
-- Rollback: select cron.unschedule('nightly-online-backup');
--           and, to go back to the earlier timing, schedule '*/3 2-5 * * *' again.

do $$
begin
  if exists (select 1 from cron.job where jobname = 'nightly-online-backup') then
    perform cron.unschedule('nightly-online-backup');
  end if;
  perform cron.schedule(
    'nightly-online-backup',
    '* 2-5 * * *',
    'select public.trigger_nightly_online_backup()'
  );
end;
$$;
