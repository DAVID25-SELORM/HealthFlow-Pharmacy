# Refunds and insurance claims (INS-005)

## What was wrong

Refunding an insurance sale returned the stock and the patient's money but left the insurance claim made
from it waiting to be billed. Nothing linked the claim to its sale.

## What changes

| Claim when the sale is refunded | Result |
|---|---|
| Not yet billed | Cancelled; cannot be billed |
| On a draft bill | Taken off the bill, then cancelled |
| Submitted to the insurer, or decided | Unchanged; marked "Sale refunded" |

- `claims` gains `sale_id` and `sale_refunded_at`; `cancelled` is allowed for `claim_status` and `billing_stage`.
- Database triggers link a new claim to its sale from the note the till writes, and apply the rule on refund.
- Cancelled claims are left out of claim money totals and the insurer's monthly visit count.
- The offline branch server puts the cloud sale number in the claim's note when it syncs.

## Existing claims

Applying the migration links older claims by their note and applies the same rule to any whose sale was
already refunded. This changes live records. Count them with a read-only query first.

## Release order

1. Apply the migration (the new server code reads `sale_refunded_at`).
2. Deploy `tier-access`.
3. Merge, which publishes the website.
4. Ship the branch server change in the next offline update. Until then, claims made on offline branch
   computers are not linked.

## Not covered

NHIS claims, claims typed by hand, and delivered online orders.

## Rollback

Drop the triggers `claims_link_source_sale` on `claims` and `sales_refund_updates_claims` on `sales`, and revert
the website and function changes. The new columns and allowed values can stay. Claims the rule already
cancelled keep `sale_refunded_at`; to restore one, set `claim_status = 'pending'` and `billing_stage = 'to_bill'`.
