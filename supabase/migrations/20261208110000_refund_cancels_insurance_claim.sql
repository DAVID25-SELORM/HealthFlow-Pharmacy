-- A refunded insurance sale left its claim waiting to be billed to the insurer.
--
-- Each private insurance claim made at the till is now linked to its sale. When that sale is refunded:
--   * not yet billed: the claim is cancelled and can no longer be billed;
--   * on a draft bill: it is taken off the bill and cancelled;
--   * already submitted to the insurer: it stays as it is and is marked "sale refunded".
-- A cancelled claim has claim_status and billing_stage 'cancelled'. The billing functions only pick up
-- 'to_bill' claims, so they need no change.

alter table public.claims add column if not exists sale_id uuid references public.sales(id) on delete set null;
alter table public.claims add column if not exists sale_refunded_at timestamptz;
create index if not exists claims_sale_id on public.claims(sale_id) where sale_id is not null;

do $$
declare v_name text;
begin
  for v_name in
    select conname from pg_constraint
     where conrelid = 'public.claims'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%claim_status%'
       and pg_get_constraintdef(oid) like '%processing%'
  loop
    execute format('alter table public.claims drop constraint %I', v_name);
  end loop;
end $$;

alter table public.claims add constraint claims_claim_status_check
  check (claim_status in ('pending', 'approved', 'rejected', 'processing', 'cancelled'));

alter table public.claims drop constraint if exists claims_billing_stage_check;
alter table public.claims add constraint claims_billing_stage_check check (
  billing_stage in ('to_bill', 'on_bill', 'submitted', 'cancelled')
  and (billing_stage <> 'to_bill' or bill_id is null)
  and (billing_stage <> 'on_bill' or bill_id is not null)
  and (billing_stage <> 'cancelled' or bill_id is null)
);

-- The till writes "Auto-created from POS sale <number>." in the notes of every claim it makes.
create or replace function public.claim_source_sale_id(p_org uuid, p_notes text)
returns uuid language sql stable security definer set search_path = public, pg_catalog as $$
  select s.id from public.sales s
   where s.organization_id = p_org
     and s.sale_number = substring(p_notes from 'Auto-created from POS sale (\S+)\.(?:\s|$)')
$$;

create or replace function public.apply_sale_refund_to_claims(p_sale uuid)
returns void language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  -- Not yet sent to the insurer: cancel it, taking it off any draft bill.
  update public.claims c
     set claim_status = 'cancelled', billing_stage = 'cancelled', bill_id = null,
         sale_refunded_at = coalesce(c.sale_refunded_at, now()), updated_at = now()
   where c.sale_id = p_sale
     and c.claim_status = 'pending'
     and c.billing_stage in ('to_bill', 'on_bill')
     and (c.bill_id is null
          or exists (select 1 from public.insurance_bills b where b.id = c.bill_id and b.status = 'draft'));

  -- Already with the insurer (or already decided): keep the record and mark it.
  update public.claims c
     set sale_refunded_at = now(), updated_at = now()
   where c.sale_id = p_sale and c.sale_refunded_at is null;
end $$;

create or replace function public.claims_link_source_sale()
returns trigger language plpgsql security definer set search_path = public, pg_catalog as $$
declare v_status text;
begin
  if new.sale_id is null then
    new.sale_id := public.claim_source_sale_id(new.organization_id, new.notes);
  end if;
  if new.sale_id is null then return new; end if;

  select lower(coalesce(payment_status, '')) into v_status
    from public.sales where id = new.sale_id and organization_id = new.organization_id;
  if not found then
    new.sale_id := null;
  elsif v_status = 'refunded' then
    -- The sale was refunded before its claim arrived (a claim queued offline, for example).
    new.claim_status := 'cancelled';
    new.billing_stage := 'cancelled';
    new.sale_refunded_at := now();
  end if;
  return new;
end $$;

create or replace function public.sales_refund_updates_claims()
returns trigger language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  perform public.apply_sale_refund_to_claims(new.id);
  return null;
end $$;

drop trigger if exists claims_link_source_sale on public.claims;
create trigger claims_link_source_sale before insert on public.claims
  for each row execute function public.claims_link_source_sale();

drop trigger if exists sales_refund_updates_claims on public.sales;
create trigger sales_refund_updates_claims after update of payment_status on public.sales
  for each row
  when (lower(coalesce(new.payment_status, '')) = 'refunded'
        and lower(coalesce(old.payment_status, '')) <> 'refunded')
  execute function public.sales_refund_updates_claims();

revoke all on function public.claim_source_sale_id(uuid, text) from public, anon, authenticated;
revoke all on function public.apply_sale_refund_to_claims(uuid) from public, anon, authenticated;
revoke all on function public.claims_link_source_sale() from public, anon, authenticated;
revoke all on function public.sales_refund_updates_claims() from public, anon, authenticated;

-- Existing claims: link them, then apply the same rule to those whose sale was already refunded.
update public.claims
   set sale_id = public.claim_source_sale_id(organization_id, notes)
 where sale_id is null and notes like '%Auto-created from POS sale %';

select public.apply_sale_refund_to_claims(s.id)
  from public.sales s
 where lower(coalesce(s.payment_status, '')) = 'refunded'
   and exists (select 1 from public.claims c where c.sale_id = s.id);

notify pgrst, 'reload schema';
