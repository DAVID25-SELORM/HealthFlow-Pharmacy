# Offline update 1.5.27

## What it carries
The offline screens rebuilt from main, and these server changes since 1.5.26:
- A refunded or cancelled sale's insurance claim handling and report totals (#119, #126, #127).
- An insurance cash top-up is added to the offline shift drawer (#131, SHIFT-001).

No new database change and no new settings.

## Not done by this change
The package is not built or signed here, and no feed is changed, so no pharmacy receives anything yet.

## To release (beta first)
1. Build and sign with the private key (the release script asks for its passphrase):
   `local-branch-server\scripts\prepare-update-release.ps1 -PrivateKeyPath <key> -ReleaseNotes "..." -Feed beta`
2. Merge the resulting package and `beta/manifest.json`.
3. On one test PC pointed at the beta feed: install, sell for cash with the internet off, close the shift, reconnect, and check the sale appears online.
4. Only then promote with `promote-update-feed.ps1`. The stable feed is still on 1.5.25.

## Rollback
Before release, revert the change. After release, installed PCs restore the previous version themselves if the update fails its health check.
