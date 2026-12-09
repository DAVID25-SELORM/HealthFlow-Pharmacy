// Private insurance: insurer setup (per-visit limits and price lists) and insurance billing.
// Billing and insurer setup live in HealthFlow Cloud. The till also needs the insurer setup while the internet is
// down, so the last copy read is kept on this computer and used when the cloud cannot be reached.
import { invokeTierAccess } from './tierAccessService'
import { tryLogAuditEvent } from './auditService'
import { getConnectivityState } from './connectivityService'

const CACHE_PREFIX = 'healthflow:insurance-providers:'

const cacheKey = (organizationId) => `${CACHE_PREFIX}${organizationId || 'current'}`

const readCachedProviders = (organizationId) => {
  try {
    const raw = globalThis.localStorage?.getItem(cacheKey(organizationId))
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed?.providers) ? parsed : null
  } catch {
    return null
  }
}

const writeCachedProviders = (organizationId, providers) => {
  try {
    globalThis.localStorage?.setItem(
      cacheKey(organizationId),
      JSON.stringify({ providers, savedAt: new Date().toISOString() })
    )
  } catch {
    // A full or unavailable browser store only means the till has no offline copy.
  }
}

const requireInternet = (what) => {
  if (getConnectivityState?.()?.internetAvailable === false) {
    throw new Error(`${what} needs an internet connection. Try again when this computer is back online.`)
  }
}

/**
 * The pharmacy's insurers with their per-visit limits and price lists.
 * Returns { providers, fromCache, savedAt }. Falls back to the copy kept on this computer when offline.
 */
export const getInsuranceProviders = async ({ organizationId } = {}) => {
  const offline = getConnectivityState?.()?.internetAvailable === false
  if (!offline) {
    try {
      const response = await invokeTierAccess({ action: 'get_insurance_providers' })
      const providers = response?.providers || []
      writeCachedProviders(organizationId, providers)
      return { providers, fromCache: false, savedAt: new Date().toISOString() }
    } catch (error) {
      const cached = readCachedProviders(organizationId)
      if (cached) return { providers: cached.providers, fromCache: true, savedAt: cached.savedAt }
      throw error
    }
  }
  const cached = readCachedProviders(organizationId)
  return { providers: cached?.providers || [], fromCache: true, savedAt: cached?.savedAt || null }
}

/** The days this month on which a patient already had a visit covered by this insurer. */
export const getInsurancePatientVisits = async ({ patientId, insuranceProvider, monthStart, monthEnd }) => {
  const response = await invokeTierAccess({
    action: 'get_insurance_patient_visits',
    patientId,
    insuranceProvider,
    monthStart,
    monthEnd,
  })
  return Array.isArray(response?.visitDays) ? response.visitDays : []
}

export const saveInsuranceProvider = async (provider) => {
  requireInternet('Saving an insurer')
  const response = await invokeTierAccess({ action: 'save_insurance_provider', provider })
  await tryLogAuditEvent({
    eventType: provider?.id ? 'insurance_provider.updated' : 'insurance_provider.created',
    entityType: 'insurance_providers',
    entityId: response?.provider?.id || provider?.id || null,
    action: provider?.id ? 'update' : 'create',
    details: {
      name: provider?.name,
      per_visit_limit: provider?.perVisitLimit ?? null,
      max_visits_per_month: provider?.maxVisitsPerMonth ?? null,
      is_active: provider?.isActive !== false,
    },
  })
  return response?.provider
}

export const saveInsuranceProviderPrices = async ({ providerId, prices, replace = false }) => {
  requireInternet('Saving insurer prices')
  const response = await invokeTierAccess({ action: 'save_insurance_provider_prices', providerId, prices, replace })
  await tryLogAuditEvent({
    eventType: 'insurance_provider.prices_saved',
    entityType: 'insurance_providers',
    entityId: providerId,
    action: replace ? 'replace' : 'update',
    details: { price_count: prices?.length || 0, replaced: Boolean(replace) },
  })
  return response
}

export const deleteInsuranceProviderPrice = async ({ providerId, priceId, medicineName }) => {
  requireInternet('Removing an insurer price')
  const response = await invokeTierAccess({ action: 'delete_insurance_provider_price', priceId })
  await tryLogAuditEvent({
    eventType: 'insurance_provider.price_removed',
    entityType: 'insurance_providers',
    entityId: providerId,
    action: 'delete',
    details: { price_id: priceId, medicine_name: medicineName || null },
  })
  return response
}

/**
 * Corrects a visit before it is submitted. Billing works on the cloud copy of a claim, so this always goes to
 * HealthFlow Cloud, even on a computer that normally works through the offline server.
 */
export const correctBillingClaim = async (claim, changes) => {
  requireInternet('Correcting a claim')
  const items = (changes.items || []).map((item) => ({
    drugId: item.drugId || null,
    name: String(item.name || '').trim(),
    quantity: Number(item.quantity),
    price: Number(item.price),
  }))
  if (!items.length) throw new Error('A visit needs at least one medicine.')
  items.forEach((item) => {
    if (!item.name) throw new Error('Every medicine line needs a name.')
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) throw new Error(`Enter a quantity for ${item.name}.`)
    if (!Number.isFinite(item.price) || item.price < 0) throw new Error(`Enter a price of 0 or more for ${item.name}.`)
  })
  const response = await invokeTierAccess({
    action: 'update_claim',
    id: claim.id,
    claimData: {
      patientId: claim.patient_id || null,
      patientName: changes.patientName ?? claim.patient_name,
      insuranceProvider: claim.insurance_provider,
      insuranceId: changes.insuranceId ?? claim.insurance_id,
      serviceDate: changes.serviceDate ?? claim.service_date,
      notes: changes.notes ?? claim.notes ?? null,
      branchId: claim.branch_id || null,
      items,
    },
  })
  await tryLogAuditEvent({
    eventType: 'claim.corrected',
    entityType: 'claims',
    entityId: claim.id,
    action: 'update',
    details: {
      claim_number: claim.claim_number,
      insurance_provider: claim.insurance_provider,
      total_amount: items.reduce((sum, item) => sum + item.quantity * item.price, 0),
      item_count: items.length,
      source: 'insurance_billing',
    },
  })
  return response
}

export const getInsuranceBillingWorkspace = async (filters = {}) => {
  requireInternet('Insurance billing')
  const response = await invokeTierAccess({ action: 'get_insurance_billing_workspace', filters })
  return {
    toBill: response?.toBill || [],
    bills: response?.bills || [],
    hasMoreBills: Boolean(response?.hasMoreBills),
  }
}

const billingStep = async (action, payload, audit) => {
  requireInternet('Insurance billing')
  const response = await invokeTierAccess({ action, ...payload })
  await tryLogAuditEvent({
    eventType: audit.eventType,
    entityType: 'insurance_bills',
    entityId: response?.bill_id || payload.billId || null,
    action: audit.action,
    details: { ...audit.details, bill_number: response?.bill_number || audit.details?.bill_number || null },
  })
  return response
}

export const createInsuranceBill = ({ insuranceProvider, periodStart, periodEnd, claimIds, branchId, notes }) =>
  billingStep(
    'create_insurance_bill',
    { insuranceProvider, periodStart, periodEnd, claimIds, branchId, notes },
    {
      eventType: 'insurance_bill.created',
      action: 'create',
      details: { insurance_provider: insuranceProvider, period_start: periodStart, period_end: periodEnd, claim_count: claimIds?.length ?? null },
    }
  )

export const addClaimsToInsuranceBill = ({ billId, claimIds, billNumber }) =>
  billingStep('add_claims_to_insurance_bill', { billId, claimIds }, {
    eventType: 'insurance_bill.claims_added', action: 'update', details: { bill_number: billNumber, claim_ids: claimIds },
  })

export const removeClaimFromInsuranceBill = ({ billId, claimId, billNumber, claimNumber }) =>
  billingStep('remove_claim_from_insurance_bill', { billId, claimId }, {
    eventType: 'insurance_bill.claim_removed', action: 'update', details: { bill_number: billNumber, claim_number: claimNumber },
  })

export const deleteInsuranceBill = ({ billId, billNumber }) =>
  billingStep('delete_insurance_bill', { billId }, {
    eventType: 'insurance_bill.deleted', action: 'delete', details: { bill_number: billNumber },
  })

export const submitInsuranceBill = ({ billId, method, reference, submittedOn, billNumber }) =>
  billingStep('submit_insurance_bill', { billId, method, reference, submittedOn }, {
    eventType: 'insurance_bill.submitted', action: 'submit', details: { bill_number: billNumber, method, reference: reference || null },
  })

export const recordInsuranceBillResponse = ({ billId, responses, billNumber }) =>
  billingStep('record_insurance_bill_response', { billId, responses }, {
    eventType: 'insurance_bill.response_recorded',
    action: 'update',
    details: {
      bill_number: billNumber,
      approved: responses.filter((row) => row.outcome === 'approved').length,
      rejected: responses.filter((row) => row.outcome === 'rejected').length,
    },
  })

export const recordInsuranceBillPayment = ({ billId, amount, paymentDate, method, reference, notes, billNumber }) =>
  billingStep('record_insurance_bill_payment', { billId, amount, paymentDate, method, reference, notes }, {
    eventType: 'insurance_bill.payment_recorded',
    action: 'create',
    details: { bill_number: billNumber, amount, payment_date: paymentDate, method },
  })
