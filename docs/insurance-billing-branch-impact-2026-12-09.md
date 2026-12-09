# Insurance Billing by branch: change impact (BRANCH-007)

## What changes
Staff who belong to a branch (not administrators), at a pharmacy with Multi-branch on and more than one active branch, now see and work on only their branch's private insurance bills and visits waiting to be billed in Insurance Billing. Visits with no branch stay visible to everyone.

- **Waiting visits and bills:** limited to the user's branch. A bill for the whole pharmacy is shown only when it holds nothing of another branch.
- **Making a bill:** only from visits the user may see. Choosing a visit of another branch, or another branch's bill, is refused.
- **Existing bills:** submit, change, delete, record the insurer's response and record a payment are refused for another branch's bill.

Administrators, staff with no branch, single-branch pharmacies and pharmacies without Multi-branch see what they saw before. Insurer setup and the till's insurer list are not changed.

## Not changed
NHIS claim payments, Reports, Accounting, direct database reads, the offline server. No stored data changes.

## Release
Server function only: merge, then deploy `tier-access` from the updated main. No database change.

## Rollback
Revert the commit and deploy `tier-access` from main again.
