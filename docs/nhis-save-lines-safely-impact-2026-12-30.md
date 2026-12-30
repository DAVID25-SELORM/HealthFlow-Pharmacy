# NHIS claim save keeps the old medicines if the save fails - impact note (2026-12-30)

**File changed:** `src/services/nhisService.js` (`updateNhisClaim`, normal cloud save path).

**Before:** the claim header was updated, then the old medicine rows were deleted, the new ones inserted, the old service rows deleted and the new ones inserted, as separate database calls. If a later call failed (network drop, database error), the claim could be left with a new total but no medicines, and a later export would show missing medicines.

**After:** the current medicine and service rows and the current claim fields are read first. If replacing the lines fails, the old lines and old claim fields are put back and the user sees the real reason plus "The claim was left exactly as it was." If the put-back itself fails, the message says the claim could not be fully put back and to check it before exporting.

**Not changed:** what is saved when everything works, validation, the privileged-correction path (already one audited database step), the medicines-only serving path, the branch-server path, permissions and the database.

**Limit:** this is a put-back, not a single database transaction. If the connection is lost completely during both the save and the put-back, the claim can still be left incomplete; the message then tells the user to check it. A true all-or-nothing database function would need a migration and is a separate decision.

**Tests:** three new cases in `src/services/nhisService.test.js` (works as before; old lines and fields restored on failure; clear message when restore fails).
