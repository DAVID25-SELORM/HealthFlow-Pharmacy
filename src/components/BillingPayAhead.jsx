import { useState } from 'react'

const money = value => `GHS ${Number(value || 0).toFixed(2)}`
const monthText = (year, monthIndex) => new Date(Date.UTC(year, monthIndex, 1)).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })

// Advance payment: one receipt for the next few months, before their invoices exist.
export default function BillingPayAhead({ facility, invoices, busy, error, onSave }) {
  const [months, setMonths] = useState('3')
  if (!facility?.amount) return null
  const last = invoices.filter(i => i.kind !== 'onboarding').map(i => i.period).sort().pop()
  const base = last ? new Date(`${last.slice(0, 7)}-01T00:00:00Z`) : new Date()
  const from = last ? [base.getUTCFullYear(), base.getUTCMonth() + 1] : [new Date().getUTCFullYear(), new Date().getUTCMonth()]
  const count = Number(months) || 0
  const end = new Date(Date.UTC(from[0], from[1] + count - 1, 1))
  return <details className="billing-plan">
    <summary>Pay ahead (months that have no invoice yet)</summary>
    <form className="billing-form" onSubmit={async e => {
      e.preventDefault()
      const form = new FormData(e.currentTarget)
      await onSave({ organization_id: facility.id, months: count, received_on: form.get('advance_received_on'), reference: form.get('reference'), note: form.get('note') })
    }}>
      <label>Months paid in advance<select value={months} onChange={e => setMonths(e.target.value)}>
        {Array.from({ length: 12 }, (_, n) => <option key={n + 1} value={n + 1}>{n + 1}</option>)}</select></label>
      <p className="billing-history-facility">These invoices will be created and marked paid: <strong>{monthText(from[0], from[1])}</strong> to <strong>{monthText(end.getUTCFullYear(), end.getUTCMonth())}</strong> ({count} month(s)). Advance total: <strong>{money(count * Number(facility.amount))}</strong> at {money(facility.amount)} a month.</p>
      <label>Date money was received<input name="advance_received_on" type="date" min="2000-01-01" max={new Date().toISOString().slice(0, 10)} required /></label>
      <label>Advance receipt or cheque number<input name="reference" minLength="4" maxLength="80" required /></label>
      <label>Verification note for the advance payment<input name="note" maxLength="500" placeholder="Payment method and verification evidence" required /></label>
      <label className="billing-confirm"><input type="checkbox" required />I verified that this advance payment was received and equals the total shown.</label>
      {error && <p role="alert">{error}</p>}
      <button className="billing-primary" disabled={busy || !count}>{busy ? 'Saving payment...' : `Save advance payment for ${count} month(s)`}</button>
    </form>
  </details>
}
