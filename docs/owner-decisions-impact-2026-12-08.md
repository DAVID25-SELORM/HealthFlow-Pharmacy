# Owner decisions from the review: change impact

## What changes

- Platform dashboard: overdue facilities are listed apart from renewals coming up, including unpaid invoices past
  their due date. "Commercial Plan" says it is for billing records only.
- Low stock means the same everywhere: at or below a reorder level above zero, ignoring unstocked catalogue rows
  and inactive medicines.
- Reports: administrators see all branches and can pick one.
- Old sales with no branch count under their seller's branch on the Dashboard and in Reports, as in Accounting.
- A branch holding stock, or with a transfer on the way, cannot be deactivated.
- Expenses, cashbook and insurer payments are limited to a staff member's own branch; administrators see all.
- A facility without the Purchases or Accounting tick cannot add purchases or expenses or open a cashbook day.
- A catalogue medicine that has never been stocked shows no expiry date, and the real date is asked for when a
  quantity is entered by editing it. Stored dates are not changed.

## Not changed

- Online order deliveries still record no sale.
- NHIS claim payments are not branch-limited.
- Goods received on a purchase order without an expiry date keep whatever date the record already had.

## Release

Three database migrations (`20261209090000`, `20261209091000`, `20261209092000`). Before applying, read the live
database: the four money tables have `branch_id`, `user_branch_scope()` exists, and list facilities that have the
Purchases or Accounting tick off but recent records. Then apply, merge, and deploy `tier-access`.

## Rollback

```sql
begin;
drop trigger if exists guard_branch_deactivation on public.branches;
drop function if exists public.guard_branch_deactivation();
drop policy if exists expenses_branch_scope on public.expenses;
drop policy if exists cashbook_sessions_branch_scope on public.cashbook_sessions;
drop policy if exists cashbook_entries_branch_scope on public.cashbook_entries;
drop policy if exists claim_payments_branch_scope on public.claim_payments;
drop trigger if exists enforce_purchases_module on public.purchases;
drop trigger if exists enforce_accounting_module on public.expenses;
drop trigger if exists enforce_accounting_module on public.cashbook_sessions;
drop function if exists public.enforce_module_tick();
commit;
```

Then revert the merge commit and redeploy `tier-access`.
