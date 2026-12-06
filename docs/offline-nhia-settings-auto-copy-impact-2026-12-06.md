# Offline server copies the cloud's NHIA settings once (impact report, 2026-12-06)

## What changed

A new or updated offline server starts on **manual CC code entry**, because its own NHIA settings are empty. The
claim form then hides the "Generate/Validate CC Code via NHIA" button even though the online site shows it. Now, when an
administrator opens NHIS on an offline computer that is connected to the internet and the server has no NHIA setup of
its own, the app copies the cloud's non-secret NHIA settings to the server once.

- **`src/services/nhisService.js` (protected file).** `getNhiaApiSettings`, in local-sync mode only, asks the cloud for
  the NHIA settings (`get_nhia_api_settings`, the call the online site already makes) when the server reports no
  settings, then hands them to the server. Every failure is swallowed and the local settings are used as before. It is
  tried at most once every five minutes per page load.
- **`src/services/branchServerApi.js`.** New `seedNhiaSettingsFromCloud` for the new route.
- **Branch server.** New admin-only route `POST /api/nhia-config/seed-from-cloud` and `seedNhiaSettingsFromCloud` in
  `nhiaRepository.js`. It applies only when the server is still unconfigured (manual entry, no address, path or key).
  It copies a fixed list of non-secret fields, and only when the cloud is on `direct_api` or `claimit_bridge`.

## What it does not do

- **No secrets are copied.** API keys, secrets, passwords and user names are not in the copied list, and a test checks
  that a key placed in the cloud payload never reaches the server.
- **It never overwrites.** A server where an administrator has saved anything is left exactly as it is.
- **It never writes back.** The copy is not queued for upload to the cloud (a hand-saved local copy still is, as
  before).
- CC code generation and member lookup on an offline server already go through the cloud with the branch sync token, so
  they need no local NHIA credentials. A local direct submission still needs credentials entered on that server and
  says so if they are missing.

## Behaviour change to the existing test

`does not fall back to hosted NHIA settings when local sync has no saved settings` used to assert the cloud was never
asked. It now asserts that nothing is copied and that what is shown still comes from the local server. The cloud is
asked only to offer a one-time copy.

## Release

Reaches pharmacies with an offline update (1.5.25). It needs the branch-server change, so a website-only deploy does
nothing for an offline computer. Rollback: install the previous update; settings already copied stay (they are ordinary
local settings an administrator can change in Settings > Integrations).
