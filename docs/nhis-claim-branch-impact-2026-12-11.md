# NHIS claims follow the branch rule (BRANCH-009)

## Who is affected
Only staff who belong to a branch, are not administrators, at a pharmacy with Multi-branch on and more than one active branch.

## What changes for them
They see and work on only their branch's NHIS claims and claim medicines (claims screen, counts, exports and serving). Claims with no branch stay visible to everyone. A monthly export made by branch staff holds their branch's claims only; an administrator exports the whole pharmacy.

## Kept pharmacy-wide on purpose
- Duplicate-claim lookup, active-medicine overlap and early-refill checks, so the same visit or supply cannot be claimed twice from two branches.
- Claim numbering.
- The branch server's sync.

## Not covered
Reports and the patient record read on the server still include every branch for people allowed to open them (the same limit as private claims, BRANCH-004). The ClaimIt audit preview still lists every branch's claims to claims officers.

## Release order
1. Apply `20261211090000_branch_scope_nhis_claims.sql`. It stops if the branch helper or the duplicate lookup is not as expected.
2. Merge. No server function needs deploying.

## Rollback
```sql
drop trigger if exists guard_nhis_claim_branch on public.nhis_claims;
drop policy if exists nhis_claims_branch_scope on public.nhis_claims;
drop policy if exists nhis_claim_medicines_branch_scope on public.nhis_claim_medicines;
alter function public.get_nhis_ccc_duplicate_candidates(text, uuid, text, date, uuid, integer, integer) security invoker;
```
