-- A pharmacy may keep its name private in NHIS early-refill / active-medication alerts.
-- Both sides: when either the serving pharmacy or the pharmacy looking has this on, the alert shows
-- "Another participating HealthFlow facility" instead of the serving pharmacy's name.
-- Off by default, so nothing changes for any pharmacy until it chooses. Only the label changes:
-- medicines, dates, coverage and every blocking rule are untouched.
begin;

alter table public.nhia_configuration
  add column if not exists hide_facility_name_in_refill_alerts boolean not null default false;

comment on column public.nhia_configuration.hide_facility_name_in_refill_alerts is
  'When true, this pharmacy is not named to other pharmacies in refill alerts, and does not see their names.';

create or replace function public.nhis_facility_name_private(p_organization_id uuid)
returns boolean
language sql stable security definer set search_path = public, pg_catalog as $$
  select coalesce(bool_or(c.hide_facility_name_in_refill_alerts), false)
  from public.nhia_configuration c
  where c.organization_id = p_organization_id and p_organization_id is not null;
$$;
revoke all on function public.nhis_facility_name_private(uuid) from public, anon, authenticated;

-- Patch the two live alert functions in place (same approach as the 2026-08-23 serving-facility change).
do $patch$
declare
  signature text; definition text; row_alias text; old_text text; new_text text;
begin
  foreach signature in array array[
    'public.check_nhis_active_medication_overlap(text,text,text,date,uuid,uuid,text,text,text,numeric,text,text,text)',
    'public.get_nhis_patient_active_medications(text,text,date,uuid,uuid)'
  ] loop
    select pg_get_functiondef(signature::regprocedure) into definition;
    row_alias := case when signature like '%check_nhis%' then 'scored_matches' else 'visible_lines' end;
    old_text := format(E'where o.id = %s.organization_id),\n        ''Another participating HealthFlow facility''', row_alias);
    new_text := format(E'where o.id = %1$s.organization_id\n           and not public.nhis_facility_name_private(%1$s.organization_id)\n           and not public.nhis_facility_name_private(p_current_organization_id)),\n        ''Another participating HealthFlow facility''', row_alias);
    if position(old_text in definition) = 0 then
      raise exception 'Unexpected serving-facility label in %; privacy patch not applied', signature;
    end if;
    definition := replace(definition, old_text, new_text);
    if position('nhis_facility_name_private' in definition) = 0 then
      raise exception 'Privacy patch did not apply to %', signature;
    end if;
    execute definition;
  end loop;
end $patch$;

notify pgrst, 'reload schema';
commit;
