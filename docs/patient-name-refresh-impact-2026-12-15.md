# Patient name refresh from NHIA - impact note (2026-12-15)

## What changes
When a pharmacist presses Generate CCC on an NHIS claim and NHIA returns the member's name, HealthFlow now compares it with the saved patient name.

- Same words (any case or order): nothing happens.
- Names share at least one word (for example a corrected first name): the saved patient name is updated, an audit event `patient.name_corrected_from_nhia` is written, and the pharmacist sees a message.
- Names share no word: nothing is overwritten and the pharmacist is warned to check the selected patient.

## What does not change
- Earlier claims keep the name they were created with.
- No database change, no function deploy, no protected-baseline file touched.
- A failure to update the name never blocks the claim; it shows a warning.

## Rule
NHIS-011 in docs/production-business-rules.md.
