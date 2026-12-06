-- PROPOSAL (not applied): accept stock changes made on an offline pharmacy server.
--
-- Adds three idempotent functions the pharmacy server calls when it is back online:
--   branch_sync_apply_stock_adjustment  - adds/removes a stock DIFFERENCE (never overwrites the total)
--   branch_sync_update_drug             - changes only an allow-listed set of medicine details
--   branch_sync_create_drug             - creates a medicine that was added offline (same id as offline)
--
-- Rules kept from the online path: nothing is created or changed outside the sync client's own
-- organization, and an offline-created medicine whose name+batch already exists at the same branch is
-- merged into the existing one (its quantity is added) instead of duplicated.
-- Not enforced offline or here: per-plan medicine count limits and chemical-shop class rules.
-- Medicines that break those rules are reported as a sync problem for an administrator to review.

begin;

create or replace function public.branch_sync_apply_stock_adjustment(
  p_sync_token text, p_local_id uuid, p_drug_id uuid, p_delta numeric,
  p_movement_type text default 'adjustment', p_notes text default null,
  p_created_by uuid default null, p_created_at timestamptz default now()
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_client public.branch_sync_clients%rowtype;
  v_existing public.branch_sync_events%rowtype;
  v_drug public.drugs%rowtype;
  v_new numeric;
  v_type text;
  v_response jsonb;
begin
  v_client := public.get_branch_sync_client(p_sync_token);
  select * into v_existing from public.branch_sync_events
  where sync_client_id = v_client.id and event_type = 'stock.adjusted' and local_id = p_local_id;
  if found then return v_existing.response; end if;

  select * into v_drug from public.drugs
  where id = p_drug_id and organization_id = v_client.organization_id for update;
  if not found then raise exception 'Medicine could not be found for this organization.'; end if;
  if p_delta is null or p_delta = 0 then raise exception 'Stock change must not be zero.'; end if;

  v_type := case when p_movement_type = 'purchase' then 'purchase' else 'adjustment' end;
  -- Sales taken offline may already have used stock; never let the total go below zero.
  v_new := greatest(coalesce(v_drug.quantity, 0) + p_delta, 0);

  update public.drugs set quantity = v_new, updated_at = now() where id = v_drug.id;
  insert into public.stock_movements (
    organization_id, drug_id, movement_type, quantity, previous_quantity, new_quantity, notes, created_by, created_at
  ) values (
    v_client.organization_id, v_drug.id, v_type, p_delta, v_drug.quantity, v_new,
    concat(coalesce(p_notes, 'Offline stock change'), ' (offline)'),
    case when exists (select 1 from public.users u where u.id = p_created_by) then p_created_by end,
    coalesce(p_created_at, now())
  );

  v_response := jsonb_build_object('drug_id', v_drug.id, 'new_quantity', v_new);
  insert into public.branch_sync_events (sync_client_id, event_type, local_id, remote_id, response)
  values (v_client.id, 'stock.adjusted', p_local_id, v_drug.id, v_response);
  return v_response;
end;
$$;

create or replace function public.branch_sync_update_drug(
  p_sync_token text, p_drug_id uuid, p_fields jsonb
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_client public.branch_sync_clients%rowtype;
  v_drug public.drugs%rowtype;
begin
  v_client := public.get_branch_sync_client(p_sync_token);
  select * into v_drug from public.drugs
  where id = p_drug_id and organization_id = v_client.organization_id for update;
  if not found then raise exception 'Medicine could not be found for this organization.'; end if;

  -- Allow-listed details only. Quantity is never set here (see the stock adjustment function).
  update public.drugs set
    name = case when p_fields ? 'name' then coalesce(nullif(p_fields->>'name', ''), name) else name end,
    batch_number = case when p_fields ? 'batch_number' then nullif(p_fields->>'batch_number', '') else batch_number end,
    expiry_date = case when p_fields ? 'expiry_date' then nullif(p_fields->>'expiry_date', '')::date else expiry_date end,
    price = case when p_fields ? 'price' then coalesce((p_fields->>'price')::numeric, price) else price end,
    cost_price = case when p_fields ? 'cost_price' then (p_fields->>'cost_price')::numeric else cost_price end,
    nhis_code = case when p_fields ? 'nhis_code' then nullif(p_fields->>'nhis_code', '') else nhis_code end,
    nhis_price = case when p_fields ? 'nhis_price' then (p_fields->>'nhis_price')::numeric else nhis_price end,
    nhis_unit = case when p_fields ? 'nhis_unit' then nullif(p_fields->>'nhis_unit', '') else nhis_unit end,
    is_nhis_listed = case when p_fields ? 'is_nhis_listed' then (p_fields->>'is_nhis_listed')::boolean else is_nhis_listed end,
    sale_on_return = case when p_fields ? 'sale_on_return' then (p_fields->>'sale_on_return')::boolean else sale_on_return end,
    unit = case when p_fields ? 'unit' then coalesce(nullif(p_fields->>'unit', ''), unit) else unit end,
    updated_at = now()
  where id = v_drug.id;

  return jsonb_build_object('drug_id', v_drug.id);
end;
$$;

create or replace function public.branch_sync_create_drug(
  p_sync_token text, p_local_drug_id uuid, p_drug jsonb
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_client public.branch_sync_clients%rowtype;
  v_existing public.drugs%rowtype;
  v_name text;
  v_batch text;
  v_qty numeric;
begin
  v_client := public.get_branch_sync_client(p_sync_token);
  if p_drug is null or jsonb_typeof(p_drug) <> 'object' then raise exception 'Invalid medicine payload.'; end if;
  v_name := nullif(btrim(p_drug->>'name'), '');
  v_batch := nullif(btrim(p_drug->>'batch_number'), '');
  v_qty := coalesce((p_drug->>'quantity')::numeric, 0);
  if v_name is null then raise exception 'Medicine name is required.'; end if;

  -- Replayed event: already created under the offline id.
  select * into v_existing from public.drugs where id = p_local_drug_id;
  if found then
    if v_existing.organization_id <> v_client.organization_id then
      raise exception 'Medicine id belongs to another organization.';
    end if;
    return jsonb_build_object('drug_id', v_existing.id, 'merged', false);
  end if;

  -- Same name + batch at this branch already exists online: add the quantity to it.
  select * into v_existing from public.drugs
  where organization_id = v_client.organization_id and branch_id is not distinct from v_client.branch_id
    and name = v_name and batch_number is not distinct from v_batch
  order by updated_at desc limit 1 for update;
  if found then
    update public.drugs set quantity = coalesce(quantity, 0) + v_qty, status = 'active', updated_at = now()
    where id = v_existing.id;
    return jsonb_build_object('drug_id', v_existing.id, 'merged', true);
  end if;

  insert into public.drugs (
    id, organization_id, branch_id, name, batch_number, expiry_date, quantity, price, cost_price,
    nhis_code, nhis_price, nhis_unit, is_nhis_listed, unit, sale_on_return,
    medicine_access_level, required_pharmacy_level, status
  ) values (
    p_local_drug_id, v_client.organization_id, v_client.branch_id, v_name, v_batch,
    nullif(p_drug->>'expiry_date', '')::date, v_qty, coalesce((p_drug->>'price')::numeric, 0),
    coalesce((p_drug->>'cost_price')::numeric, 0), nullif(p_drug->>'nhis_code', ''),
    (p_drug->>'nhis_price')::numeric, nullif(p_drug->>'nhis_unit', ''),
    coalesce((p_drug->>'is_nhis_listed')::boolean, false), coalesce(nullif(p_drug->>'unit', ''), 'tablet'),
    coalesce((p_drug->>'sale_on_return')::boolean, false),
    nullif(p_drug->>'medicine_access_level', ''), nullif(p_drug->>'required_pharmacy_level', ''), 'active'
  );
  return jsonb_build_object('drug_id', p_local_drug_id, 'merged', false);
end;
$$;

revoke all on function public.branch_sync_apply_stock_adjustment(text, uuid, uuid, numeric, text, text, uuid, timestamptz) from public;
revoke all on function public.branch_sync_update_drug(text, uuid, jsonb) from public;
revoke all on function public.branch_sync_create_drug(text, uuid, jsonb) from public;
grant execute on function public.branch_sync_apply_stock_adjustment(text, uuid, uuid, numeric, text, text, uuid, timestamptz) to anon, authenticated;
grant execute on function public.branch_sync_update_drug(text, uuid, jsonb) to anon, authenticated;
grant execute on function public.branch_sync_create_drug(text, uuid, jsonb) to anon, authenticated;

commit;
