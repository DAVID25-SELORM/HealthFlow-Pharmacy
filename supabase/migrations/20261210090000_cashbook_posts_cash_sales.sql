-- CASHBOOK-001: the database posts cash sales and cash refunds to the branch's open cashbook day, whoever
-- made them, in the same way it already posts them to the shift drawer. The app no longer has to be allowed
-- to write the cashbook for this. Expenses, insurer payments and manual entries are written as before.
-- No stored data changes and past days are not back-filled.
begin;

do $$
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('create_sale_transaction', 'branch_sync_create_sale_transaction', 'refund_sale_transaction')
      and p.prosrc ilike '%cashbook%'
  ) then
    raise exception 'A sale function already writes the cashbook; review it before applying this migration.';
  end if;
end $$;

-- One sale line and one refund line per sale. A second copy (an app version that still posts its own) is
-- dropped, so its running total is not added twice either.
create or replace function public.skip_repeated_cashbook_sale_entry()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.source_type in ('sale', 'refund') and new.source_id is not null and exists (
    select 1 from public.cashbook_entries e
    where e.source_id = new.source_id and e.source_type = new.source_type and e.entry_type = new.entry_type
  ) then
    return null;
  end if;
  return new;
end;
$$;

revoke all on function public.skip_repeated_cashbook_sale_entry() from public, anon, authenticated;

drop trigger if exists skip_repeated_cashbook_sale_entry on public.cashbook_entries;
create trigger skip_repeated_cashbook_sale_entry before insert on public.cashbook_entries
  for each row execute function public.skip_repeated_cashbook_sale_entry();

create or replace function public.post_sale_to_cashbook()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_sale public.sales%rowtype;
  v_session public.cashbook_sessions%rowtype;
  v_branch uuid;
  v_amount numeric(12, 2) := 0;
  v_refund boolean := false;
  v_when timestamptz;
  v_description text;
  v_added uuid;
begin
  if tg_op = 'UPDATE' then
    if old.payment_status is not distinct from new.payment_status then
      return null;
    end if;
    v_refund := old.payment_status = 'completed' and new.payment_status = 'refunded';
    if not v_refund and new.payment_status is distinct from 'completed' then
      return null;
    end if;
  end if;

  -- The cashbook is bookkeeping: a problem here must never stop a sale or a refund.
  begin
    -- Read at the end of the transaction, when the sale's figures are final.
    select * into v_sale from public.sales where id = new.id;
    if not found or (not v_refund and v_sale.payment_status is distinct from 'completed') then
      return null;
    end if;

    -- The cash actually handled, worked out as refund_sale_transaction() does.
    if lower(coalesce(v_sale.payment_method, '')) = 'cash' then
      v_amount := coalesce(v_sale.net_amount, 0);
      v_description := 'Cash sale ' || v_sale.sale_number;
    elsif lower(coalesce(v_sale.payment_method, '')) = 'insurance'
      and lower(coalesce(v_sale.patient_payment_method, v_sale.insurance_top_up_payment_method, '')) = 'cash' then
      v_amount := case
        when coalesce(v_sale.nhis_covered_amount, 0) > 0
          then coalesce(v_sale.nhis_top_up_amount, 0) + coalesce(v_sale.private_non_nhis_amount, 0)
        else coalesce(v_sale.insurance_top_up_amount, 0)
      end;
      v_description := 'Insurance cash top-up ' || v_sale.sale_number;
    end if;

    if v_amount <= 0 then
      return null;
    end if;
    if v_refund then
      v_description := 'Cash refund ' || v_sale.sale_number;
    end if;

    v_branch := coalesce(v_sale.branch_id, (select u.branch_id from public.users u where u.id = v_sale.sold_by));
    if v_branch is null then
      return null;
    end if;

    -- A sale belongs to the day it was made; a refund to the day the money is handed back.
    v_when := case when v_refund then now() else coalesce(v_sale.sale_date, v_sale.created_at, now()) end;

    select * into v_session
    from public.cashbook_sessions s
    where s.organization_id = v_sale.organization_id
      and s.branch_id = v_branch
      and s.business_date = (v_when at time zone 'Africa/Accra')::date
      and s.status = 'open'
    for update;
    if not found then
      return null;
    end if;

    -- A sale made before the day was opened (and synced later) is already part of the opening cash.
    -- The allowance covers a till whose clock runs a little behind.
    if not v_refund and v_when < v_session.created_at - interval '15 minutes' then
      return null;
    end if;

    insert into public.cashbook_entries (
      session_id, organization_id, branch_id, entry_type, source_type, source_id,
      amount, direction, description, created_by
    )
    values (
      v_session.id, v_session.organization_id, v_session.branch_id,
      case when v_refund then 'refund_cash' else 'sale_cash' end,
      case when v_refund then 'refund' else 'sale' end,
      v_sale.id, v_amount,
      case when v_refund then 'out' else 'in' end,
      v_description,
      case when v_refund then coalesce(auth.uid(), v_sale.sold_by) else v_sale.sold_by end
    )
    returning id into v_added;

    if v_added is not null then
      update public.cashbook_sessions
         set expected_cash = expected_cash + case when v_refund then -v_amount else v_amount end,
             updated_at = now()
       where id = v_session.id;
    end if;
  exception when others then
    raise warning 'Sale % was not posted to the cashbook: %', new.id, sqlerrm;
  end;

  return null;
end;
$$;

revoke all on function public.post_sale_to_cashbook() from public, anon, authenticated;

drop trigger if exists post_sale_to_cashbook on public.sales;
create constraint trigger post_sale_to_cashbook
  after insert or update of payment_status on public.sales
  deferrable initially deferred
  for each row execute function public.post_sale_to_cashbook();

-- Adds to a day's running total in one step, for the entries the app still writes. It runs with the
-- caller's own permissions.
create or replace function public.increment_cashbook_expected(p_session_id uuid, p_delta numeric)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  update public.cashbook_sessions
     set expected_cash = expected_cash + coalesce(p_delta, 0), updated_at = now()
   where id = p_session_id;
  if not found then
    raise exception 'You are not allowed to change this cashbook day.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.increment_cashbook_expected(uuid, numeric) from public, anon;
grant execute on function public.increment_cashbook_expected(uuid, numeric) to authenticated;

commit;
