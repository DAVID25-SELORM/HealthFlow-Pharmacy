# NHIS membership check at export - impact note (2026-12-31)

**File changed:** `src/services/nhisService.js` (`assessNhisClaimReadiness`, final-submission checks only). Helper added in `src/utils/nhisMembershipDates.js`.

**Why:** NHIA vetting reports for June and August 2026 cut claims as "inactive member". For the sampled claims checked against our records, the membership period was either not stored at all or our record showed the member as active. Until now the membership dates only produced a warning on the claim screen, and nothing looked at them again when claims were exported.

**Change (final submission / export only):**
- **Blocked:** a claim whose saved NHIA membership period does not cover the visit date (it ended before the visit, or starts after it). The message tells staff to re-check the membership on the claim; a member who has renewed gets fresh dates from the lookup, which clears the block.
- **Warned, not blocked:** a claim with no saved membership check at all (no start date, end date or status). It shows in the export review so staff can re-check before sending.

**Why the missing check only warns:** the number of existing claims with no saved check has not been counted. Blocking them could stall exports for pharmacies that use other CCC routes. It can be made a block once the count is known.

**Not changed:** saving or serving a claim, drafts, the claim-screen warning, and claims with a covering membership period.

**Tests:** five cases in `src/services/nhisService.test.js` and two in `src/utils/nhisMembershipDates.test.js`.
