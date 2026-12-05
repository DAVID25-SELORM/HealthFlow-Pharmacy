// Insurance bills: totals, status, and the three ways a bill leaves the pharmacy (printed/PDF, Excel, and a plain
// table for typing into an insurer's website). Pure functions so they can be tested without a browser.

const money = (value) => Math.round((Number(value) || 0) * 100) / 100
const sumBy = (rows, pick) => money(rows.reduce((sum, row) => sum + (Number(pick(row)) || 0), 0))

export const formatMoney = (value) =>
  `GHS ${money(value).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export const claimPaidAmount = (claim) => sumBy(claim?.claim_payments || [], (payment) => payment.paid_amount)

export const claimOutstanding = (claim) =>
  claim?.claim_status === 'approved' ? money(Math.max(0, Number(claim.approval_amount || 0) - claimPaidAmount(claim))) : 0

export const sortBillClaims = (claims = []) =>
  [...claims].sort((a, b) =>
    String(a.service_date || '').localeCompare(String(b.service_date || '')) ||
    String(a.claim_number || '').localeCompare(String(b.claim_number || '')))

/** Totals and plain-language status for one bill. */
export const summarizeBill = (bill) => {
  const claims = sortBillClaims(bill?.claims || [])
  const approved = claims.filter((claim) => claim.claim_status === 'approved')
  const rejected = claims.filter((claim) => claim.claim_status === 'rejected')
  const awaitingDecision = claims.filter((claim) => !['approved', 'rejected'].includes(claim.claim_status))
  const claimedTotal = sumBy(claims, (claim) => claim.total_amount)
  const approvedTotal = sumBy(approved, (claim) => claim.approval_amount)
  const rejectedTotal = sumBy(rejected, (claim) => claim.total_amount)
  const paidTotal = sumBy(claims, claimPaidAmount)
  const outstanding = sumBy(approved, claimOutstanding)

  let stage = 'draft'
  let label = 'Draft – not yet submitted'
  if (bill?.status === 'closed') {
    stage = 'closed'
    label = 'Settled'
  } else if (bill?.status === 'submitted') {
    if (awaitingDecision.length === claims.length) {
      stage = 'awaiting_response'
      label = 'Submitted – awaiting insurer response'
    } else if (awaitingDecision.length > 0) {
      stage = 'partly_responded'
      label = `Submitted – ${awaitingDecision.length} visit${awaitingDecision.length === 1 ? '' : 's'} still awaiting response`
    } else if (outstanding > 0 && paidTotal > 0) {
      stage = 'partly_paid'
      label = 'Partly paid'
    } else if (outstanding > 0) {
      stage = 'awaiting_payment'
      label = 'Awaiting payment'
    } else {
      stage = 'closed'
      label = 'Settled'
    }
  }

  return {
    claims,
    visitCount: claims.length,
    claimedTotal,
    approvedTotal,
    rejectedTotal,
    paidTotal,
    outstanding,
    approvedCount: approved.length,
    rejectedCount: rejected.length,
    awaitingDecisionCount: awaitingDecision.length,
    stage,
    label,
  }
}

/** Visits waiting to be billed, grouped by insurer (name compared without case or extra spaces). */
export const groupToBillByInsurer = (claims = []) => {
  const groups = new Map()
  for (const claim of claims) {
    const name = String(claim.insurance_provider || '').trim()
    const key = name.toLowerCase().replace(/\s+/g, ' ')
    if (!key) continue
    const group = groups.get(key) || { key, insurer: name, claims: [], total: 0, firstDate: null, lastDate: null }
    group.claims.push(claim)
    group.total = money(group.total + Number(claim.total_amount || 0))
    const date = String(claim.service_date || '')
    if (date && (!group.firstDate || date < group.firstDate)) group.firstDate = date
    if (date && (!group.lastDate || date > group.lastDate)) group.lastDate = date
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => a.insurer.localeCompare(b.insurer))
}

/** One row per medicine line, used for the Excel sheet and the insurer-website table. */
export const buildBillLineRows = (bill) => {
  const rows = []
  sortBillClaims(bill?.claims || []).forEach((claim, index) => {
    const lines = claim.claim_items?.length ? claim.claim_items : [null]
    lines.forEach((line, lineIndex) => {
      rows.push({
        visitNumber: index + 1,
        firstLineOfVisit: lineIndex === 0,
        claimNumber: claim.claim_number,
        serviceDate: claim.service_date,
        patientName: claim.patient_name,
        insuranceId: claim.insurance_id,
        medicine: line?.drug_name || '',
        quantity: line ? Number(line.quantity || 0) : null,
        unitPrice: line ? money(line.unit_price) : null,
        lineTotal: line ? money(line.total_price ?? Number(line.quantity || 0) * Number(line.unit_price || 0)) : null,
        visitTotal: money(claim.total_amount),
      })
    })
  })
  return rows
}

const periodLabel = (bill) => `${bill?.period_start || ''} to ${bill?.period_end || ''}`

const text = (value, extra = {}) => ({ value: value === null || value === undefined ? '' : String(value), type: String, ...extra })
const num = (value, extra = {}) => (value === null || value === undefined
  ? text('')
  : { value: Number(value), type: Number, format: '#,##0.00', ...extra })
const bold = { fontWeight: 'bold' }
const header = (value) => text(value, { fontWeight: 'bold', backgroundColor: '#E8EEF7', borderStyle: 'thin' })

/** Excel workbook: a summary sheet and a line-by-line sheet. */
export const buildBillWorkbook = (bill, pharmacy = {}) => {
  const summary = summarizeBill(bill)
  const lineHeaders = ['No.', 'Visit date', 'Patient', 'Insurance ID', 'Claim no.', 'Medicine', 'Qty', 'Unit price (GHS)', 'Line total (GHS)', 'Visit total (GHS)']
  const lineRows = buildBillLineRows(bill).map((row) => [
    row.firstLineOfVisit ? { value: row.visitNumber, type: Number } : text(''),
    text(row.firstLineOfVisit ? row.serviceDate : ''),
    text(row.firstLineOfVisit ? row.patientName : ''),
    text(row.firstLineOfVisit ? row.insuranceId : ''),
    text(row.firstLineOfVisit ? row.claimNumber : ''),
    text(row.medicine),
    row.quantity === null ? text('') : { value: row.quantity, type: Number },
    num(row.unitPrice),
    num(row.lineTotal),
    row.firstLineOfVisit ? num(row.visitTotal) : text(''),
  ])

  const visitHeaders = ['No.', 'Visit date', 'Patient', 'Insurance ID', 'Claim no.', 'Amount billed (GHS)', 'Insurer decision', 'Approved (GHS)', 'Paid (GHS)']
  const visitRows = summary.claims.map((claim, index) => [
    { value: index + 1, type: Number },
    text(claim.service_date),
    text(claim.patient_name),
    text(claim.insurance_id),
    text(claim.claim_number),
    num(claim.total_amount),
    text(claim.claim_status === 'approved' ? 'Approved' : claim.claim_status === 'rejected' ? `Rejected: ${claim.rejection_reason || ''}` : 'Awaiting'),
    claim.claim_status === 'approved' ? num(claim.approval_amount) : text(''),
    num(claimPaidAmount(claim)),
  ])

  const title = [pharmacy.name, 'Insurance bill', bill?.bill_number].filter(Boolean).join(' – ')
  return [
    {
      sheet: 'Bill',
      data: [
        [text(title, bold)],
        [text(`Insurer: ${bill?.insurance_provider || ''}`)],
        [text(`Period: ${periodLabel(bill)}`)],
        [text(`Visits: ${summary.visitCount}`)],
        [],
        visitHeaders.map(header),
        ...visitRows,
        [text('TOTAL', bold), text(''), text(''), text(''), text(''), num(summary.claimedTotal, bold), text(''), num(summary.approvedTotal, bold), num(summary.paidTotal, bold)],
      ],
      columns: [{ width: 6 }, { width: 12 }, { width: 28 }, { width: 18 }, { width: 16 }, { width: 18 }, { width: 30 }, { width: 16 }, { width: 14 }],
    },
    {
      sheet: 'Medicines',
      data: [
        lineHeaders.map(header),
        ...lineRows,
        [text('TOTAL', bold), ...Array.from({ length: 8 }, () => text('')), num(summary.claimedTotal, bold)],
      ],
      columns: [{ width: 6 }, { width: 12 }, { width: 28 }, { width: 18 }, { width: 16 }, { width: 34 }, { width: 8 }, { width: 16 }, { width: 16 }, { width: 16 }],
      stickyRowsCount: 1,
    },
  ]
}

export const billFileName = (bill, extension) => {
  const insurer = String(bill?.insurance_provider || 'insurer').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')
  return `${bill?.bill_number || 'insurance-bill'}_${insurer}.${extension}`
}

/** Tab-separated table for pasting into an insurer's website or a spreadsheet. */
export const buildPortalText = (bill) => {
  const head = ['Visit date', 'Patient', 'Insurance ID', 'Claim no.', 'Medicine', 'Qty', 'Unit price', 'Line total']
  const clean = (value) => String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim()
  const lines = buildBillLineRows(bill).map((row) => [
    row.serviceDate, row.patientName, row.insuranceId, row.claimNumber, row.medicine,
    row.quantity ?? '', row.unitPrice === null ? '' : row.unitPrice.toFixed(2), row.lineTotal === null ? '' : row.lineTotal.toFixed(2),
  ].map(clean).join('\t'))
  return [head.join('\t'), ...lines].join('\n')
}

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/** A complete, self-contained printable bill. Printing it to PDF gives the PDF copy. */
export const buildBillPrintHtml = (bill, pharmacy = {}) => {
  const summary = summarizeBill(bill)
  const contact = [pharmacy.address, pharmacy.phone, pharmacy.email].filter(Boolean).map(escapeHtml).join(' · ')
  const visitBlocks = summary.claims.map((claim, index) => {
    const lines = (claim.claim_items || []).map((line) => `
        <tr>
          <td>${escapeHtml(line.drug_name)}</td>
          <td class="num">${escapeHtml(Number(line.quantity || 0))}</td>
          <td class="num">${money(line.unit_price).toFixed(2)}</td>
          <td class="num">${money(line.total_price ?? Number(line.quantity || 0) * Number(line.unit_price || 0)).toFixed(2)}</td>
        </tr>`).join('')
    return `
    <tbody class="visit">
      <tr class="visit-head">
        <td colspan="4"><strong>${index + 1}. ${escapeHtml(claim.patient_name)}</strong>
          &nbsp; Insurance ID: ${escapeHtml(claim.insurance_id)} &nbsp; Date: ${escapeHtml(claim.service_date)} &nbsp; Ref: ${escapeHtml(claim.claim_number)}</td>
      </tr>${lines}
      <tr class="visit-total"><td colspan="3">Visit total</td><td class="num">${money(claim.total_amount).toFixed(2)}</td></tr>
    </tbody>`
  }).join('')

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(billFileName(bill, 'pdf').replace(/\.pdf$/, ''))}</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 11px; }
  h1 { font-size: 18px; margin: 0; }
  .muted { color: #555; }
  .head { display: flex; justify-content: space-between; border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 10px; }
  .meta td { padding: 2px 12px 2px 0; }
  table.lines { width: 100%; border-collapse: collapse; margin-top: 10px; }
  table.lines th { text-align: left; border-bottom: 1px solid #111; padding: 4px; }
  table.lines td { padding: 3px 4px; border-bottom: 1px solid #e5e5e5; }
  .num { text-align: right; white-space: nowrap; }
  .visit { break-inside: avoid; }
  .visit-head td { background: #f2f4f7; padding-top: 6px; }
  .visit-total td { font-weight: bold; border-bottom: 1px solid #999; }
  .grand td { font-size: 13px; font-weight: bold; border-top: 2px solid #111; padding-top: 6px; }
  .sign { margin-top: 36px; display: flex; gap: 48px; }
  .sign div { flex: 1; border-top: 1px solid #111; padding-top: 4px; }
</style></head>
<body>
  <div class="head">
    <div><h1>${escapeHtml(pharmacy.name || 'Pharmacy')}</h1><div class="muted">${contact}</div></div>
    <div style="text-align:right"><h1>Insurance bill</h1><div>${escapeHtml(bill?.bill_number)}</div></div>
  </div>
  <table class="meta">
    <tr><td><strong>Insurer</strong></td><td>${escapeHtml(bill?.insurance_provider)}</td></tr>
    <tr><td><strong>Period</strong></td><td>${escapeHtml(periodLabel(bill))}</td></tr>
    <tr><td><strong>Visits</strong></td><td>${summary.visitCount}</td></tr>
    <tr><td><strong>Amount billed</strong></td><td>${escapeHtml(formatMoney(summary.claimedTotal))}</td></tr>
  </table>
  <table class="lines">
    <thead><tr><th>Medicine</th><th class="num">Qty</th><th class="num">Unit price (GHS)</th><th class="num">Amount (GHS)</th></tr></thead>
    ${visitBlocks}
    <tbody><tr class="grand"><td colspan="3">TOTAL AMOUNT BILLED (${summary.visitCount} visit${summary.visitCount === 1 ? '' : 's'})</td><td class="num">${summary.claimedTotal.toFixed(2)}</td></tr></tbody>
  </table>
  <div class="sign"><div>Prepared by (name, signature, date)</div><div>Pharmacy stamp</div></div>
</body></html>`
}
