# Cashbook records every cash sale: change impact

## What changes

- The database adds cash sales and cash refunds to the branch's open cashbook day, whoever made them. The web app
  no longer writes these itself.
- The cash part of insurance and NHIS sales is worked out the same way for a sale and its refund.
- Cash sales synced from a branch the same day are included if made after the day was opened.
- The running total for expenses, insurer payments and manual entries is now added in one step.

## Not changed

- Who may open or close a cashbook day, or add expenses, insurer payments and manual entries.
- Shift drawer records.
- Past cashbook days are not back-filled.

## Limits

- If the cashbook cannot be written, the sale still completes and the database logs a warning.
- A sale synced after its day is closed is not added.

## Release

Apply `20261210090000` first, then merge. The older website keeps working in between: its second copy of a sale
or refund line is dropped. No server function changes.

## Rollback

Revert the merge commit first, then:

```sql
begin;
drop trigger if exists post_sale_to_cashbook on public.sales;
drop trigger if exists skip_repeated_cashbook_sale_entry on public.cashbook_entries;
drop function if exists public.post_sale_to_cashbook();
drop function if exists public.skip_repeated_cashbook_sale_entry();
drop function if exists public.increment_cashbook_expected(uuid, numeric);
commit;
```
