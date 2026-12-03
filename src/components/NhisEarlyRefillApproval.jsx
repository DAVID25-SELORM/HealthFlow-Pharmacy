import { useEffect, useId, useRef, useState } from 'react'
import { formatAppDate } from '../utils/date'
import {
  NHIS_EARLY_REFILL_OTHER_NOTE_MIN_LENGTH,
  NHIS_EARLY_REFILL_REASONS,
  isFromAnotherFacility,
} from '../utils/nhisEarlyRefillServing'
import './NhisEarlyRefillApproval.css'

const showDate = (value) => (value ? formatAppDate(value) : 'date not recorded')

const describeEarlierSupply = (alert) => {
  const remaining = Number(alert.remaining_days || 0)
  return [
    `Supplied ${showDate(alert.previous_dispensed_date)} at ${alert.source_label || 'another participating facility'}`,
    `covers until ${showDate(alert.coverage_end_date)}`,
    remaining > 0 ? `${remaining} day(s) left` : '',
  ].filter(Boolean).join(', ')
}

// The box where a pharmacist, administrator or claims officer allows an early refill.
const NhisEarlyRefillApproval = ({ supply, alerts, onApprove, onCancel }) => {
  const titleId = useId()
  const reasonRef = useRef(null)
  const [reasonCode, setReasonCode] = useState('')
  const [reasonNote, setReasonNote] = useState('')
  const [prescriberConfirmed, setPrescriberConfirmed] = useState(false)
  const [problem, setProblem] = useState('')
  const [saving, setSaving] = useState(false)
  const otherFacility = isFromAnotherFacility(alerts)
  const noteRequired = reasonCode === 'other'

  useEffect(() => { reasonRef.current?.focus() }, [])

  const submit = async (event) => {
    event.preventDefault()
    if (saving) return
    if (!reasonCode) {
      setProblem('Choose the reason.')
      return
    }
    if (noteRequired && reasonNote.trim().length < NHIS_EARLY_REFILL_OTHER_NOTE_MIN_LENGTH) {
      setProblem('Write the reason.')
      return
    }
    if (otherFacility && !prescriberConfirmed) {
      setProblem('Tick the box to confirm that the prescriber asked for this early refill.')
      return
    }
    setProblem('')
    setSaving(true)
    try {
      await onApprove({ reasonCode, reasonNote, prescriberConfirmed: otherFacility && prescriberConfirmed })
    } catch (error) {
      setProblem(error?.message || 'The early refill could not be allowed. Try again.')
      setSaving(false)
    }
  }

  return (
    <div className="early-refill-overlay">
      <form
        className="early-refill"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={submit}
        onKeyDown={(event) => { if (event.key === 'Escape' && !saving) onCancel() }}
        noValidate
      >
        <header className="early-refill__header">
          <h2 id={titleId}>Allow an early refill?</h2>
          <p>
            <strong>{supply.medicineDescription || supply.medicineCode}</strong>
            {`: quantity ${supply.quantity}, to be served ${showDate(supply.dispensingDate)}`}
          </p>
        </header>

        <div className="early-refill__body">
          <p>The patient still has medicine from before:</p>
          <ul className="early-refill__supplies">
            {alerts.map((alert, index) => (
              <li key={`${alert.medicine_code}-${alert.previous_dispensed_date}-${index}`}>
                {alert.medicine_description && <strong>{alert.medicine_description}. </strong>}
                {describeEarlierSupply(alert)}
              </li>
            ))}
          </ul>

          {otherFacility && (
            <div className="early-refill__other">
              <p><strong>Another pharmacy supplied this medicine.</strong></p>
              <label>
                <input
                  type="checkbox"
                  checked={prescriberConfirmed}
                  onChange={(event) => { setPrescriberConfirmed(event.target.checked); setProblem('') }}
                />
                <span>I confirm the prescriber asked for this early refill.</span>
              </label>
            </div>
          )}

          <label className="early-refill__field">
            <span>Reason</span>
            <select
              ref={reasonRef}
              className="form-input"
              value={reasonCode}
              onChange={(event) => { setReasonCode(event.target.value); setProblem('') }}
              required
            >
              <option value="">Choose a reason</option>
              {NHIS_EARLY_REFILL_REASONS.map((reason) => (
                <option key={reason.value} value={reason.value}>{reason.label}</option>
              ))}
            </select>
          </label>

          <label className="early-refill__field">
            <span>{noteRequired ? 'Write the reason' : 'Note (optional)'}</span>
            <textarea
              className="form-input"
              rows={2}
              maxLength={500}
              value={reasonNote}
              onChange={(event) => { setReasonNote(event.target.value); setProblem('') }}
              aria-required={noteRequired}
            />
          </label>

          <p className="early-refill__small">
            Your name, role and reason are recorded. This allows this medicine for this patient only. NHIA may still
            reject the claim.
          </p>
        </div>

        <footer className="early-refill__footer">
          {/* Beside the buttons, so it is seen even when the box above has to scroll. */}
          {problem && <p className="early-refill__problem" role="alert">{problem}</p>}
          <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={saving}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Allow early refill'}
          </button>
        </footer>
      </form>
    </div>
  )
}

export default NhisEarlyRefillApproval
