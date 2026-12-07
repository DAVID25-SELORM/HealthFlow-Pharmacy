-- SALES-002: a signed-in till sale cannot include a medicine that had expired on the day of the sale.
-- A sale taken before the expiry date but uploaded later is still accepted. Uploads from the offline branch
-- server run without a signed-in user and are not checked here: that server checks at the time of sale, and
-- refusing its upload would lose a sale that has already happened. No stored data changes.
begin;

do $$
begin
  if to_regclass('public.sale_items') is null or to_regclass('public.sales') is null
     or to_regclass('public.drugs') is null then
    raise exception 'Expected the sales and drugs tables before blocking expired sales.';
  end if;
end;
$$;

create or replace function public.prevent_expired_sale_item()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_name text;
  v_expiry date;
  v_sold_on date;
begin
  if auth.uid() is null then
    return new;
  end if;

  select name, expiry_date into v_name, v_expiry from public.drugs where id = new.drug_id;
  if v_expiry is null then
    return new;
  end if;

  select least(coalesce(sale_date, now()), now())::date into v_sold_on from public.sales where id = new.sale_id;
  if v_expiry < coalesce(v_sold_on, current_date) then
    raise exception '% expired on % and cannot be sold. If the date is wrong, correct it in Inventory.',
      v_name, to_char(v_expiry, 'DD Mon YYYY');
  end if;

  return new;
end;
$$;

revoke all on function public.prevent_expired_sale_item() from public, anon, authenticated;

drop trigger if exists prevent_expired_sale_item on public.sale_items;
create trigger prevent_expired_sale_item
  before insert on public.sale_items
  for each row execute function public.prevent_expired_sale_item();

commit;
