# NHIS export uses the newest claim copy - impact note (2026-12-30)

**File changed:** `src/services/nhisService.js` (`mergeNhisClaimRows`).

**Before:** when a branch server was connected and also online, the branch's local copy of a claim always replaced the cloud copy, even when the cloud copy was newer. A correction made in the cloud could therefore be hidden by an older local copy, and a branch export or list could use the old values.

**After:** the local copy still wins by default (it may hold a correction that has not synced yet). The only exception is a local copy that is marked `synced` and has a strictly older `updated_at` than the cloud copy. Pending, failed or unmarked local copies, equal times and missing times all keep the local copy, as before.

**Unchanged:** offline behaviour (local only), cloud-only behaviour, sorting, and every write path.

**Tests:** three new cases in `src/services/nhisService.test.js` next to the existing precedence test.
