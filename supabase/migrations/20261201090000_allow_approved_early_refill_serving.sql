-- NHIS-010: an authorised member of staff may allow an early refill while serving, for one patient and one medicine,
-- on one dispensing day, with a recorded reason. Doctors sometimes ask a patient to refill before the earlier
-- supply has run out.
--
-- guard_nhis_active_coverage_on_serve below is the function as it runs in production (read from the database on
-- 2026-11-30), with one change: before refusing, it looks for a matching approval. Everything else is unchanged,
-- including that it does not check when there is no signed-in database user.
begin;

create table if not exists public.nhis_early_refill_approvals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  member_key text not null,
  medicine_code text not null,
  dispensing_date date not null,
  max_quantity numeric not null check (max_quantity > 0),
  reason_code text not null,
  reason_note text,
  prescriber_confirmed boolean not null default false,
  other_facility boolean not null default false,
  -- What the approver was shown. A supply that appears afterwards is not covered.
  alerts jsonb not null,
  approved_by uuid not null,
  approved_by_role text not null,
  approved_at timestamptz not null default now(),
  -- An approval only ever covers its own dispensing day. This limits how long it can wait to be recorded.
  expires_at timestamptz not null default (now() + interval '7 days'),
  consumed_claim_id uuid,
  consumed_at timestamptz
);

create index if not exists nhis_early_refill_approvals_lookup
  on public.nhis_early_refill_approvals (organization_id, member_key, medicine_code, dispensing_date);

alter table public.nhis_early_refill_approvals enable row level security;
revoke all on public.nhis_early_refill_approvals from public, anon, authenticated;
grant select on public.nhis_early_refill_approvals to authenticated;

drop policy if exists nhis_early_refill_approvals_read on public.nhis_early_refill_approvals;
create policy nhis_early_refill_approvals_read on public.nhis_early_refill_approvals
  for select to authenticated
  using (organization_id = public.user_organization_id());

-- One line per earlier supply, used to tell whether anything new has appeared since an approval.
create or replace function public.nhis_early_refill_supply_key(
  p_medicine_code text, p_previous_date date, p_coverage_end date, p_source text, p_reference text, p_quantity numeric
) returns text
language sql immutable
set search_path = pg_catalog as $$
  select concat_ws('|', upper(btrim(coalesce(p_medicine_code, ''))), coalesce(p_previous_date::text, ''),
                   coalesce(p_coverage_end::text, ''), coalesce(p_source, ''), coalesce(p_reference, ''),
                   coalesce(trim_scale(p_quantity)::text, ''))
$$;
revoke all on function public.nhis_early_refill_supply_key(text, date, date, text, text, numeric)
  from public, anon, authenticated;

-- What the coverage check finds for one medicine on one day, in the form an approval records it.
-- It runs the check as the signed-in user; the app cannot call it directly.
create or replace function public.nhis_early_refill_review(
  p_organization_id uuid,
  p_member_no text,
  p_hin text,
  p_medicine_code text,
  p_dispensing_date date,
  p_quantity numeric,
  p_dose text,
  p_frequency text,
  p_duration text,
  p_current_claim_id uuid
) returns jsonb
language plpgsql security definer
set search_path = public, pg_catalog as $$
declare
  v_drug public.nhis_drugs%rowtype;
  v_review jsonb;
begin
  select * into v_drug from public.nhis_drugs d
    where d.organization_id = p_organization_id and upper(btrim(d.code)) = upper(btrim(p_medicine_code))
    order by d.id
    limit 1;

  select jsonb_build_object(
    'alerts', coalesce(jsonb_agg(jsonb_build_object(
      'key', public.nhis_early_refill_supply_key(a.medicine_code, a.previous_dispensed_date, a.coverage_end_date,
        a.source_label, a.previous_claim_reference, a.previous_quantity_supplied),
      'match_type', a.match_type,
      'medicine_code', a.medicine_code,
      'medicine_description', a.medicine_description,
      'previous_dispensed_date', a.previous_dispensed_date,
      'coverage_end_date', a.coverage_end_date,
      'remaining_days', a.remaining_days,
      'source_label', a.source_label
    )), '[]'::jsonb),
    'found', count(*),
    'blocked', count(*) filter (where a.match_type not in ('early_refill_review', 'exact_code', 'same_ingredient')),
    'other_facility',
      coalesce(bool_or('Previous supply was recorded by another participating facility.' = any(a.risk_reasons)), false)
  )
  into v_review
  from public.check_nhis_active_medication_overlap(
    p_member_no => p_member_no,
    p_hin => p_hin,
    p_medicine_code => upper(btrim(p_medicine_code)),
    p_service_date => p_dispensing_date,
    p_current_claim_id => p_current_claim_id,
    p_current_organization_id => p_organization_id,
    p_generic_name => v_drug.generic_name,
    p_strength => v_drug.strength,
    p_dosage_form => v_drug.dosage_form,
    p_requested_quantity => p_quantity,
    p_dose => p_dose,
    p_frequency => p_frequency,
    p_duration => p_duration
  ) a;
  return v_review;
end $$;
revoke all on function public.nhis_early_refill_review(uuid, text, text, text, date, numeric, text, text, text, uuid)
  from public, anon, authenticated;

-- The one rule for whether an approval covers a supply, used by the serving rule and by the app's question. An
-- approval covers one patient, medicine and day, up to its quantity, for the supplies the approver was shown, on one
-- claim. It lapses if no claim uses it. Callers have already locked the patient's identifiers.
create or replace function public.find_nhis_early_refill_approval(
  p_organization_id uuid,
  p_member_no text,
  p_hin text,
  p_medicine_code text,
  p_dispensing_date date,
  p_quantity numeric,
  p_claim_id uuid,
  p_supply_keys text[]
) returns uuid
language sql volatile security definer
set search_path = public, pg_catalog as $$
  select p.id
  from public.nhis_early_refill_approvals p
  where p.organization_id = p_organization_id
    and p.member_key in (
      nullif(upper(regexp_replace(coalesce(p_member_no, ''), '[^A-Za-z0-9]', '', 'g')), ''),
      nullif(upper(regexp_replace(coalesce(p_hin, ''), '[^A-Za-z0-9]', '', 'g')), '')
    )
    and p.medicine_code = upper(btrim(p_medicine_code))
    and p.dispensing_date = p_dispensing_date
    and p_quantity <= p.max_quantity
    and (p.consumed_claim_id = p_claim_id or (p.consumed_claim_id is null and p.expires_at > now()))
    -- Every supply found now was shown to the approver, no more times than it was shown.
    and not exists (
      select 1 from (select k, count(*) as found_now from unnest(p_supply_keys) as k group by k) as now_found
      where now_found.found_now > (
        select count(*) from jsonb_array_elements(p.alerts) as shown(entry) where shown.entry ->> 'key' = now_found.k
      )
    )
  order by (p.consumed_claim_id = p_claim_id) desc nulls last, p.approved_at desc
  limit 1
$$;
revoke all on function public.find_nhis_early_refill_approval(uuid, text, text, text, date, numeric, uuid, text[])
  from public, anon, authenticated;

create or replace function public.approve_nhis_early_refill(
  p_member_no text,
  p_hin text,
  p_medicine_code text,
  p_dispensing_date date,
  p_quantity numeric,
  p_dose text,
  p_frequency text,
  p_duration text,
  p_current_claim_id uuid,
  p_reason_code text,
  p_reason_note text,
  p_prescriber_confirmed boolean
) returns jsonb
language plpgsql security definer
set search_path = public, pg_catalog as $$
declare
  v_user public.users%rowtype;
  v_role text;
  v_member text := upper(regexp_replace(coalesce(p_member_no, ''), '[^A-Za-z0-9]', '', 'g'));
  v_hin text := upper(regexp_replace(coalesce(p_hin, ''), '[^A-Za-z0-9]', '', 'g'));
  v_code text := upper(btrim(coalesce(p_medicine_code, '')));
  v_date date := coalesce(p_dispensing_date, current_date);
  v_note text := nullif(btrim(coalesce(p_reason_note, '')), '');
  v_review jsonb;
  v_count integer;
  v_other boolean;
  v_row public.nhis_early_refill_approvals%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Sign in to approve an early refill.' using errcode = '42501';
  end if;
  select * into v_user from public.users u where u.id = auth.uid() and u.is_active = true;
  if not found or v_user.organization_id is distinct from public.user_organization_id() then
    raise exception 'Active organization membership is required.' using errcode = '42501';
  end if;

  -- Pharmacists, administrators and claims officers, by their main role or a role an administrator assigned.
  select lower(roles.candidate) into v_role
  from (
    select v_user.role::text as candidate, 0 as position
    union all
    select assigned, 1 from unnest(coalesce(v_user.assigned_roles, '{}'::text[])) as assigned
  ) as roles
  where lower(roles.candidate) in ('admin', 'pharmacist', 'claims_officer')
  order by roles.position
  limit 1;
  if v_role is null then
    raise exception 'Only a pharmacist, an administrator or a claims officer can approve an early refill.'
      using errcode = '42501';
  end if;

  if v_member = '' and v_hin = '' then
    raise exception 'A member number or HIN is required to approve an early refill.' using errcode = '23514';
  end if;
  if v_code = '' then
    raise exception 'A medicine code is required to approve an early refill.' using errcode = '23514';
  end if;
  if coalesce(p_quantity, 0) <= 0 then
    raise exception 'Enter the quantity to be served.' using errcode = '23514';
  end if;
  if coalesce(p_reason_code, '') not in
     ('prescriber_requested', 'review_date_moved', 'patient_travelling', 'dose_changed', 'lost_or_damaged', 'other') then
    raise exception 'Choose the reason for the early refill.' using errcode = '23514';
  end if;
  if p_reason_code = 'other' and length(coalesce(v_note, '')) < 5 then
    raise exception 'Write the reason for the early refill.' using errcode = '23514';
  end if;
  if p_current_claim_id is not null and not exists (
    select 1 from public.nhis_claims c where c.id = p_current_claim_id and c.organization_id = v_user.organization_id
  ) then
    raise exception 'NHIS claim is outside your organization.' using errcode = '42501';
  end if;

  perform public.lock_nhis_coverage_identifiers(p_member_no, p_hin);
  v_review := public.nhis_early_refill_review(v_user.organization_id, p_member_no, p_hin, v_code, v_date, p_quantity,
    p_dose, p_frequency, p_duration, p_current_claim_id);
  v_count := (v_review ->> 'found')::integer;
  v_other := (v_review ->> 'other_facility')::boolean;

  if v_count = 0 then
    raise exception 'There is no earlier supply to approve for this medicine on this date.' using errcode = '23514';
  end if;
  if (v_review ->> 'blocked')::integer > 0 then
    raise exception 'This is not an early refill only: an earlier supply may be incomplete. Review that dispensing record first.'
      using errcode = '23514';
  end if;
  -- The check returns at most five warnings, so with five there may be others that were not shown.
  if v_count >= 5 then
    raise exception 'Too many earlier supplies overlap to approve this here. Review the dispensing records first.'
      using errcode = '23514';
  end if;
  if v_other and not coalesce(p_prescriber_confirmed, false) then
    raise exception 'Another pharmacy supplied this earlier. Confirm that the prescriber asked for the early refill.'
      using errcode = '23514';
  end if;

  insert into public.nhis_early_refill_approvals (
    organization_id, member_key, medicine_code, dispensing_date, max_quantity, reason_code, reason_note,
    prescriber_confirmed, other_facility, alerts, approved_by, approved_by_role
  ) values (
    v_user.organization_id, coalesce(nullif(v_member, ''), v_hin), v_code, v_date, p_quantity, p_reason_code, v_note,
    coalesce(p_prescriber_confirmed, false), v_other, v_review -> 'alerts', auth.uid(), v_role
  ) returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'expires_at', v_row.expires_at, 'max_quantity', v_row.max_quantity,
                            'dispensing_date', v_row.dispensing_date, 'other_facility', v_row.other_facility);
end $$;

revoke all on function public.approve_nhis_early_refill(text, text, text, date, numeric, text, text, text, uuid, text, text, boolean)
  from public, anon;
grant execute on function public.approve_nhis_early_refill(text, text, text, date, numeric, text, text, text, uuid, text, text, boolean)
  to authenticated;

-- Asked by the app before it stops someone adding or serving a medicine: has this already been allowed?
create or replace function public.get_nhis_early_refill_status(
  p_member_no text,
  p_hin text,
  p_medicine_code text,
  p_dispensing_date date,
  p_quantity numeric,
  p_dose text,
  p_frequency text,
  p_duration text,
  p_current_claim_id uuid
) returns jsonb
language plpgsql security definer
set search_path = public, pg_catalog as $$
declare
  v_organization uuid := public.user_organization_id();
  v_date date := coalesce(p_dispensing_date, current_date);
  v_review jsonb;
  v_approval public.nhis_early_refill_approvals%rowtype;
  v_id uuid;
begin
  if auth.uid() is null or not exists (select 1 from public.users u where u.id = auth.uid()
      and u.is_active = true and u.organization_id = v_organization) then
    raise exception 'Active organization membership is required.' using errcode = '42501';
  end if;
  if p_current_claim_id is not null and not exists (
    select 1 from public.nhis_claims c where c.id = p_current_claim_id and c.organization_id = v_organization
  ) then
    raise exception 'NHIS claim is outside your organization.' using errcode = '42501';
  end if;

  v_review := public.nhis_early_refill_review(v_organization, p_member_no, p_hin, p_medicine_code, v_date, p_quantity,
    p_dose, p_frequency, p_duration, p_current_claim_id);
  if (v_review ->> 'found')::integer between 1 and 4 and (v_review ->> 'blocked')::integer = 0 then
    v_id := public.find_nhis_early_refill_approval(v_organization, p_member_no, p_hin, p_medicine_code, v_date,
      p_quantity, p_current_claim_id,
      array(select entry ->> 'key' from jsonb_array_elements(v_review -> 'alerts') as shown(entry)));
  end if;
  if v_id is null then
    return jsonb_build_object('approved', false);
  end if;
  select * into v_approval from public.nhis_early_refill_approvals where id = v_id;
  return jsonb_build_object('approved', true, 'id', v_approval.id, 'reason_code', v_approval.reason_code,
    'approved_by_role', v_approval.approved_by_role, 'approved_at', v_approval.approved_at);
end $$;

revoke all on function public.get_nhis_early_refill_status(text, text, text, date, numeric, text, text, text, uuid)
  from public, anon;
grant execute on function public.get_nhis_early_refill_status(text, text, text, date, numeric, text, text, text, uuid)
  to authenticated;

create or replace function public.guard_nhis_active_coverage_on_serve()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_claim public.nhis_claims%rowtype;
  v_drug public.nhis_drugs%rowtype;
  v_first jsonb;
  v_date date;
  v_count integer;
  v_blocked integer;
  v_keys text[];
  v_approval uuid;
begin
  -- Branch replication uses its own authenticated completion protocol.
  if auth.uid() is null or coalesce(new.served_qty, 0) <= 0
     or coalesce(new.serving_status, 'pending') not in ('fully_served', 'partially_served') then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.served_qty is not distinct from old.served_qty
       and new.serving_status is not distinct from old.serving_status
       and new.drug_code is not distinct from old.drug_code
       and new.dispensary_date is not distinct from old.dispensary_date
       and new.served_at is not distinct from old.served_at
       and new.nhis_drug_id is not distinct from old.nhis_drug_id
       and new.claim_id is not distinct from old.claim_id then
      return new;
    end if;
  end if;

  if not public.is_valid_nhis_clinical_frequency(new.frequency) then
    raise exception 'Dosage schedule/frequency is required before serving this medicine.' using errcode = '23514';
  end if;
  if not public.is_valid_nhis_clinical_duration(new.duration) then
    raise exception 'Valid medicine duration is required before serving this medicine.' using errcode = '23514';
  end if;

  select * into strict v_claim from public.nhis_claims where id = new.claim_id;
  if v_claim.organization_id is distinct from public.user_organization_id() then
    raise exception 'NHIS claim is outside your organization.' using errcode = '42501';
  end if;

  if nullif(regexp_replace(coalesce(v_claim.member_no, ''), '[^A-Za-z0-9]', '', 'g'), '') is null
     and nullif(regexp_replace(coalesce(v_claim.hin, ''), '[^A-Za-z0-9]', '', 'g'), '') is null then
    raise exception 'Cannot serve: a member number or HIN is required for the online medication coverage check.'
      using errcode = '23514';
  end if;
  if nullif(btrim(new.drug_code), '') is null then
    raise exception 'Cannot serve: a medicine code is required for the online medication coverage check.'
      using errcode = '23514';
  end if;

  if not exists (select 1 from public.users u where u.id = auth.uid()
      and u.is_active = true and u.organization_id = v_claim.organization_id) then
    raise exception 'Active organization membership is required.' using errcode = '42501';
  end if;

  -- Serialize simultaneous dispensing for the same member across claims.
  perform public.lock_nhis_coverage_identifiers(v_claim.member_no,v_claim.hin);
  select * into v_drug from public.nhis_drugs d
    where d.organization_id = v_claim.organization_id
      and (d.id = new.nhis_drug_id or upper(trim(d.code)) = upper(trim(new.drug_code)))
    order by (d.id = new.nhis_drug_id) desc nulls last, d.id
    limit 1;

  v_date := coalesce(public.nhis_medicine_dispensing_date(new.dispensary_date, new.served_at, v_claim.service_date_from), current_date);

  select count(*),
         count(*) filter (where a.match_type not in ('early_refill_review', 'exact_code', 'same_ingredient')),
         array_agg(public.nhis_early_refill_supply_key(a.medicine_code, a.previous_dispensed_date, a.coverage_end_date,
           a.source_label, a.previous_claim_reference, a.previous_quantity_supplied)),
         (jsonb_agg(to_jsonb(a))) -> 0
  into v_count, v_blocked, v_keys, v_first
  from public.check_nhis_active_medication_overlap(
    p_member_no => v_claim.member_no,
    p_hin => v_claim.hin,
    p_medicine_code => new.drug_code,
    p_service_date => v_date,
    p_current_claim_id => new.claim_id,
    p_current_organization_id => v_claim.organization_id,
    p_generic_name => v_drug.generic_name,
    p_strength => v_drug.strength,
    p_dosage_form => v_drug.dosage_form,
    p_requested_quantity => new.served_qty,
    p_dose => new.dose,
    p_frequency => new.frequency,
    p_duration => new.duration
  ) a;

  if v_count > 0 then
    if v_blocked = 0 and v_count < 5 then
      v_approval := public.find_nhis_early_refill_approval(v_claim.organization_id, v_claim.member_no, v_claim.hin,
        new.drug_code, v_date, new.served_qty, new.claim_id, v_keys);
    end if;

    if v_approval is null then
      raise exception 'Cannot serve %: previously dispensed on %, with coverage through % (% day(s) remaining). Review the previous dispensing before serving.',
        coalesce(new.description, new.drug_code, 'medicine'),
        v_first ->> 'previous_dispensed_date', v_first ->> 'coverage_end_date', v_first ->> 'remaining_days'
        using errcode = '23514';
    end if;

    update public.nhis_early_refill_approvals
    set consumed_claim_id = new.claim_id, consumed_at = coalesce(consumed_at, now())
    where id = v_approval;
  end if;
  return new;
end
$function$;

revoke all on function public.guard_nhis_active_coverage_on_serve() from public, anon, authenticated;
notify pgrst, 'reload schema';
commit;
