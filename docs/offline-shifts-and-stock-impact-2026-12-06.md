# Offline shifts, cash movements and stock changes (impact report, 2026-12-06, update 1.5.26)

## What changed

Phase 1 of making a pharmacy fully usable with no internet for long periods.

- **Shifts and cash.** The pharmacy server already opened shifts and took sales offline, but shifts never reached
  the cloud, cash sales were not tracked per shift, and synced sales lost their shift. The server now records the
  opening float, every cash sale and manual cash in/out per shift, keeps the shift's expected cash, tags each sale with
  its local shift, and syncs shifts and cash movements to the cloud on their own track (not the retry-limited outbox),
  re-pushing until the shift is closed and all its sales have synced.
- **Stock.** New medicines, detail edits and quantity changes can be saved on the server (new routes
  `POST /api/inventory/drugs`, `PATCH /api/inventory/drugs/:id`, same roles as the cloud's stock-adjust rule).
  Quantity changes travel to the cloud as a +/- difference. `src/services/drugService.js` uses the server only when
  the cloud is unreachable (`routeWrite`); online behaviour is unchanged.
- **Stock bug fixed.** After an offline sale a medicine stayed "pending" for ever, so cloud stock changes never
  reached that pharmacy. Medicines are now released once their sales and stock changes have synced.
- **Backup.** The server copies its database once before its first start on this version.

## Cloud changes (already applied to production by an administrator)

`20261206100000_offline_shifts_and_cash_movements.sql` and `20261206101000_offline_stock_changes.sql` add
`branch_sync_upsert_shift`, `branch_sync_create_drug`, `branch_sync_update_drug`, `branch_sync_apply_stock_adjustment`.
The existing sale-sync function is unchanged. All are idempotent and scoped to the sync client's organization.

## Known limits

- An offline-created medicine with the same name and batch as an existing cloud one is merged into it; the local copy
  stays as an extra entry until cleaned up.
- Per-plan medicine count limits and chemical-shop class rules are not enforced offline.
- Transfers between branches and deleting a medicine still need the cloud.
- If the cloud lacks the new functions, shifts wait (no limit) and stock events show as sync issues to retry.

## Rollback

Install the previous update. Shifts, cash movements and stock events already queued stay in the local database and
sync when the newer version returns; the new tables are additive.
