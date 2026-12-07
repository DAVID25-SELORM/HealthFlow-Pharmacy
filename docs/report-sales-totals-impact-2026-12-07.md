# Report sales totals count completed sales only (2026-12-07)

## What changes
Reports added refunded, cancelled and pending sales into the totals. Accounting counts completed sales only.
Reports now does the same for the Sales card, sales count and units, the Sales report summary and the
drug utilisation, trend and movement figures.

Sale lists still show every sale with its status, and the Sales report summary states how many sales were not
counted and their value. No stored data changes.

## Release
- Web: with the merge.
- Cloud report service: deploy `tier-access` from the merged `main`. Until then the Sales card keeps the old total.
- Offline server: the Sales card changes with the next offline update.

## Protected file
`supabase/functions/tier-access/index.ts` changes only in how the report bundle totals sales; its baseline hash
is updated.
