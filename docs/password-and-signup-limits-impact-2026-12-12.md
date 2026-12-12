# Stricter passwords and limits on public actions (AUTH-004, AUTH-005)

## What changes
- A password somebody chooses or is given must be at least 10 characters (it was 6 at sign-up and reset, 8 for temporary passwords), must not be a very common password, and must not be built from the person's own email name. Signing in with an existing password is not affected.
- The public sign-up and subdomain check, and a customer's profile saves and orders, are limited per visitor or account in each time window. Over the limit, the function answers with "Too many attempts. Please wait a while and try again."
- The limiter is a new table and function (`20261212090000_public_request_limits.sql`), usable only by the server functions. Keys are stored hashed.

## Protected files changed
`src/services/settingsService.js` and `supabase/functions/staff-admin/index.ts`: only the temporary-password check now uses the shared rule. The baseline manifest holds the new hashes.

## Release order
1. Apply `20261212090000_public_request_limits.sql`.
2. Merge (the web app publishes itself).
3. Deploy `tenant-signup`, `customer-epharmacy` and `staff-admin` from a clean copy of main.

The functions allow requests if the limiter table is not there yet, so steps 1 and 3 can happen in either order without locking anyone out. The password rule on the server applies as soon as step 3 is done.

## Rollback
Revert the merge and redeploy the three functions. The table can stay; nothing reads it after the revert.
