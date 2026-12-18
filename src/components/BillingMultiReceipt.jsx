import { useState } from 'react'

const money = value => `GHS ${Number(value || 0).toFixed(2)}`
const label = invoice => (invoice.kind === 'onboarding' ? 'Onboarding fee' : invoice.period.slice(0, 7))

// One receipt, several unpaid months of the same facility, saved together or not at all.
export default function BillingMultiReceipt({ invoices, payments, busy, error, onSave }) {
  const waiting = new Set(payments.filter(p => p.status === 'pending').map(p => p.invoice_id))
  const unpaid = invoices.filter(i => !i.paid_at && !waiting.has(i.id)).sort((a, b) => a.due_on.localeCompare(b.due_on))
  const [picked, setPicked] = useState([])
  const chosen = unpaid.filter(i => picked.includes(i.id))
  const total = chosen.reduce((sum, i) => sum + Number(i.amount), 0)
  const toggle = id => setPicked(list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]))
  if (!unpaid.length) return null
  return <details className="billing-history" open>
    <summary>Record payment (tick the unpaid months it covers)</summary>
    <form className="billing-form" onSubmit={async e => {
      e.preventDefault()
      const form = new FormData(e.currentTarget)
      await onSave({ invoices: chosen.map(i => ({ invoice_id: i.id, expected_amount: i.amount })),
        received_on: form.get('received_on'), reference: form.get('reference'), note: form.get('note') })
      setPicked([])
    }}>
      <fieldset className="billing-month-picker"><legend>Unpaid months</legend>
        <button type="button" onClick={() => setPicked(picked.length === unpaid.length ? [] : unpaid.map(i => i.id))}>
          {picked.length === unpaid.length ? 'Clear all' : 'Tick all unpaid'}</button>
        {unpaid.map(i => <label key={i.id} className="billing-confirm">
          <input type="checkbox" checked={picked.includes(i.id)} onChange={() => toggle(i.id)} />{label(i)} - {money(i.amount)}</label>)}
      </fieldset>
      <p className="billing-history-facility">Combined total: <strong>{money(total)}</strong> for {chosen.length} invoice(s).</p>
      <label>Date money was received<input name="received_on" type="date" min="2000-01-01" max={new Date().toISOString().slice(0, 10)} required /></label>
      <label>One receipt or cheque number<input name="reference" minLength="4" maxLength="80" required /></label>
      <label>Verification note for this payment<input name="note" maxLength="500" placeholder="Payment method and verification evidence" required /></label>
      <label className="billing-confirm"><input type="checkbox" required />I verified that this payment was received and that it equals the total shown.</label>
      {error && <p role="alert">{error}</p>}
      <button className="billing-primary" disabled={busy || !chosen.length}>{busy ? 'Saving payment...' : `Save payment for ${chosen.length} invoice(s)`}</button>
    </form>
  </details>
}
