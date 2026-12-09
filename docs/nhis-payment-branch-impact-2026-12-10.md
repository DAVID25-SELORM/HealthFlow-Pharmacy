# NHIS claim payments follow the branch rule (BRANCH-008)

## What changes
Staff who belong to a branch now see and record only their branch's NHIS claim payments, the same way private insurer payments already work (BRANCH-005). Administrators, staff with no branch, pharmacies without Multi-branch, single-branch pharmacies and payments with no branch are not limited. Marking a claim paid through the existing database function is unchanged. Nothing stored is changed.

Not changed here: the NHIS claims themselves, which have their own workflow and are not branch-limited.

## Release order
1. Apply `20261210110000_branch_scope_nhis_claim_payments.sql` (it stops if the branch helper or the table is missing).
2. Merge. No server function needs deploying.

## Rollback
`drop policy nhis_claim_payments_branch_scope on public.nhis_claim_payments;`
