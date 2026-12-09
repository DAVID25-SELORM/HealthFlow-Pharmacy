# Offline update 1.5.27

## What it carries
The offline screens rebuilt from main, and these server changes since 1.5.26:
- A refunded or cancelled sale's insurance claim handling and report totals (#119, #126, #127).
- An insurance cash top-up is added to the offline shift drawer (#131, SHIFT-001).

No new database change and no new settings.

## Signed package
The owner built and signed 1.5.27; all release checks passed. It is on the **beta** feed only (SHA-256 `6daf32ee0493cd67c5a53a19a981c95df25f1bae196a8954e4b721d0e280659d`). The stable feed stays on 1.5.25, so only a PC pointed at the beta feed receives it.

## To release to everyone
1. Merge, which makes the beta package reachable.
2. On one test PC pointed at the beta feed: install, sell for cash with the internet off, close the shift, reconnect, and check the sale appears online.
3. Only then promote with `promote-update-feed.ps1`.

## Rollback
Before release, revert the change. After release, installed PCs restore the previous version themselves if the update fails its health check.

## Release to everyone
The beta manifest was copied to the stable feed with `promote-update-feed.ps1` (all checks passed). Merge only after the one-PC test above has passed. Installing still needs an administrator click unless a PC has auto-install switched on. To stop offering it, revert this change; PCs that already installed it stay on 1.5.27.
