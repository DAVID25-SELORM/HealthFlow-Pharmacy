-- ONLINE-001: a delivered customer order from the online shop is recorded as a sale for the seller.
--
-- Until now, delivering an online order took stock off and marked the order delivered, but no sale existed. Reports,
-- the dashboard and the accounts therefore never counted online income.
--
-- This replaces the inner "steps" function that complete_customer_epharmacy_order() calls (the wrapper that undoes
-- everything on an error and refuses expired medicine is kept as it is). When the order's payment maps to a sale
-- payment type, it creates one completed sale with the order's items, on the seller's branch. The sale items take the
-- stock off (the same till rule as any sale), so stock is taken off once. Mapping:
--   momo, account_transfer -> momo     card, paystack -> card     cash_on_delivery -> cash
--   credit, none           -> no sale, stock is taken off as before (an unpaid order is not income)
-- Orders between facilities are stock transfers and are not changed. No stored data changes; delivered orders
-- already in the database get no sale.
begin;

do $$
declare
  v_definition text;
begin
  select replace(pg_get_functiondef('public.complete_customer_epharmacy_order_steps(uuid,uuid,uuid)'::regprocedure), E'\r', '')
    into v_definition;
  if v_definition is null
     or position('Customer e-pharmacy order ' in v_definition) = 0
     or position('Only customer orders can use customer completion' in v_definition) = 0 then
    raise exception 'complete_customer_epharmacy_order_steps is not the expected definition; stopping.';
  end if;
  if position('ONLINE-001' in v_definition) > 0 then
    return; -- already replaced; the create or replace below is then a no-op rewrite
  end if;
end;
$$;

create or replace function public.complete_customer_epharmacy_order_steps(
  p_order_id uuid,
  p_actor_user_id uuid,
  p_actor_organization_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  -- ONLINE-001
  v_order public.epharmacy_orders%rowtype;
  v_item public.epharmacy_order_items%rowtype;
  v_seller_drug public.drugs%rowtype;
  v_previous numeric(10, 2);
  v_new numeric(10, 2);
  v_completed_count integer := 0;
  v_sale_method text;
  v_total numeric(12, 2) := 0;
  v_sale public.sales%rowtype;
  v_cost numeric(12, 2);
begin
  if p_actor_user_id is null or p_actor_organization_id is null then
    return jsonb_build_object('error', 'A signed-in facility user is required.');
  end if;

  select * into v_order from public.epharmacy_orders where id = p_order_id for update;

  if not found then
    return jsonb_build_object('error', 'Customer e-pharmacy order not found.');
  end if;
  if v_order.channel <> 'customer' then
    return jsonb_build_object('error', 'Only customer orders can use customer completion.');
  end if;
  if v_order.seller_organization_id <> p_actor_organization_id then
    return jsonb_build_object('error', 'Only the seller facility can complete this order.');
  end if;
  if v_order.status not in ('packed', 'out_for_delivery') then
    return jsonb_build_object('error', 'Only packed or dispatched orders can be marked delivered.');
  end if;

  v_sale_method := case v_order.payment_method
    when 'momo' then 'momo'
    when 'account_transfer' then 'momo'
    when 'card' then 'card'
    when 'paystack' then 'card'
    when 'cash_on_delivery' then 'cash'
    else null
  end;

  -- Check every item first, so nothing is changed when one cannot be delivered.
  for v_item in
    select * from public.epharmacy_order_items where order_id = v_order.id order by created_at
  loop
    select * into v_seller_drug
      from public.drugs
     where id = v_item.drug_id
       and organization_id = v_order.seller_organization_id
       and status = 'active'
     for update;

    if not found then
      return jsonb_build_object('error', format('Seller stock no longer exists for %s.', v_item.drug_name));
    end if;
    if coalesce(v_seller_drug.quantity, 0) < v_item.quantity then
      return jsonb_build_object('error', format('Insufficient seller stock for %s.', v_item.drug_name));
    end if;
    v_total := v_total + (v_item.quantity * coalesce(v_item.unit_price, 0));
  end loop;

  if v_sale_method is not null then
    insert into public.sales (
      organization_id, branch_id, sale_number, total_amount, discount, net_amount,
      payment_method, payment_status, amount_paid, change_given, notes, sold_by, sale_date
    ) values (
      v_order.seller_organization_id, v_order.seller_branch_id, public.generate_sale_number(), v_total, 0, v_total,
      v_sale_method, 'completed', v_total, 0, concat('Online order ', v_order.order_number),
      p_actor_user_id, now()
    ) returning * into v_sale;

    for v_item in
      select * from public.epharmacy_order_items where order_id = v_order.id order by created_at
    loop
      select coalesce(cost_price, 0) into v_cost from public.drugs where id = v_item.drug_id;
      -- The sale item takes the stock off, like any till sale.
      insert into public.sale_items (
        organization_id, sale_id, drug_id, drug_name, quantity, unit_price, total_price, unit_cost_at_sale, line_cost
      ) values (
        v_order.seller_organization_id, v_sale.id, v_item.drug_id, v_item.drug_name, v_item.quantity,
        coalesce(v_item.unit_price, 0), v_item.quantity * coalesce(v_item.unit_price, 0), v_cost, v_item.quantity * v_cost
      );
      v_completed_count := v_completed_count + 1;
    end loop;
  else
    for v_item in
      select * from public.epharmacy_order_items where order_id = v_order.id order by created_at
    loop
      select * into v_seller_drug from public.drugs where id = v_item.drug_id for update;
      v_previous := coalesce(v_seller_drug.quantity, 0);
      v_new := v_previous - v_item.quantity;

      update public.drugs set quantity = v_new, updated_at = now() where id = v_seller_drug.id;

      insert into public.stock_movements (
        drug_id, movement_type, quantity, previous_quantity, new_quantity, reference_id, notes,
        created_by, organization_id, branch_id, created_at
      ) values (
        v_seller_drug.id, 'sale', -v_item.quantity, v_previous, v_new, v_order.id,
        concat('Customer e-pharmacy order ', v_order.order_number, ' delivered'),
        p_actor_user_id, v_order.seller_organization_id, v_order.seller_branch_id, now()
      );
      v_completed_count := v_completed_count + 1;
    end loop;
  end if;

  update public.epharmacy_orders
     set status = 'delivered', delivered_at = now(), updated_at = now()
   where id = v_order.id;

  return jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'order_number', v_order.order_number,
    'items_completed', v_completed_count,
    'sale_id', v_sale.id
  );
end;
$$;

revoke all on function public.complete_customer_epharmacy_order_steps(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
