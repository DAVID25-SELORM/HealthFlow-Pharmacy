-- One receipt covering several existing invoices of the same facility, saved all together or not at all.
begin;
create function public.platform_billing_receive_invoices(p_data jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare
 actor uuid; item jsonb; inv public.platform_subscription_invoices%rowtype;
 reference text := upper(btrim(p_data->>'reference'));
 ids uuid[] := array(select distinct (e->>'invoice_id')::uuid from jsonb_array_elements(coalesce(p_data->'invoices','[]'::jsonb)) e order by 1);
 n int := 0; org uuid; one_id uuid;
begin
 select id into actor from public.users where id=auth.uid() and is_active=true and role='super_admin';
 if actor is null then raise exception 'Platform administrator required.' using errcode='42501'; end if;
 if coalesce(array_length(ids,1),0) not between 1 and 36 or jsonb_array_length(p_data->'invoices')<>array_length(ids,1) then
  raise exception 'Choose between 1 and 36 different invoices.';
 end if;
 if reference is null or length(reference) not between 4 and 80 then raise exception 'Enter a receipt number of 4 to 80 characters.'; end if;
 select count(distinct organization_id), min(organization_id::text)::uuid into n, org from public.platform_subscription_invoices where id=any(ids);
 if n<>1 or (select count(*) from public.platform_subscription_invoices where id=any(ids))<>array_length(ids,1) then
  raise exception 'All chosen invoices must belong to one facility.';
 end if;
 n := 0;
 -- Oldest month first, so subscription coverage moves forward in order.
 for one_id in select i.id from public.platform_subscription_invoices i where i.id=any(ids) order by i.due_on, i.id loop
  n := n+1;
  select e into item from jsonb_array_elements(p_data->'invoices') e where (e->>'invoice_id')::uuid=one_id;
  select * into inv from public.platform_subscription_invoices where id=one_id;
  -- The first invoice keeps the receipt number as typed; others add the month so each stored reference stays unique.
  perform public.platform_billing_receive_invoice(jsonb_build_object(
    'invoice_id',one_id,'expected_amount',item->>'expected_amount','received_on',p_data->>'received_on',
    'reference',case when n=1 then reference else reference||'/'||to_char(inv.due_on,'YYYY-MM') end,'note',p_data->>'note'));
  update public.platform_subscription_payments set receipt_reference=reference where invoice_id=one_id and status='approved';
 end loop;
 return public.platform_billing('list','{}');
end $$;
revoke all on function public.platform_billing_receive_invoices(jsonb) from public,anon,authenticated;
grant execute on function public.platform_billing_receive_invoices(jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
