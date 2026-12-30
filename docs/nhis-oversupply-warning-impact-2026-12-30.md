# NHIS early oversupply warning - impact note (2026-12-30)

**File changed:** `src/services/nhisService.js` (`getQuantityCostIssues`).

**Why:** NHIA vetting reports for June and August 2026 cut many claims as "oversupply of medicines" (quantity more than the recommended dose). HealthFlow only blocked a quantity above three times the dose/frequency/duration need, so most of these claims passed every check.

**Change:** a new warning (never a block) when a tablet or capsule line is dispensed at more than 1.25 times the need worked out from dose, frequency and duration, and the excess is at least 3 units. Liquids, creams, injections and other pack-dispensed units are not checked. The existing block at more than 3 times the need is unchanged and takes precedence.

**Thresholds:** `NHIS_OVERSUPPLY_WARNING_RATIO = 1.25` and `NHIS_OVERSUPPLY_WARNING_MIN_EXCESS = 3`, both named constants. They are a conservative first choice, not NHIA's published limits, and can be tuned once real warning counts are seen.

**Not changed:** which claims can be saved, served or exported; warnings do not block anything.

**Tests:** four new cases in `src/services/nhisService.test.js`.
