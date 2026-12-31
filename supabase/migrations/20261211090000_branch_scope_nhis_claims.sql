-- BRANCH-009: NHIS claims follow the branch rule of BRANCH-002.
-- Staff limited to a branch read and change only that branch's NHIS claims and their medicines. Administrators,
-- staff with no branch, single-branch pharmacies, pharmacies without Multi-branch, claims with no branch and the
-- service role (branch server sync) are not affected. No stored data changes.
--
-- The duplicate-claim lookup must still see every branch, or the same visit could be claimed twice. It already
-- filters to the caller's own pharmacy and returns no names, so it is switched to run with its owner's rights.
begin;

do $$
begin
  if to_regprocedure('public.user_branch_scope()') is null then
    raise exception 'user_branch_scope() is missing; apply the BRANCH-002 migration first.';
  end if;
  if to_regprocedure('public.get_nhis_ccc_duplicate_candidates(text, uuid, text, date, uuid, integer, integer)') is null then
    raise exception 'The NHIS duplicate lookup is missing.';
  end if;
  if pg_get_functiondef('public.get_nhis_ccc_duplicate_candidates(text, uuid, text, date, uuid, integer, integer)'::regprocedure)
     not like '%organization_id = public.user_organization_id()%' then
    raise exception 'The NHIS duplicate lookup does not filter to the caller''s pharmacy; refusing to change its rights.';
  end if;
end $$;

alter function public.get_nhis_ccc_duplicate_candidates(text, uuid, text, date, uuid, integer, integer)
  security definer set search_path = public, pg_catalog;

drop policy if exists nhis_claims_branch_scope on public.nhis_claims;
create policy nhis_claims_branch_scope on public.nhis_claims
  as restrictive for all to authenticated
  using ((select public.user_branch_scope()) is null or branch_id is null or branch_id = (select public.user_branch_scope()))
  with check ((select public.user_branch_scope()) is null or branch_id is null or branch_id = (select public.user_branch_scope()));

drop policy if exists nhis_claim_medicines_branch_scope on public.nhis_claim_medicines;
create policy nhis_claim_medicines_branch_scope on public.nhis_claim_medicines
  as restrictive for all to authenticated
  using ((select public.user_branch_scope()) is null
    or exists (select 1 from public.nhis_claims c where c.id = nhis_claim_medicines.claim_id))
  with check ((select public.user_branch_scope()) is null
    or exists (select 1 from public.nhis_claims c where c.id = nhis_claim_medicines.claim_id));

-- Database steps that run with their owner's rights (serving, correcting, signing) skip the policies above.
create or replace function public.guard_nhis_claim_branch()
returns trigger language plpgsql set search_path = public, pg_catalog as $$
declare v_scope uuid := public.user_branch_scope();
begin
  if v_scope is not null then
    if (tg_op <> 'INSERT' and old.branch_id is not null and old.branch_id <> v_scope)
       or (tg_op <> 'DELETE' and new.branch_id is not null and new.branch_id <> v_scope) then
      raise exception 'That NHIS claim belongs to another branch.' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.guard_nhis_claim_branch() from public, anon, authenticated;
drop trigger if exists guard_nhis_claim_branch on public.nhis_claims;
create trigger guard_nhis_claim_branch before insert or update or delete on public.nhis_claims
  for each row execute function public.guard_nhis_claim_branch();

commit;
