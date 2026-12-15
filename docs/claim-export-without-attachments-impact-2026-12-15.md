# Export claims without prescription files - impact note (2026-12-15)

## What changes
A new tick-box, Settings > Claim export, "Export claims without prescription files". An admin or a pharmacist can change it. It is off by default, so every pharmacy keeps today's behaviour until someone switches it on.

When it is on, a CLAIM-it CXF export:
- leaves the prescription files out of the file, and
- no longer blocks claims for a missing, wrongly classified or unverified prescription file.

## What does not change
- Direct submission to NHIA keeps its existing attachment rules.
- Saving or serving a claim keeps its existing attachment rules (this change is about the export only).
- The claims list still flags missing attachments as information.
- NHIA credentials are not touched: the new server action changes one column only.

## Where it lives
- Database: `nhia_configuration.export_without_prescription_attachments` (additive, default false).
- Server: `tier-access` action `set_claim_export_setting` (admin or pharmacist) and the value returned with the NHIA settings.
- Export code: `nhisService.js` (readiness, missing-file check, export payload).
- Screen: `ClaimExportSetting` card in the Facility group of Settings.
- One switch for the whole pharmacy (all branches).

## Not included
The offline branch server does not get the setting yet. It needs a new offline release, so offline exports keep today's behaviour and the card is read-only there.

## Risk
NHIA may reject claims that have no prescription file. The card says so. Every change is written to the activity log (`nhia.claim_export_setting.changed`).

## Rollback
Switch the tick-box off, or revert the pull request. The column can stay; it is harmless when off.

## Rule
NHIS-012 in docs/production-business-rules.md.
