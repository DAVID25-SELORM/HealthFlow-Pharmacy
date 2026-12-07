-- Repair for medicines received by branch transfers before 20261207090000.
-- Run the parts one at a time in the Supabase SQL Editor, after applying that migration.

-- PART 1 (read only): every medicine that arrived by transfer, with what is blank and its current prices.
-- Prices that were overwritten by earlier transfers were not kept anywhere, so check these by hand.
with received as (
  select distinct on (i.destination_drug_id) i.destination_drug_id, i.source_drug_id, t.transfer_number, t.resolved_at
  from public.branch_stock_transfer_items i
  join public.branch_stock_transfers t on t.id = i.transfer_id
  where t.status = 'received' and i.destination_drug_id is not null
  order by i.destination_drug_id, t.resolved_at desc
)
select o.name as pharmacy, b.name as branch, d.name as medicine, d.batch_number, r.transfer_number, r.resolved_at,
       d.price, d.cost_price,
       (nullif(btrim(d.nhis_code), '') is null and nullif(btrim(s.nhis_code), '') is not null) as missing_nhis,
       (nullif(btrim(d.barcode), '') is null and nullif(btrim(s.barcode), '') is not null) as missing_barcode,
       (nullif(btrim(d.generic_name), '') is null and nullif(btrim(s.generic_name), '') is not null) as missing_generic_name,
       (nullif(btrim(d.brand_name), '') is null and nullif(btrim(s.brand_name), '') is not null) as missing_brand_name
from received r
join public.drugs d on d.id = r.destination_drug_id
join public.drugs s on s.id = r.source_drug_id
join public.branches b on b.id = d.branch_id
join public.organizations o on o.id = d.organization_id
order by o.name, b.name, d.name;

-- PART 2 (changes data): copies only details that are blank at the receiving branch. Prices and stock are not touched.
begin;
with received as (
  select distinct on (i.destination_drug_id) i.destination_drug_id, i.source_drug_id
  from public.branch_stock_transfer_items i
  join public.branch_stock_transfers t on t.id = i.transfer_id
  where t.status = 'received' and i.destination_drug_id is not null
  order by i.destination_drug_id, t.resolved_at desc
)
update public.drugs d
   set brand_name = coalesce(nullif(btrim(d.brand_name), ''), s.brand_name),
       generic_name = coalesce(nullif(btrim(d.generic_name), ''), s.generic_name),
       barcode = coalesce(nullif(btrim(d.barcode), ''), s.barcode),
       nhis_code = coalesce(nullif(btrim(d.nhis_code), ''), s.nhis_code),
       nhis_price = case when nullif(btrim(d.nhis_code), '') is null then s.nhis_price else d.nhis_price end,
       nhis_unit = case when nullif(btrim(d.nhis_code), '') is null then s.nhis_unit else d.nhis_unit end,
       is_nhis_listed = case when nullif(btrim(d.nhis_code), '') is null then s.is_nhis_listed else d.is_nhis_listed end,
       updated_at = now()
  from received r
  join public.drugs s on s.id = r.source_drug_id
 where d.id = r.destination_drug_id
   and d.organization_id = s.organization_id
   and ((nullif(btrim(d.nhis_code), '') is null and nullif(btrim(s.nhis_code), '') is not null)
     or (nullif(btrim(d.barcode), '') is null and nullif(btrim(s.barcode), '') is not null)
     or (nullif(btrim(d.generic_name), '') is null and nullif(btrim(s.generic_name), '') is not null)
     or (nullif(btrim(d.brand_name), '') is null and nullif(btrim(s.brand_name), '') is not null));
commit;
