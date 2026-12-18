# Pharmacy name privacy in refill alerts - impact note (2026-12-18)

## What changes
A new tick-box, Settings > Pharmacy name privacy, "Keep my pharmacy name private in refill alerts". An admin or a pharmacist can change it, for NHIS pharmacies. It is off by default, so every pharmacy keeps today's behaviour until someone switches it on.

When either the pharmacy that served the patient, or the pharmacy now looking at the alert, has it on, the alert shows "Another participating HealthFlow facility" instead of the serving pharmacy's name. So a pharmacy that turns it on is hidden from others and also no longer sees their names.

## What does not change
- Medicines, dates, quantity, coverage, risk score and every early-refill blocking or approval rule.
- A pharmacy still sees its own supplies as its own.
- NHIS patients only; cash sales have no such check.
- NHIA credentials are not touched: the new server action changes one column only.

## Where it lives
- Database: `nhia_configuration.hide_facility_name_in_refill_alerts` (additive, default false); helper `nhis_facility_name_private(uuid)` (not callable from browsers); the two alert functions are patched in place, as the 2026-08-23 serving-facility change did. The patch stops with an error, changing nothing, if the live function text is not as expected.
- Server: `tier-access` action `set_facility_name_privacy` (admin or pharmacist) and the value returned with the NHIA settings.
- Screen: `FacilityNamePrivacySetting` card in Settings. One switch for the whole pharmacy (all branches).

## Not included
- The offline branch server does not get the setting yet; it needs a new offline release. The card is read-only there.
- Past claims or approvals that already stored the pharmacy name as text are not rewritten.

## Risk
A pharmacist can no longer see which pharmacy to call to verify a supply when either side is private. Every change is written to the activity log (`nhia.facility_name_privacy.changed`).

## Rollback
Switch the tick-box off, or revert the pull request. To restore the old alert text, re-apply the 2026-08-23 serving-facility migration logic. The column can stay.

## Rule
NHIS-013 in docs/production-business-rules.md.
