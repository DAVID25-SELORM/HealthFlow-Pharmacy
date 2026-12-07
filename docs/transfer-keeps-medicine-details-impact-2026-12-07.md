# Branch transfers keep medicine details and branch prices (2026-12-07)

## What changes
`20261207090000_transfer_keeps_medicine_details.sql` replaces `receive_branch_stock_transfer()`.

- A medicine new to the receiving branch is copied in full (NHIS details, barcode, names, access level and any
  column added later). Its stock target and online-marketplace switches start at their defaults.
- A medicine the branch already stocks keeps its selling price, cost price, reorder level and descriptions. The
  sender's values only fill what is blank. NHIS details are taken only when the branch has no NHIS code.
- Unchanged: who may receive, partial receipt, returns to the sender, stock movements, expiry and unit handling.

## Behaviour to know
A branch no longer picks up the sender's new price through a transfer. Price changes must be made at each branch.

## Release
Database only: apply the migration. No web, edge function or offline update. Applying it changes no stored data.

## Earlier transfers
`docs/repair-transferred-medicine-details.sql` lists medicines received before this change and fills blank
details. Overwritten prices were not kept and must be checked by hand.
