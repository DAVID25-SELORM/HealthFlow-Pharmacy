-- BRANCH-008: NHIS claim payments follow the branch rule of BRANCH-002 / BRANCH-005.
-- BRANCH-005 limited private insurer payments (claim_payments); the NHIS payments table was left out.
-- A restrictive policy only narrows what the existing policies allow. Administrators, staff with no branch,
-- pharmacies without Multi-branch and payments with no branch are not affected. No stored data changes.
-- The "mark NHIS claim paid" database function runs with its owner's rights, so this policy does not apply to it.
begin;

do $$
begin
  if to_regprocedure('public.user_branch_scope()') is null then
    raise exception 'user_branch_scope() is missing; apply the BRANCH-002 migration first.';
  end if;
  if to_regclass('public.nhis_claim_payments') is null then
    raise exception 'public.nhis_claim_payments is missing.';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'nhis_claim_payments' and column_name = 'branch_id'
  ) then
    raise exception 'public.nhis_claim_payments has no branch_id column.';
  end if;
end $$;

drop policy if exists nhis_claim_payments_branch_scope on public.nhis_claim_payments;
create policy nhis_claim_payments_branch_scope on public.nhis_claim_payments
  as restrictive for all to authenticated
  using ((select public.user_branch_scope()) is null or branch_id is null or branch_id = (select public.user_branch_scope()))
  with check ((select public.user_branch_scope()) is null or branch_id is null or branch_id = (select public.user_branch_scope()));

commit;
