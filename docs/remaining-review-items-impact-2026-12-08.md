# Review fixes, screens, reports and stock editing: change impact

## What changes

- Dashboard shortcuts to sell or register a patient show only to people who can open those screens.
- Support is in the menu for every role. A chemical shop cannot open Stock Transfers by typing its address.
- Reports treat a medicine as usable on its expiry date, as the till does.
- Drug Movement shows one row per medicine, counts only stock that arrived, and drops the unused Adjustments column.
- Purchase totals leave out draft and cancelled orders. Paid, Balance and Due Date columns are removed, and
  Supplier Balances becomes Supplier Purchases, because supplier payments are not recorded.
- Platform screens: every setup gap is counted; a super admin can choose a Chemical Shop in Restricted
  Inventory; user and branch counts are read in pages; a failed user list says so; the Subdomain box has its own
  group; Diagnostics says it measures this browser only.
- Expense and cashbook totals are read in pages.
- Deactivating a branch asks for confirmation.
- Editing a medicine no longer writes back an old stock figure, and a quantity change is recorded in stock history.

## Not changed

- No database migration.
- The offline branch server changes only its purchase total, and only after its next update. Editing a medicine
  on the offline server behaves as before.
- Adding or importing a medicine writes no stock history.

## Release

Merge, then deploy the `tier-access` and `tenant-signup` functions from `main`. A browser still on the old website
sends no original quantity and is handled as before.

## Rollback

Revert the merge commit and redeploy both functions. No data needs undoing; stock history rows can stay.
