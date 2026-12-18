import { useCallback, useState } from 'react'
import { supabase } from '../lib/supabase'
import { defaultRates, suggestPrice } from '../utils/facilityPricing'

const money = value => `GHS ${Number(value || 0).toFixed(2)}`
const rateFields = [
  ['base', 'Base charge (GHS)'], ['extraBranch', 'Each extra branch (GHS)'], ['staffIncluded', 'Staff included'],
  ['perExtraStaff', 'Each extra staff member (GHS)'], ['per100Sales', 'Per 100 sales in the month (GHS)'],
  ['per10Claims', 'Per 10 NHIS claims in the month (GHS)'], ['roundTo', 'Round up to nearest (GHS)']
]
const months = () => Array.from({ length: 12 }, (_, n) => {
  const d = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1 - n, 1))
  return { value: d.toISOString().slice(0, 10), text: d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) }
})

// Read-only: facility size for one month, beside what each pays now and a suggested charge.
export default function BillingUsage() {
  const list = months()
  const [month, setMonth] = useState(list[0].value)
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [rates, setRates] = useState(defaultRates)
  const load = useCallback(async chosen => {
    setError('')
    const { data, error: failure } = await supabase.rpc('platform_billing_usage', { p_data: { month: chosen } })
    if (failure) { setError(failure.message || 'Unable to load facility figures.'); return }
    setRows(data.facilities)
  }, [])
  return <details className="billing-plan" onToggle={e => { if (e.currentTarget.open && !rows) void load(month) }}>
    <summary>Facility size and suggested monthly charge</summary>
    <p className="billing-help">Read-only. Nothing here changes a facility's charge; set that in "Set a facility's monthly charge". The suggestion uses the rates below, which you can change.</p>
    <label>Month<select value={month} onChange={e => { setMonth(e.target.value); void load(e.target.value) }}>
      {list.map(m => <option key={m.value} value={m.value}>{m.text}</option>)}</select></label>
    <div className="billing-form">{rateFields.map(([key, text]) =>
      <label key={key}>{text}<input type="number" min="0" step="0.01" value={rates[key]} onChange={e => setRates({ ...rates, [key]: e.target.value })} /></label>)}
    </div>
    {error && <p role="alert">{error}</p>}
    {rows && <div className="billing-usage-scroll"><table className="billing-usage">
      <thead><tr><th>Facility</th><th>Branches</th><th>Staff</th><th>Sales</th><th>Sales value</th><th>NHIS claims</th><th>Claims value</th><th>Pays now</th><th>Suggested</th><th>Difference</th></tr></thead>
      <tbody>{rows.map(f => {
        const suggested = suggestPrice(f, rates)
        const difference = f.current_amount == null ? null : suggested - Number(f.current_amount)
        return <tr key={f.id}><td>{f.name}</td><td>{f.branches}</td><td>{f.staff}</td><td>{f.sales}</td><td>{money(f.sales_value)}</td>
          <td>{f.claims}</td><td>{money(f.claims_value)}</td><td>{f.current_amount == null ? 'Not set' : money(f.current_amount)}</td>
          <td><strong>{money(suggested)}</strong></td><td>{difference == null ? '-' : `${difference > 0 ? '+' : ''}${money(difference)}`}</td></tr>
      })}</tbody></table></div>}
  </details>
}
