# HealthFlow User Manual

**Version:** 1.1  
**Updated:** 1 July 2026  
**Audience:** Facility administrators, pharmacists, claims officers, dispensary staff,
cashiers, inventory staff, accounting staff, and supervisors.

## Review before consequential actions

HealthFlow shows a final review message before actions that materially change
clinical, financial, inventory, or fulfilment records. Read the identifiers,
amounts, status, and warning before selecting **OK**.

This review is used for claim approval/rejection, NHIS dispatch/direct serving/
submission/payment, purchase completion, refunds, inventory removal, cashbook
closure and adjustments, insurer payments, and e-pharmacy status changes.
Selecting **Cancel** leaves the record unchanged. Normal draft/detail saves
remain immediate so staff can continue work without unnecessary prompts.

## 1. Sign-in and roles

- Every staff member must use an individual account.
- The active role selector controls the work mode for staff with multiple roles.
- Administrators assign roles and additional privileges in **Settings > User
  Management**.
- Never share cloud passwords, administrator accounts, offline PINs, branch
  tokens, or NHIA credentials.
  New passwords (sign-up, reset and temporary staff passwords) must be at least 10 characters, not a common password such as "Password123", and not built from your email name. Passwords already in use keep working.

## 2. Dashboard and navigation

The sidebar exposes only modules allowed for the active role and facility
subscription. Use the search, filters, pagination controls, and sticky
previous/next controls instead of repeatedly scrolling long lists.

## 3. Inventory and POS

Inventory records batches, expiry dates, quantities, cost prices, selling
prices, NHIS codes, and facility-level restrictions. POS sales reduce inventory
and create auditable stock movements. NHIS claim serving is separate: it does
not require or change HealthFlow inventory stock.

Before using POS, enter the opening cash amount and select **Open Shift**.
Until a shift is open, medicine search, selection, patient linking, refunds,
and checkout remain locked. The Local Branch Server applies the same rule
during an internet outage and validates that the open shift belongs to the
signed-in staff member and assigned branch. Close the shift at handover or the
end of duty and record the counted cash.

When an administrator deletes an inventory item, HealthFlow archives it in
**Recycle Bin** and makes it inactive. Restore it from Recycle Bin when deletion
was accidental. Permanent deletion is an administrator-only action.

## 4. Patients and general insurance claims

Search before creating a patient to avoid duplicates. General insurance claims
remain in the **Claims** module. NHIA/NHIS medicine claims, CCC verification,
attachments, tariffs, and CLAIM-it operations remain in the **NHIS** module.

**Membership dates.** When a CCC is generated, NHIA may return the member's membership start and end dates. If the visit date falls outside them, HealthFlow shows a warning on the claim, on the screen where you confirm sending or serving it, and at the till. Check the membership before serving: NHIA may reject the claim as an inactive member. The warning does not block serving, and no warning appears when NHIA returned no dates or the code was typed by hand.

Select **View History** on a patient to see sales and claims with their medicine
lines. NHIS entries show prescribed quantity, served quantity, and serving
status. History is loaded only when opened so the main patient list remains
fast.

### Private insurance: insurers, billing and payments

**Set up insurers (Claims > Insurers).** The page lists HealthFlow's standard insurers and any you have added; use
*Find an insurer* to search. An insurer marked *Not set up* is covered at normal prices with no limit: click it and
press *Set up* to give it a limit or prices (its name is filled in for you). Click a set-up insurer and press
*Edit insurer* to change its limit. Use *Add insurer* only for an insurer that is not on the list. For each one you can enter a **per-visit limit**, the **visits allowed per month** (for example 2 or 3) and an **agreed price list**: type prices one at a time, or
**Import from Excel or CSV** (columns headed *Medicine* and *Price*; *Download template* gives an example). Choose
*Add to the current list* or *Replace the whole list*. Insurers you do not set up are covered at normal prices with
no limit. An insurer's name cannot be changed after it is added, because patients and claims use it; switch an old
one off instead.

**At the till.** Choose the patient and *Private Insurance*. The patient's bill is your normal selling price. The
insurer covers its agreed price where one is listed, otherwise the normal price, and the patient pays any
difference. If the insurer has a per-visit limit, it pays up to the limit and the patient pays the rest. If the insurer allows
only a few visits a month, the till counts the days this patient was already covered by that insurer this month
(two sales on one day are one visit). Once they have used every visit, the insurer covers nothing and the patient
pays the full bill; if the till cannot check (for example the internet is down) it says so and covers as normal,
so check before you sell. The till shows how the split was reached. You can still change the cover by hand; the claim records that it was changed.

**Billing (Claims > Insurance Billing).**

1. **To bill** lists every private insurance visit not yet billed, grouped by insurer. Filter by insurer and dates,
   open a visit with *Correct* to fix medicines, quantities or prices (this changes the bill only, not the sale).
2. *Prepare bill* puts all of that insurer's visits for a period on one bill (or tick visits and *Bill ticked*).
   The bill appears under **Bills to submit**, where you can still correct visits, add or take them off, or delete
   the draft.
3. Send the bill: *Print or save as PDF*, *Excel*, or *Table for insurer website* (copy and paste into the
   insurer's site). Then press *Submit bill* and record how and when it was sent. Its visits move to
   **Submitted claims** and can no longer be changed.
4. When the insurer replies, open the bill and *Record insurer response*: approve each visit (enter a lower amount
   for a partial approval) or reject it with the insurer's reason.
5. When the insurer pays, *Record payment* on the bill. The payment is spread over the approved visits, oldest
   first, and shows in Accounting. The bill shows *Settled* when nothing approved is still owed.

Billing needs an internet connection. Offline computers keep selling: their visits appear in To bill once they sync.

## 5. NHIS pharmacy workflow

Claims Officers have three distinct actions:

1. **Save Details** saves a draft without sending it to the dispensary.
2. **Send to Dispensary** sends the same claim to dispensary staff.
3. **Serve Directly** marks all entered medicine quantities fully served and
   moves the claim directly to **Served / Claim Ready**. It is available to
   pharmacists, Claims Officers and administrators in both pharmacies and hospitals.

An intake may be saved or sent with medicines, an attachment, both, or neither.
The claim displays **Incomplete Intake** until required information is added.

### Temporary hospital tariff coverage

Until NHIA supplies the remaining current facility-specific schedules,
HealthFlow uses the verified 617-item **FEB 2023 Private Primary Care Hospital
(Catering Exclusive)** schedule as the temporary price master when a hospital's
exact tariff set is unavailable. The application labels this fallback clearly.
Hospital provider-class, service-type, diagnosis, age-band, and clinical
controls still apply. When a matching approved tariff is loaded later,
HealthFlow automatically prefers that facility-specific set.
For pharmacy claims, a prescription attachment is mandatory before final
submission, even though it is not mandatory for initial saving or dispatch.

### Direct serving

- Available to an authorized Claims Officer or administrator.
- Requires at least one medicine with a positive prescribed quantity.
- Does not check, add, or deduct inventory stock.
- Does not wait for dispensary input and does not appear as dispensary work.
- Is recorded once with the staff member and timestamp.
- Claims Officer/admin may reopen the claim for corrections.
- Final submission remains blocked until mandatory patient, prescriber,
  authorization, attachment, and other readiness requirements are complete.

### Dispensary serving

Dispensary opens **Pending Serving** claims, records the actual served quantity and
status for each medicine, and saves the work for Claims Officer review. Partial,
unavailable, and not-served lines require the appropriate reason. Dispensary cannot
change claims already served directly by a Claims Officer.

### Existing claims

Existing claims retain their current status and data. Only claims using **Serve
Directly** receive the direct-serving marker. Ordinary pending claims continue
through dispensary; ordinary previously served claims retain the existing review/edit
window.

## 6. NHIS corrections, attachments, and deletion

Claims Officers can reopen their claim to add/correct medicines, attach the
prescription, or complete missing details without creating another claim.
Changes are audited and protected from stale simultaneous edits.

Deleted NHIS claims are archived in **Recycle Bin**, including claim, medicine,
and tariff-service snapshots. Administrators can restore or permanently delete
them. Prescription objects are retained while the claim is recoverable.

## 7. Reports and accounting

Use role-appropriate reports for sales, inventory, medicine consumption, NHIS
claims, Claims Officer activity, submissions, receivables, and audit review.
Accounting sales summaries are aggregated in PostgreSQL rather than downloading
every sale line to the browser.

## 8. Offline and facility LAN operation

The Local Branch Server supports local SQLite operation, synchronization, and
facility-wide LAN access.

- **Download and Install** in Offline Sync downloads the first-time HealthFlow
  workstation installer for a new computer. The installer sets up the local
  branch server, offline app, local database, service/startup entry, shortcut,
  local API token, and workstation connection pieces.
- **Download Setup Details** saves the facility/setup notes needed during
  installation and handover.
- **Branch Sync Setup** registers the facility machine for cloud sync and can
  generate the `BRANCH_SYNC_TOKEN` used by the local server after installation.
- The **Local Branch Token** saved in the browser is the local API access token
  used for protected calls to the branch server.
- **Check for Updates** and **Download Update** update an already installed and
  connected local branch server/offline app.

- **Staff sign in offline with the same email and password they use online.**
  Each time someone signs in online on a computer connected to the pharmacy's
  branch server, the server remembers their password; there is nothing extra
  for them to set up. A new staff member just signs in online once. If they
  change their password, it updates the next time they sign in online.
- Only a salted, slow scrypt hash is stored on the facility branch server,
  never the password itself, and it is tied to that server.
- An offline PIN (6–12 digits, set in Settings) is optional: it is a second way
  in that works from any authorized computer on that server.
- Creating new staff accounts still needs the internet.
- An administrator can turn offline sign-in with passwords off for the whole
  pharmacy (Settings > User Management > Offline sign-in with passwords).
- Five failed attempts lock access for 15 minutes.
- Every attempt is logged locally.
- Administrators can enable, reset, or revoke offline access. Turning a person's
  offline access off also removes their offline password.

Facility-wide access requires trusted HTTPS. Default certificate paths are:

```text
C:\HealthFlowLocal\certs\server.crt
C:\HealthFlowLocal\certs\server.key
```

When TLS is missing or invalid, the server reports **TLS Not Configured** and
uses local-only access. Workstations must use the administrator-generated,
single-use **Connect This Computer** bundle.

## 9. Administration

- Review staff roles and privileges monthly.
- Disable departing staff immediately.
- Review Recycle Bin, audit logs, failed sync events, backups, TLS status, and
  offline-login failures.
- Keep Supabase, payment, SMTP, NHIA, branch, and signing secrets out of the
  browser and repository.

## 10. Troubleshooting

| Situation | Action |
| --- | --- |
| Incomplete Intake | Reopen the same claim and complete missing information. |
| Pending Serving | dispensary has not completed serving. |
| Directly served claim appears to dispensary | Refresh after deployment; report if it remains editable. |
| Claim cannot be submitted | Resolve the readiness blockers, especially the pharmacy prescription attachment. |
| Browser says free up space | Free device/browser storage; this is a machine storage warning. |
| Offline login is locked | Wait 15 minutes or ask an administrator to reset/revoke access. |
| TLS Not Configured | Install a trusted certificate or use the automated facility installer. |
| Sync repeatedly fails | Preserve data, record the exact error, and contact support. |

## 11. Daily controls

- Confirm connectivity and branch-server status.
- Verify the active role before working.
- Search before creating patients or claims.
- Review incomplete claims and pending sync.
- Close cashier shifts and verify backups according to facility policy.
