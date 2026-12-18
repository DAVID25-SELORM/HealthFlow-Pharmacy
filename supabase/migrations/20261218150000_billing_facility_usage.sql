-- Read-only facility size figures for the platform administrator (used to suggest a monthly charge).
begin;
create function public.platform_billing_usage(p_data jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare
 m date := coalesce(nullif(p_data->>'month','')::date, (date_trunc('month',current_date)-interval '1 month')::date);
begin
 if not exists (select 1 from public.users where id=auth.uid() and is_active=true and role='super_admin') then
  raise exception 'Platform administrator required.' using errcode='42501';
 end if;
 m := date_trunc('month',m)::date;
 return jsonb_build_object('month',m,'facilities',coalesce((
  select jsonb_agg(jsonb_build_object(
   'id',o.id,'name',o.name,
   'branches',(select count(*) from public.branches b where b.organization_id=o.id and b.is_active is not false),
   'staff',(select count(*) from public.users u where u.organization_id=o.id and u.is_active is not false),
   'sales',(select count(*) from public.sales s where s.organization_id=o.id and s.payment_status='completed'
      and s.sale_date>=m and s.sale_date<m+interval '1 month'),
   'sales_value',(select coalesce(sum(s.net_amount),0) from public.sales s where s.organization_id=o.id and s.payment_status='completed'
      and s.sale_date>=m and s.sale_date<m+interval '1 month'),
   'claims',(select count(*) from public.nhis_claims c where c.organization_id=o.id
      and c.created_at>=m and c.created_at<m+interval '1 month'),
   'claims_value',(select coalesce(sum(c.total_amount),0) from public.nhis_claims c where c.organization_id=o.id
      and c.created_at>=m and c.created_at<m+interval '1 month'),
   'current_amount',(select p.monthly_amount from public.platform_billing_plans p where p.organization_id=o.id)
  ) order by o.name) from public.organizations o),'[]'::jsonb));
end $$;
revoke all on function public.platform_billing_usage(jsonb) from public,anon,authenticated;
grant execute on function public.platform_billing_usage(jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
