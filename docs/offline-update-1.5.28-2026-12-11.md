# Offline update 1.5.28

## What it carries
The "Connect This Computer" bundle now includes `Connect-This-Computer.cmd`: double-click it, accept the Windows prompt, and any error stays on screen (#141). The bundle also takes the current setup scripts on every download. No database change, no new settings, no screen change.

## To release (beta first)
1. Build and sign with `local-branch-server\scripts\prepare-update-release.ps1 ... -Feed beta`, then merge.
2. On a pharmacy server pointed at the beta feed: update, download a new bundle, and connect a second computer by double-clicking the file.
3. Only then promote with `promote-update-feed.ps1`.

## Rollback
Before promotion, revert the change. Installed PCs restore the previous version themselves if an update fails its health check.

## Signed package
Built and signed by the owner; all release checks passed. Beta feed only (SHA-256 `205d3e5ad69b184a177990ef05221dbfea0036c31343fd7cd5c9d8bde6621129`). The stable feed stays on 1.5.27.
