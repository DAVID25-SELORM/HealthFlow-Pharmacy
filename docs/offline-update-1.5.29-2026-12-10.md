# Offline update 1.5.29

## What it carries
Connecting another computer no longer times out where Windows looks the server's name up as IPv6 first: the server answers on IPv4 and IPv6, and the setup script waits longer and says what to check when it cannot reach the server (#144). Also includes the NHIS OTAC box beside Generate (#143). No database change, no new settings.

A server whose network is marked Public still has to be set to Private by hand.

## To release (beta first)
1. Build and sign with `local-branch-server\scripts\prepare-update-release.ps1 ... -Feed beta`, then merge.
2. On a pharmacy server pointed at the beta feed: update, download a new bundle, and connect a second computer by double-clicking the file, with no entry for the server in that computer's hosts file.
3. Only then promote with `promote-update-feed.ps1`.

## Rollback
Before promotion, revert the change. Installed PCs restore the previous version themselves if an update fails its health check.

## Signed package
Built and signed by the owner; all release checks passed. Beta feed only (SHA-256 `8ac54ad5108730eabc1eb4d615b5bf25b7f3f2ec04c9eab50444e812c56a5ac6`). The stable feed stays on 1.5.27.
