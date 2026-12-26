-- Stop saving full copies of ClaimIt attachments in the NHIS correction history.
--
-- Problem: when the ClaimIt attachment of a claim changed, the correction history stored
-- the whole old and new file text (base64). About 15,000 history rows held roughly 9.5 GB.
--
-- This migration:
--   1. adds a before-insert rule so future history rows keep only a short note
--      (the field name, who and when are still recorded),
--   2. replaces the stored copies in existing rows with the same short note
--      (run in small batches when applied live; safe to re-run).
-- The current attachment on each claim (nhis_claims.claimit_attachment_base64) is NOT touched.
--
-- Rollback of the rule: drop trigger slim_claimit_attachment_history on public.nhis_claim_corrections;
--                       drop function public.slim_claimit_attachment_history();
-- The removed old copies cannot be restored from this database (only from a database backup).

create or replace function public.slim_claimit_attachment_history()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.field_name = 'claimit_attachment_base64' then
    if new.previous_value is not null and jsonb_typeof(new.previous_value) = 'string' then
      new.previous_value := to_jsonb('[attachment file content not kept in history, ' ||
        length(new.previous_value #>> '{}') || ' characters]');
    end if;
    if new.new_value is not null and jsonb_typeof(new.new_value) = 'string' then
      new.new_value := to_jsonb('[attachment file content not kept in history, ' ||
        length(new.new_value #>> '{}') || ' characters]');
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists slim_claimit_attachment_history on public.nhis_claim_corrections;
create trigger slim_claimit_attachment_history
  before insert on public.nhis_claim_corrections
  for each row execute function public.slim_claimit_attachment_history();

-- One-time clean-up of existing rows (only rows still holding a big file copy).
update public.nhis_claim_corrections
   set previous_value = case when previous_value is not null and jsonb_typeof(previous_value) = 'string'
         then to_jsonb('[attachment file content not kept in history, ' || length(previous_value #>> '{}') || ' characters]')
         else previous_value end,
       new_value = case when new_value is not null and jsonb_typeof(new_value) = 'string'
         then to_jsonb('[attachment file content not kept in history, ' || length(new_value #>> '{}') || ' characters]')
         else new_value end
 where field_name = 'claimit_attachment_base64'
   and (pg_column_size(previous_value) > 1000 or pg_column_size(new_value) > 1000);
