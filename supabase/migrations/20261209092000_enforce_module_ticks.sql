-- The database applies the Purchases and Accounting ticks from Tenant Admin as well as the screens do.
-- Signed-in staff of a facility without the module cannot add purchases or expenses or open a cashbook day.
--Existing records, platform super admins and server processes (no signed-in user) are not
-- affected. Before applying, check which facilities have the ticks off but are recording these.
-- No stored data changes.
begin;

create or replace function public.enforce_module_tick()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_allowed boolean;
begin
  if auth.uid() is null
     or exists (select 1 from public.users u where u.id = auth.uid() and u.role::text = 'super_admin') then
    return new;
  end if;

  execute format('select %I from public.organizations where id = $1', tg_argv[0])
    into v_allowed using new.organization_id;

  if coalesce(v_allowed, false) is false then
    raise exception '% is not turned on for this facility.', tg_argv[1] using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_module_tick() from public, anon, authenticated;

drop trigger if exists enforce_purchases_module on public.purchases;
create trigger enforce_purchases_module before insert on public.purchases
  for each row execute function public.enforce_module_tick('can_use_purchases', 'Purchases');

drop trigger if exists enforce_accounting_module on public.expenses;
create trigger enforce_accounting_module before insert on public.expenses
  for each row execute function public.enforce_module_tick('can_use_accounting', 'Accounting');

drop trigger if exists enforce_accounting_module on public.cashbook_sessions;
create trigger enforce_accounting_module before insert on public.cashbook_sessions
  for each row execute function public.enforce_module_tick('can_use_accounting', 'Accounting');

commit;
