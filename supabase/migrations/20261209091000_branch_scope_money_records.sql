-- BRANCH-005: expenses, the cashbook and insurer payments follow the branch rule of BRANCH-002.
-- This brings these money records in line with stock and sales.
-- Restrictive policies only narrow what the existing policies allow. Administrators, staff with no branch,
-- pharmacies without Multi-branch and records with no branch are not affected. No stored data changes.
begin;

do $$
declare
  t text;
begin
  if to_regprocedure('public.user_branch_scope()') is null then
    raise exception 'user_branch_scope() is missing; apply the BRANCH-002 migration first.';
  end if;

  foreach t in array array['expenses', 'cashbook_sessions', 'cashbook_entries', 'claim_payments'] loop
    execute format('drop policy if exists %I on public.%I', t || '_branch_scope', t);
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated '
      || 'using ((select public.user_branch_scope()) is null or branch_id is null or branch_id = (select public.user_branch_scope())) '
      || 'with check ((select public.user_branch_scope()) is null or branch_id is null or branch_id = (select public.user_branch_scope()))',
      t || '_branch_scope', t);
  end loop;
end $$;

commit;
