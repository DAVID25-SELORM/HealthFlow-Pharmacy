-- Receiving a branch transfer keeps medicine details and the receiving branch's prices.
--
-- Before this, a medicine new to the receiving branch was created from a short list of columns, so it lost its
-- NHIS code and price, barcode, generic and brand name and other settings. A medicine the branch already
-- stocked had its selling and cost price overwritten with the sender's.
--
-- Only receive_branch_stock_transfer() changes. No stored data is changed. Undo by re-running the same
-- function from 20261111090000_branch_stock_transfers.sql.
begin;

do $$
declare
  missing text;
begin
  if to_regprocedure('public.receive_branch_stock_transfer(uuid,jsonb,text)') is null then
    raise exception 'Apply the confirmed branch stock transfer migration (20261111090000) first.';
  end if;
  select string_agg(needed, ', ') into missing
  from unnest(array['brand_name', 'generic_name', 'barcode', 'nhis_code', 'nhis_price', 'nhis_unit', 'is_nhis_listed']) needed
  where not exists (select 1 from information_schema.columns c
                     where c.table_schema = 'public' and c.table_name = 'drugs' and c.column_name = needed);
  if missing is not null then
    raise exception 'public.drugs is missing: %', missing;
  end if;
end $$;

create or replace function public.receive_branch_stock_transfer(
  p_transfer_id uuid, p_items jsonb default null, p_notes text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_catalog
as $$
declare
  a record;
  t public.branch_stock_transfers%rowtype;
  src public.drugs%rowtype;
  dst public.drugs%rowtype;
  r record;
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_items integer;
  v_listed integer;
  v_recv numeric;
  v_short numeric;
  v_total_recv numeric := 0;
  v_prev numeric;
  v_new numeric;
  v_dest_id uuid;
  v_discrepancy boolean := false;
  v_columns text;
begin
  select * into a from public.branch_transfer_actor();
  if a.organization_id is null then raise exception 'You must be signed in to receive stock.'; end if;
  if v_notes is not null and length(v_notes) > 500 then
    raise exception 'Notes can be at most 500 characters.';
  end if;

  select * into t from public.branch_stock_transfers
   where id = p_transfer_id and organization_id = a.organization_id for update;
  if not found then raise exception 'Transfer not found.'; end if;
  if t.status <> 'pending' then raise exception 'This transfer is already %.', t.status; end if;
  if not (a.is_admin or (a.is_manager and (a.user_branch_id is null or a.user_branch_id = t.destination_branch_id))) then
    raise exception 'Only an administrator or the receiving branch manager can confirm this transfer.';
  end if;

  select count(*) into v_items from public.branch_stock_transfer_items where transfer_id = t.id;

  -- Columns copied to a medicine that is new at the receiving branch. Left to their defaults: the row's own
  -- identity, this branch's stock target, and the online-marketplace switches the branch must turn on itself.
  select string_agg(quote_ident(att.attname), ', ' order by att.attnum) into v_columns
  from pg_attribute att
  where att.attrelid = 'public.drugs'::regclass and att.attnum > 0 and not att.attisdropped
    and att.attgenerated = '' and att.attidentity = ''
    and att.attname not in ('id', 'created_at', 'target_stock_level', 'epharmacy_visible',
      'epharmacy_customer_visible', 'epharmacy_interfacility_visible', 'epharmacy_delivery_enabled',
      'epharmacy_pickup_enabled', 'epharmacy_updated_at');

  if p_items is not null then
    if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) <> v_items then
      raise exception 'Confirm the received quantity of every line.';
    end if;
    if exists (
      select 1 from jsonb_array_elements(p_items) e
      where jsonb_typeof(e) <> 'object'
         or not (coalesce(e ->> 'item_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
         or not (coalesce(e ->> 'quantity_received', '') ~ '^[0-9]{1,8}(\.[0-9]{1,2})?$')
    ) then
      raise exception 'Every line needs a received quantity of zero or more (up to 2 decimals).';
    end if;
    select count(*) into v_listed
    from public.branch_stock_transfer_items i
    where i.transfer_id = t.id
      and 1 = (select count(*) from jsonb_array_elements(p_items) e where (e ->> 'item_id')::uuid = i.id);
    if v_listed <> v_items then
      raise exception 'The received lines do not match this transfer.';
    end if;
  end if;

  for r in
    select * from public.branch_stock_transfer_items where transfer_id = t.id order by source_drug_id
  loop
    if p_items is null then
      v_recv := r.quantity_sent;
    else
      select (e ->> 'quantity_received')::numeric into v_recv
      from jsonb_array_elements(p_items) e where (e ->> 'item_id')::uuid = r.id;
    end if;
    if v_recv > r.quantity_sent then
      raise exception 'Received quantity for % cannot be more than the % sent.', r.medicine_name, r.quantity_sent;
    end if;
    v_short := r.quantity_sent - v_recv;
    v_total_recv := v_total_recv + v_recv;
    v_dest_id := null;

    select * into src from public.drugs where id = r.source_drug_id for update;

    if v_recv > 0 then
      select * into dst from public.drugs
       where organization_id = t.organization_id and branch_id = t.destination_branch_id
         and name = src.name and batch_number is not distinct from src.batch_number
       order by updated_at desc limit 1 for update;
      if found then
        v_prev := coalesce(dst.quantity, 0);
        v_new := v_prev + v_recv;
        -- The receiving branch keeps its own prices and details; the sender's only fill what is missing.
        update public.drugs
           set quantity = v_new,
               expiry_date = coalesce(src.expiry_date, expiry_date),
               unit = src.unit,
               price = coalesce(nullif(price, 0), src.price),
               cost_price = coalesce(nullif(cost_price, 0), src.cost_price),
               reorder_level = coalesce(reorder_level, src.reorder_level),
               supplier = coalesce(nullif(btrim(supplier), ''), src.supplier),
               category = coalesce(nullif(btrim(category), ''), src.category),
               description = coalesce(nullif(btrim(description), ''), src.description),
               brand_name = coalesce(nullif(btrim(brand_name), ''), src.brand_name),
               generic_name = coalesce(nullif(btrim(generic_name), ''), src.generic_name),
               barcode = coalesce(nullif(btrim(barcode), ''), src.barcode),
               -- NHIS details travel together, and only when this branch has no NHIS code of its own.
               nhis_code = coalesce(nullif(btrim(nhis_code), ''), src.nhis_code),
               nhis_price = case when nullif(btrim(nhis_code), '') is null then src.nhis_price else nhis_price end,
               nhis_unit = case when nullif(btrim(nhis_code), '') is null then src.nhis_unit else nhis_unit end,
               is_nhis_listed = case when nullif(btrim(nhis_code), '') is null then src.is_nhis_listed else is_nhis_listed end,
               status = 'active', updated_at = now()
         where id = dst.id
        returning * into dst;
      else
        v_prev := 0;
        v_new := v_recv;
        -- New at this branch: copy the whole medicine record, so details added later are carried too.
        execute format(
          'insert into public.drugs (%1$s) select %1$s from jsonb_populate_record(null::public.drugs, $1) returning *',
          v_columns
        ) into dst using to_jsonb(src) || jsonb_build_object(
          'branch_id', t.destination_branch_id, 'quantity', v_recv, 'status', 'active',
          'created_by', a.user_id, 'updated_at', now()
        );
      end if;
      v_dest_id := dst.id;
      insert into public.stock_movements (
        drug_id, movement_type, quantity, previous_quantity, new_quantity, reference_id,
        notes, created_by, organization_id, branch_id, destination_branch_id, created_at
      ) values (
        dst.id, 'transfer_in', v_recv, v_prev, v_new, t.id,
        'Received transfer ' || t.transfer_number, a.user_id, t.organization_id,
        t.destination_branch_id, t.source_branch_id, now()
      );
    end if;

    if v_short > 0 then
      v_discrepancy := true;
      v_prev := coalesce(src.quantity, 0);
      v_new := v_prev + v_short;
      update public.drugs set quantity = v_new, updated_at = now() where id = src.id;
      insert into public.stock_movements (
        drug_id, movement_type, quantity, previous_quantity, new_quantity, reference_id,
        notes, created_by, organization_id, branch_id, destination_branch_id, created_at
      ) values (
        src.id, 'transfer_in', v_short, v_prev, v_new, t.id,
        'Returned short quantity from transfer ' || t.transfer_number, a.user_id, t.organization_id,
        t.source_branch_id, t.destination_branch_id, now()
      );
    end if;

    update public.branch_stock_transfer_items
       set quantity_received = v_recv, destination_drug_id = v_dest_id
     where id = r.id;
  end loop;

  if v_total_recv <= 0 then
    raise exception 'Nothing was received. Use Reject to send the whole transfer back.';
  end if;

  update public.branch_stock_transfers
     set status = 'received', resolved_by = a.user_id, resolved_at = now(), resolution_notes = v_notes
   where id = t.id;

  begin
    perform public.log_audit_event('stock_transfer', 'branch_stock_transfers', t.id, 'received',
      jsonb_build_object('transfer_number', t.transfer_number, 'discrepancy', v_discrepancy), t.organization_id);
  exception when others then
    null;
  end;

  return jsonb_build_object('transfer_id', t.id, 'transfer_number', t.transfer_number,
                            'status', 'received', 'discrepancy', v_discrepancy);
end;
$$;

revoke all on function public.receive_branch_stock_transfer(uuid, jsonb, text) from public, anon;
grant execute on function public.receive_branch_stock_transfer(uuid, jsonb, text) to authenticated;

notify pgrst, 'reload schema';
commit;
