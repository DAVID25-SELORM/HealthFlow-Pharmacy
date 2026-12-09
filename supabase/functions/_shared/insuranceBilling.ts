// Private insurance: insurer setup (per-visit limit, price list) and billing (to bill -> bill -> submitted ->
// insurer response -> payment). Every write that changes more than one row goes through a service-only SQL function
// (see 20261205090000_private_insurance_billing.sql) so it happens completely or not at all.

import { isBillInBranchScope, limitClaimsToBranch } from './claimBranchScope.ts'
import { fetchEveryClaim } from './everyClaim.ts'

export const INSURANCE_ACTIONS = [
  'get_insurance_providers',
  'get_insurance_patient_visits',
  'save_insurance_provider',
  'save_insurance_provider_prices',
  'delete_insurance_provider_price',
  'get_insurance_billing_workspace',
  'create_insurance_bill',
  'add_claims_to_insurance_bill',
  'remove_claim_from_insurance_bill',
  'delete_insurance_bill',
  'submit_insurance_bill',
  'record_insurance_bill_response',
  'record_insurance_bill_payment',
] as const

export type InsuranceAction = (typeof INSURANCE_ACTIONS)[number]

// The actions that work on private insurance bills and the visits on them, which a branch-limited user may only do for
// their own branch. Reading or setting up insurers is not branch work.
export const INSURANCE_BILLING_ACTIONS: readonly string[] = [
  'get_insurance_billing_workspace',
  'create_insurance_bill',
  'add_claims_to_insurance_bill',
  'remove_claim_from_insurance_bill',
  'delete_insurance_bill',
  'submit_insurance_bill',
  'record_insurance_bill_response',
  'record_insurance_bill_payment',
]

export const isInsuranceAction = (action: string): action is InsuranceAction =>
  (INSURANCE_ACTIONS as readonly string[]).includes(action)

// Reading the insurer setup is needed by every cashier at the till; everything else is claims work.
const ACTIONS_OPEN_TO_ALL_STAFF = new Set<string>(['get_insurance_providers', 'get_insurance_patient_visits'])

type QueryResult = { data: unknown; error: { message?: string; code?: string } | null }
// deno-lint-ignore no-explicit-any
type Client = { from: (table: string) => any; rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<QueryResult> }

export type InsuranceContext = {
  client: Client
  requesterId: string
  organizationId: string
  payload: Record<string, unknown>
  requireClaimsAccess: (message: string) => void
  /** BRANCH-007: the branch a limited user is held to, or null/undefined for everyone else. */
  branchScope?: string | null
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim())

const requireText = (value: unknown, label: string) => {
  const result = text(value)
  if (!result) throw new Error(`${label} is required.`)
  return result
}

const optionalDate = (value: unknown, label: string) => {
  const result = text(value)
  if (!result) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || Number.isNaN(Date.parse(`${result}T00:00:00Z`))) {
    throw new Error(`${label} must be a valid date.`)
  }
  return result
}

const requireDate = (value: unknown, label: string) => {
  const result = optionalDate(value, label)
  if (!result) throw new Error(`${label} is required.`)
  return result
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const requireId = (value: unknown, label: string) => {
  const result = requireText(value, label)
  if (!UUID_PATTERN.test(result)) throw new Error(`${label} is not valid.`)
  return result
}

const idList = (value: unknown, label: string) => {
  if (!Array.isArray(value)) return null
  const ids = [...new Set(value.map((item) => text(item)).filter(Boolean))]
  ids.forEach((id) => requireId(id, label))
  return ids
}

const money = (value: unknown, label: string, { allowZero = false } = {}) => {
  const amount = Number(value)
  if (!Number.isFinite(amount) || amount < 0 || (!allowZero && amount === 0)) {
    throw new Error(`${label} must be ${allowZero ? '0 or more' : 'more than 0'}.`)
  }
  return Math.round(amount * 100) / 100
}

const normalizeName = (value: string) => value.toLowerCase().replace(/\s+/g, ' ').trim()

const unwrap = <T>(result: QueryResult, fallbackMessage: string): T => {
  if (result.error) throw new Error(result.error.message || fallbackMessage)
  return result.data as T
}

const rpc = async <T>(ctx: InsuranceContext, fn: string, args: Record<string, unknown>) =>
  unwrap<T>(await ctx.client.rpc(fn, { p_org: ctx.organizationId, p_actor: ctx.requesterId, ...args }), 'The billing step could not be completed.')

export const PROVIDER_SELECT = 'id, name, per_visit_limit, max_visits_per_month, is_active, notes, updated_at, insurance_provider_prices (id, medicine_name, medicine_key, drug_id, price, updated_at)'

const CLAIM_LINE_FIELDS = 'id, drug_id, drug_name, quantity, unit_price, total_price'
export const TO_BILL_CLAIM_SELECT = `id, claim_number, patient_id, patient_name, insurance_provider, insurance_id, service_date, total_amount, claim_status, billing_stage, notes, branch_id, claim_items (${CLAIM_LINE_FIELDS}), patients (phone), branches (id, name)`
export const BILL_SELECT = `*, claims (id, claim_number, patient_id, patient_name, insurance_id, service_date, total_amount, claim_status, approval_amount, rejection_reason, billing_stage, sale_refunded_at, notes, branch_id, claim_items (${CLAIM_LINE_FIELDS}), claim_payments (paid_amount, payment_date, payment_method, payment_reference))`

const getProviders = async (ctx: InsuranceContext) => {
  const rows = unwrap<Record<string, unknown>[]>(
    await ctx.client.from('insurance_providers').select(PROVIDER_SELECT).eq('organization_id', ctx.organizationId).order('name'),
    'Unable to load insurers.'
  )
  return (rows || []).map((row) => ({
    ...row,
    prices: (row.insurance_provider_prices as unknown[]) || [],
    insurance_provider_prices: undefined,
  }))
}

const saveProvider = async (ctx: InsuranceContext) => {
  const input = (ctx.payload.provider || {}) as Record<string, unknown>
  const name = requireText(input.name, 'Insurer name')
  if (name.length < 2 || name.length > 120) throw new Error('Insurer name must be 2 to 120 characters.')
  if (normalizeName(name) === 'nhis') throw new Error('NHIS is set up in the NHIS module, not as a private insurer.')
  const limitInput = input.perVisitLimit ?? input.per_visit_limit
  const perVisitLimit = limitInput === null || limitInput === undefined || text(limitInput) === ''
    ? null
    : money(limitInput, 'Per-visit limit')
  const visitsInput = input.maxVisitsPerMonth ?? input.max_visits_per_month
  let maxVisitsPerMonth: number | null = null
  if (visitsInput !== null && visitsInput !== undefined && text(visitsInput) !== '') {
    maxVisitsPerMonth = Number(visitsInput)
    if (!Number.isInteger(maxVisitsPerMonth) || maxVisitsPerMonth < 1 || maxVisitsPerMonth > 31) {
      throw new Error('Visits allowed per month must be a whole number from 1 to 31.')
    }
  }
  const record = {
    name,
    per_visit_limit: perVisitLimit,
    max_visits_per_month: maxVisitsPerMonth,
    is_active: input.isActive === undefined ? true : Boolean(input.isActive),
    notes: text(input.notes) || null,
    updated_by: ctx.requesterId,
    updated_at: new Date().toISOString(),
  }

  const id = text(input.id)
  if (id) {
    requireId(id, 'Insurer')
    const existing = unwrap<{ name: string } | null>(
      await ctx.client.from('insurance_providers').select('id, name').eq('id', id).eq('organization_id', ctx.organizationId).maybeSingle(),
      'Unable to load the insurer.'
    )
    if (!existing) throw new Error('Insurer not found.')
    // Patients and claims refer to the insurer by name, so a rename would cut them off from its prices and limit.
    if (normalizeName(existing.name) !== normalizeName(name)) {
      throw new Error('An insurer\'s name cannot be changed once added, because patients and claims use it. Add a new insurer and switch the old one off instead.')
    }
    const result = await ctx.client.from('insurance_providers').update(record).eq('id', id).eq('organization_id', ctx.organizationId)
      .select(PROVIDER_SELECT).single()
    return { provider: unwrap(result, 'Unable to save the insurer.') }
  }

  const result = await ctx.client.from('insurance_providers')
    .insert([{ ...record, organization_id: ctx.organizationId, created_by: ctx.requesterId }])
    .select(PROVIDER_SELECT).single()
  if (result.error?.code === '23505') throw new Error('An insurer with this name already exists.')
  return { provider: unwrap(result, 'Unable to add the insurer.') }
}

export const MAX_PRICE_ROWS = 5000

export const normalizePriceRows = (rows: unknown) => {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('Add at least one medicine price.')
  if (rows.length > MAX_PRICE_ROWS) throw new Error(`A price list can have at most ${MAX_PRICE_ROWS.toLocaleString()} medicines.`)
  const seen = new Map<string, { medicine_name: string; drug_id: string | null; price: number }>()
  rows.forEach((row, index) => {
    const item = (row || {}) as Record<string, unknown>
    const name = text(item.medicineName ?? item.medicine_name ?? item.name)
    if (!name) throw new Error(`Row ${index + 1} has no medicine name.`)
    const drugId = text(item.drugId ?? item.drug_id)
    const price = money(item.price, `The price for ${name}`, { allowZero: true })
    // A later row for the same medicine replaces an earlier one, as the last price in a list wins.
    seen.set(normalizeName(name), { medicine_name: name, drug_id: drugId && UUID_PATTERN.test(drugId) ? drugId : null, price })
  })
  return [...seen.values()]
}

const savePrices = async (ctx: InsuranceContext) => {
  const providerId = requireId(ctx.payload.providerId, 'Insurer')
  const rows = normalizePriceRows(ctx.payload.prices)
  return await rpc(ctx, 'import_insurance_provider_prices', {
    p_provider: providerId,
    p_rows: rows,
    p_replace: ctx.payload.replace === true,
  })
}

const deletePrice = async (ctx: InsuranceContext) => {
  const priceId = requireId(ctx.payload.priceId, 'Price')
  unwrap(
    await ctx.client.from('insurance_provider_prices').delete().eq('id', priceId).eq('organization_id', ctx.organizationId),
    'Unable to remove the price.'
  )
  return { removed: priceId }
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`)

// The days this month on which the patient already had a visit covered by this insurer. Rejected claims do not
// count as a visit. Two sales on one day are one visit, so the till compares days, not claims.
const getPatientVisits = async (ctx: InsuranceContext) => {
  const patientId = requireId(ctx.payload.patientId, 'Patient')
  const insurer = requireText(ctx.payload.insuranceProvider, 'Insurer')
  const monthStart = requireDate(ctx.payload.monthStart, 'Month start')
  const monthEnd = requireDate(ctx.payload.monthEnd, 'Month end')
  if (monthEnd < monthStart) throw new Error('Month end must not be before the month start.')
  const rows = unwrap<{ service_date: string }[]>(
    await ctx.client.from('claims').select('service_date')
      .eq('organization_id', ctx.organizationId)
      .eq('patient_id', patientId)
      .ilike('insurance_provider', escapeLike(insurer))
      .neq('claim_status', 'rejected')
      .neq('claim_status', 'cancelled')
      .gte('service_date', monthStart)
      .lte('service_date', monthEnd)
      .limit(500),
    "Unable to check the patient's visits."
  )
  const visitDays = [...new Set((rows || []).map((row) => String(row.service_date).slice(0, 10)))].sort()
  return { visitDays }
}

const limitBillsToBranch = <T extends { or: (filters: string) => T }>(query: T, scope: string | null): T =>
  scope ? query.or(`branch_id.is.null,branch_id.eq.${scope}`) : query

const ownBranchMessage = 'That belongs to another branch.'

// A limited user may only work on a bill that is visible to them.
const assertBillInScope = async (ctx: InsuranceContext, billId: string) => {
  const scope = ctx.branchScope ?? null
  if (!scope) return
  const result = await ctx.client.from('insurance_bills')
    .select('id, branch_id, claims (id, branch_id)')
    .eq('organization_id', ctx.organizationId)
    .eq('id', billId)
    .maybeSingle()
  const bill = unwrap<Record<string, unknown> | null>(result, 'Unable to check the bill.')
  if (!bill) throw new Error('Bill not found.')
  if (!isBillInBranchScope(bill, scope)) throw new Error(ownBranchMessage)
}

// A limited user may only put their own branch's visits (or visits with no branch) on a bill.
const assertClaimsInScope = async (ctx: InsuranceContext, claimIds: string[]) => {
  const scope = ctx.branchScope ?? null
  if (!scope || claimIds.length === 0) return
  const result = await ctx.client.from('claims')
    .select('id, branch_id')
    .eq('organization_id', ctx.organizationId)
    .in('id', claimIds)
  const rows = unwrap<Record<string, unknown>[]>(result, 'Unable to check the visits.') || []
  if (rows.some((row) => row.branch_id && row.branch_id !== scope)) throw new Error(ownBranchMessage)
}

// The bill list starts with the newest 300 and the screen can ask for 300 more at a time, up to 3,000.
const BILL_PAGE = 300
const BILL_MAX = 3000
const billLimitFrom = (value: unknown) => {
  const asked = Math.floor(Number(value))
  if (!Number.isFinite(asked) || asked < BILL_PAGE) return BILL_PAGE
  return Math.min(asked, BILL_MAX)
}

const getWorkspace = async (ctx: InsuranceContext) => {
  const filters = (ctx.payload.filters || {}) as Record<string, unknown>
  const billLimit = billLimitFrom(filters.billLimit)
  const startDate = optionalDate(filters.startDate, 'Start date')
  const endDate = optionalDate(filters.endDate, 'End date')
  const insurer = text(filters.insuranceProvider)

  const buildToBill = () => {
    let query = ctx.client.from('claims').select(TO_BILL_CLAIM_SELECT)
      .eq('organization_id', ctx.organizationId)
      .eq('billing_stage', 'to_bill')
      .not('insurance_provider', 'ilike', 'nhis')
      .order('service_date', { ascending: true })
      .order('id', { ascending: true })
    if (startDate) query = query.gte('service_date', startDate)
    if (endDate) query = query.lte('service_date', endDate)
    if (insurer) query = query.ilike('insurance_provider', insurer)
    return limitClaimsToBranch(query, ctx.branchScope ?? null)
  }

  // Every waiting visit: "bill all" takes them all, so the screen must show them all.
  const [toBill, billsResult] = await Promise.all([
    fetchEveryClaim(buildToBill).catch((error) => {
      throw new Error(error?.message || 'Unable to load visits waiting to be billed.')
    }),
    limitBillsToBranch(
      ctx.client.from('insurance_bills').select(BILL_SELECT)
        .eq('organization_id', ctx.organizationId)
        .order('created_at', { ascending: false }),
      ctx.branchScope ?? null
    ).limit(billLimit + 1),
  ])

  // One extra row is asked for only to know whether older bills exist.
  const found = unwrap<Record<string, unknown>[]>(billsResult, 'Unable to load insurance bills.') || []
  const hasMoreBills = found.length > billLimit
  return {
    toBill,
    bills: found.slice(0, billLimit).filter((bill) => isBillInBranchScope(bill, ctx.branchScope ?? null)),
    hasMoreBills,
    billLimit,
  }
}

const createBill = async (ctx: InsuranceContext) => {
  const startDate = requireDate(ctx.payload.periodStart, 'Period start')
  const endDate = requireDate(ctx.payload.periodEnd, 'Period end')
  if (endDate < startDate) throw new Error('The period end must be on or after the period start.')
  const claimIds = idList(ctx.payload.claimIds, 'Visit')
  if (claimIds && claimIds.length === 0) throw new Error('Choose at least one visit to bill.')
  const branchId = text(ctx.payload.branchId)
  const scope = ctx.branchScope ?? null
  if (scope) {
    // BRANCH-007: bill exactly the visits this user may see, and never another branch's.
    if (branchId && branchId !== scope) throw new Error('You can only bill your own branch.')
    const provider = requireText(ctx.payload.insuranceProvider, 'Insurer')
    let query = ctx.client.from('claims').select('id')
      .eq('organization_id', ctx.organizationId)
      .eq('billing_stage', 'to_bill')
      .ilike('insurance_provider', escapeLike(provider))
      .gte('service_date', startDate)
      .lte('service_date', endDate)
    query = limitClaimsToBranch(query, scope)
    if (claimIds) query = query.in('id', claimIds)
    const rows = unwrap<{ id: string }[]>(await query, 'Unable to find the visits to bill.') || []
    if (claimIds && rows.length !== claimIds.length) {
      throw new Error('Some selected visits are not available to bill. Refresh and try again.')
    }
    return await rpc(ctx, 'create_insurance_bill', {
      p_provider: provider,
      p_period_start: startDate,
      p_period_end: endDate,
      p_claim_ids: rows.map((row) => row.id),
      p_branch: null,
      p_notes: text(ctx.payload.notes) || null,
    })
  }
  return await rpc(ctx, 'create_insurance_bill', {
    p_provider: requireText(ctx.payload.insuranceProvider, 'Insurer'),
    p_period_start: startDate,
    p_period_end: endDate,
    p_claim_ids: claimIds,
    p_branch: branchId ? requireId(branchId, 'Branch') : null,
    p_notes: text(ctx.payload.notes) || null,
  })
}

const SUBMISSION_METHODS = new Set(['printed', 'email', 'excel', 'portal', 'other'])
const PAYMENT_METHODS = new Set(['bank_transfer', 'cheque', 'cash', 'mobile_money', 'card', 'other'])

export const normalizeResponses = (responses: unknown) => {
  if (!Array.isArray(responses) || responses.length === 0) throw new Error('Record at least one response.')
  return responses.map((row) => {
    const item = (row || {}) as Record<string, unknown>
    const claimId = requireId(item.claimId ?? item.claim_id, 'Visit')
    const outcome = text(item.outcome)
    if (outcome === 'approved') {
      return { claim_id: claimId, outcome, approved_amount: money(item.approvedAmount ?? item.approved_amount, 'Approved amount') }
    }
    if (outcome === 'rejected') {
      return { claim_id: claimId, outcome, reason: requireText(item.reason, 'Rejection reason') }
    }
    throw new Error('Each response must be approved or rejected.')
  })
}

export const handleInsuranceAction = async (action: InsuranceAction, ctx: InsuranceContext) => {
  if (!ACTIONS_OPEN_TO_ALL_STAFF.has(action)) {
    ctx.requireClaimsAccess('Only claims staff can manage insurers and insurance billing.')
  }

  switch (action) {
    case 'get_insurance_providers':
      return { providers: await getProviders(ctx) }
    case 'get_insurance_patient_visits':
      return await getPatientVisits(ctx)
    case 'save_insurance_provider':
      return await saveProvider(ctx)
    case 'save_insurance_provider_prices':
      return await savePrices(ctx)
    case 'delete_insurance_provider_price':
      return await deletePrice(ctx)
    case 'get_insurance_billing_workspace':
      return await getWorkspace(ctx)
    case 'create_insurance_bill':
      return await createBill(ctx)
    case 'add_claims_to_insurance_bill': {
      const claimIds = idList(ctx.payload.claimIds, 'Visit')
      if (!claimIds?.length) throw new Error('Choose the visits to add.')
      await assertBillInScope(ctx, requireId(ctx.payload.billId, 'Bill'))
      await assertClaimsInScope(ctx, claimIds)
      return await rpc(ctx, 'add_claims_to_insurance_bill', { p_bill: requireId(ctx.payload.billId, 'Bill'), p_claim_ids: claimIds })
    }
    case 'remove_claim_from_insurance_bill':
      await assertBillInScope(ctx, requireId(ctx.payload.billId, 'Bill'))
      return await rpc(ctx, 'remove_claim_from_insurance_bill', {
        p_bill: requireId(ctx.payload.billId, 'Bill'),
        p_claim: requireId(ctx.payload.claimId, 'Visit'),
      })
    case 'delete_insurance_bill':
      await assertBillInScope(ctx, requireId(ctx.payload.billId, 'Bill'))
      return await rpc(ctx, 'delete_insurance_bill', { p_bill: requireId(ctx.payload.billId, 'Bill') })
    case 'submit_insurance_bill': {
      await assertBillInScope(ctx, requireId(ctx.payload.billId, 'Bill'))
      const method = text(ctx.payload.method)
      if (!SUBMISSION_METHODS.has(method)) throw new Error('Choose how the bill was sent to the insurer.')
      return await rpc(ctx, 'submit_insurance_bill', {
        p_bill: requireId(ctx.payload.billId, 'Bill'),
        p_method: method,
        p_reference: text(ctx.payload.reference) || null,
        p_submitted_on: optionalDate(ctx.payload.submittedOn, 'Submission date'),
      })
    }
    case 'record_insurance_bill_response':
      await assertBillInScope(ctx, requireId(ctx.payload.billId, 'Bill'))
      return await rpc(ctx, 'record_insurance_bill_response', {
        p_bill: requireId(ctx.payload.billId, 'Bill'),
        p_responses: normalizeResponses(ctx.payload.responses),
      })
    case 'record_insurance_bill_payment': {
      await assertBillInScope(ctx, requireId(ctx.payload.billId, 'Bill'))
      const method = text(ctx.payload.method) || 'bank_transfer'
      if (!PAYMENT_METHODS.has(method)) throw new Error('Choose how the insurer paid.')
      return await rpc(ctx, 'record_insurance_bill_payment', {
        p_bill: requireId(ctx.payload.billId, 'Bill'),
        p_amount: money(ctx.payload.amount, 'Payment amount'),
        p_payment_date: requireDate(ctx.payload.paymentDate, 'Payment date'),
        p_method: method,
        p_reference: text(ctx.payload.reference) || null,
        p_notes: text(ctx.payload.notes) || null,
      })
    }
  }
}

/** Claim edits and insurer outcomes must follow the billing stages. */
export const assertClaimEditable = (claim: { claim_status?: string; billing_stage?: string | null }, billStatus?: string | null) => {
  if (claim.claim_status !== 'pending') throw new Error('Only claims waiting for the insurer\'s decision can be corrected.')
  if (claim.billing_stage === 'submitted') {
    throw new Error('This claim has been submitted to the insurer and can no longer be changed.')
  }
  if (claim.billing_stage === 'on_bill' && billStatus && billStatus !== 'draft') {
    throw new Error('This claim is on a submitted bill and can no longer be changed.')
  }
}

export const assertClaimDecidable = (claim: { billing_stage?: string | null; total_amount?: unknown }, nextStatus: string, approvalAmount?: unknown) => {
  if (claim.billing_stage !== 'submitted') {
    throw new Error('Bill and submit this claim to the insurer before recording its decision.')
  }
  if (nextStatus === 'approved') {
    const amount = money(approvalAmount, 'Approved amount')
    if (amount > Number(claim.total_amount || 0) + 0.004) throw new Error('The approved amount cannot be more than the amount claimed.')
    return amount
  }
  return null
}
