-- A branch that still holds stock, or has a stock transfer on the way to or from it, cannot be deactivated.
-- Deactivating it hid its stock, and a transfer could still be received into it.
-- Branches already inactive are left as they are. No stored data changes.
begin;

create or replace function public.guard_branch_deactivation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_items integer;
  v_transfers integer;
begin
  select count(*) into v_items
  from public.drugs d
  where d.branch_id = old.id and d.quantity > 0 and coalesce(d.status, 'active') <> 'inactive';
  if v_items > 0 then
    raise exception 'This branch still holds stock (% medicine record(s)). Transfer or clear it before deactivating the branch.', v_items
      using errcode = 'P0001';
  end if;

  select count(*) into v_transfers
  from public.branch_stock_transfers t
  where t.status = 'pending' and (t.source_branch_id = old.id or t.destination_branch_id = old.id);
  if v_transfers > 0 then
    raise exception 'This branch has % stock transfer(s) on the way. Receive, reject or cancel them before deactivating it.', v_transfers
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

revoke all on function public.guard_branch_deactivation() from public, anon, authenticated;

drop trigger if exists guard_branch_deactivation on public.branches;
create trigger guard_branch_deactivation
  before update of is_active on public.branches
  for each row
  when (old.is_active is true and new.is_active is false)
  execute function public.guard_branch_deactivation();

commit;
