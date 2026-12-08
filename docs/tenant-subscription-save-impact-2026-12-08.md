# Impact: Tenant Admin saves subscription details (2026-12-08)

## Correction (checked on production, 2026-12-08)

The live `guard_subscription_metadata` already allowed `service_role`; that change had been made on the database and was not in this repository. So fault 1 below, and the refusal described in fault 3, were **not happening in production**. The migration only brings the repository in line with the live rule. Fault 2 and the rewriting of dates in fault 3 were real. The tier dropdown was also already saving in production before this change.

## Faults as read from the repository

1. `guard_subscription_metadata` refused changes to tier, plan, billing status, notes and payment dates written by `tenant-signup`, because the server key carries no signed-in user.
2. `tenant-signup` dropped `trial_ends_at` and `subscription_ends_at` before saving, while reporting success.
3. The Edit Facility form sent every date back as a day only, which would overwrite stored times and, with fault 1, made the whole save fail for a facility with a recorded payment.

## Changes

- Database: the guard also accepts `service_role`. Signed-in users are treated as before. The only server write of these columns is Tenant Admin's, which requires a platform administrator.
- Server: the two end dates are saved when sent.
- Screen: only dates the administrator changed are sent.

## Behaviour to expect

- Clearing a date box and saving now clears that date.
- A subscription end date earlier than the trial end date is refused.

## Rule

TENANT-003 (new).

## Release

1. Apply `supabase/migrations/20261208100000_subscription_guard_allows_server.sql` and record it.
2. Merge, then deploy `tenant-signup` from a freshly fetched `main`.

## Rollback

Redeploy the previous `tenant-signup`, revert the screen change, and recreate the function from `20260918090000_subscription_lifecycle_and_role_access.sql`.
