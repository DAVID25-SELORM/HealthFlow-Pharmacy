# Impact: facility deletion is all or nothing (2026-12-08)

## What changes

- Deleting a facility from Tenant Admin now runs in one database transaction (`delete_facility_records`). Previously each table was deleted separately, so a refusal part-way left the facility partly deleted.
- When something refuses the deletion, nothing is removed and the message says so.
- `unzipper` (used by `read-excel-file`) is updated from 0.12.3 to 0.12.5 for advisory GHSA-2756-j7rr-9464. That release pins `fs-extra` to 11.3.1, so the lock file moves it from 11.3.5. The app imports the browser build of `read-excel-file`.

## What does not change

- Who may delete (super administrators only), the typed-name confirmation, the tables removed and their order, and sign-in account removal afterwards.

## Rule

TENANT-002 (new). TENANT-001 is unaffected: only the server may call the function, and it deletes only rows of the one facility.

## Known limits

- A facility with a billing plan, purchase receipts or certain NHIS records cannot be deleted at all. It is now refused cleanly; set it to Cancelled instead.
- A very large facility could exceed the database's time limit. It would be refused with nothing removed.

## Release

1. Apply `supabase/migrations/20261208090000_delete_facility_all_or_nothing.sql` and record it.
2. Deploy `tenant-signup` from a clean, freshly fetched `main`.

If the function is deployed before the migration, deletion is refused and nothing is removed.

## Rollback

Redeploy the previous `tenant-signup` (this brings back the partial-deletion risk). The database function can stay, or be removed with `drop function public.delete_facility_records(uuid);` after the redeploy.
