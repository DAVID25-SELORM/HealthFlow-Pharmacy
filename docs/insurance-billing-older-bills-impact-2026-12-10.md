# Insurance Billing: older bills (INS-006)

## What changes
The bill lists ("Bills to submit" and "Submitted claims") used to stop silently at the newest 300 bills. They still start with the newest 300, but now say when older bills exist and offer "Show older bills", which loads 300 more each time (up to 3,000). The server asks for one extra bill only to know whether older ones exist. Visits waiting to be billed ("To bill") were already complete and are unchanged. No bill, claim, payment or database row changes; branch limits (BRANCH-007) still apply to every bill shown.

## Release order
1. Merge (the website updates itself).
2. Deploy the `tier-access` function from clean main (no database change). Until then the button does not appear and the list behaves as before.

## Rollback
Revert the merge and deploy `tier-access` again from the reverted main.
