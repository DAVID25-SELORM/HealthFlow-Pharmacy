import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  CheckCircle2,
  ClipboardCopy,
  FileSpreadsheet,
  Pencil,
  Plus,
  Printer,
  ReceiptText,
  RefreshCw,
  Send,
  Trash2,
  Wallet,
  X,
} from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import { useTenant } from '../context/TenantContext'
import { dispatchHealthflowDataChanged } from '../lib/appEvents'
import {
  addClaimsToInsuranceBill,
  correctBillingClaim,
  createInsuranceBill,
  deleteInsuranceBill,
  getInsuranceBillingWorkspace,
  recordInsuranceBillPayment,
  recordInsuranceBillResponse,
  removeClaimFromInsuranceBill,
  submitInsuranceBill,
} from '../services/insuranceService'
import {
  billFileName,
  buildBillPrintHtml,
  buildBillWorkbook,
  buildPortalText,
  claimOutstanding,
  claimPaidAmount,
  formatMoney,
  groupToBillByInsurer,
  summarizeBill,
} from '../utils/insuranceBillSummary'
import { saveExcelFile } from '../utils/saveExcelFile'
import { confirmAction } from '../utils/actionConfirmation'
import { formatAppDate, formatAppDateKey } from '../utils/date'
import UpgradeGate from '../components/UpgradeGate'
import './InsuranceBilling.css'

const TABS = [
  { id: 'to-bill', label: 'To bill' },
  { id: 'drafts', label: 'Bills to submit' },
  { id: 'submitted', label: 'Submitted claims' },
]

const SUBMISSION_METHODS = [
  { value: 'printed', label: 'Printed and delivered' },
  { value: 'email', label: 'Emailed (PDF)' },
  { value: 'excel', label: 'Excel sent' },
  { value: 'portal', label: "Entered on the insurer's website" },
  { value: 'other', label: 'Other' },
]

const PAYMENT_METHODS = [
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'mobile_money', label: 'Mobile Money' },
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'other', label: 'Other' },
]

const medicinesSummary = (claim) =>
  (claim.claim_items || []).map((item) => `${item.drug_name} × ${Number(item.quantity || 0)}`).join(', ') || 'No medicines recorded'

const decisionLabel = (claim) => {
  if (claim.claim_status === 'approved') {
    return Number(claim.approval_amount) < Number(claim.total_amount) - 0.004 ? 'Partly approved' : 'Approved'
  }
  if (claim.claim_status === 'rejected') return 'Rejected'
  return 'Awaiting'
}

const firstOfMonth = () => `${formatAppDateKey().slice(0, 7)}-01`

const printHtml = (html) => {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' })
  frame.srcdoc = html
  frame.onload = () => {
    frame.contentWindow?.focus()
    frame.contentWindow?.print()
    setTimeout(() => frame.remove(), 60_000)
  }
  document.body.appendChild(frame)
}

const Modal = ({ title, onClose, children, wide = false }) => (
  <div className="modal-overlay" onClick={onClose}>
    <div className={`modal-content${wide ? ' wide' : ''}`} onClick={(event) => event.stopPropagation()}>
      <div className="modal-header">
        <h2>{title}</h2>
        <button className="close-btn" type="button" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      {children}
    </div>
  </div>
)

const InsuranceBilling = () => {
  const { organization, branch } = useAuth()
  const { canUseClaims, tierLimits } = useTenant()
  const { notify } = useNotification()
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = TABS.some((item) => item.id === searchParams.get('tab')) ? searchParams.get('tab') : 'to-bill'

  const [toBill, setToBill] = useState([])
  const [bills, setBills] = useState([])
  const [billLimit, setBillLimit] = useState(300)
  const [hasMoreBills, setHasMoreBills] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [insurerFilter, setInsurerFilter] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [selectedClaimIds, setSelectedClaimIds] = useState(new Set())
  const [prepare, setPrepare] = useState(null)
  const [openBillId, setOpenBillId] = useState(searchParams.get('bill') || '')
  const [correcting, setCorrecting] = useState(null)
  const [submitting, setSubmitting] = useState(null)
  const [responding, setResponding] = useState(null)
  const [paying, setPaying] = useState(null)
  const [portal, setPortal] = useState(null)
  const [adding, setAdding] = useState(null)

  const pharmacy = {
    name: organization?.name || '',
    address: organization?.address || branch?.address || '',
    phone: organization?.phone || branch?.phone || '',
    email: organization?.email || '',
  }

  const load = async (limit = billLimit) => {
    setLoading(true)
    setError('')
    try {
      const workspace = await getInsuranceBillingWorkspace({ billLimit: limit })
      setToBill(workspace.toBill)
      setBills(workspace.bills)
      setHasMoreBills(workspace.hasMoreBills)
      setSelectedClaimIds((current) => new Set([...current].filter((id) => workspace.toBill.some((claim) => claim.id === id))))
    } catch (loadError) {
      setError(loadError.message || 'Unable to load insurance billing.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (canUseClaims && tierLimits?.hasClaims !== false) void load()
    else setLoading(false)
  }, [canUseClaims, tierLimits?.hasClaims])

  const setTab = (next) => {
    const params = new URLSearchParams(searchParams)
    if (next === 'to-bill') params.delete('tab')
    else params.set('tab', next)
    setSearchParams(params, { replace: true })
  }

  const openBill = (billId) => {
    setOpenBillId(billId)
    const params = new URLSearchParams(searchParams)
    if (billId) params.set('bill', billId)
    else params.delete('bill')
    setSearchParams(params, { replace: true })
  }

  const run = async (work, successMessage) => {
    setBusy(true)
    setError('')
    try {
      const result = await work()
      if (successMessage) notify(typeof successMessage === 'function' ? successMessage(result) : successMessage, 'success')
      await load()
      dispatchHealthflowDataChanged()
      return result
    } catch (actionError) {
      setError(actionError.message || 'That step could not be completed.')
      return null
    } finally {
      setBusy(false)
    }
  }

  const visibleToBill = useMemo(() => toBill.filter((claim) => {
    if (insurerFilter && claim.insurance_provider.trim().toLowerCase().replace(/\s+/g, ' ') !== insurerFilter) return false
    if (dateFrom && claim.service_date < dateFrom) return false
    if (dateTo && claim.service_date > dateTo) return false
    return true
  }), [toBill, insurerFilter, dateFrom, dateTo])

  const insurerGroups = useMemo(() => groupToBillByInsurer(toBill), [toBill])
  const visibleGroups = useMemo(() => groupToBillByInsurer(visibleToBill), [visibleToBill])
  const draftBills = bills.filter((bill) => bill.status === 'draft')
  const sentBills = bills.filter((bill) => bill.status !== 'draft')
  const openBillRecord = bills.find((bill) => bill.id === openBillId) || null

  const selectedInVisible = visibleToBill.filter((claim) => selectedClaimIds.has(claim.id))
  const toggleClaim = (claimId) => setSelectedClaimIds((current) => {
    const next = new Set(current)
    if (next.has(claimId)) next.delete(claimId)
    else next.add(claimId)
    return next
  })

  const startPrepare = (group, onlySelected = false) => {
    const chosen = onlySelected ? group.claims.filter((claim) => selectedClaimIds.has(claim.id)) : group.claims
    const dates = chosen.map((claim) => claim.service_date).sort()
    setPrepare({
      insurer: group.insurer,
      periodStart: dateFrom || dates[0] || firstOfMonth(),
      periodEnd: dateTo || dates[dates.length - 1] || formatAppDateKey(),
      onlySelected,
      claimIds: onlySelected ? chosen.map((claim) => claim.id) : null,
      notes: '',
    })
  }

  const prepareCount = prepare
    ? (prepare.claimIds
        ? prepare.claimIds.length
        : toBill.filter((claim) =>
          claim.insurance_provider.trim().toLowerCase().replace(/\s+/g, ' ') === prepare.insurer.trim().toLowerCase().replace(/\s+/g, ' ') &&
          claim.service_date >= prepare.periodStart && claim.service_date <= prepare.periodEnd).length)
    : 0

  const confirmPrepare = async (event) => {
    event.preventDefault()
    const result = await run(
      () => createInsuranceBill({
        insuranceProvider: prepare.insurer,
        periodStart: prepare.periodStart,
        periodEnd: prepare.periodEnd,
        claimIds: prepare.claimIds,
        notes: prepare.notes,
      }),
      (created) => `Bill ${created?.bill_number} prepared with ${created?.claim_count} visit${created?.claim_count === 1 ? '' : 's'}.`
    )
    if (result?.bill_id) {
      setPrepare(null)
      setSelectedClaimIds(new Set())
      setTab('drafts')
      openBill(result.bill_id)
    }
  }

  const downloadExcel = async (bill) => {
    try {
      await saveExcelFile(buildBillWorkbook(bill, pharmacy), { fontFamily: 'Calibri', fontSize: 11 }, billFileName(bill, 'xlsx'))
    } catch (excelError) {
      setError(excelError.message || 'Unable to make the Excel file.')
    }
  }

  const removeVisit = async (bill, claim) => {
    if (!(await confirmAction({
      title: 'Take this visit off the bill?',
      details: [
        { label: 'Bill', value: bill.bill_number },
        { label: 'Patient', value: claim.patient_name },
        { label: 'Amount', value: formatMoney(claim.total_amount) },
      ],
      warning: 'The visit goes back to "To bill" so it can go on a later bill.',
      confirmText: 'take it off the bill',
    }))) return
    await run(() => removeClaimFromInsuranceBill({ billId: bill.id, claimId: claim.id, billNumber: bill.bill_number, claimNumber: claim.claim_number }), 'Visit taken off the bill.')
  }

  const removeBill = async (bill) => {
    if (!(await confirmAction({
      title: 'Delete this draft bill?',
      details: [
        { label: 'Bill', value: bill.bill_number },
        { label: 'Insurer', value: bill.insurance_provider },
        { label: 'Visits', value: String(bill.claims?.length || 0) },
      ],
      warning: 'Its visits go back to "To bill". Nothing has been sent to the insurer.',
      confirmText: 'delete this draft bill',
    }))) return
    const result = await run(() => deleteInsuranceBill({ billId: bill.id, billNumber: bill.bill_number }), 'Draft bill deleted.')
    if (result) openBill('')
  }

  if (!canUseClaims || tierLimits?.hasClaims === false) {
    return <UpgradeGate locked feature="Insurance Billing" requiredTier="module"><div /></UpgradeGate>
  }

  return (
    <div className="insurance-page">
      <div className="page-header">
        <div>
          <h1>Insurance Billing</h1>
          <p>Bill private insurers for the patients you have served, submit the bills, and record what they approve and pay.</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-outline" type="button" onClick={() => void load()} disabled={loading || busy}>
            <RefreshCw size={16} /> Refresh
          </button>
        </div>
      </div>

      {error && <div className="insurance-alert">{error}</div>}

      <div className="insurance-tabs" role="tablist">
        {TABS.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'active' : ''} onClick={() => setTab(item.id)}>
            {item.label}
            <span className="count">
              {item.id === 'to-bill' ? toBill.length : item.id === 'drafts' ? draftBills.length : sentBills.length}
            </span>
          </button>
        ))}
      </div>

      {loading ? (
        <div className="insurance-empty">Loading insurance billing…</div>
      ) : tab === 'to-bill' ? (
        <>
          <div className="insurance-filters">
            <label>
              Insurer
              <select value={insurerFilter} onChange={(event) => setInsurerFilter(event.target.value)}>
                <option value="">All insurers</option>
                {insurerGroups.map((group) => <option key={group.key} value={group.key}>{group.insurer}</option>)}
              </select>
            </label>
            <label>
              Served from
              <input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} />
            </label>
            <label>
              Served to
              <input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} />
            </label>
            {(insurerFilter || dateFrom || dateTo) && (
              <button className="btn btn-outline" type="button" onClick={() => { setInsurerFilter(''); setDateFrom(''); setDateTo('') }}>Clear filters</button>
            )}
          </div>

          {visibleGroups.length === 0 ? (
            <div className="insurance-empty">
              {toBill.length ? 'No visits match these filters.' : 'Every private insurance visit has been billed. New ones appear here after each Private Insurance sale.'}
            </div>
          ) : (
            <div className="insurance-cards">
              {visibleGroups.map((group) => {
                const ticked = group.claims.filter((claim) => selectedClaimIds.has(claim.id))
                return (
                  <div key={group.key} className="insurance-card">
                    <h3>{group.insurer}</h3>
                    <div className="figure">{formatMoney(group.total)}</div>
                    <div className="muted">
                      {group.claims.length} visit{group.claims.length === 1 ? '' : 's'} · {formatAppDate(group.firstDate)} – {formatAppDate(group.lastDate)}
                    </div>
                    <div className="insurance-row-actions">
                      <button className="btn btn-primary btn-sm" type="button" onClick={() => startPrepare(group)} disabled={busy}>
                        <ReceiptText size={14} /> Prepare bill
                      </button>
                      {ticked.length > 0 && (
                        <button className="btn btn-outline btn-sm" type="button" onClick={() => startPrepare(group, true)} disabled={busy}>
                          Bill {ticked.length} ticked
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {visibleToBill.length > 0 && (
            <div className="insurance-table-wrap">
              <table className="insurance-table">
                <thead>
                  <tr>
                    <th aria-label="Select" />
                    <th>Served</th>
                    <th>Patient</th>
                    <th>Insurer</th>
                    <th>Medicines</th>
                    <th className="num">Insurer pays</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {visibleToBill.map((claim) => (
                    <tr key={claim.id}>
                      <td><input type="checkbox" checked={selectedClaimIds.has(claim.id)} onChange={() => toggleClaim(claim.id)} aria-label={`Select ${claim.patient_name}`} /></td>
                      <td>{formatAppDate(claim.service_date)}<div className="lines">{claim.claim_number}</div></td>
                      <td>{claim.patient_name}<div className="lines">{claim.insurance_id}{claim.patients?.phone ? ` · ${claim.patients.phone}` : ''}</div></td>
                      <td>{claim.insurance_provider}{claim.branches?.name ? <div className="lines">{claim.branches.name}</div> : null}</td>
                      <td><div className="lines">{medicinesSummary(claim)}</div></td>
                      <td className="num">{formatMoney(claim.total_amount)}</td>
                      <td className="num">
                        <button className="btn btn-outline btn-sm" type="button" title="Correct this visit" onClick={() => setCorrecting(claim)} disabled={busy}>
                          <Pencil size={14} /> Correct
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan="5">{visibleToBill.length} visits{selectedInVisible.length ? ` · ${selectedInVisible.length} ticked` : ''}</td>
                    <td className="num">{formatMoney(visibleToBill.reduce((sum, claim) => sum + Number(claim.total_amount || 0), 0))}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>
      ) : (
        <BillList
          bills={tab === 'drafts' ? draftBills : sentBills}
          emptyText={tab === 'drafts' ? 'No bills waiting to be submitted. Prepare one from "To bill".' : 'No bills have been submitted yet.'}
          onOpen={openBill}
        />
      )}
      {tab !== 'to-bill' && hasMoreBills && (
        <div className="insurance-more">
          <p>Showing the newest {bills.length} bills. Older bills are not shown yet.</p>
          <button
            type="button"
            className="btn btn-outline"
            disabled={loading}
            onClick={() => {
              const next = billLimit + 300
              setBillLimit(next)
              void load(next)
            }}
          >
            Show older bills
          </button>
        </div>
      )}

      {prepare && (
        <Modal title={`Prepare bill for ${prepare.insurer}`} onClose={() => setPrepare(null)}>
          <form className="insurance-form" onSubmit={confirmPrepare}>
            <label>
              Period from
              <input type="date" value={prepare.periodStart} max={prepare.periodEnd} onChange={(event) => setPrepare((current) => ({ ...current, periodStart: event.target.value }))} required />
            </label>
            <label>
              Period to
              <input type="date" value={prepare.periodEnd} min={prepare.periodStart} onChange={(event) => setPrepare((current) => ({ ...current, periodEnd: event.target.value }))} required />
            </label>
            <label className="wide">
              Notes on the bill (optional)
              <input value={prepare.notes} onChange={(event) => setPrepare((current) => ({ ...current, notes: event.target.value }))} />
            </label>
            <div className="insurance-note wide">
              {prepare.onlySelected
                ? `The ${prepareCount} ticked visit${prepareCount === 1 ? '' : 's'} will go on this bill.`
                : `${prepareCount} visit${prepareCount === 1 ? '' : 's'} served in this period ${prepareCount === 1 ? 'is' : 'are'} waiting to be billed and will go on this bill.`}
              {' '}You can still correct visits, add or take them off before submitting.
            </div>
            <div className="insurance-modal-actions wide">
              <button className="btn btn-outline" type="button" onClick={() => setPrepare(null)}>Cancel</button>
              <button className="btn btn-primary" type="submit" disabled={busy || prepareCount === 0}>{busy ? 'Preparing…' : 'Prepare bill'}</button>
            </div>
          </form>
        </Modal>
      )}

      {openBillRecord && (
        <BillDetail
          bill={openBillRecord}
          busy={busy}
          canAddVisits={toBill.some((claim) =>
            claim.insurance_provider.trim().toLowerCase() === openBillRecord.insurance_provider.trim().toLowerCase() &&
            claim.service_date >= openBillRecord.period_start && claim.service_date <= openBillRecord.period_end)}
          onClose={() => openBill('')}
          onPrint={() => printHtml(buildBillPrintHtml(openBillRecord, pharmacy))}
          onExcel={() => void downloadExcel(openBillRecord)}
          onPortal={() => setPortal(openBillRecord)}
          onCorrect={(claim) => setCorrecting(claim)}
          onRemove={(claim) => void removeVisit(openBillRecord, claim)}
          onDelete={() => void removeBill(openBillRecord)}
          onSubmit={() => setSubmitting({ bill: openBillRecord, method: 'printed', reference: '', submittedOn: formatAppDateKey() })}
          onRespond={() => setResponding({
            bill: openBillRecord,
            rows: Object.fromEntries(summarizeBill(openBillRecord).claims
              .filter((claim) => claimPaidAmount(claim) === 0 || claim.claim_status === 'approved')
              .map((claim) => [claim.id, {
                outcome: claim.claim_status === 'rejected' ? 'rejected' : claim.claim_status === 'approved' ? 'approved' : '',
                amount: String(claim.claim_status === 'approved' ? claim.approval_amount : claim.total_amount),
                reason: claim.rejection_reason || '',
              }])),
          })}
          onPay={() => {
            const summary = summarizeBill(openBillRecord)
            setPaying({ bill: openBillRecord, amount: summary.outstanding.toFixed(2), paymentDate: formatAppDateKey(), method: 'bank_transfer', reference: '', notes: '' })
          }}
          onAddVisits={() => setAdding({ bill: openBillRecord, ids: new Set() })}
        />
      )}

      {adding && (
        <Modal title={`Add visits to ${adding.bill.bill_number}`} onClose={() => setAdding(null)}>
          <AddVisitsList
            bill={adding.bill}
            toBill={toBill}
            selected={adding.ids}
            onToggle={(id) => setAdding((current) => {
              const ids = new Set(current.ids)
              if (ids.has(id)) ids.delete(id)
              else ids.add(id)
              return { ...current, ids }
            })}
          />
          <div className="insurance-modal-actions">
            <button className="btn btn-outline" type="button" onClick={() => setAdding(null)}>Cancel</button>
            <button
              className="btn btn-primary"
              type="button"
              disabled={busy || adding.ids.size === 0}
              onClick={async () => {
                const result = await run(() => addClaimsToInsuranceBill({ billId: adding.bill.id, claimIds: [...adding.ids], billNumber: adding.bill.bill_number }), 'Visits added to the bill.')
                if (result) setAdding(null)
              }}
            >
              Add {adding.ids.size || ''} visit{adding.ids.size === 1 ? '' : 's'}
            </button>
          </div>
        </Modal>
      )}

      {correcting && (
        <CorrectVisit
          claim={correcting}
          busy={busy}
          onClose={() => setCorrecting(null)}
          onSave={async (changes) => {
            const result = await run(() => correctBillingClaim(correcting, changes), `Visit ${correcting.claim_number} corrected.`)
            if (result) setCorrecting(null)
          }}
        />
      )}

      {submitting && (
        <Modal title={`Submit ${submitting.bill.bill_number} to ${submitting.bill.insurance_provider}`} onClose={() => setSubmitting(null)}>
          <form
            className="insurance-form"
            onSubmit={async (event) => {
              event.preventDefault()
              const result = await run(() => submitInsuranceBill({
                billId: submitting.bill.id,
                method: submitting.method,
                reference: submitting.reference,
                submittedOn: submitting.submittedOn,
                billNumber: submitting.bill.bill_number,
              }), `Bill ${submitting.bill.bill_number} marked as submitted.`)
              if (result) {
                setSubmitting(null)
                setTab('submitted')
              }
            }}
          >
            <div className="insurance-note wide">
              Send the bill to the insurer first (print, email the PDF or Excel, or enter it on their website), then record it here.
              After this, its visits move to Submitted claims and can no longer be changed.
            </div>
            <label>
              How it was sent
              <select value={submitting.method} onChange={(event) => setSubmitting((current) => ({ ...current, method: event.target.value }))}>
                {SUBMISSION_METHODS.map((method) => <option key={method.value} value={method.value}>{method.label}</option>)}
              </select>
            </label>
            <label>
              Date sent
              <input type="date" max={formatAppDateKey()} value={submitting.submittedOn} onChange={(event) => setSubmitting((current) => ({ ...current, submittedOn: event.target.value }))} required />
            </label>
            <label className="wide">
              Insurer&apos;s reference or receipt number (optional)
              <input value={submitting.reference} onChange={(event) => setSubmitting((current) => ({ ...current, reference: event.target.value }))} />
            </label>
            <div className="insurance-modal-actions wide">
              <button className="btn btn-outline" type="button" onClick={() => setSubmitting(null)}>Cancel</button>
              <button className="btn btn-primary" type="submit" disabled={busy}><Send size={16} /> Mark as submitted</button>
            </div>
          </form>
        </Modal>
      )}

      {responding && (
        <ResponseForm
          state={responding}
          busy={busy}
          onChange={(claimId, patch) => setResponding((current) => ({
            ...current,
            rows: { ...current.rows, [claimId]: { ...current.rows[claimId], ...patch } },
          }))}
          onApproveAll={() => setResponding((current) => ({
            ...current,
            rows: Object.fromEntries(Object.entries(current.rows).map(([id, row]) => {
              const claim = current.bill.claims.find((item) => item.id === id)
              return [id, row.outcome ? row : { ...row, outcome: 'approved', amount: String(claim?.total_amount ?? row.amount) }]
            })),
          }))}
          onClose={() => setResponding(null)}
          onSave={async () => {
            const responses = Object.entries(responding.rows)
              .filter(([, row]) => row.outcome)
              .map(([claimId, row]) => row.outcome === 'approved'
                ? { claimId, outcome: 'approved', approvedAmount: Number(row.amount) }
                : { claimId, outcome: 'rejected', reason: row.reason })
            if (!responses.length) {
              setError('Choose Approved or Rejected for at least one visit.')
              return
            }
            const result = await run(() => recordInsuranceBillResponse({ billId: responding.bill.id, responses, billNumber: responding.bill.bill_number }), 'Insurer response recorded.')
            if (result) setResponding(null)
          }}
        />
      )}

      {paying && (
        <Modal title={`Payment from ${paying.bill.insurance_provider} for ${paying.bill.bill_number}`} onClose={() => setPaying(null)}>
          <form
            className="insurance-form"
            onSubmit={async (event) => {
              event.preventDefault()
              const result = await run(() => recordInsuranceBillPayment({
                billId: paying.bill.id,
                amount: Number(paying.amount),
                paymentDate: paying.paymentDate,
                method: paying.method,
                reference: paying.reference,
                notes: paying.notes,
                billNumber: paying.bill.bill_number,
              }), (saved) => (saved?.closed ? `Payment recorded. Bill ${paying.bill.bill_number} is fully settled.` : 'Payment recorded.'))
              if (result) setPaying(null)
            }}
          >
            <div className="insurance-note wide">
              Still owed on this bill: <strong>{formatMoney(summarizeBill(paying.bill).outstanding)}</strong>. The payment is spread over the
              approved visits, oldest first.
            </div>
            <label>
              Amount paid (GHS)
              <input type="number" min="0.01" step="0.01" value={paying.amount} onChange={(event) => setPaying((current) => ({ ...current, amount: event.target.value }))} required />
            </label>
            <label>
              Date received
              <input type="date" max={formatAppDateKey()} value={paying.paymentDate} onChange={(event) => setPaying((current) => ({ ...current, paymentDate: event.target.value }))} required />
            </label>
            <label>
              Paid by
              <select value={paying.method} onChange={(event) => setPaying((current) => ({ ...current, method: event.target.value }))}>
                {PAYMENT_METHODS.map((method) => <option key={method.value} value={method.value}>{method.label}</option>)}
              </select>
            </label>
            <label>
              Reference (optional)
              <input value={paying.reference} onChange={(event) => setPaying((current) => ({ ...current, reference: event.target.value }))} placeholder="Transfer or cheque number" />
            </label>
            <label className="wide">
              Notes (optional)
              <input value={paying.notes} onChange={(event) => setPaying((current) => ({ ...current, notes: event.target.value }))} />
            </label>
            <div className="insurance-modal-actions wide">
              <button className="btn btn-outline" type="button" onClick={() => setPaying(null)}>Cancel</button>
              <button className="btn btn-primary" type="submit" disabled={busy}><Wallet size={16} /> Record payment</button>
            </div>
          </form>
        </Modal>
      )}

      {portal && (
        <Modal title={`Table for ${portal.insurance_provider}'s website`} onClose={() => setPortal(null)} wide>
          <p className="muted">
            One row per medicine, separated by tabs. Copy it into the insurer&apos;s website or upload form, or paste it into a spreadsheet.
          </p>
          <textarea className="insurance-portal-text" readOnly value={buildPortalText(portal)} onFocus={(event) => event.target.select()} />
          <div className="insurance-modal-actions">
            <button
              className="btn btn-primary"
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(buildPortalText(portal))
                  notify('Table copied.', 'success')
                } catch {
                  notify('Copy was blocked. Select the table and copy it with Ctrl+C.', 'warning')
                }
              }}
            >
              <ClipboardCopy size={16} /> Copy table
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

const BillList = ({ bills, emptyText, onOpen }) => {
  if (!bills.length) return <div className="insurance-empty">{emptyText}</div>
  return (
    <div className="insurance-table-wrap">
      <table className="insurance-table">
        <thead>
          <tr>
            <th>Bill</th>
            <th>Insurer</th>
            <th>Period</th>
            <th className="num">Visits</th>
            <th className="num">Billed</th>
            <th className="num">Approved</th>
            <th className="num">Paid</th>
            <th className="num">Still owed</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {bills.map((bill) => {
            const summary = summarizeBill(bill)
            return (
              <tr key={bill.id} onClick={() => onOpen(bill.id)} style={{ cursor: 'pointer' }}>
                <td><strong>{bill.bill_number}</strong>{bill.submitted_on && <div className="lines">Sent {formatAppDate(bill.submitted_on)}</div>}</td>
                <td>{bill.insurance_provider}</td>
                <td>{formatAppDate(bill.period_start)} – {formatAppDate(bill.period_end)}</td>
                <td className="num">{summary.visitCount}</td>
                <td className="num">{formatMoney(summary.claimedTotal)}</td>
                <td className="num">{bill.status === 'draft' ? '–' : formatMoney(summary.approvedTotal)}</td>
                <td className="num">{bill.status === 'draft' ? '–' : formatMoney(summary.paidTotal)}</td>
                <td className="num">{bill.status === 'draft' ? '–' : formatMoney(summary.outstanding)}</td>
                <td><span className={`insurance-badge ${summary.stage}`}>{summary.label}</span></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const BillDetail = ({ bill, busy, canAddVisits, onClose, onPrint, onExcel, onPortal, onCorrect, onRemove, onDelete, onSubmit, onRespond, onPay, onAddVisits }) => {
  const summary = summarizeBill(bill)
  const isDraft = bill.status === 'draft'
  // Submitted and settled bills can still take a changed insurer response; payments only while something is owed.
  const isSent = bill.status !== 'draft'
  return (
    <Modal title={`${bill.bill_number} · ${bill.insurance_provider}`} onClose={onClose} wide>
      <div className="insurance-summary-grid">
        <div><span>Status</span><strong className={`insurance-badge ${summary.stage}`}>{summary.label}</strong></div>
        <div><span>Period</span><strong>{formatAppDate(bill.period_start)} – {formatAppDate(bill.period_end)}</strong></div>
        <div><span>Visits</span><strong>{summary.visitCount}</strong></div>
        <div><span>Billed</span><strong>{formatMoney(summary.claimedTotal)}</strong></div>
        {!isDraft && <div><span>Approved</span><strong>{formatMoney(summary.approvedTotal)}</strong></div>}
        {!isDraft && <div><span>Paid</span><strong>{formatMoney(summary.paidTotal)}</strong></div>}
        {!isDraft && <div><span>Still owed</span><strong>{formatMoney(summary.outstanding)}</strong></div>}
        {bill.submitted_on && (
          <div>
            <span>Sent</span>
            <strong>{formatAppDate(bill.submitted_on)}</strong>
            <span>{SUBMISSION_METHODS.find((method) => method.value === bill.submission_method)?.label || ''}{bill.submission_reference ? ` · Ref ${bill.submission_reference}` : ''}</span>
          </div>
        )}
      </div>
      {bill.notes && <div className="insurance-note">{bill.notes}</div>}

      <div className="insurance-row-actions" style={{ margin: '12px 0' }}>
        <button className="btn btn-outline" type="button" onClick={onPrint}><Printer size={16} /> Print or save as PDF</button>
        <button className="btn btn-outline" type="button" onClick={onExcel}><FileSpreadsheet size={16} /> Excel</button>
        <button className="btn btn-outline" type="button" onClick={onPortal}><ClipboardCopy size={16} /> Table for insurer website</button>
        {isDraft && canAddVisits && <button className="btn btn-outline" type="button" onClick={onAddVisits} disabled={busy}><Plus size={16} /> Add visits</button>}
        {isDraft && <button className="btn btn-outline" type="button" onClick={onDelete} disabled={busy}><Trash2 size={16} /> Delete draft</button>}
        {isDraft && <button className="btn btn-primary" type="button" onClick={onSubmit} disabled={busy || summary.visitCount === 0}><Send size={16} /> Submit bill</button>}
        {isSent && summary.awaitingDecisionCount > 0 && <button className="btn btn-primary" type="button" onClick={onRespond} disabled={busy}><CheckCircle2 size={16} /> Record insurer response</button>}
        {isSent && summary.awaitingDecisionCount === 0 && <button className="btn btn-outline" type="button" onClick={onRespond} disabled={busy}><Pencil size={16} /> Change insurer response</button>}
        {isSent && summary.outstanding > 0 && <button className="btn btn-primary" type="button" onClick={onPay} disabled={busy}><Wallet size={16} /> Record payment</button>}
      </div>

      <div className="insurance-table-wrap">
        <table className="insurance-table">
          <thead>
            <tr>
              <th>Served</th>
              <th>Patient</th>
              <th>Medicines</th>
              <th className="num">Billed</th>
              {!isDraft && <th>Insurer decision</th>}
              {!isDraft && <th className="num">Approved</th>}
              {!isDraft && <th className="num">Paid</th>}
              {isDraft && <th />}
            </tr>
          </thead>
          <tbody>
            {summary.claims.map((claim) => (
              <tr key={claim.id}>
                <td>{formatAppDate(claim.service_date)}<div className="lines">{claim.claim_number}</div></td>
                <td>
                  {claim.patient_name}<div className="lines">{claim.insurance_id}</div>
                  {claim.sale_refunded_at && <div className="lines"><strong>Sale refunded: tell the insurer</strong></div>}
                </td>
                <td><div className="lines">{medicinesSummary(claim)}</div></td>
                <td className="num">{formatMoney(claim.total_amount)}</td>
                {!isDraft && (
                  <td>
                    <span className={`insurance-badge ${claim.claim_status}`}>{decisionLabel(claim)}</span>
                    {claim.rejection_reason && <div className="lines">{claim.rejection_reason}</div>}
                  </td>
                )}
                {!isDraft && <td className="num">{claim.claim_status === 'approved' ? formatMoney(claim.approval_amount) : '–'}</td>}
                {!isDraft && (
                  <td className="num">
                    {formatMoney(claimPaidAmount(claim))}
                    {claimOutstanding(claim) > 0 && <div className="lines">owed {formatMoney(claimOutstanding(claim))}</div>}
                  </td>
                )}
                {isDraft && (
                  <td className="num">
                    <div className="insurance-row-actions" style={{ justifyContent: 'flex-end' }}>
                      <button className="btn btn-outline btn-sm" type="button" onClick={() => onCorrect(claim)} disabled={busy} title="Correct this visit"><Pencil size={14} /></button>
                      <button className="btn btn-outline btn-sm" type="button" onClick={() => onRemove(claim)} disabled={busy} title="Take off this bill"><Trash2 size={14} /></button>
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan="3">Total</td>
              <td className="num">{formatMoney(summary.claimedTotal)}</td>
              {!isDraft && <td />}
              {!isDraft && <td className="num">{formatMoney(summary.approvedTotal)}</td>}
              {!isDraft && <td className="num">{formatMoney(summary.paidTotal)}</td>}
              {isDraft && <td />}
            </tr>
          </tfoot>
        </table>
      </div>
    </Modal>
  )
}

const AddVisitsList = ({ bill, toBill, selected, onToggle }) => {
  const key = bill.insurance_provider.trim().toLowerCase()
  const candidates = toBill.filter((claim) =>
    claim.insurance_provider.trim().toLowerCase() === key &&
    claim.service_date >= bill.period_start && claim.service_date <= bill.period_end)
  if (!candidates.length) return <div className="insurance-empty">No other visits from this period are waiting to be billed.</div>
  return (
    <div className="insurance-table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}>
      <table className="insurance-table">
        <tbody>
          {candidates.map((claim) => (
            <tr key={claim.id}>
              <td><input type="checkbox" checked={selected.has(claim.id)} onChange={() => onToggle(claim.id)} aria-label={`Add ${claim.patient_name}`} /></td>
              <td>{formatAppDate(claim.service_date)}</td>
              <td>{claim.patient_name}<div className="lines">{claim.insurance_id}</div></td>
              <td className="num">{formatMoney(claim.total_amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const CorrectVisit = ({ claim, busy, onClose, onSave }) => {
  const [insuranceId, setInsuranceId] = useState(claim.insurance_id || '')
  const [serviceDate, setServiceDate] = useState(claim.service_date || '')
  const [notes, setNotes] = useState(claim.notes || '')
  const [items, setItems] = useState(() => (claim.claim_items || []).map((item) => ({
    key: item.id || `${item.drug_name}-${Math.random()}`,
    drugId: item.drug_id || null,
    name: item.drug_name,
    quantity: String(item.quantity ?? ''),
    price: String(item.unit_price ?? ''),
  })))
  const total = items.reduce((sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.price) || 0), 0)
  const update = (key, patch) => setItems((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)))

  return (
    <Modal title={`Correct visit ${claim.claim_number}`} onClose={onClose} wide>
      <form
        className="insurance-form"
        onSubmit={(event) => {
          event.preventDefault()
          void onSave({ insuranceId, serviceDate, notes, items })
        }}
      >
        <label>Patient<input value={claim.patient_name} disabled /></label>
        <label>Insurance ID<input value={insuranceId} onChange={(event) => setInsuranceId(event.target.value)} required /></label>
        <label>Date served<input type="date" max={formatAppDateKey()} value={serviceDate} onChange={(event) => setServiceDate(event.target.value)} required /></label>
        <div className="wide insurance-table-wrap">
          <table className="insurance-table">
            <thead><tr><th>Medicine</th><th className="num">Qty</th><th className="num">Insurer unit price (GHS)</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.key}>
                  <td><input value={item.name} onChange={(event) => update(item.key, { name: event.target.value })} required /></td>
                  <td className="num"><input type="number" min="0.01" step="any" value={item.quantity} onChange={(event) => update(item.key, { quantity: event.target.value })} required style={{ width: 80 }} /></td>
                  <td className="num"><input type="number" min="0" step="0.01" value={item.price} onChange={(event) => update(item.key, { price: event.target.value })} required style={{ width: 110 }} /></td>
                  <td className="num">{formatMoney((Number(item.quantity) || 0) * (Number(item.price) || 0))}</td>
                  <td className="num">
                    <button className="btn btn-outline btn-sm" type="button" onClick={() => setItems((current) => current.filter((row) => row.key !== item.key))} title="Remove line"><Trash2 size={14} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan="3">
                  <button className="btn btn-outline btn-sm" type="button" onClick={() => setItems((current) => [...current, { key: `new-${Date.now()}`, drugId: null, name: '', quantity: '1', price: '0' }])}>
                    <Plus size={14} /> Add a line
                  </button>
                </td>
                <td className="num">{formatMoney(total)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <label className="wide">Notes<input value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
        <div className="insurance-note wide">
          This changes what the insurer is billed only. The sale, the patient&apos;s receipt and stock are not changed.
        </div>
        <div className="insurance-modal-actions wide">
          <button className="btn btn-outline" type="button" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" type="submit" disabled={busy || items.length === 0}>{busy ? 'Saving…' : 'Save correction'}</button>
        </div>
      </form>
    </Modal>
  )
}

const ResponseForm = ({ state, busy, onChange, onApproveAll, onClose, onSave }) => {
  const claims = summarizeBill(state.bill).claims.filter((claim) => state.rows[claim.id])
  return (
    <Modal title={`Insurer response for ${state.bill.bill_number}`} onClose={onClose} wide>
      <p className="muted">
        Record what {state.bill.insurance_provider} approved for each visit. Enter a lower amount if they approved only part of it.
        Visits left blank stay awaiting a response.
      </p>
      <div className="insurance-row-actions" style={{ marginBottom: 8 }}>
        <button className="btn btn-outline btn-sm" type="button" onClick={onApproveAll}>Approve the rest in full</button>
      </div>
      <div className="insurance-table-wrap" style={{ maxHeight: 420, overflowY: 'auto' }}>
        <table className="insurance-table">
          <thead><tr><th>Patient</th><th className="num">Billed</th><th>Decision</th><th>Approved amount or reason</th></tr></thead>
          <tbody>
            {claims.map((claim) => {
              const row = state.rows[claim.id]
              const paid = claimPaidAmount(claim)
              return (
                <tr key={claim.id}>
                  <td>{claim.patient_name}<div className="lines">{formatAppDate(claim.service_date)} · {claim.claim_number}</div></td>
                  <td className="num">{formatMoney(claim.total_amount)}</td>
                  <td>
                    <select value={row.outcome} onChange={(event) => onChange(claim.id, { outcome: event.target.value })}>
                      <option value="">Awaiting</option>
                      <option value="approved">Approved</option>
                      {paid === 0 && <option value="rejected">Rejected</option>}
                    </select>
                  </td>
                  <td>
                    {row.outcome === 'approved' && (
                      <input type="number" min={Math.max(0.01, paid)} max={claim.total_amount} step="0.01" value={row.amount}
                        onChange={(event) => onChange(claim.id, { amount: event.target.value })} style={{ width: 120 }} />
                    )}
                    {row.outcome === 'rejected' && (
                      <input value={row.reason} placeholder="Insurer's reason" onChange={(event) => onChange(claim.id, { reason: event.target.value })} />
                    )}
                    {paid > 0 && <div className="lines">{formatMoney(paid)} already paid</div>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="insurance-modal-actions">
        <button className="btn btn-outline" type="button" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" type="button" onClick={() => void onSave()} disabled={busy}>{busy ? 'Saving…' : 'Save response'}</button>
      </div>
    </Modal>
  )
}

export default InsuranceBilling
