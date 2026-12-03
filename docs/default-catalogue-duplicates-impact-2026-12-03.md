# Impact report: repeated copies of the regular medication catalogue

Protected file changed: `supabase/functions/tier-access/index.ts`.

## Fault
Opening Inventory runs `provision_default_medication_catalog`. It read existing catalogue rows across every
organisation without paging, so only the first 1,000 came back and the catalogue looked missing. For a user without a
branch the rows were then inserted with no branch, which the unique key (organisation, branch, name, batch) does not
treat as a conflict. Each visit could add another full copy. The cloud Inventory page hides branch-less rows; the
offline server lists them.

## Change
- The logic moved unchanged in purpose to `supabase/functions/_shared/defaultCatalogSync.ts`.
- It reads only this organisation's rows, completely.
- When the request names no branch, the catalogue goes to the organisation's main active branch (or none if the
  organisation has no branch, now without repeating).
- Rows with no organisation are still adopted only for requests that named no branch.
- Sign-up seeding reads all existing rows too.

## Not changed
Permissions, plan checks and every other tier-access action. Existing branch-less rows are not touched.

## Tests
`supabase/functions/_shared/defaultCatalogSync.test.js`.

## Rollout and undo
Takes effect when `tier-access` (and `tenant-signup`) are deployed. Undo by deploying the previous version.
