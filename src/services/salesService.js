import { supabase } from '../lib/supabase'
import { addSaleInstructions, saveSaleInstructions } from './saleInstructionsService'
import { assertNonNegativeNumber, toNumber } from '../utils/validation'
import { tryLogAuditEvent } from './auditService'
import { getUserBranchIdsByUserIds, getBranchUserIds } from './branchService'
import { branchSalesFilter } from '../utils/branchSales'
import { recordCashbookMovementIfSessionOpen } from './cashbookService'
import { addShiftMovement } from './shiftService'
import { mayRefundSales } from '../utils/refundPermission'

/**
 * Sales Service
 * Handles all sales/POS operations
 */

const VALID_PAYMENT_METHODS = ['cash', 'momo', 'insurance', 'card']
const VALID_PATIENT_TOP_UP_METHODS = ['cash', 'momo', 'card']
const assertPositiveSaleQuantity = (value, label) => {
  const parsed = assertNonNegativeNumber(value, label)
  if (parsed <= 0) {
    throw new Error(`${label} must be greater than zero.`)
  }

  return parsed
}

const normalizePaymentMethod = (value) => {
  const normalized = String(value || '').trim().toLowerCase()

  if (!VALID_PAYMENT_METHODS.includes(normalized)) {
    throw new Error(`Payment method must be one of: ${VALID_PAYMENT_METHODS.join(', ')}.`)
  }

  return normalized
}

const normalizePatientTopUpMethod = (value) => {
  const normalized = String(value || '').trim().toLowerCase()
  if (!normalized) {
    return null
  }

  if (!VALID_PATIENT_TOP_UP_METHODS.includes(normalized)) {
    throw new Error(`Patient top-up method must be one of: ${VALID_PATIENT_TOP_UP_METHODS.join(', ')}.`)
  }

  return normalized
}

const normalizeSalePaymentStatus = (value) =>
  String(value || '').trim().toLowerCase() === 'pending_payment'
    ? 'pending_payment'
    : 'completed'

const isSaleNumberDuplicateError = (error) => {
  const code = String(error?.code || '').toUpperCase()
  const message = [error?.message, error?.details, error?.hint]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

  return code === '23505' && message.includes('sales_sale_number_key')
}

const buildValidatedSaleTotals = (saleData) => {
  const paymentMethod = normalizePaymentMethod(saleData.paymentMethod)
  const totalAmount = saleData.items.reduce((sum, item) => {
    const quantity = assertPositiveSaleQuantity(item.quantity, 'Item quantity')
    const price = assertNonNegativeNumber(item.price, 'Item price')
    return sum + (price * quantity)
  }, 0)

  const discount = assertNonNegativeNumber(saleData.discount ?? 0, 'Discount')
  if (discount > totalAmount) {
    throw new Error('Discount cannot exceed total amount.')
  }

  const netAmount = totalAmount - discount
  let amountPaid = toNumber(saleData.amountPaid ?? netAmount, netAmount)
  let change = paymentMethod === 'cash' ? toNumber(saleData.change ?? 0, 0) : 0

  if (paymentMethod === 'cash' && amountPaid < netAmount) {
    throw new Error('Amount paid cannot be less than the sale total for cash payments.')
  }

  if (change < 0) {
    throw new Error('Change cannot be negative.')
  }

  if (paymentMethod !== 'cash') {
    amountPaid = netAmount
    change = 0
  }

  return {
    totalAmount,
    discount,
    netAmount,
    amountPaid,
    change,
    paymentMethod,
  }
}

const resolveSaleBranchId = async (branchId, soldBy) => {
  if (branchId) {
    return branchId
  }

  if (!soldBy) {
    return null
  }

  const branchMap = await getUserBranchIdsByUserIds([soldBy])
  return branchMap[soldBy] || null
}

const syncCashSaleToCashbook = async ({
  saleId,
  saleNumber,
  paymentMethod,
  soldBy,
  branchId: saleBranchId,
  netAmount,
}) => {
  if (paymentMethod !== 'cash' || !soldBy || Number(netAmount) <= 0) {
    return
  }

  const branchId = await resolveSaleBranchId(saleBranchId, soldBy)
  if (!branchId) {
    return
  }

  try {
    await recordCashbookMovementIfSessionOpen({
      branchId,
      entryType: 'sale_cash',
      sourceType: 'sale',
      sourceId: saleId,
      amount: netAmount,
      direction: 'in',
      description: `Cash sale ${saleNumber}`,
      createdBy: soldBy,
    })
  } catch (cashbookError) {
    console.warn('Unable to sync cash sale to cashbook:', cashbookError)
  }
}

const syncInsuranceCashTopUpToCashbook = async ({
  saleId,
  saleNumber,
  topUpPaymentMethod,
  soldBy,
  branchId: saleBranchId,
  topUpAmount,
}) => {
  if (topUpPaymentMethod !== 'cash' || !soldBy || Number(topUpAmount) <= 0) {
    return
  }

  const branchId = await resolveSaleBranchId(saleBranchId, soldBy)
  if (!branchId) {
    return
  }

  try {
    await recordCashbookMovementIfSessionOpen({
      branchId,
      entryType: 'sale_cash',
      sourceType: 'sale',
      sourceId: saleId,
      amount: topUpAmount,
      direction: 'in',
      description: `Insurance cash top-up ${saleNumber}`,
      createdBy: soldBy,
    })
  } catch (cashbookError) {
    console.warn('Unable to sync insurance cash top-up to cashbook:', cashbookError)
  }
}

const syncInsuranceCashTopUpToShift = async ({
  shiftId,
  organizationId,
  branchId,
  saleId,
  saleNumber,
  topUpPaymentMethod,
  soldBy,
  topUpAmount,
}) => {
  if (
    topUpPaymentMethod !== 'cash' ||
    !shiftId ||
    !organizationId ||
    !branchId ||
    !soldBy ||
    Number(topUpAmount) <= 0
  ) {
    return
  }

  try {
    await addShiftMovement({
      shiftId,
      organizationId,
      branchId,
      movementType: 'sale_cash',
      sourceType: 'sale',
      sourceId: saleId,
      amount: topUpAmount,
      direction: 'in',
      description: `Insurance cash top-up ${saleNumber}`,
      createdBy: soldBy,
    })
  } catch (shiftError) {
    console.warn('Unable to sync insurance cash top-up to shift:', shiftError)
  }
}

// Create new sale
export const createSale = async (saleData) => {
  try {
    if (!saleData?.items?.length) {
      throw new Error('At least one sale item is required.')
    }

    if (!saleData.shiftId) {
      throw new Error('Open a shift before completing sales.')
    }

    const totals = buildValidatedSaleTotals(saleData)
    const paymentStatus = normalizeSalePaymentStatus(saleData.paymentStatus)
    const recordedAmountPaid = paymentStatus === 'pending_payment' ? 0 : totals.amountPaid
    const recordedChange = paymentStatus === 'pending_payment' ? 0 : totals.change
    const insuranceCoveredAmount = assertNonNegativeNumber(
      saleData.insuranceCoveredAmount ?? 0,
      'Insurance covered amount'
    )
    const insuranceTopUpAmount = assertNonNegativeNumber(
      saleData.insuranceTopUpAmount ?? 0,
      'Insurance top-up amount'
    )
    const insuranceTopUpPaymentMethod = normalizePatientTopUpMethod(
      saleData.insuranceTopUpPaymentMethod
    )

    const { data: txData, error: txError } = await supabase.rpc('create_sale_transaction', {
      sale_payload: {
        patient_id: saleData.patientId || null,
        payment_method: totals.paymentMethod,
        payment_status: paymentStatus,
        amount_paid: recordedAmountPaid,
        change_given: recordedChange,
        notes: saleData.notes || null,
        sold_by: saleData.soldBy || null,
        sale_date: saleData.saleDate || new Date().toISOString(),
        discount: totals.discount,
        shift_id: saleData.shiftId,
        insurance_covered_amount: insuranceCoveredAmount,
        insurance_top_up_amount: insuranceTopUpAmount,
        insurance_top_up_payment_method: insuranceTopUpPaymentMethod,
        items: saleData.items.map((item) => ({
          drugId: item.drugId,
          name: item.name,
          quantity: assertPositiveSaleQuantity(item.quantity, 'Item quantity'),
          price: assertNonNegativeNumber(item.price, 'Item price'),
        })),
      },
    })

    if (txError) {
      if (isSaleNumberDuplicateError(txError)) {
        throw new Error('Sale number conflict. Please try completing the sale again.')
      }

      throw txError
    }

    const txPayload = txData || {}

    // SALES-001: how to take each medicine, as the seller entered it.
    await saveSaleInstructions({
      saleId: txPayload.sale_id,
      organizationId: saleData.organizationId,
      items: saleData.items,
    })

    await tryLogAuditEvent({
      eventType: 'sale.completed',
      entityType: 'sales',
      entityId: txPayload.sale_id,
      action: 'create',
      details: {
        sale_number: txPayload.sale_number,
        item_count: saleData.items.length,
        total_amount: totals.netAmount,
        payment_method: totals.paymentMethod,
        payment_status: paymentStatus,
      },
    })

    if (paymentStatus === 'completed') {
      await syncCashSaleToCashbook({
        saleId: txPayload.sale_id,
        saleNumber: txPayload.sale_number,
        paymentMethod: totals.paymentMethod,
        soldBy: saleData.soldBy,
        branchId: saleData.branchId || txPayload.branch_id,
        netAmount: totals.netAmount,
      })

      await syncInsuranceCashTopUpToCashbook({
        saleId: txPayload.sale_id,
        saleNumber: txPayload.sale_number,
        topUpPaymentMethod: insuranceTopUpPaymentMethod,
        soldBy: saleData.soldBy,
        branchId: saleData.branchId || txPayload.branch_id,
        topUpAmount: insuranceTopUpAmount,
      })

      await syncInsuranceCashTopUpToShift({
        shiftId: saleData.shiftId,
        organizationId: saleData.organizationId,
        branchId: saleData.branchId,
        saleId: txPayload.sale_id,
        saleNumber: txPayload.sale_number,
        topUpPaymentMethod: insuranceTopUpPaymentMethod,
        soldBy: saleData.soldBy,
        topUpAmount: insuranceTopUpAmount,
      })
    }

    return {
      sale: {
        id: txPayload.sale_id,
        sale_number: txPayload.sale_number,
      },
      saleNumber: txPayload.sale_number,
    }
  } catch (error) {
    console.error('Error creating sale:', error)
    throw error
  }
}

// Refund an existing sale and restore stock quantities
export const refundSale = async ({ saleId, reason, role, canRefund = false }) => {
  if (!mayRefundSales(role, canRefund)) {
    throw new Error('Only admins or staff granted refund permission can process refunds.')
  }

  if (!saleId) {
    throw new Error('Sale ID is required.')
  }

  const { data, error } = await supabase.rpc('refund_sale_transaction', {
    p_sale_id: saleId,
    p_reason: reason || null,
  })

  if (error) {
    throw error
  }

  await tryLogAuditEvent({
    eventType: 'sale.refunded',
    entityType: 'sales',
    entityId: data?.sale_id || saleId,
    action: 'refund',
    details: {
      sale_number: data?.sale_number || null,
      reason: reason || null,
    },
  })

  const cashRefundAmount = Number(data?.refund_cash_amount || 0)
  if (cashRefundAmount > 0 && data?.branch_id) {
    try {
      await recordCashbookMovementIfSessionOpen({
        branchId: data.branch_id,
        entryType: 'refund_cash',
        sourceType: 'refund',
        sourceId: data?.sale_id || saleId,
        amount: cashRefundAmount,
        direction: 'out',
        description: `Cash refund ${data?.sale_number || ''}`.trim(),
        createdBy: data?.refunded_by || null,
      })
    } catch (cashbookError) {
      console.warn('Unable to sync cash refund to cashbook:', cashbookError)
    }
  }

  return data
}

const SALES_PAGE_SIZE = 1000
const SALES_MAX_PAGES = 200

// Get all sales. The cloud returns at most 1,000 rows per request and these rows are totalled on the
// Dashboard, so they are read page by page: all of them, or an error, never a silently shortened list.
export const getAllSales = async (filters = {}) => {
  const selectCols = filters.columns || `
    *,
    sale_items (
      *,
      drugs (name)
    ),
    patients (full_name)
  `
  const sellerIds = await getSellerIdsForBranch(filters.branchId)
  const buildQuery = () => {
    let query = supabase
      .from('sales')
      .select(selectCols)
      .order('sale_date', { ascending: false })
      // Sales can share a time; the id keeps pages from overlapping or skipping.
      .order('id', { ascending: false })

    // Apply filters
    if (filters.startDate) {
      query = query.gte('sale_date', filters.startDate)
    }

    if (filters.endDate) {
      query = query.lte('sale_date', filters.endDate)
    }

    if (filters.paymentMethod) {
      query = query.eq('payment_method', filters.paymentMethod)
    }

    if (filters.paymentStatus) {
      query = query.eq('payment_status', filters.paymentStatus)
    }

    if (filters.branchId) {
      query = limitSalesToBranch(query, filters.branchId, sellerIds)
    }

    return query
  }

  const sales = []
  const seen = new Set()
  for (let page = 0; page < SALES_MAX_PAGES; page += 1) {
    const { data, error } = await buildQuery().range(page * SALES_PAGE_SIZE, (page + 1) * SALES_PAGE_SIZE - 1)
    if (error) throw error

    for (const sale of data || []) {
      // A sale uploaded while we page can push a row onto the next page; count it once.
      if (sale.id && seen.has(sale.id)) continue
      if (sale.id) seen.add(sale.id)
      sales.push(sale)
    }

    if (!data || data.length < SALES_PAGE_SIZE) return sales
  }
  throw new Error('There are too many sales to total here.')
}

// Get sale by ID
export const getSaleById = async (id) => {
  const { data, error } = await supabase
    .from('sales')
    .select(`
      *,
      sale_items (*),
      patients (*),
      users:sold_by (full_name)
    `)
    .eq('id', id)
    .single()
  
  if (error) throw error
  return await addSaleInstructions(data)
}

// Get daily sales summary
export const getDailySalesSummary = async (date = new Date()) => {
  const dateStr = date.toISOString().split('T')[0]
  
  const { data, error } = await supabase
    .from('daily_sales_summary')
    .select('*')
    .eq('sale_date', dateStr)
    .single()
  
  if (error && error.code !== 'PGRST116') throw error
  
  return data || {
    sale_date: dateStr,
    total_sales: 0,
    total_revenue: 0,
    cash_sales: 0,
    momo_sales: 0,
    insurance_sales: 0
  }
}

// Get today's sales
export const getTodaysSales = async () => {
  const today = new Date().toISOString().split('T')[0]
  
  const { data, error } = await supabase
    .from('sales')
    .select('*, sale_items(*)')
    .gte('sale_date', `${today}T00:00:00`)
    .lte('sale_date', `${today}T23:59:59`)
    .eq('payment_status', 'completed')
    .order('sale_date', { ascending: false })
  
  if (error) throw error
  return data
}

const getSellerIdsForBranch = async (branchId) => {
  if (!branchId) return []
  try {
    return await getBranchUserIds(branchId)
  } catch (error) {
    console.warn('Old sales without a branch could not be matched to this branch:', error)
    return []
  }
}

// BRANCH-001: staff who belong to a branch see that branch's sales only.
const limitSalesToBranch = (query, branchId, sellerIds) => {
  const filter = branchSalesFilter(branchId, sellerIds)
  return filter ? query.or(filter) : query.eq('branch_id', branchId)
}

// Get recent sales
export const getRecentSales = async (limit = 10, { branchId = '' } = {}) => {
  const sellerIds = await getSellerIdsForBranch(branchId)
  let query = supabase
    .from('sales')
    .select(`
      *,
      patients (full_name)
    `)
    .eq('payment_status', 'completed')
    .order('sale_date', { ascending: false })
    .limit(limit)

  if (branchId) {
    query = limitSalesToBranch(query, branchId, sellerIds)
  }

  const { data, error } = await query
  
  if (error) throw error
  return data
}

// Get sales analytics
export const getSalesAnalytics = async (startDate, endDate) => {
  const { data, error } = await supabase
    .from('sales')
    .select('*')
    .gte('sale_date', startDate)
    .lte('sale_date', endDate)
    .eq('payment_status', 'completed')
  
  if (error) throw error
  
  // Calculate analytics
  const totalSales = data.length
  const totalRevenue = data.reduce((sum, sale) => sum + parseFloat(sale.net_amount), 0)
  const avgSaleValue = totalSales > 0 ? totalRevenue / totalSales : 0
  
  const byCash = data.filter(s => s.payment_method === 'cash')
  const byMomo = data.filter(s => s.payment_method === 'momo')
  const byInsurance = data.filter(s => s.payment_method === 'insurance')
  
  return {
    totalSales,
    totalRevenue,
    avgSaleValue,
    cashSales: byCash.length,
    cashRevenue: byCash.reduce((sum, s) => sum + parseFloat(s.net_amount), 0),
    momoSales: byMomo.length,
    momoRevenue: byMomo.reduce((sum, s) => sum + parseFloat(s.net_amount), 0),
    insuranceSales: byInsurance.length,
    insuranceRevenue: byInsurance.reduce((sum, s) => sum + parseFloat(s.net_amount), 0)
  }
}
