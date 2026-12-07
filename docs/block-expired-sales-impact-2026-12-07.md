# Expired medicines cannot be sold (2026-12-07)

## What changes (rule SALES-002)
- Till: an expired medicine shows as `Expired <date>`, cannot be added, and a cart holding one cannot be completed.
- Database: `20261207120000_block_expired_medicine_sales.sql` refuses a signed-in till sale of a medicine that had
  expired on the day of the sale.
- Offline server: refuses an expired medicine at the time of sale.

The expiry date itself is still a day of sale. Medicines with no expiry date are unaffected. No stored data changes.

## Not covered
NHIS dispensing from the claims screens, e-pharmacy orders, and uploads from offline servers not yet updated.

## Things to expect
- A medicine with a wrongly recorded past expiry date stops selling until the date is corrected in Inventory.
- A sale queued on a device before this change that already held an expired medicine is refused when it uploads.

## Release
- Web: with the merge.
- Database: apply the migration. List affected stock first:
  `select b.name as branch, d.name, d.batch_number, d.expiry_date, d.quantity from public.drugs d
   left join public.branches b on b.id = d.branch_id
   where d.status = 'active' and d.quantity > 0 and d.expiry_date < current_date order by 1, 4;`
- Offline computers: with the next offline update.

## Rollback
`drop trigger prevent_expired_sale_item on public.sale_items;` and revert the commit.
