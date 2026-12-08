-- Facility deletion is all or nothing.
--
-- Tenant Admin used to delete a facility's records one table at a time, each in its own
-- transaction. If a later step was refused (for example a billing plan still pointing at the
-- facility) the sales, patients and medicines were already gone. This function runs the same
-- deletions, in the same order, inside one transaction: any refusal undoes all of them.
--
-- It runs with the caller's own rights and only the server (service_role) may call it.
begin;

create or replace function public.delete_facility_records(p_organization_id uuid)
returns void
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_table text;
begin
  if p_organization_id is null then
    raise exception 'Organization id is required.' using errcode = '22023';
  end if;

  foreach v_table in array array[
    'shift_cash_movements', 'shifts', 'claim_payments', 'cashbook_entries', 'cashbook_sessions',
    'expenses', 'expense_categories', 'nhis_claims', 'nhis_drugs', 'purchases', 'suppliers',
    'claim_items', 'claims', 'sale_items', 'sales', 'stock_movements', 'audit_logs',
    'pharmacy_settings', 'patients', 'drugs', 'branches'
  ]
  loop
    if to_regclass('public.' || v_table) is not null then
      execute format('delete from public.%I where organization_id = $1', v_table)
        using p_organization_id;
    end if;
  end loop;

  delete from public.organizations where id = p_organization_id;
  if not found then
    raise exception 'Organization not found.' using errcode = 'P0002';
  end if;
end $$;

revoke all on function public.delete_facility_records(uuid) from public, anon, authenticated;
grant execute on function public.delete_facility_records(uuid) to service_role;

notify pgrst, 'reload schema';
commit;
