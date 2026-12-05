import { describe, expect, it } from 'vitest'
import {
  billFileName,
  buildBillLineRows,
  buildBillPrintHtml,
  buildBillWorkbook,
  buildPortalText,
  claimOutstanding,
  groupToBillByInsurer,
  summarizeBill,
} from './insuranceBillSummary'

const claim = (overrides) => ({
  id: overrides.claim_number,
  claim_number: 'CLM-1',
  patient_name: 'Ama Mensah',
  insurance_id: 'G-001',
  service_date: '2026-11-03',
  total_amount: 100,
  claim_status: 'pending',
  approval_amount: null,
  claim_items: [{ drug_name: 'Amoxicillin 500mg', quantity: 2, unit_price: 35, total_price: 70 }, { drug_name: 'Paracetamol', quantity: 10, unit_price: 3, total_price: 30 }],
  claim_payments: [],
  ...overrides,
})

const bill = (overrides = {}) => ({
  bill_number: 'INS-202611-0001',
  insurance_provider: 'GLICO Healthcare',
  period_start: '2026-11-01',
  period_end: '2026-11-30',
  status: 'draft',
  claims: [claim({ claim_number: 'CLM-2', service_date: '2026-11-10', total_amount: 60, patient_name: 'Kofi', claim_items: [] }), claim({ claim_number: 'CLM-1' })],
  ...overrides,
})

describe('insurance bill status and totals', () => {
  it('describes a draft bill and orders visits by date', () => {
    const summary = summarizeBill(bill())
    expect(summary.stage).toBe('draft')
    expect(summary.claims.map((c) => c.claim_number)).toEqual(['CLM-1', 'CLM-2'])
    expect(summary.claimedTotal).toBe(160)
  })

  it('follows a submitted bill through responses and payments', () => {
    const waiting = summarizeBill(bill({ status: 'submitted' }))
    expect(waiting.stage).toBe('awaiting_response')

    const partResponse = summarizeBill(bill({ status: 'submitted', claims: [claim({ claim_number: 'CLM-1', claim_status: 'approved', approval_amount: 90 }), claim({ claim_number: 'CLM-2' })] }))
    expect(partResponse.stage).toBe('partly_responded')
    expect(partResponse.label).toContain('1 visit still awaiting')

    const awaitingPayment = summarizeBill(bill({ status: 'submitted', claims: [
      claim({ claim_number: 'CLM-1', claim_status: 'approved', approval_amount: 90 }),
      claim({ claim_number: 'CLM-2', claim_status: 'rejected', total_amount: 60 }),
    ] }))
    expect(awaitingPayment).toMatchObject({ stage: 'awaiting_payment', approvedTotal: 90, rejectedTotal: 60, outstanding: 90 })

    const partlyPaid = summarizeBill(bill({ status: 'submitted', claims: [
      claim({ claim_number: 'CLM-1', claim_status: 'approved', approval_amount: 90, claim_payments: [{ paid_amount: 40 }] }),
    ] }))
    expect(partlyPaid).toMatchObject({ stage: 'partly_paid', paidTotal: 40, outstanding: 50 })

    expect(summarizeBill(bill({ status: 'closed' })).stage).toBe('closed')
    expect(claimOutstanding(claim({ claim_status: 'rejected' }))).toBe(0)
  })

  it('groups visits waiting to be billed by insurer, ignoring case and spacing', () => {
    const groups = groupToBillByInsurer([
      { insurance_provider: 'GLICO Healthcare', total_amount: 100, service_date: '2026-11-10' },
      { insurance_provider: ' glico  healthcare', total_amount: 50, service_date: '2026-11-02' },
      { insurance_provider: 'Acacia', total_amount: 20, service_date: '2026-11-05' },
    ])
    expect(groups.map((g) => [g.insurer, g.claims.length, g.total, g.firstDate, g.lastDate])).toEqual([
      ['Acacia', 1, 20, '2026-11-05', '2026-11-05'],
      ['GLICO Healthcare', 2, 150, '2026-11-02', '2026-11-10'],
    ])
  })
})

describe('insurance bill outputs', () => {
  it('lists every medicine line, keeping visits without lines', () => {
    const rows = buildBillLineRows(bill())
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ visitNumber: 1, firstLineOfVisit: true, medicine: 'Amoxicillin 500mg', lineTotal: 70 })
    expect(rows[1]).toMatchObject({ firstLineOfVisit: false, medicine: 'Paracetamol' })
    expect(rows[2]).toMatchObject({ visitNumber: 2, medicine: '', quantity: null, visitTotal: 60 })
  })

  it('builds an Excel workbook with a summary and a medicines sheet', () => {
    const sheets = buildBillWorkbook(bill(), { name: 'Health Light Pharmacy' })
    expect(sheets.map((s) => s.sheet)).toEqual(['Bill', 'Medicines'])
    expect(sheets[0].data[0][0].value).toBe('Health Light Pharmacy – Insurance bill – INS-202611-0001')
    const totalRow = sheets[0].data.at(-1)
    expect(totalRow[5]).toMatchObject({ value: 160, type: Number })
    expect(sheets[1].data.at(-1)[9]).toMatchObject({ value: 160 })
  })

  it('makes a tab-separated table for insurer websites without breaking rows', () => {
    const textTable = buildPortalText(bill({ claims: [claim({ claim_number: 'CLM-1', patient_name: 'Ama\tMensah\n' })] }))
    const lines = textTable.split('\n')
    expect(lines[0]).toBe('Visit date\tPatient\tInsurance ID\tClaim no.\tMedicine\tQty\tUnit price\tLine total')
    expect(lines[1]).toBe('2026-11-03\tAma Mensah\tG-001\tCLM-1\tAmoxicillin 500mg\t2\t35.00\t70.00')
    expect(lines).toHaveLength(3)
  })

  it('prints a self-contained bill and escapes patient text', () => {
    const html = buildBillPrintHtml(bill({ claims: [claim({ claim_number: 'CLM-1', patient_name: '<script>x</script>' })] }), { name: 'Health Light', phone: '024' })
    expect(html).toContain('Insurance bill')
    expect(html).toContain('INS-202611-0001')
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;')
    expect(html).not.toContain('<script>x')
    expect(html).toContain('TOTAL AMOUNT BILLED (1 visit)')
    expect(billFileName(bill(), 'xlsx')).toBe('INS-202611-0001_GLICO-Healthcare.xlsx')
  })
})
