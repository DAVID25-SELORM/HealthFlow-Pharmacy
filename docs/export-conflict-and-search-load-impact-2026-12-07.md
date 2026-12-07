# Export conflict handling and search load — impact (2026-12-07)

## Why
- `20261031080000_stop_nhis_business_conflict_retries` changes explicit "record changed" conflicts from
  SQLSTATE 40001 to PT409 in claim correction, CXF export recording and duration repair. The file was
  missing from the repository, and the app still only recognised 40001.
- Search screens started more reads than needed and could show an older result over a newer one.

## What changed
- Add the migration and its database test. Re-running it where already applied does nothing.
- CXF export recording and claim correction treat PT409 (and still 40001) as "claim changed".
- NHIS claims page: a newer search cancels the older request; older issue counts cannot overwrite newer
  ones; identical count requests are shared. The cancel signal is not sent to the offline server.
- Activity Log search waits 400 ms after typing; NHIS claim search wait goes from 250 ms to 400 ms.
- Prescriber list is reused for up to 60 seconds per signed-in session (not offline). Saving a prescriber
  or pressing Refresh reloads it. Changes made on another device can take up to 60 seconds to show.
- Tests for the existing unchanged-catalogue check.

## Not changed
No edge function, access rule, claim content, export file format or stored data.

## Release
Web app only. No database step is needed where the migration is already applied; elsewhere apply it
before relying on PT409. No offline server update or edge function deploy.
