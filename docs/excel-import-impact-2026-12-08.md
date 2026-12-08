# Excel import keeps existing medicine details (2026-12-08)

## What changes (rule INVENTORY-002)
- Importing into an existing medicine (same name, batch and branch) keeps whatever the file leaves blank. NHIS code,
  price and access level, which the template has no column for, are no longer erased.
- The import window asks whether the quantity is added to current stock or replaces it.
- Rows go to the branch selected under "Branch stock". Before, an administrator with no assigned branch imported into
  no branch at all.

## Not covered
- NHIS details already erased by earlier imports are not restored.
- Medicines earlier imported with no branch stay as they are, so a new import into a branch creates a branch row.
- Imports still record no stock movement history.

## Release
Merging publishes the web page; `tier-access` must then be deployed from clean `main` straight away. Until it is, the
new page's "Add" choice is ignored and the quantity is replaced, so nobody should import in that gap. An older page
still open keeps the old replace behaviour.

## Rollback
Revert the commit and redeploy `tier-access`.
