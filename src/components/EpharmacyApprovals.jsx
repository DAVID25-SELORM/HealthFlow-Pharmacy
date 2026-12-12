import { useCallback, useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { useNotification } from '../context/NotificationContext'
import { requestAppConfirmation, requestAppPrompt } from '../utils/appDialog'
import { listEpharmacyRegistrations, reviewEpharmacyRegistration } from '../services/tenantAdminService'
import './EpharmacyApprovals.css'

const STATUS_LABELS = {
  pending_review: 'Waiting for approval',
  registered: 'Approved',
  suspended: 'Suspended',
  not_registered: 'Not listed',
}

const DECISIONS = {
  pending_review: ['approve', 'reject', 'suspend'],
  registered: ['suspend'],
  suspended: ['approve'],
}

const DECISION_LABELS = { approve: 'Approve', reject: 'Reject', suspend: 'Suspend' }
const DECISION_DONE = { approve: 'approved', reject: 'rejected', suspend: 'suspended' }

const detailRows = (facility) => [
  ['Licence number', facility.license_number],
  ['E-pharmacy certificate', facility.epharmacy_certificate_number],
  ['Pharmacist in charge', facility.pharmacist_in_charge_name],
  ['Pharmacist registration no.', facility.pharmacist_in_charge_reg_no],
  ['Phone', facility.epharmacy_contact_phone || facility.phone],
  ['Email', facility.epharmacy_contact_email || facility.email],
  ['Location', [facility.city, facility.region].filter(Boolean).join(', ')],
]

// Platform administrators only: a pharmacy cannot make itself "licensed" for online selling.
export default function EpharmacyApprovals() {
  const { notify } = useNotification()
  const [registrations, setRegistrations] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [busyId, setBusyId] = useState('')

  const load = useCallback(async () => {
    try {
      setRegistrations(await listEpharmacyRegistrations())
    } catch (error) {
      notify(error.message || 'Unable to load e-pharmacy registrations.', 'error')
    } finally {
      setLoaded(true)
    }
  }, [notify])

  useEffect(() => { void load() }, [load])

  const review = async (facility, decision) => {
    let note = ''
    if (decision === 'reject' || decision === 'suspend') {
      const reason = await requestAppPrompt({
        title: `${DECISION_LABELS[decision]} ${facility.name}?`,
        message: decision === 'reject'
          ? 'The pharmacy will not be listed. Tell them why, then they can correct their details and ask again.'
          : 'The pharmacy and its medicines will disappear from the online shop and marketplace at once.',
        label: 'Reason (kept in the audit log)',
        required: true,
        multiline: true,
        confirmText: DECISION_LABELS[decision],
      })
      if (reason === null) return
      note = reason
    } else {
      const confirmed = await requestAppConfirmation({
        title: `Approve ${facility.name} for online selling?`,
        details: detailRows(facility).map(([label, value]) => ({ label, value: value || 'Not given' })),
        warning: 'Check the licence and certificate with the regulator first. Customers will see this pharmacy as licensed.',
        confirmText: 'Approve',
      })
      if (!confirmed) return
    }

    try {
      setBusyId(facility.id)
      await reviewEpharmacyRegistration({ organizationId: facility.id, decision, note })
      notify(`${facility.name} ${DECISION_DONE[decision]}.`, 'success')
      await load()
    } catch (error) {
      notify(error.message || 'Unable to save the decision.', 'error')
      await load()
    } finally {
      setBusyId('')
    }
  }

  if (!loaded || registrations.length === 0) return null

  const waiting = registrations.filter((facility) => facility.epharmacy_license_status === 'pending_review')

  return (
    <section className="epharmacy-approvals" aria-label="E-pharmacy registrations">
      <div className="epharmacy-approvals-heading">
        <ShieldCheck size={20} />
        <div>
          <h3>E-Pharmacy registrations</h3>
          <p>
            {waiting.length > 0
              ? `${waiting.length} pharmacy${waiting.length === 1 ? ' is' : 's are'} waiting for your approval before customers can see them.`
              : 'No pharmacy is waiting for approval.'}
          </p>
        </div>
      </div>
      <ul className="epharmacy-approvals-list">
        {registrations.map((facility) => {
          const status = facility.epharmacy_license_status || 'not_registered'
          return (
            <li key={facility.id} className={`epharmacy-approval ${status}`}>
              <div className="epharmacy-approval-main">
                <strong>{facility.name}</strong>
                <span className={`epharmacy-approval-status ${status}`}>{STATUS_LABELS[status] || status}</span>
                <dl>
                  {detailRows(facility).map(([label, value]) => (
                    <div key={label}><dt>{label}</dt><dd>{value || 'Not given'}</dd></div>
                  ))}
                </dl>
              </div>
              <div className="epharmacy-approval-actions">
                {(DECISIONS[status] || []).map((decision) => (
                  <button
                    key={decision}
                    type="button"
                    className={decision === 'approve' ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}
                    disabled={busyId === facility.id}
                    onClick={() => review(facility, decision)}
                  >
                    {status === 'suspended' && decision === 'approve' ? 'Reinstate' : DECISION_LABELS[decision]}
                  </button>
                ))}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
