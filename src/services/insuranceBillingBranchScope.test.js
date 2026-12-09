// BRANCH-007: a branch-limited user sees and works only on their own branch's insurance bills and visits.
import { describe, expect, it, vi } from 'vitest'
import { INSURANCE_BILLING_ACTIONS, handleInsuranceAction } from '../../supabase/functions/_shared/insuranceBilling.ts'
import { isBillInBranchScope } from '../../supabase/functions/_shared/claimBranchScope.ts'

const ORG = '00000000-0000-0000-0000-0000000000a1'
const USER = '00000000-0000-0000-0000-0000000000b1'
const OWN = '00000000-0000-0000-0000-0000000000f1'
const OTHER = '00000000-0000-0000-0000-0000000000f2'
const BILL = '00000000-0000-0000-0000-0000000000e1'
const V1 = '00000000-0000-0000-0000-0000000000c1'
const V2 = '00000000-0000-0000-0000-0000000000c2'

// A table whose every query records its calls and answers with `rows` (or the first row for maybeSingle).
const makeContext = (payload, { branchScope = OWN, claims = [], bills = [] } = {}) => {
  const calls = []
  const rpc = vi.fn(async () => ({ data: { ok: true }, error: null }))
  const from = (table) => {
    const rows = table === 'claims' ? claims : bills
    const query = {}
    for (const method of ['select', 'eq', 'not', 'gte', 'lte', 'ilike', 'order', 'in', 'or']) {
      query[method] = (...args) => { calls.push([table, method, ...args]); return query }
    }
    query.range = async (from, to) => ({ data: rows.slice(from, to + 1), error: null })
    query.limit = async () => ({ data: rows, error: null })
    query.maybeSingle = async () => ({ data: rows[0] ?? null, error: null })
    query.then = (resolve) => resolve({ data: rows, error: null })
    return query
  }
  return {
    calls,
    rpc,
    ctx: { client: { rpc, from }, requesterId: USER, organizationId: ORG, payload, requireClaimsAccess: () => {}, branchScope },
  }
}

describe('which bills a limited user may see', () => {
  it.each([
    ['their own branch', { branch_id: OWN, claims: [{ branch_id: OWN }] }, true],
    ['a bill for the whole pharmacy holding only their visits', { branch_id: null, claims: [{ branch_id: OWN }, { branch_id: null }] }, true],
    ['another branch', { branch_id: OTHER, claims: [] }, false],
    ['a whole-pharmacy bill that holds another branch\'s visit', { branch_id: null, claims: [{ branch_id: OWN }, { branch_id: OTHER }] }, false],
  ])('%s', (_label, bill, visible) => {
    expect(isBillInBranchScope(bill, OWN)).toBe(visible)
  })

  it('shows everything to someone who is not limited', () => {
    expect(isBillInBranchScope({ branch_id: OTHER, claims: [{ branch_id: OTHER }] }, null)).toBe(true)
  })

  it('lists every billing action as branch work, and no insurer setup', () => {
    expect(INSURANCE_BILLING_ACTIONS).toContain('submit_insurance_bill')
    expect(INSURANCE_BILLING_ACTIONS).not.toContain('save_insurance_provider')
  })
})

describe('the billing workspace for a limited user', () => {
  const bills = [
    { id: 'own', branch_id: OWN, claims: [{ branch_id: OWN }] },
    { id: 'mixed', branch_id: null, claims: [{ branch_id: OWN }, { branch_id: OTHER }] },
  ]

  it('limits the waiting visits and the bills to the user\'s branch', async () => {
    const { ctx, calls } = makeContext({}, { bills, claims: [] })
    const result = await handleInsuranceAction('get_insurance_billing_workspace', ctx)
    const filter = `branch_id.is.null,branch_id.eq.${OWN}`
    expect(calls).toContainEqual(['claims', 'or', filter])
    expect(calls).toContainEqual(['insurance_bills', 'or', filter])
    expect(result.bills.map((bill) => bill.id)).toEqual(['own'])
  })

  it('does not limit an administrator', async () => {
    const { ctx, calls } = makeContext({}, { branchScope: null, bills })
    const result = await handleInsuranceAction('get_insurance_billing_workspace', ctx)
    expect(calls.some((call) => call[1] === 'or')).toBe(false)
    expect(result.bills).toHaveLength(2)
  })
})

describe('making a bill as a limited user', () => {
  const base = { insuranceProvider: 'Acme', periodStart: '2026-12-01', periodEnd: '2026-12-31' }

  it('bills only the visits the user may see, as explicit visits', async () => {
    const { ctx, rpc } = makeContext(base, { claims: [{ id: V1 }, { id: V2 }] })
    await handleInsuranceAction('create_insurance_bill', ctx)
    expect(rpc).toHaveBeenCalledWith('create_insurance_bill', expect.objectContaining({
      p_claim_ids: [V1, V2], p_branch: null, p_provider: 'Acme',
    }))
  })

  it('refuses when a chosen visit is not one the user may bill', async () => {
    const { ctx, rpc } = makeContext({ ...base, claimIds: [V1, V2] }, { claims: [{ id: V1 }] })
    await expect(handleInsuranceAction('create_insurance_bill', ctx)).rejects.toThrow(/not available to bill/)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses a bill for another branch', async () => {
    const { ctx, rpc } = makeContext({ ...base, branchId: OTHER })
    await expect(handleInsuranceAction('create_insurance_bill', ctx)).rejects.toThrow(/your own branch/)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('keeps the old behaviour for someone who is not limited', async () => {
    const { ctx, rpc } = makeContext({ ...base, branchId: OTHER }, { branchScope: null })
    await handleInsuranceAction('create_insurance_bill', ctx)
    expect(rpc).toHaveBeenCalledWith('create_insurance_bill', expect.objectContaining({ p_claim_ids: null, p_branch: OTHER }))
  })
})

describe('working on an existing bill as a limited user', () => {
  const otherBill = [{ id: BILL, branch_id: OTHER, claims: [] }]
  const ownBill = [{ id: BILL, branch_id: OWN, claims: [{ branch_id: OWN }] }]

  it.each([
    ['submit_insurance_bill', { billId: BILL, method: 'email' }],
    ['delete_insurance_bill', { billId: BILL }],
    ['remove_claim_from_insurance_bill', { billId: BILL, claimId: V1 }],
    ['record_insurance_bill_response', { billId: BILL, responses: [{ claimId: V1, outcome: 'rejected', reason: 'No' }] }],
    ['record_insurance_bill_payment', { billId: BILL, amount: 10, paymentDate: '2026-12-09' }],
    ['add_claims_to_insurance_bill', { billId: BILL, claimIds: [V1] }],
  ])('refuses %s on another branch\'s bill', async (action, payload) => {
    const { ctx, rpc } = makeContext(payload, { bills: otherBill })
    await expect(handleInsuranceAction(action, ctx)).rejects.toThrow(/another branch/)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses a bill that does not exist', async () => {
    const { ctx, rpc } = makeContext({ billId: BILL }, { bills: [] })
    await expect(handleInsuranceAction('delete_insurance_bill', ctx)).rejects.toThrow(/Bill not found/)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('allows the user\'s own bill', async () => {
    const { ctx, rpc } = makeContext({ billId: BILL }, { bills: ownBill })
    await handleInsuranceAction('delete_insurance_bill', ctx)
    expect(rpc).toHaveBeenCalledWith('delete_insurance_bill', expect.objectContaining({ p_bill: BILL }))
  })

  it('refuses adding another branch\'s visit to the user\'s own bill', async () => {
    const { ctx, rpc } = makeContext({ billId: BILL, claimIds: [V1] }, { bills: ownBill, claims: [{ id: V1, branch_id: OTHER }] })
    await expect(handleInsuranceAction('add_claims_to_insurance_bill', ctx)).rejects.toThrow(/another branch/)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('does not check anything for someone who is not limited', async () => {
    const { ctx, rpc } = makeContext({ billId: BILL }, { branchScope: null, bills: otherBill })
    await handleInsuranceAction('delete_insurance_bill', ctx)
    expect(rpc).toHaveBeenCalled()
  })
})
