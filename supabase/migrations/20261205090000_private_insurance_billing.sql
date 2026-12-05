-- Private insurance: per-pharmacy insurers (optional per-visit limit and price list) and billing.
--
-- Journey: a Private Insurance sale creates a claim that waits "to bill". Staff later group an insurer's served
-- visits for a period into one bill (draft), correct anything, then submit it. Submitted claims receive the
-- insurer's response (approved amount or rejection) and payments against the bill are spread over its approved
-- claims. Every step is a service-only function: the tier-access edge function authenticates the person and checks
-- their role; these functions check facility membership again and keep each step all-or-nothing.
begin;

create table if not exists public.insurance_providers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 2 and 120),
  per_visit_limit numeric(12,2) check (per_visit_limit is null or per_visit_limit > 0),
  is_active boolean not null default true,
  notes text,
  created_by uuid references public.users(id),
  updated_by uuid references public.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists insurance_providers_org_name
  on public.insurance_providers(organization_id, lower(btrim(name)));

create table if not exists public.insurance_provider_prices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider_id uuid not null references public.insurance_providers(id) on delete cascade,
  medicine_name text not null check (length(btrim(medicine_name)) between 1 and 255),
  medicine_key text generated always as (lower(regexp_replace(btrim(medicine_name), '\s+', ' ', 'g'))) stored,
  drug_id uuid references public.drugs(id) on delete set null,
  price numeric(12,2) not null check (price >= 0),
  updated_by uuid references public.users(id),
  updated_at timestamptz not null default now(),
  unique (provider_id, medicine_key)
);
create index if not exists insurance_provider_prices_org on public.insurance_provider_prices(organization_id, provider_id);

create table if not exists public.insurance_bills (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid references public.branches(id),
  bill_number text not null,
  insurance_provider text not null check (length(btrim(insurance_provider)) between 2 and 255),
  period_start date not null,
  period_end date not null,
  status text not null default 'draft' check (status in ('draft', 'submitted', 'closed')),
  submitted_at timestamptz,
  submitted_on date,
  submitted_by uuid references public.users(id),
  submission_method text check (submission_method is null or submission_method in ('printed', 'email', 'excel', 'portal', 'other')),
  submission_reference text,
  notes text,
  created_by uuid not null references public.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, bill_number),
  check (period_end >= period_start),
  check (status = 'draft' or submitted_at is not null)
);
create index if not exists insurance_bills_org_status on public.insurance_bills(organization_id, status, insurance_provider);

alter table public.claims add column if not exists bill_id uuid references public.insurance_bills(id) on delete set null;
alter table public.claims add column if not exists billing_stage text not null default 'to_bill';

-- Claims that already have the insurer's outcome are past billing; everything else is still waiting to be billed.
update public.claims
   set billing_stage = 'submitted'
 where billing_stage = 'to_bill'
   and bill_id is null
   and claim_status in ('approved', 'rejected', 'processing');

alter table public.claims drop constraint if exists claims_billing_stage_check;
alter table public.claims add constraint claims_billing_stage_check check (
  billing_stage in ('to_bill', 'on_bill', 'submitted')
  and (billing_stage <> 'to_bill' or bill_id is null)
  and (billing_stage <> 'on_bill' or bill_id is not null)
);
create index if not exists claims_billing_queue
  on public.claims(organization_id, billing_stage, insurance_provider, service_date);
create index if not exists claims_bill on public.claims(bill_id) where bill_id is not null;

alter table public.insurance_providers enable row level security;
alter table public.insurance_provider_prices enable row level security;
alter table public.insurance_bills enable row level security;
revoke all on public.insurance_providers, public.insurance_provider_prices, public.insurance_bills from public, anon, authenticated;
grant all on public.insurance_providers, public.insurance_provider_prices, public.insurance_bills to service_role;

create or replace function public.insurance_billing_require_member(p_org uuid, p_actor uuid)
returns void language plpgsql stable security definer set search_path = public, pg_catalog as $$
begin
  if p_org is null or p_actor is null
     or not exists (select 1 from public.users where id = p_actor and organization_id = p_org and is_active is true) then
    raise exception 'Facility membership required';
  end if;
end $$;

-- The bill must belong to the facility; it is locked for the rest of the step.
create or replace function public.insurance_billing_lock_bill(p_org uuid, p_bill uuid)
returns public.insurance_bills language plpgsql security definer set search_path = public, pg_catalog as $$
declare b public.insurance_bills%rowtype;
begin
  select * into b from public.insurance_bills where id = p_bill and organization_id = p_org for update;
  if not found then raise exception 'Insurance bill not found.'; end if;
  return b;
end $$;

create or replace function public.create_insurance_bill(
  p_org uuid, p_actor uuid, p_provider text, p_period_start date, p_period_end date,
  p_claim_ids uuid[] default null, p_branch uuid default null, p_notes text default null
) returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  v_provider text := btrim(coalesce(p_provider, ''));
  v_ids uuid[];
  v_bill public.insurance_bills%rowtype;
  v_seq integer;
  v_prefix text;
begin
  perform public.insurance_billing_require_member(p_org, p_actor);
  if length(v_provider) < 2 then raise exception 'Choose the insurer to bill.'; end if;
  if lower(v_provider) = 'nhis' then raise exception 'NHIS claims are billed from the NHIS module.'; end if;
  if p_period_start is null or p_period_end is null or p_period_end < p_period_start then
    raise exception 'Choose a valid billing period.';
  end if;
  if p_branch is not null and not exists (select 1 from public.branches where id = p_branch and organization_id = p_org) then
    raise exception 'Invalid branch';
  end if;

  select array_agg(c.id order by c.service_date, c.claim_number) into v_ids
    from (
      select id, service_date, claim_number from public.claims
       where organization_id = p_org
         and billing_stage = 'to_bill'
         and lower(btrim(insurance_provider)) = lower(v_provider)
         and service_date between p_period_start and p_period_end
         and (p_claim_ids is null or id = any(p_claim_ids))
         and (p_branch is null or branch_id = p_branch)
       for update
    ) c;

  if v_ids is null then raise exception 'There are no served visits waiting to be billed for this insurer and period.'; end if;
  if p_claim_ids is not null and cardinality(v_ids) <> cardinality(array(select distinct unnest(p_claim_ids))) then
    raise exception 'Some selected visits are no longer waiting to be billed. Refresh and try again.';
  end if;

  perform pg_advisory_xact_lock(hashtext('insurance_bill_number:' || p_org::text));
  v_prefix := 'INS-' || to_char(p_period_end, 'YYYYMM') || '-';
  select coalesce(max(substring(bill_number from length(v_prefix) + 1)::integer), 0) + 1 into v_seq
    from public.insurance_bills
   where organization_id = p_org and bill_number like v_prefix || '%' and substring(bill_number from length(v_prefix) + 1) ~ '^[0-9]+$';

  insert into public.insurance_bills (organization_id, branch_id, bill_number, insurance_provider, period_start, period_end, notes, created_by)
  values (p_org, p_branch, v_prefix || lpad(v_seq::text, 4, '0'), v_provider, p_period_start, p_period_end, nullif(btrim(p_notes), ''), p_actor)
  returning * into v_bill;

  update public.claims set bill_id = v_bill.id, billing_stage = 'on_bill', updated_at = now()
   where id = any(v_ids);

  return jsonb_build_object('bill_id', v_bill.id, 'bill_number', v_bill.bill_number, 'claim_count', cardinality(v_ids),
    'total_amount', (select coalesce(sum(total_amount), 0) from public.claims where bill_id = v_bill.id));
end $$;

create or replace function public.add_claims_to_insurance_bill(p_org uuid, p_actor uuid, p_bill uuid, p_claim_ids uuid[])
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare b public.insurance_bills%rowtype; v_count integer;
begin
  perform public.insurance_billing_require_member(p_org, p_actor);
  b := public.insurance_billing_lock_bill(p_org, p_bill);
  if b.status <> 'draft' then raise exception 'Only a draft bill can be changed.'; end if;
  if p_claim_ids is null or cardinality(p_claim_ids) = 0 then raise exception 'Choose the visits to add.'; end if;
  update public.claims set bill_id = b.id, billing_stage = 'on_bill', updated_at = now()
   where organization_id = p_org and id = any(p_claim_ids) and billing_stage = 'to_bill'
     and lower(btrim(insurance_provider)) = lower(btrim(b.insurance_provider))
     and service_date between b.period_start and b.period_end;
  get diagnostics v_count = row_count;
  if v_count <> cardinality(array(select distinct unnest(p_claim_ids))) then
    raise exception 'Only this insurer''s visits from the bill period that are waiting to be billed can be added.';
  end if;
  update public.insurance_bills set updated_at = now() where id = b.id;
  return jsonb_build_object('bill_id', b.id, 'added', v_count);
end $$;

create or replace function public.remove_claim_from_insurance_bill(p_org uuid, p_actor uuid, p_bill uuid, p_claim uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare b public.insurance_bills%rowtype;
begin
  perform public.insurance_billing_require_member(p_org, p_actor);
  b := public.insurance_billing_lock_bill(p_org, p_bill);
  if b.status <> 'draft' then raise exception 'Only a draft bill can be changed.'; end if;
  update public.claims set bill_id = null, billing_stage = 'to_bill', updated_at = now()
   where id = p_claim and organization_id = p_org and bill_id = b.id and billing_stage = 'on_bill';
  if not found then raise exception 'That visit is not on this bill.'; end if;
  update public.insurance_bills set updated_at = now() where id = b.id;
  return jsonb_build_object('bill_id', b.id, 'removed', p_claim);
end $$;

create or replace function public.delete_insurance_bill(p_org uuid, p_actor uuid, p_bill uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare b public.insurance_bills%rowtype; v_count integer;
begin
  perform public.insurance_billing_require_member(p_org, p_actor);
  b := public.insurance_billing_lock_bill(p_org, p_bill);
  if b.status <> 'draft' then raise exception 'A submitted bill cannot be deleted.'; end if;
  update public.claims set bill_id = null, billing_stage = 'to_bill', updated_at = now()
   where bill_id = b.id and organization_id = p_org;
  get diagnostics v_count = row_count;
  delete from public.insurance_bills where id = b.id;
  return jsonb_build_object('bill_id', b.id, 'released', v_count);
end $$;

create or replace function public.submit_insurance_bill(
  p_org uuid, p_actor uuid, p_bill uuid, p_method text, p_reference text default null, p_submitted_on date default null
) returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare b public.insurance_bills%rowtype; v_count integer;
begin
  perform public.insurance_billing_require_member(p_org, p_actor);
  b := public.insurance_billing_lock_bill(p_org, p_bill);
  if b.status <> 'draft' then raise exception 'This bill has already been submitted.'; end if;
  if p_method is null or p_method not in ('printed', 'email', 'excel', 'portal', 'other') then
    raise exception 'Choose how the bill was sent to the insurer.';
  end if;
  if p_submitted_on is not null and p_submitted_on > (now() at time zone 'Africa/Accra')::date then
    raise exception 'The submission date cannot be in the future.';
  end if;
  update public.claims set billing_stage = 'submitted', updated_at = now()
   where bill_id = b.id and organization_id = p_org and billing_stage = 'on_bill';
  get diagnostics v_count = row_count;
  if v_count = 0 then raise exception 'Add at least one visit before submitting the bill.'; end if;
  update public.insurance_bills
     set status = 'submitted', submitted_at = now(),
         submitted_on = coalesce(p_submitted_on, (now() at time zone 'Africa/Accra')::date),
         submitted_by = p_actor, submission_method = p_method,
         submission_reference = nullif(btrim(p_reference), ''), updated_at = now()
   where id = b.id;
  return jsonb_build_object('bill_id', b.id, 'bill_number', b.bill_number, 'claim_count', v_count);
end $$;

-- p_responses: [{ "claim_id": uuid, "outcome": "approved"|"rejected", "approved_amount": number, "reason": text }]
create or replace function public.record_insurance_bill_response(p_org uuid, p_actor uuid, p_bill uuid, p_responses jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  b public.insurance_bills%rowtype;
  r jsonb;
  c public.claims%rowtype;
  v_outcome text;
  v_amount numeric;
  v_paid numeric;
  v_done integer := 0;
  v_pending integer;
  v_left numeric;
begin
  perform public.insurance_billing_require_member(p_org, p_actor);
  b := public.insurance_billing_lock_bill(p_org, p_bill);
  if b.status = 'draft' then raise exception 'Submit the bill before recording the insurer''s response.'; end if;
  if jsonb_typeof(p_responses) is distinct from 'array' or jsonb_array_length(p_responses) = 0 then
    raise exception 'Record at least one response.';
  end if;

  for r in select * from jsonb_array_elements(p_responses) loop
    select * into c from public.claims
     where id = (r->>'claim_id')::uuid and organization_id = p_org and bill_id = b.id and billing_stage = 'submitted'
     for update;
    if not found then raise exception 'A response refers to a visit that is not on this bill.'; end if;
    select coalesce(sum(paid_amount), 0) into v_paid from public.claim_payments where claim_id = c.id;

    v_outcome := r->>'outcome';
    if v_outcome = 'approved' then
      v_amount := round((r->>'approved_amount')::numeric, 2);
      if v_amount is null or v_amount <= 0 or v_amount > c.total_amount then
        raise exception 'Approved amount for % must be more than 0 and not more than the amount billed.', c.claim_number;
      end if;
      if v_amount < v_paid then
        raise exception 'Approved amount for % cannot be less than what the insurer has already paid.', c.claim_number;
      end if;
      update public.claims set claim_status = 'approved', approval_amount = v_amount, rejection_reason = null,
             processed_at = now(), updated_at = now() where id = c.id;
    elsif v_outcome = 'rejected' then
      if nullif(btrim(r->>'reason'), '') is null then
        raise exception 'Give the insurer''s reason for rejecting %.', c.claim_number;
      end if;
      if v_paid > 0 then raise exception '% has payments recorded and cannot be marked rejected.', c.claim_number; end if;
      update public.claims set claim_status = 'rejected', approval_amount = null, rejection_reason = btrim(r->>'reason'),
             processed_at = now(), updated_at = now() where id = c.id;
    else
      raise exception 'Each response must be approved or rejected.';
    end if;
    v_done := v_done + 1;
  end loop;

  -- Settled when every visit has a decision and nothing approved is still owed (e.g. all rejected); a changed
  -- approval on a settled bill reopens it.
  select count(*) into v_pending from public.claims
   where bill_id = b.id and claim_status not in ('approved', 'rejected');
  select coalesce(sum(greatest(cl.approval_amount - coalesce(p.paid, 0), 0)), 0) into v_left
    from public.claims cl
    left join (select claim_id, sum(paid_amount) paid from public.claim_payments group by claim_id) p on p.claim_id = cl.id
   where cl.bill_id = b.id and cl.claim_status = 'approved';
  update public.insurance_bills
     set status = case when v_pending = 0 and v_left <= 0.004 then 'closed' else 'submitted' end, updated_at = now()
   where id = b.id;
  return jsonb_build_object('bill_id', b.id, 'recorded', v_done, 'closed', v_pending = 0 and v_left <= 0.004);
end $$;

-- A payment from the insurer for a bill is spread over the bill's approved visits, oldest first.
create or replace function public.record_insurance_bill_payment(
  p_org uuid, p_actor uuid, p_bill uuid, p_amount numeric, p_payment_date date,
  p_method text default 'bank_transfer', p_reference text default null, p_notes text default null
) returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  b public.insurance_bills%rowtype;
  v_amount numeric := round(coalesce(p_amount, 0), 2);
  v_remaining numeric;
  v_outstanding numeric;
  v_share numeric;
  v_allocations jsonb := '[]'::jsonb;
  v_pending integer;
  v_left numeric;
  c record;
begin
  perform public.insurance_billing_require_member(p_org, p_actor);
  b := public.insurance_billing_lock_bill(p_org, p_bill);
  if b.status = 'draft' then raise exception 'Submit the bill before recording a payment.'; end if;
  if v_amount <= 0 then raise exception 'Enter the amount the insurer paid.'; end if;
  if p_payment_date is null or p_payment_date > (now() at time zone 'Africa/Accra')::date then
    raise exception 'Enter a payment date that is not in the future.';
  end if;
  if p_method is null or p_method not in ('bank_transfer', 'cheque', 'cash', 'mobile_money', 'card', 'other') then
    raise exception 'Choose how the insurer paid.';
  end if;

  select coalesce(sum(greatest(cl.approval_amount - coalesce(p.paid, 0), 0)), 0) into v_outstanding
    from public.claims cl
    left join (select claim_id, sum(paid_amount) paid from public.claim_payments group by claim_id) p on p.claim_id = cl.id
   where cl.bill_id = b.id and cl.claim_status = 'approved';
  if v_outstanding <= 0 then raise exception 'There is no approved amount waiting for payment on this bill.'; end if;
  if v_amount > v_outstanding + 0.004 then
    raise exception 'The payment (GHS %) is more than the approved amount still owed on this bill (GHS %).', v_amount, round(v_outstanding, 2);
  end if;

  v_remaining := v_amount;
  for c in
    select cl.id, cl.claim_number, cl.branch_id, cl.approval_amount,
           greatest(cl.approval_amount - coalesce((select sum(paid_amount) from public.claim_payments where claim_id = cl.id), 0), 0) as owed
      from public.claims cl
     where cl.bill_id = b.id and cl.claim_status = 'approved'
     order by cl.service_date, cl.claim_number
     for update of cl
  loop
    exit when v_remaining <= 0;
    continue when c.owed <= 0;
    v_share := least(c.owed, v_remaining);
    insert into public.claim_payments (claim_id, insurer_name, approved_amount, paid_amount, payment_date, payment_method,
                                       payment_reference, notes, branch_id, created_by)
    values (c.id, b.insurance_provider, c.approval_amount, v_share, p_payment_date, p_method,
            nullif(btrim(p_reference), ''), coalesce(nullif(btrim(p_notes), ''), 'Payment for insurance bill ' || b.bill_number),
            coalesce(c.branch_id, b.branch_id), p_actor);
    v_allocations := v_allocations || jsonb_build_object('claim_id', c.id, 'claim_number', c.claim_number, 'paid_amount', v_share);
    v_remaining := round(v_remaining - v_share, 2);
  end loop;

  select count(*) into v_pending from public.claims
   where bill_id = b.id and claim_status not in ('approved', 'rejected');
  select coalesce(sum(greatest(cl.approval_amount - coalesce(p.paid, 0), 0)), 0) into v_left
    from public.claims cl
    left join (select claim_id, sum(paid_amount) paid from public.claim_payments group by claim_id) p on p.claim_id = cl.id
   where cl.bill_id = b.id and cl.claim_status = 'approved';
  update public.insurance_bills
     set status = case when v_pending = 0 and v_left <= 0.004 then 'closed' else status end, updated_at = now()
   where id = b.id;

  return jsonb_build_object('bill_id', b.id, 'paid_amount', v_amount, 'allocations', v_allocations,
    'outstanding', round(v_left, 2), 'closed', v_pending = 0 and v_left <= 0.004);
end $$;

-- Replaces or merges an insurer's price list in one step. p_rows: [{ "medicine_name": text, "drug_id": uuid|null, "price": number }]
create or replace function public.import_insurance_provider_prices(
  p_org uuid, p_actor uuid, p_provider uuid, p_rows jsonb, p_replace boolean default false
) returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare r jsonb; v_count integer := 0; v_name text; v_price numeric; v_drug uuid;
begin
  perform public.insurance_billing_require_member(p_org, p_actor);
  perform 1 from public.insurance_providers where id = p_provider and organization_id = p_org for update;
  if not found then raise exception 'Insurer not found.'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'The price list is empty.'; end if;
  if jsonb_array_length(p_rows) > 5000 then raise exception 'A price list can have at most 5,000 medicines.'; end if;
  if p_replace then delete from public.insurance_provider_prices where provider_id = p_provider; end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_name := btrim(coalesce(r->>'medicine_name', ''));
    v_price := round((r->>'price')::numeric, 2);
    v_drug := nullif(r->>'drug_id', '')::uuid;
    if v_name = '' then raise exception 'Every price needs a medicine name.'; end if;
    if v_price is null or v_price < 0 then raise exception 'The price for % must be 0 or more.', v_name; end if;
    if v_drug is not null and not exists (select 1 from public.drugs where id = v_drug and organization_id = p_org) then
      v_drug := null;
    end if;
    insert into public.insurance_provider_prices (organization_id, provider_id, medicine_name, drug_id, price, updated_by, updated_at)
    values (p_org, p_provider, v_name, v_drug, v_price, p_actor, now())
    on conflict (provider_id, medicine_key) do update
       set medicine_name = excluded.medicine_name, drug_id = coalesce(excluded.drug_id, insurance_provider_prices.drug_id),
           price = excluded.price, updated_by = excluded.updated_by, updated_at = now();
    v_count := v_count + 1;
  end loop;
  update public.insurance_providers set updated_by = p_actor, updated_at = now() where id = p_provider;
  return jsonb_build_object('provider_id', p_provider, 'saved', v_count, 'replaced', p_replace);
end $$;

revoke all on function
  public.insurance_billing_require_member(uuid, uuid),
  public.insurance_billing_lock_bill(uuid, uuid),
  public.create_insurance_bill(uuid, uuid, text, date, date, uuid[], uuid, text),
  public.add_claims_to_insurance_bill(uuid, uuid, uuid, uuid[]),
  public.remove_claim_from_insurance_bill(uuid, uuid, uuid, uuid),
  public.delete_insurance_bill(uuid, uuid, uuid),
  public.submit_insurance_bill(uuid, uuid, uuid, text, text, date),
  public.record_insurance_bill_response(uuid, uuid, uuid, jsonb),
  public.record_insurance_bill_payment(uuid, uuid, uuid, numeric, date, text, text, text),
  public.import_insurance_provider_prices(uuid, uuid, uuid, jsonb, boolean)
from public, anon, authenticated;
grant execute on function
  public.create_insurance_bill(uuid, uuid, text, date, date, uuid[], uuid, text),
  public.add_claims_to_insurance_bill(uuid, uuid, uuid, uuid[]),
  public.remove_claim_from_insurance_bill(uuid, uuid, uuid, uuid),
  public.delete_insurance_bill(uuid, uuid, uuid),
  public.submit_insurance_bill(uuid, uuid, uuid, text, text, date),
  public.record_insurance_bill_response(uuid, uuid, uuid, jsonb),
  public.record_insurance_bill_payment(uuid, uuid, uuid, numeric, date, text, text, text),
  public.import_insurance_provider_prices(uuid, uuid, uuid, jsonb, boolean)
to service_role;

commit;
