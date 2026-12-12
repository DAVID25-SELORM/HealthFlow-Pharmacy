# Impact: e-pharmacy approval, payment wording and new-order alert (2026-12-12)

## Faults as read from the repository

1. Saving the e-pharmacy form made a pharmacy "registered" straight away from details it typed itself. Nobody at HealthFlow checked the licence or certificate before customers could see and order from it.
2. The customer shop offered "MoMo / Paystack / Card" although no payment is taken on the website.
3. Nothing told a pharmacist that an online order had arrived.

## Changes

- `tier-access` (`saveEpharmacyProfile`): asking to be listed now gives `pending_review`. An approved pharmacy stays approved unless the licence, certificate or pharmacist number changes. A suspended pharmacy cannot list itself again.
- `tenant-signup`: two platform-administrator actions, `list_epharmacy_registrations` and `review_epharmacy_registration` (approve, reject, suspend), each written to the audit log.
- Tenant Administration: a new list of e-pharmacy registrations with Approve / Reject / Suspend / Reinstate.
- Database: trigger `guard_epharmacy_registration_status` stops anyone but a platform administrator (or the server functions) changing `epharmacy_license_status`.
- Staff E-Pharmacy page: shows "Waiting for approval", and "Registered" only once approved.
- Customer shop: states plainly that no payment is taken online; payment choices now read as how the customer plans to pay the pharmacy.
- Notification bell: "New online orders" with the number waiting, linking to the Orders tab.

## Existing pharmacies

Nothing is changed for pharmacies already `registered`. Pharmacies with e-pharmacy on but not `registered` appear in the approvals list.

## Rules

EPHARM-002 and EPHARM-003 (new).

## Release

1. Apply `supabase/migrations/20261212100000_guard_epharmacy_registration_status.sql` and record it.
2. Merge, then deploy `tier-access` and `tenant-signup` from a freshly fetched `main`.

## Rollback

Redeploy the previous `tier-access` and `tenant-signup`, revert the screens, and drop the trigger `guard_epharmacy_registration_status` and its function.
