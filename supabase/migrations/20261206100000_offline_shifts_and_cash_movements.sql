-- PROPOSAL (not applied): accept shifts and cash movements recorded on an offline pharmacy server.
--
-- Why: offline tills open shifts and take cash on the pharmacy server. Until now those shifts never
-- reached the cloud, so synced sales had no shift and cloud cash-up missed offline cash.
--
-- What it does:
--   * Adds branch_sync_upsert_shift(): idempotent upsert of one shift plus its manual cash movements,
--     using the offline shift's own id as the cloud shift id.
--   * Links this cashier's synced sales that fall inside the shift's time window and have no shift yet.
--   * Creates the missing 'sale_cash' movement for each linked completed cash sale (no duplicates).
--   * Recomputes expected_cash from the movements, so repeated calls give the same answer.
--
-- It does NOT replace the existing sale-sync function, so sale sync is unchanged.
-- Safe to re-run. The pharmacy server keeps shifts "waiting" (no retry limit) until this exists.

begin;

create or replace function public.branch_sync_upsert_shift(
  p_sync_token text,
  p_shift jsonb,
  p_movements jsonb default '[]'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client public.branch_sync_clients%rowtype;
  v_id uuid;
  v_user uuid;
  v_status text;
  v_opened_at timestamptz;
  v_closed_at timestamptz;
  v_opening numeric(12,2);
  v_expected numeric(12,2);
  v_movement jsonb;
  v_type text;
  v_source text;
  v_linked integer := 0;
begin
  v_client := public.get_branch_sync_client(p_sync_token);

  if p_shift is null or jsonb_typeof(p_shift) <> 'object' then
    raise exception 'Invalid shift payload.';
  end if;

  v_id := nullif(p_shift->>'id', '')::uuid;
  v_user := nullif(p_shift->>'opened_by', '')::uuid;
  v_status := lower(coalesce(nullif(p_shift->>'status', ''), 'open'));
  v_opened_at := coalesce(nullif(p_shift->>'opened_at', '')::timestamptz, now());
  v_closed_at := nullif(p_shift->>'closed_at', '')::timestamptz;
  v_opening := coalesce(nullif(p_shift->>'opening_cash', '')::numeric, 0);

  if v_id is null or v_user is null then
    raise exception 'Shift id and cashier are required.';
  end if;
  if v_status not in ('open', 'closed') then
    raise exception 'Invalid shift status.';
  end if;
  if nullif(p_shift->>'branch_id', '')::uuid is distinct from v_client.branch_id then
    raise exception 'Shift branch does not match this branch sync client.';
  end if;
  if not exists (
    select 1 from public.users where id = v_user and organization_id = v_client.organization_id
  ) then
    raise exception 'Shift cashier could not be found.';
  end if;
  if exists (select 1 from public.shifts where id = v_id and organization_id <> v_client.organization_id) then
    raise exception 'Shift belongs to another organization.';
  end if;
  if v_status = 'open' and exists (
    select 1 from public.shifts where opened_by = v_user and status = 'open' and id <> v_id
  ) then
    raise exception 'Cashier already has a different open shift in the cloud.';
  end if;

  insert into public.shifts (
    id, organization_id, branch_id, opened_by, closed_by, opening_cash, expected_cash,
    counted_cash, notes, status, opened_at, closed_at
  ) values (
    v_id, v_client.organization_id, v_client.branch_id, v_user,
    nullif(p_shift->>'closed_by', '')::uuid, v_opening, v_opening,
    nullif(p_shift->>'counted_cash', '')::numeric, nullif(p_shift->>'notes', ''),
    v_status, v_opened_at, v_closed_at
  )
  on conflict (id) do update set
    closed_by = excluded.closed_by,
    counted_cash = excluded.counted_cash,
    notes = excluded.notes,
    status = excluded.status,
    closed_at = excluded.closed_at,
    updated_at = now();

  -- Opening float movement (once).
  if v_opening > 0 and not exists (
    select 1 from public.shift_cash_movements where shift_id = v_id and movement_type = 'opening_cash'
  ) then
    insert into public.shift_cash_movements (
      shift_id, organization_id, branch_id, movement_type, source_type, source_id,
      amount, direction, description, created_by, created_at
    ) values (
      v_id, v_client.organization_id, v_client.branch_id, 'opening_cash', 'shift', v_id,
      v_opening, 'in', 'Opening cash float', v_user, v_opened_at
    );
  end if;

  -- Manual movements recorded on the pharmacy server (idempotent by id).
  for v_movement in select * from jsonb_array_elements(coalesce(p_movements, '[]'::jsonb)) loop
    v_type := lower(coalesce(nullif(v_movement->>'movement_type', ''), 'adjustment'));
    if v_type in ('opening_cash', 'sale_cash') then
      continue; -- opening float and cash sales are created above/below, never duplicated
    end if;
    if v_type not in ('refund_cash', 'cash_in', 'cash_out', 'adjustment') then
      v_type := 'adjustment';
    end if;
    v_source := lower(coalesce(nullif(v_movement->>'source_type', ''), 'manual'));
    if v_source not in ('shift', 'sale', 'refund', 'manual') then
      v_source := 'manual';
    end if;

    insert into public.shift_cash_movements (
      id, shift_id, organization_id, branch_id, movement_type, source_type, source_id,
      amount, direction, description, created_by, created_at
    ) values (
      (v_movement->>'id')::uuid, v_id, v_client.organization_id, v_client.branch_id, v_type, v_source,
      nullif(v_movement->>'source_id', '')::uuid,
      (v_movement->>'amount')::numeric,
      case when lower(v_movement->>'direction') = 'out' then 'out' else 'in' end,
      nullif(v_movement->>'description', ''), nullif(v_movement->>'created_by', '')::uuid,
      coalesce(nullif(v_movement->>'created_at', '')::timestamptz, now())
    )
    on conflict (id) do nothing;
  end loop;

  -- Link this cashier's synced sales that happened during the shift and have no shift yet.
  update public.sales
  set shift_id = v_id
  where shift_id is null
    and sold_by = v_user
    and organization_id = v_client.organization_id
    and branch_id = v_client.branch_id
    and sale_date >= v_opened_at
    and (v_closed_at is null or sale_date <= v_closed_at);
  get diagnostics v_linked = row_count;

  -- One 'sale_cash' movement per completed cash sale in this shift.
  insert into public.shift_cash_movements (
    shift_id, organization_id, branch_id, movement_type, source_type, source_id,
    amount, direction, description, created_by, created_at
  )
  select v_id, v_client.organization_id, v_client.branch_id, 'sale_cash', 'sale', s.id,
         s.net_amount, 'in', concat('Cash sale ', s.sale_number), s.sold_by, s.sale_date
  from public.sales s
  where s.shift_id = v_id
    and s.payment_method = 'cash'
    and s.payment_status = 'completed'
    and s.net_amount > 0
    and not exists (
      select 1 from public.shift_cash_movements m
      where m.shift_id = v_id and m.source_type = 'sale' and m.source_id = s.id
    );

  -- Expected cash = opening float + every other movement (same rule the till uses).
  select v_opening + coalesce(sum(case when direction = 'out' then -amount else amount end), 0)
  into v_expected
  from public.shift_cash_movements
  where shift_id = v_id and movement_type <> 'opening_cash';

  update public.shifts set expected_cash = v_expected, updated_at = now() where id = v_id;

  return jsonb_build_object('shift_id', v_id, 'linked_sales', v_linked, 'expected_cash', v_expected);
end;
$$;

revoke all on function public.branch_sync_upsert_shift(text, jsonb, jsonb) from public;
grant execute on function public.branch_sync_upsert_shift(text, jsonb, jsonb) to anon, authenticated;

commit;
