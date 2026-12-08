# Online order delivery: change impact (EPHARM-001)

## What changes

- A delivery that cannot be completed now changes nothing. Before, stock already taken off for earlier items
  stayed off while the order stayed undelivered.
- An order holding expired medicine cannot be marked delivered.

The existing delivery functions are renamed to `*_steps` and are not edited; new functions with the original
names call them. The server function and website are unchanged.

## Not changed

- Stock already lost by an earlier failed delivery is not restored by this change.
- A packed order that cannot be delivered still has no Cancel action; the stock problem has to be corrected
  before it can be delivered.
- A delivered order still records no sale.

## Release

Database change only. Before applying, compare the live definitions of `complete_epharmacy_order` and
`complete_customer_epharmacy_order` with the repository, and confirm no `*_steps` function exists.

## Rollback

```sql
begin;
drop function public.complete_epharmacy_order(uuid, uuid, uuid);
drop function public.complete_customer_epharmacy_order(uuid, uuid, uuid);
alter function public.complete_epharmacy_order_steps(uuid, uuid, uuid) rename to complete_epharmacy_order;
alter function public.complete_customer_epharmacy_order_steps(uuid, uuid, uuid)
  rename to complete_customer_epharmacy_order;
grant execute on function public.complete_epharmacy_order(uuid, uuid, uuid) to service_role;
grant execute on function public.complete_customer_epharmacy_order(uuid, uuid, uuid) to service_role;
drop function public.epharmacy_order_expired_medicine(uuid, uuid);
notify pgrst, 'reload schema';
commit;
```
