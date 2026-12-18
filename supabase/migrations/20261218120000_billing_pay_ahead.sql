-- Pay ahead: one receipt for the next 1 to 12 months, before their invoices exist.
begin;
create function public.platform_billing_prepay(p_data jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare
 actor uuid; plan public.platform_billing_plans%rowtype; org uuid := nullif(p_data->>'organization_id','')::uuid;
 months int := (p_data->>'months')::int; last_p date; first_p date; n int; v date; inv_id uuid; items jsonb := '[]'::jsonb;
begin
 select id into actor from public.users where id=auth.uid() and is_active=true and role='super_admin';
 if actor is null then raise exception 'Platform administrator required.' using errcode='42501'; end if;
 if org is null or months is null or months not between 1 and 12 then raise exception 'Choose a facility and 1 to 12 months to pay ahead.'; end if;
 select * into plan from public.platform_billing_plans where organization_id=org for update;
 if not found then raise exception 'Set a monthly charge for this facility before recording an advance payment.'; end if;
 -- Bring invoices up to the current month first, then continue after the last one.
 perform public.platform_billing_generate(org);
 select max(period) into last_p from public.platform_subscription_invoices where organization_id=org and kind='subscription';
 first_p := case when last_p is null then date_trunc('month',plan.starts_on::timestamp)::date else (last_p + interval '1 month')::date end;
 if (first_p + make_interval(months=>months-1)) > current_date + interval '2 years' then
  raise exception 'Advance payment cannot run more than 2 years ahead.';
 end if;
 for n in 0..months-1 loop
  v := (first_p + make_interval(months=>n))::date;
  insert into public.platform_subscription_invoices(organization_id,period,due_on,amount)
  values(org,v,v+(plan.due_day-1),plan.monthly_amount) on conflict do nothing;
  select id into strict inv_id from public.platform_subscription_invoices where organization_id=org and period=v and kind='subscription';
  items := items || jsonb_build_object('invoice_id',inv_id,'expected_amount',plan.monthly_amount);
 end loop;
 -- Same checks and saving as ticking months: all saved or none.
 perform public.platform_billing_receive_invoices(jsonb_build_object('invoices',items,'received_on',p_data->>'received_on',
   'reference',p_data->>'reference','note',p_data->>'note'));
 insert into public.platform_billing_audit(organization_id,actor_id,action,details)
 values(org,actor,'prepay',jsonb_build_object('first_month',first_p,'months',months,'monthly_amount',plan.monthly_amount,
   'reference',upper(btrim(p_data->>'reference')),'received_on',p_data->>'received_on'));
 return public.platform_billing('list','{}');
end $$;
revoke all on function public.platform_billing_prepay(jsonb) from public,anon,authenticated;
grant execute on function public.platform_billing_prepay(jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
