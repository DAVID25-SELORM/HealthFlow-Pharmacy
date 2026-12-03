// NHIS-010: allowing an early refill while serving. The database decides who may approve and what an approval covers
// (see the approve_nhis_early_refill function); this file only decides what to say and when to offer the dialog.
import { isNhisEarlyRefillReleasableAlert } from './nhisEarlyRefillExportPolicy'

export const NHIS_EARLY_REFILL_APPROVER_ROLES = Object.freeze(['admin', 'pharmacist', 'claims_officer'])

// The values match the list the database accepts.
export const NHIS_EARLY_REFILL_REASONS = Object.freeze([
  { value: 'prescriber_requested', label: 'Prescriber asked for an early refill' },
  { value: 'review_date_moved', label: 'Review date brought forward' },
  { value: 'patient_travelling', label: 'Patient is travelling' },
  { value: 'dose_changed', label: 'Prescriber changed the dose' },
  { value: 'lost_or_damaged', label: 'Medicine lost or damaged' },
  { value: 'other', label: 'Other (write the reason)' },
])

export const NHIS_EARLY_REFILL_OTHER_NOTE_MIN_LENGTH = 5

// The coverage check returns at most this many warnings, so a full list may be hiding others.
const COVERAGE_CHECK_WARNING_LIMIT = 5

const OTHER_FACILITY_REASON = 'Previous supply was recorded by another participating facility.'

export const NHIS_EARLY_REFILL_MESSAGES = Object.freeze({
  incomplete: 'An early refill cannot be allowed here because an earlier supply of this medicine may be incomplete. Review that dispensing record first.',
  tooMany: 'An early refill cannot be allowed here because several earlier supplies overlap. Review the dispensing records first.',
  needsApprover: 'This is an early refill. A pharmacist, administrator or claims officer can allow it: they open the claim, edit this medicine, press Save Medicine, and choose the reason.',
  needsApproverAtTill: 'This is an early refill. A pharmacist, administrator or claims officer can complete this sale from their own sign-in. Or they can allow it on the NHIS page (new claim for this patient, add this medicine with the same date and quantity, choose the reason), and you then complete the sale again.',
  cancelled: 'The early refill was not allowed.',
})

export const canApproveNhisEarlyRefill = (role, assignedRoles = []) =>
  [role, ...(Array.isArray(assignedRoles) ? assignedRoles : [])]
    .some((candidate) => NHIS_EARLY_REFILL_APPROVER_ROLES.includes(String(candidate || '').trim().toLowerCase()))

export const isFromAnotherFacility = (alerts = []) =>
  alerts.some((alert) => Array.isArray(alert?.risk_reasons) && alert.risk_reasons.includes(OTHER_FACILITY_REASON))

// Whether these warnings are of the kind an approval can cover.
export const assessNhisEarlyRefillAlerts = (alerts = []) => {
  const list = Array.isArray(alerts) ? alerts : []
  if (!list.length || !list.every(isNhisEarlyRefillReleasableAlert)) {
    return { allowable: false, message: NHIS_EARLY_REFILL_MESSAGES.incomplete }
  }
  if (list.length >= COVERAGE_CHECK_WARNING_LIMIT) {
    return { allowable: false, message: NHIS_EARLY_REFILL_MESSAGES.tooMany }
  }
  return { allowable: true, message: '' }
}
