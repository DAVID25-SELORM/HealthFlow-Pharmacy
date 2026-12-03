-- OFFLINE-STOCK: the offline server could only download the first 20,000 stock rows (by name), so a large stock list
-- arrived cut off. This adds p_offset so it can ask for the following pages. Older offline servers keep working:
-- they call without p_offset. Nothing else about what is returned changes.
begin;

drop function if exists public.branch_sync_get_inventory_snapshot(text, integer, timestamptz);

create or replace function public.branch_sync_get_inventory_snapshot(
  p_sync_token text,
  p_limit integer default 5000,
  p_updated_since timestamptz default null,
  p_offset integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_client public.branch_sync_clients%rowtype;
  v_limit integer := least(greatest(coalesce(p_limit, 5000), 1), 20000);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_drugs jsonb;
begin
  v_client := public.get_branch_sync_client(p_sync_token);

  select coalesce(jsonb_agg(to_jsonb(d) order by d.name, d.batch_number, d.id), '[]'::jsonb)
  into v_drugs
  from (
    select
      id, name, brand_name, generic_name, batch_number, barcode, expiry_date,
      quantity, unit, price, cost_price, nhis_code, nhis_price, nhis_unit,
      is_nhis_listed, supplier, category, description, sale_on_return,
      reorder_level, status, organization_id, branch_id, updated_at
    from public.drugs
    where organization_id = v_client.organization_id
      and (branch_id is null or branch_id = v_client.branch_id)
      and coalesce(status, 'active') <> 'inactive'
      and (p_updated_since is null or updated_at > p_updated_since)
      and (
        not public.is_chemical_shop_organization(v_client.organization_id)
        or public.is_drug_allowed_for_chemical_shop(drugs)
      )
    order by name, batch_number, id
    limit v_limit
    offset v_offset
  ) d;

  return jsonb_build_object(
    'organization_id', v_client.organization_id,
    'branch_id', v_client.branch_id,
    'pulled_at', now(),
    'drugs', v_drugs
  );
end;
$$;

revoke all on function public.branch_sync_get_inventory_snapshot(text, integer, timestamptz, integer) from public;
grant execute on function public.branch_sync_get_inventory_snapshot(text, integer, timestamptz, integer) to anon, authenticated;

notify pgrst, 'reload schema';

commit;
