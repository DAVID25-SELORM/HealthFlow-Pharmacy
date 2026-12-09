import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  INSURANCE_ACTIONS,
  assertClaimDecidable,
  assertClaimEditable,
  handleInsuranceAction,
  normalizePriceRows,
  normalizeResponses,
} from '../../supabase/functions/_shared/insuranceBilling.ts'

const ORG = '00000000-0000-0000-0000-0000000000a1'
const USER = '00000000-0000-0000-0000-0000000000b1'
const BILL = '00000000-0000-0000-0000-0000000000e1'
const CLAIM = '00000000-0000-0000-0000-0000000000c1'

const makeContext = (payload = {}, { allowed = true, rpcResult = { data: { ok: true }, error: null } } = {}) => {
  const rpc = vi.fn(async () => rpcResult)
  const requireClaimsAccess = vi.fn((message) => {
    if (!allowed) throw new Error(message)
  })
  return {
    ctx: { client: { rpc, from: vi.fn() }, requesterId: USER, organizationId: ORG, payload, requireClaimsAccess },
    rpc,
    requireClaimsAccess,
  }
}

describe('insurance billing server actions', () => {
  it('lets every staff member read the insurer setup but keeps billing to claims staff', async () => {
    const { ctx, requireClaimsAccess } = makeContext({}, { allowed: false })
    const query = { select: () => query, eq: () => query, order: async () => ({ data: [], error: null }) }
    ctx.client.from = () => query
    await expect(handleInsuranceAction('get_insurance_providers', ctx)).resolves.toEqual({ providers: [] })
    expect(requireClaimsAccess).not.toHaveBeenCalled()

    for (const action of INSURANCE_ACTIONS.filter((name) => !['get_insurance_providers', 'get_insurance_patient_visits'].includes(name))) {
      await expect(handleInsuranceAction(action, ctx)).rejects.toThrow(/Only claims staff/)
    }
  })

  it('lists the days a patient was covered this month, counting a day once and skipping rejected claims', async () => {
    const calls = []
    const query = {}
    for (const method of ['select', 'eq', 'ilike', 'neq', 'gte', 'lte']) {
      query[method] = (...args) => { calls.push([method, ...args]); return query }
    }
    query.limit = async () => ({
      data: [{ service_date: '2026-12-03' }, { service_date: '2026-12-01' }, { service_date: '2026-12-03' }],
      error: null,
    })
    const { ctx, requireClaimsAccess } = makeContext(
      { patientId: CLAIM, insuranceProvider: '100%_Care', monthStart: '2026-12-01', monthEnd: '2026-12-31' },
      { allowed: false }
    )
    ctx.client.from = () => query
    await expect(handleInsuranceAction('get_insurance_patient_visits', ctx)).resolves.toEqual({ visitDays: ['2026-12-01', '2026-12-03'] })
    expect(requireClaimsAccess).not.toHaveBeenCalled()
    expect(calls).toContainEqual(['neq', 'claim_status', 'rejected'])
    const slash = String.fromCharCode(92)
    expect(calls).toContainEqual(['ilike', 'insurance_provider', `100${slash}%${slash}_Care`])
    ctx.payload = { patientId: 'bad', insuranceProvider: 'A', monthStart: '2026-12-01', monthEnd: '2026-12-31' }
    await expect(handleInsuranceAction('get_insurance_patient_visits', ctx)).rejects.toThrow(/not valid/)
  })

  // A claims table behind a service that returns at most 1,000 rows per request.
  const workspaceContext = (waiting, { failFrom = Infinity, bills = [] } = {}) => {
    const { ctx } = makeContext()
    const calls = []
    ctx.client.from = (table) => {
      const query = {}
      for (const method of ['select', 'eq', 'not', 'gte', 'lte', 'ilike', 'order']) {
        query[method] = (...args) => { calls.push([table, method, ...args]); return query }
      }
      query.range = async (from, to) => {
        calls.push([table, 'range', from, to])
        if (from >= failFrom) return { data: null, error: { message: 'second page failed' } }
        return { data: waiting.slice(from, Math.min(to + 1, from + 1000)), error: null }
      }
      query.limit = async (count) => {
        calls.push([table, 'limit', count])
        return { data: bills.slice(0, count), error: null }
      }
      return query
    }
    return { ctx, calls }
  }
  const visits = (count) => Array.from({ length: count }, (_, index) => ({ id: `visit-${index}` }))

  it('lists every visit waiting to be billed, past the 1,000-row page', async () => {
    const { ctx, calls } = workspaceContext(visits(2300))
    const result = await handleInsuranceAction('get_insurance_billing_workspace', ctx)
    expect(result.toBill).toHaveLength(2300)
    expect(calls.filter(([, method]) => method === 'range').map(([, , from]) => from)).toEqual([0, 1000, 2000])
    expect(calls.filter(([table, method, column]) => table === 'claims' && method === 'eq' && column === 'organization_id')).toHaveLength(3)
    expect(calls).toContainEqual(['claims', 'order', 'id', { ascending: true }])
  })

  const billRows = (count) => Array.from({ length: count }, (_, index) => ({ id: `bill-${index}`, branch_id: null, claims: [] }))

  it('shows the newest 300 bills and says when older ones exist', async () => {
    const { ctx, calls } = workspaceContext([], { bills: billRows(450) })
    const result = await handleInsuranceAction('get_insurance_billing_workspace', ctx)
    expect(calls).toContainEqual(['insurance_bills', 'limit', 301])
    expect(result.bills).toHaveLength(300)
    expect(result.hasMoreBills).toBe(true)
    expect(result.billLimit).toBe(300)
  })

  it('does not claim older bills exist when every bill fits', async () => {
    const { ctx } = workspaceContext([], { bills: billRows(300) })
    const result = await handleInsuranceAction('get_insurance_billing_workspace', ctx)
    expect(result.bills).toHaveLength(300)
    expect(result.hasMoreBills).toBe(false)
  })

  it('shows more bills when asked, up to a ceiling', async () => {
    const asked = async (billLimit) => {
      const { ctx, calls } = workspaceContext([], { bills: billRows(5000) })
      ctx.payload = { filters: { billLimit } }
      const result = await handleInsuranceAction('get_insurance_billing_workspace', ctx)
      return { result, limit: calls.find(([table, method]) => table === 'insurance_bills' && method === 'limit')[2] }
    }
    const more = await asked(600)
    expect(more.limit).toBe(601)
    expect(more.result.bills).toHaveLength(600)
    expect((await asked(99999)).limit).toBe(3001)
    expect((await asked('junk')).limit).toBe(301)
    expect((await asked(10)).limit).toBe(301)
  })

  it('fails the billing list rather than showing part of it', async () => {
    const { ctx } = workspaceContext(visits(1500), { failFrom: 1000 })
    await expect(handleInsuranceAction('get_insurance_billing_workspace', ctx)).rejects.toThrow('second page failed')
  })

  it('saves and validates the visits allowed per month', async () => {
    const saved = []
    const query = {
      insert: (rows) => { saved.push(rows[0]); return query },
      select: () => query,
      single: async () => ({ data: { id: 'p-1' }, error: null }),
    }
    const { ctx } = makeContext({ provider: { name: 'Apex Care', maxVisitsPerMonth: '3' } })
    ctx.client.from = () => query
    await handleInsuranceAction('save_insurance_provider', ctx)
    expect(saved[0].max_visits_per_month).toBe(3)
    ctx.payload = { provider: { name: 'Apex Care', maxVisitsPerMonth: '' } }
    await handleInsuranceAction('save_insurance_provider', ctx)
    expect(saved[1].max_visits_per_month).toBeNull()
    for (const bad of ['0', '32', '2.5', 'abc']) {
      ctx.payload = { provider: { name: 'Apex Care', maxVisitsPerMonth: bad } }
      await expect(handleInsuranceAction('save_insurance_provider', ctx)).rejects.toThrow(/whole number from 1 to 31/)
    }
  })

  it('creates a bill through the database step with the facility and person attached', async () => {
    const { ctx, rpc } = makeContext({
      insuranceProvider: ' GLICO Healthcare ', periodStart: '2026-11-01', periodEnd: '2026-11-30', claimIds: [CLAIM, CLAIM],
    })
    await handleInsuranceAction('create_insurance_bill', ctx)
    expect(rpc).toHaveBeenCalledWith('create_insurance_bill', {
      p_org: ORG, p_actor: USER, p_provider: 'GLICO Healthcare', p_period_start: '2026-11-01', p_period_end: '2026-11-30',
      p_claim_ids: [CLAIM], p_branch: null, p_notes: null,
    })
  })

  it('checks the period and ids before reaching the database', async () => {
    const { ctx, rpc } = makeContext({ insuranceProvider: 'A', periodStart: '2026-11-30', periodEnd: '2026-11-01' })
    await expect(handleInsuranceAction('create_insurance_bill', ctx)).rejects.toThrow(/on or after/)
    ctx.payload = { insuranceProvider: 'A', periodStart: '2026-11-01', periodEnd: '2026-11-30', claimIds: ['not-an-id'] }
    await expect(handleInsuranceAction('create_insurance_bill', ctx)).rejects.toThrow(/not valid/)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('passes the database message back when a step is refused', async () => {
    const { ctx } = makeContext({ billId: BILL, method: 'email' }, {
      rpcResult: { data: null, error: { message: 'This bill has already been submitted.' } },
    })
    await expect(handleInsuranceAction('submit_insurance_bill', ctx)).rejects.toThrow('This bill has already been submitted.')
  })

  it('only accepts known submission and payment methods', async () => {
    const { ctx, rpc } = makeContext({ billId: BILL, method: 'fax' })
    await expect(handleInsuranceAction('submit_insurance_bill', ctx)).rejects.toThrow(/how the bill was sent/)
    ctx.payload = { billId: BILL, amount: 100, paymentDate: '2026-12-01', method: 'barter' }
    await expect(handleInsuranceAction('record_insurance_bill_payment', ctx)).rejects.toThrow(/how the insurer paid/)
    ctx.payload = { billId: BILL, amount: '120.555', paymentDate: '2026-12-01', reference: ' TRX ' }
    await handleInsuranceAction('record_insurance_bill_payment', ctx)
    expect(rpc).toHaveBeenLastCalledWith('record_insurance_bill_payment', expect.objectContaining({
      p_amount: 120.56, p_method: 'bank_transfer', p_reference: 'TRX', p_payment_date: '2026-12-01',
    }))
  })

  it('refuses to set up NHIS as a private insurer', async () => {
    const { ctx } = makeContext({ provider: { name: 'nhis' } })
    await expect(handleInsuranceAction('save_insurance_provider', ctx)).rejects.toThrow(/NHIS module/)
  })
})

describe('insurance billing input rules', () => {
  it('cleans an imported price list and keeps the last price for a repeated medicine', () => {
    expect(normalizePriceRows([
      { medicineName: 'Amoxicillin 500mg', price: '35' },
      { name: ' amoxicillin  500mg ', price: 30.333 },
      { medicine_name: 'Paracetamol', price: 0, drugId: 'bad-id' },
    ])).toEqual([
      { medicine_name: 'amoxicillin  500mg', drug_id: null, price: 30.33 },
      { medicine_name: 'Paracetamol', drug_id: null, price: 0 },
    ])
    expect(() => normalizePriceRows([])).toThrow(/at least one/)
    expect(() => normalizePriceRows([{ name: '', price: 1 }])).toThrow(/Row 1/)
    expect(() => normalizePriceRows([{ name: 'X', price: -1 }])).toThrow(/0 or more/)
  })

  it('requires an amount for approvals and a reason for rejections', () => {
    expect(normalizeResponses([{ claimId: CLAIM, outcome: 'approved', approvedAmount: 50 }]))
      .toEqual([{ claim_id: CLAIM, outcome: 'approved', approved_amount: 50 }])
    expect(() => normalizeResponses([{ claimId: CLAIM, outcome: 'approved', approvedAmount: 0 }])).toThrow(/more than 0/)
    expect(() => normalizeResponses([{ claimId: CLAIM, outcome: 'rejected' }])).toThrow(/reason/)
    expect(() => normalizeResponses([{ claimId: CLAIM, outcome: 'maybe' }])).toThrow(/approved or rejected/)
  })

  it('stops corrections once a claim has gone to the insurer', () => {
    expect(() => assertClaimEditable({ claim_status: 'pending', billing_stage: 'to_bill' })).not.toThrow()
    expect(() => assertClaimEditable({ claim_status: 'pending', billing_stage: 'on_bill' }, 'draft')).not.toThrow()
    expect(() => assertClaimEditable({ claim_status: 'pending', billing_stage: 'submitted' })).toThrow(/submitted/)
    expect(() => assertClaimEditable({ claim_status: 'approved', billing_stage: 'to_bill' })).toThrow(/waiting/)
  })

  it('records an insurer decision only after the claim has been submitted', () => {
    expect(() => assertClaimDecidable({ billing_stage: 'to_bill', total_amount: 50 }, 'approved', 50)).toThrow(/Bill and submit/)
    expect(assertClaimDecidable({ billing_stage: 'submitted', total_amount: 50 }, 'approved', 45)).toBe(45)
    expect(() => assertClaimDecidable({ billing_stage: 'submitted', total_amount: 50 }, 'approved', 60)).toThrow(/more than the amount claimed/)
    expect(assertClaimDecidable({ billing_stage: 'submitted', total_amount: 50 }, 'rejected')).toBeNull()
  })
})

describe('tier-access wiring', () => {
  it('routes the insurance actions through the claims feature gate', async () => {
    const source = await fs.readFile(path.resolve('supabase/functions/tier-access/index.ts'), 'utf8')
    const dispatch = source.indexOf('if (isInsuranceAction(action)) {')
    expect(dispatch).toBeGreaterThan(-1)
    expect(source.slice(dispatch, dispatch + 200)).toContain("requireTierFeature(adminClient, organizationId, 'claims')")
    expect(source).toContain('...INSURANCE_ACTIONS,')
    expect(source).toContain('assertClaimEditable(existingClaim')
    expect(source).toContain('assertClaimDecidable(existingClaim, nextStatus')
  })
})
