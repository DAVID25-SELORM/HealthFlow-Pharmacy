# Claims visibility by branch: change impact (BRANCH-004)

## What changes

Staff who belong to a branch (not administrators), at a pharmacy with Multi-branch on and more than one
active branch, now see and act on only their branch's private insurance claims: the Claims screen and its
counts, the dashboard's recent claims, the pending-claims alert, and edit, approve and reject. Claims with
no branch stay visible to everyone.

Editing a claim no longer sets its branch to the editor's branch.

Everyone else sees what they saw before.

## Not changed

- Insurance Billing still lists every branch's visits and bills. A limited user is refused if they try to
  correct, approve or reject another branch's claim from there.
- Reports (already filtered by branch), Accounting and direct database reads.
- NHIS claims, stored separately.
- The offline branch server.

## Release

Server function only: merge, then deploy `tier-access` from the updated main. No database change.

## Rollback

Revert the commit and deploy `tier-access` from main again. No data is altered.
