# Private insurance billing: tier-access changes

Date: 2026-12-05

Pharmacies asked to bill private insurers after serving: one bill per insurer per
period, submitted, then the insurer's response and payments recorded. This change
touches the protected `supabase/functions/tier-access/index.ts`.

## What changed in tier-access

- New actions, all handled in `supabase/functions/_shared/insuranceBilling.ts`
  (`INSURANCE_ACTIONS`). They run only after the existing sign-in and organisation
  checks, need the `claims` tier feature, and (except `get_insurance_providers`)
  claims access. Each write goes through a service-role-only database function.
- `update_claim`: before, only `pending` claims could be edited. Now a claim can be
  edited while it is waiting to be billed or is on a draft bill
  (`assertClaimEditable`). A claim on a submitted bill cannot be edited.
- `update_claim_status`: approval and rejection need a submitted bill
  (`assertClaimDecidable`). The approved amount must be above zero and no more than
  the claim total. A claim on a bill is decided through
  `record_insurance_bill_response`, which also keeps an approval from going below
  payments already recorded.

## Not changed

Sign-in, organisation and branch checks, NHIS claims, sales, stock, receipts and all
other actions.

## Behaviour change

Pending claims now start as "to bill" and cannot be approved or rejected until their
bill is submitted. At the time of writing, production had no rows in `claims`.

## Database and deployment

Migration `20261205090000_private_insurance_billing.sql` was applied by hand and
verified on 2026-12-05. `tier-access` was deployed from this branch as version 172;
the live version 171 it replaced matched `main` exactly.

## Tests

`src/services/insuranceBillingEdge.test.js`,
`src/services/privateInsuranceBillingSql.test.js` (PGlite) and the pricing, bill
summary, price import and Insurance Billing page tests.
