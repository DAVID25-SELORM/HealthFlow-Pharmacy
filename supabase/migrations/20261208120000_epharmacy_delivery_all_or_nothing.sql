-- Marking an online order delivered must happen completely or not at all, and never with expired medicine.
--
-- The delivery functions take stock off item by item and report a problem with a later item by returning an
-- error. A returned error does not undo anything, so the stock already taken off for earlier items stayed off
-- while the order stayed undelivered, and trying again took it off again.
--
-- The existing functions are kept as they are, under a "_steps" name, and called inside a wrapper that undoes
-- every change when they report an error. The wrapper also refuses an order that holds expired stock, with the
-- same rule as the till (SALES-002): the expiry date itself is the last day.
-- No stored data changes.
begin;

do $$
begin
  if to_regprocedure('public.complete_epharmacy_order_steps(uuid,uuid,uuid)') is null then
    alter function public.complete_epharmacy_order(uuid, uuid, uuid) rename to complete_epharmacy_order_steps;
  end if;
  if to_regprocedure('public.complete_customer_epharmacy_order_steps(uuid,uuid,uuid)') is null then
    alter function public.complete_customer_epharmacy_order(uuid, uuid, uuid)
      rename to complete_customer_epharmacy_order_steps;
  end if;
end;
$$;

-- The first expired medicine on an order this seller is about to deliver, if any.
create or replace function public.epharmacy_order_expired_medicine(p_order_id uuid, p_seller_organization_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select i.drug_name
    from public.epharmacy_orders o
    join public.epharmacy_order_items i on i.order_id = o.id
    join public.drugs d on d.id = i.drug_id and d.organization_id = o.seller_organization_id
   where o.id = p_order_id
     and o.seller_organization_id = p_seller_organization_id
     and o.status in ('packed', 'out_for_delivery')
     and d.expiry_date < current_date
   order by i.created_at
   limit 1
$$;

create or replace function public.complete_epharmacy_order(
  p_order_id uuid, p_actor_user_id uuid, p_actor_organization_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
  v_expired text := public.epharmacy_order_expired_medicine(p_order_id, p_actor_organization_id);
begin
  if v_expired is not null then
    return jsonb_build_object('error', format('%s has expired and cannot be delivered.', v_expired));
  end if;

  -- A block with an exception handler is undone as a whole when the exception is raised.
  begin
    v_result := public.complete_epharmacy_order_steps(p_order_id, p_actor_user_id, p_actor_organization_id);
    if v_result ? 'error' then
      raise exception using errcode = 'HF001', message = v_result ->> 'error';
    end if;
    return v_result;
  exception when sqlstate 'HF001' then
    return jsonb_build_object('error', sqlerrm);
  end;
end;
$$;

create or replace function public.complete_customer_epharmacy_order(
  p_order_id uuid, p_actor_user_id uuid, p_actor_organization_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
  v_expired text := public.epharmacy_order_expired_medicine(p_order_id, p_actor_organization_id);
begin
  if v_expired is not null then
    return jsonb_build_object('error', format('%s has expired and cannot be delivered.', v_expired));
  end if;

  begin
    v_result := public.complete_customer_epharmacy_order_steps(p_order_id, p_actor_user_id, p_actor_organization_id);
    if v_result ? 'error' then
      raise exception using errcode = 'HF001', message = v_result ->> 'error';
    end if;
    return v_result;
  exception when sqlstate 'HF001' then
    return jsonb_build_object('error', sqlerrm);
  end;
end;
$$;

-- Only the server may deliver an order, and only through the wrappers.
revoke all on function public.complete_epharmacy_order_steps(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.complete_customer_epharmacy_order_steps(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.epharmacy_order_expired_medicine(uuid, uuid) from public, anon, authenticated;
revoke all on function public.complete_epharmacy_order(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.complete_customer_epharmacy_order(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_epharmacy_order(uuid, uuid, uuid) to service_role;
grant execute on function public.complete_customer_epharmacy_order(uuid, uuid, uuid) to service_role;

notify pgrst, 'reload schema';
commit;
