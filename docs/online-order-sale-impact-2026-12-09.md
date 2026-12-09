# Online orders record a sale (ONLINE-001)

## What changes
Delivering a customer order from the online shop now creates one completed sale for the seller, on the seller's branch, with the order's items. Reports, the dashboard and accounting then include online income. Cash on delivery also lands in the cashbook (CASHBOOK-001).

| Order payment | Sale type |
|---|---|
| MoMo, account transfer | MoMo |
| Card, Paystack | Card |
| Cash on delivery | Cash |
| Credit, none | No sale (stock still taken off) |

Orders between facilities are not changed. Orders already delivered get no sale. The sale total is the sum of the order's items.

## Release order
1. Apply `20261210100000_online_customer_order_records_sale.sql` (it stops if the live function is not the expected one).
2. Merge. No server function needs deploying; the wrapper that undoes a failed delivery is kept.

## Rollback
Revert the merge, then replace `complete_customer_epharmacy_order_steps(uuid, uuid, uuid)` with the body in `20260612123000_customer_epharmacy_portal.sql` (named with the `_steps` suffix). Sales already created stay and can be refunded as normal.
