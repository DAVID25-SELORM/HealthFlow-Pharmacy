import { supabase } from '../lib/supabase'
import { createCoalescedCloudRead } from '../utils/coalesceCloudRead'
import { assertNonNegativeNumber, assertRequiredText, normalizeText, sanitizeSearchTerm } from '../utils/validation'
import { invokeTierAccess } from './tierAccessService'
import { dispatchBranchTransfer } from './branchTransferService'
import { createBranchDrug, getBranchInventory, updateBranchDrug } from './branchServerApi'
import { routeRead, routeWrite } from './apiRouter'
// ✅ NHIS PHARMACY LEVEL PATCH START
import { normalizeMedicineAccessLevel, normalizePharmacyLevel } from '../utils/nhisPharmacyLevel'
// ✅ NHIS PHARMACY LEVEL PATCH END

/**
 * Drug/Inventory Service
 * Handles all drug inventory operations
 */

export const DEFAULT_MEDICATION_BATCH_PREFIX = 'PDF-IMP-'
const DRUGS_PER_PAGE = 1000
const DEFAULT_SEARCH_LIMIT = 30
const MAX_SEARCH_LIMIT = 100
const DRUG_LIST_SELECT = [
  'id',
  'organization_id',
  'branch_id',
  'name',
  'brand_name',
  'generic_name',
  'batch_number',
  'expiry_date',
  'quantity',
  'unit',
  'price',
  'cost_price',
  'nhis_code',
  'nhis_price',
  'nhis_unit',
  'is_nhis_listed',
  'medicine_access_level',
  'required_pharmacy_level',
  'supplier',
  'category',
  'description',
  'reorder_level',
  'target_stock_level',
  'status',
  'sale_on_return',
  'created_at',
  'updated_at',
].join(', ')

const INVENTORY_ALERT_CACHE_MS = 30_000
const inventoryAlertCache = new Map()
const inventoryAlertRequests = new Map()

export const resetInventoryAlertCacheForTests = () => {
  inventoryAlertCache.clear()
  inventoryAlertRequests.clear()
}

const getCachedInventoryAlert = async (key, load, { force = false } = {}) => {
  const cached = inventoryAlertCache.get(key)
  if (!force && cached && Date.now() - cached.cachedAt < INVENTORY_ALERT_CACHE_MS) {
    return cached.rows
  }
  const inFlight = inventoryAlertRequests.get(key)
  if (!force && inFlight) return await inFlight

  const request = Promise.resolve()
    .then(load)
    .then((rows) => {
      const normalizedRows = rows || []
      inventoryAlertCache.set(key, { cachedAt: Date.now(), rows: normalizedRows })
      return normalizedRows
    })
  inventoryAlertRequests.set(key, request)
  try {
    return await request
  } finally {
    if (inventoryAlertRequests.get(key) === request) {
      inventoryAlertRequests.delete(key)
    }
  }
}

// target_stock_level is optional (null = not set). Validated client-side too, for
// fast feedback, but the same rule is enforced server-side and is what actually
// protects the data.
const assertOptionalTargetStockLevel = (value, reorderLevel) => {
  if (value === undefined || value === null || value === '') return null
  const target = assertNonNegativeNumber(value, 'Target stock level')
  const reorder = Number.parseFloat(reorderLevel) || 0
  if (target < reorder) {
    throw new Error(`Target stock level (${target}) cannot be below the reorder level (${reorder}).`)
  }
  return target
}

export const isDefaultCatalogDrug = (drug) =>
  String(drug?.batch_number || drug?.batch || '').toUpperCase().startsWith(DEFAULT_MEDICATION_BATCH_PREFIX)

const shouldShowDrugOutsideInventory = (drug) =>
  !isDefaultCatalogDrug(drug) || Number.parseFloat(drug?.quantity ?? 0) > 0

const shouldAlertForDrug = (drug) =>
  !isDefaultCatalogDrug(drug) || Number.parseFloat(drug?.quantity ?? 0) > 0

const isInactiveDrug = (drug) => String(drug?.status || 'active').toLowerCase() === 'inactive'

const assertSafeDrugName = (value) => {
  const name = assertRequiredText(value, 'Drug name')
  if (/[<>]/.test(name)) {
    throw new Error('Drug name cannot contain HTML or script characters.')
  }
  return name
}

const normalizeDrugSearchTokens = (value) =>
  sanitizeSearchTerm(value)
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean)

const drugMatchesSearch = (drug, term) => {
  const normalizedTerm = sanitizeSearchTerm(term)
  if (!normalizedTerm) {
    return true
  }

  const haystack = [
    drug?.name,
    drug?.batch_number,
    drug?.batch,
    drug?.category,
    drug?.description,
    drug?.supplier,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

  if (haystack.includes(normalizedTerm)) {
    return true
  }

  const tokens = normalizeDrugSearchTokens(normalizedTerm)
  return tokens.some((token) => haystack.includes(token))
}

const filterSearchRows = (rows, { term = '', includeCatalog = false, inStockOnly = false, limit = DEFAULT_SEARCH_LIMIT } = {}) =>
  (rows || [])
    .filter((drug) => !isInactiveDrug(drug))
    .filter((drug) => includeCatalog || shouldShowDrugOutsideInventory(drug))
    .filter((drug) => !inStockOnly || Number.parseFloat(drug?.quantity ?? 0) > 0)
    .filter((drug) => drugMatchesSearch(drug, term))
    .slice(0, limit)

const coalesceInventoryRead = createCoalescedCloudRead()
const getAllDrugsDirectly = (branchId = null) => coalesceInventoryRead(branchId, async () => {
  const rows = []
  let from = 0

  while (true) {
    const to = from + DRUGS_PER_PAGE - 1
    let query = supabase
      .from('drugs')
      .select(DRUG_LIST_SELECT)
      .order('name')
      .order('id')

    if (branchId) {
      query = query.eq('branch_id', branchId)
    }

    const { data, error } = await query.range(from, to)

    if (error) {
      throw error
    }

    rows.push(...(data || []))

    if (!data || data.length < DRUGS_PER_PAGE) {
      break
    }

    from += DRUGS_PER_PAGE
  }

  return rows.filter((drug) => !isInactiveDrug(drug))
})

const getAllDrugsViaTierAccess = async (includeCatalog = false, branchId = null) => {
  const payload = {
    action: 'get_drugs',
    includeCatalog,
  }

  if (branchId) {
    payload.branchId = branchId
  }

  const response = await invokeTierAccess(payload)

  return (response.drugs || []).filter((drug) => !isInactiveDrug(drug))
}

// Get all drugs
export const getAllDrugs = async (options = {}) => {
  const includeCatalog = Boolean(options.includeCatalog)
  const useTierAccess = Boolean(options.useTierAccess)
  const preferDirectRead = Boolean(options.preferDirectRead)
  const branchId = normalizeText(options.branchId) || null

  // ✅ OFFLINE-FIRST PATCH START
  return await routeRead({
    label: 'inventory',
    local: async () => await getBranchInventory({ limit: 20000 }),
    cloud: async () => {
      if (preferDirectRead) {
        const drugs = await getAllDrugsDirectly(branchId)
        return includeCatalog ? drugs : drugs.filter(shouldShowDrugOutsideInventory)
      }

      if (includeCatalog || useTierAccess || branchId) {
        return getAllDrugsViaTierAccess(includeCatalog, branchId)
      }

      const drugs = await getAllDrugsDirectly(branchId)
      return drugs.filter(shouldShowDrugOutsideInventory)
    },
    fallback: [],
  })
  // ✅ OFFLINE-FIRST PATCH END
}

export const provisionDefaultMedicationCatalog = async (branchId = null) => {
  const payload = { action: 'provision_default_medication_catalog' }
  if (branchId) payload.branchId = branchId
  return await invokeTierAccess(payload)
}

const getSearchLimit = (value) => {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_SEARCH_LIMIT
  }

  return Math.min(parsed, MAX_SEARCH_LIMIT)
}

// Get drug by ID
export const getDrugById = async (id) => {
  const { data, error } = await supabase
    .from('drugs')
    .select(DRUG_LIST_SELECT)
    .eq('id', id)
    .single()
  
  if (error) throw error
  return data
}

const fromBranchDrug = (row) => row && ({
  ...row,
  is_nhis_listed: Boolean(row.is_nhis_listed),
  sale_on_return: Boolean(row.sale_on_return),
})

// Add new drug
export const addDrug = async (drugData) => {
  const name = assertSafeDrugName(drugData.name)
  const batchNumber = normalizeText(drugData.batchNumber) || null

  const drug = {
    name,
    batchNumber,
    expiryDate: drugData.expiryDate,
    quantity: assertNonNegativeNumber(drugData.quantity, 'Quantity'),
    price: assertNonNegativeNumber(drugData.price, 'Price'),
    costPrice: assertNonNegativeNumber(drugData.costPrice || 0, 'Cost price'),
    nhisCode: normalizeText(drugData.nhisCode) || null,
    nhisPrice:
      drugData.nhisPrice === undefined || drugData.nhisPrice === null || drugData.nhisPrice === ''
        ? null
        : assertNonNegativeNumber(drugData.nhisPrice, 'NHIS price'),
    nhisUnit: normalizeText(drugData.nhisUnit) || null,
    isNhisListed: Boolean(drugData.isNhisListed),
    // ✅ NHIS PHARMACY LEVEL PATCH START
    medicineAccessLevel: normalizeMedicineAccessLevel(drugData.medicineAccessLevel) || null,
    requiredPharmacyLevel: normalizePharmacyLevel(drugData.requiredPharmacyLevel) || null,
    // ✅ NHIS PHARMACY LEVEL PATCH END
    supplier: normalizeText(drugData.supplier) || null,
    category: normalizeText(drugData.category) || null,
    description: normalizeText(drugData.description) || null,
    reorderLevel: assertNonNegativeNumber(drugData.reorderLevel || 10, 'Reorder level'),
    targetStockLevel: assertOptionalTargetStockLevel(drugData.targetStockLevel, drugData.reorderLevel || 10),
    unit: normalizeText(drugData.unit) || 'tablet',
    saleOnReturn: Boolean(drugData.saleOnReturn),
    branchId: normalizeText(drugData.branchId) || null,
  }

  const response = await routeWrite({
    label: 'create drug',
    local: async () => ({
      drug: fromBranchDrug(await createBranchDrug(drug)),
      action: 'create_offline',
    }),
    cloud: () => invokeTierAccess({ action: 'create_drug', drug }),
  })

  if (!response?.drug?.id) {
    throw new Error('Drug was not created correctly. Please try again.')
  }

  return {
    ...response.drug,
    _saveAction: response.action || 'create',
  }
}

// Update drug
export const updateDrug = async (id, drugData) => {
  const name = assertSafeDrugName(drugData.name)
  const batchNumber = normalizeText(drugData.batchNumber) || null
  const payload = {
    name,
    batchNumber,
    expiryDate: drugData.expiryDate,
    quantity: assertNonNegativeNumber(drugData.quantity, 'Quantity'),
    price: assertNonNegativeNumber(drugData.price, 'Price'),
    supplier: normalizeText(drugData.supplier) || null,
    saleOnReturn: Boolean(drugData.saleOnReturn),
  }

  // what the edit form showed, so the server can tell a real stock change from an old figure
  if (drugData.originalQuantity !== undefined && drugData.originalQuantity !== null) {
    payload.originalQuantity = Number(drugData.originalQuantity)
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'costPrice')) {
    payload.costPrice = assertNonNegativeNumber(drugData.costPrice || 0, 'Cost price')
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'category')) {
    payload.category = normalizeText(drugData.category) || null
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'description')) {
    payload.description = normalizeText(drugData.description) || null
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'reorderLevel')) {
    payload.reorderLevel = assertNonNegativeNumber(drugData.reorderLevel || 10, 'Reorder level')
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'targetStockLevel')) {
    // Only pre-checked here when this same call also sets reorderLevel — otherwise
    // the current reorder level isn't known client-side, and the server (which
    // does know it) is the authority anyway.
    payload.targetStockLevel = Object.prototype.hasOwnProperty.call(payload, 'reorderLevel')
      ? assertOptionalTargetStockLevel(drugData.targetStockLevel, payload.reorderLevel)
      : (drugData.targetStockLevel === '' || drugData.targetStockLevel == null
          ? null
          : assertNonNegativeNumber(drugData.targetStockLevel, 'Target stock level'))
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'unit')) {
    payload.unit = normalizeText(drugData.unit) || 'tablet'
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'nhisCode')) {
    payload.nhisCode = normalizeText(drugData.nhisCode) || null
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'nhisPrice')) {
    payload.nhisPrice =
      drugData.nhisPrice === undefined || drugData.nhisPrice === null || drugData.nhisPrice === ''
        ? null
        : assertNonNegativeNumber(drugData.nhisPrice, 'NHIS price')
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'nhisUnit')) {
    payload.nhisUnit = normalizeText(drugData.nhisUnit) || null
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'isNhisListed')) {
    payload.isNhisListed = Boolean(drugData.isNhisListed)
  }

  // ✅ NHIS PHARMACY LEVEL PATCH START
  if (Object.prototype.hasOwnProperty.call(drugData, 'medicineAccessLevel')) {
    payload.medicineAccessLevel = normalizeMedicineAccessLevel(drugData.medicineAccessLevel) || null
  }

  if (Object.prototype.hasOwnProperty.call(drugData, 'requiredPharmacyLevel')) {
    payload.requiredPharmacyLevel = normalizePharmacyLevel(drugData.requiredPharmacyLevel) || null
  }
  // ✅ NHIS PHARMACY LEVEL PATCH END

  const response = await routeWrite({
    label: 'update drug',
    local: async () => ({ drug: fromBranchDrug(await updateBranchDrug(id, payload)) }),
    cloud: () => invokeTierAccess({ action: 'update_drug', drugId: id, drug: payload }),
  })

  return response.drug
}

// Delete drug (soft delete by setting status to inactive)
export const deleteDrug = async (id) => {
  const response = await invokeTierAccess({
    action: 'delete_drug',
    drugId: id,
  })
  return response.drug
}

export const transferDrugToBranch = async ({
  drugId,
  destinationBranchId,
  quantity,
  notes = '',
}) => {
  // One medicine, one destination. This dispatches a transfer that the receiving branch must still
  // confirm (see branchTransferService); stock only reaches the destination once it does.
  const id = assertRequiredText(drugId, 'Drug')
  const { data: source, error: sourceError } = await supabase
    .from('drugs')
    .select('branch_id')
    .eq('id', id)
    .maybeSingle()

  if (sourceError) {
    throw sourceError
  }
  if (!source?.branch_id) {
    throw new Error('This medicine is not assigned to a branch yet.')
  }

  return dispatchBranchTransfer({
    sourceBranchId: source.branch_id,
    destinationBranchId: assertRequiredText(destinationBranchId, 'Destination branch'),
    items: [{ drugId: id, quantity: assertNonNegativeNumber(quantity, 'Transfer quantity') }],
    notes: normalizeText(notes),
  })
}

// Search drugs
export const searchDrugs = async (searchTerm, options = {}) => {
  const term = sanitizeSearchTerm(searchTerm)
  const limit = getSearchLimit(options.limit)
  const includeCatalog = Boolean(options.includeCatalog)
  const useTierAccess = Boolean(options.useTierAccess)
  const inStockOnly = Boolean(options.inStockOnly)
  const tokens = normalizeDrugSearchTokens(term)
  const branchId = normalizeText(options.branchId) || null

  if (useTierAccess) {
    const loadMatches = async (queryTerm) => {
      const payload = {
        action: 'get_drugs',
        includeCatalog,
        searchTerm: queryTerm,
        limit,
        inStockOnly,
      }

      if (branchId) {
        payload.branchId = branchId
      }

      const response = await invokeTierAccess(payload)

      return filterSearchRows(response.drugs || [], {
        term,
        includeCatalog,
        inStockOnly,
        limit,
      })
    }

    const matches = await loadMatches(term)
    if (matches.length > 0 || tokens.length <= 1) {
      return matches
    }

    return loadMatches(tokens[0])
  }

  let query = supabase
    .from('drugs')
    .select(DRUG_LIST_SELECT)
    .eq('status', 'active')
    .order('name')
    .order('id')
    .limit(limit)

  if (term) {
    const searchParts = [term, ...tokens]
      .map((part) => part.replace(/[%_,]/g, ''))
      .filter(Boolean)
      .flatMap((part) => [
        `name.ilike.%${part}%`,
        `batch_number.ilike.%${part}%`,
        `category.ilike.%${part}%`,
        `description.ilike.%${part}%`,
        `supplier.ilike.%${part}%`,
      ])

    query = query.or([...new Set(searchParts)].join(','))
  }

  if (inStockOnly) {
    query = query.gt('quantity', 0)
  }

  if (branchId) {
    query = query.eq('branch_id', branchId)
  }

  const { data, error } = await query

  if (error) {
    throw error
  }

  return filterSearchRows(data || [], {
    term,
    includeCatalog,
    inStockOnly,
    limit,
  })
}

// Get low stock drugs
// `branchId` limits the alerts to one branch (BRANCH-001). The database views behind the organisation-wide
// alerts carry no branch, so a branch is read through the branch-aware inventory call and filtered here.
const isLowStockDrug = (drug) =>
  Number.parseFloat(drug?.quantity ?? 0) <= Number.parseFloat(drug?.reorder_level ?? drug?.reorderLevel ?? 10)

const isExpiringSoonDrug = (drug, today = new Date()) => {
  if (!drug?.expiry_date) return false
  const soon = new Date(today)
  soon.setDate(soon.getDate() + 30)
  const expiry = new Date(drug.expiry_date)
  return expiry >= today && expiry <= soon
}

export const getLowStockDrugs = async ({ force = false, branchId = '' } = {}) => {
  const scopedBranchId = normalizeText(branchId)
  // ✅ OFFLINE-FIRST PATCH START
  return await getCachedInventoryAlert(`low-stock:${scopedBranchId || 'all'}`, async () => await routeRead({
    label: 'low stock alerts',
    local: async () => {
      const rows = await getBranchInventory({ limit: 20000 })
      return rows.filter((drug) =>
        shouldAlertForDrug(drug) &&
        Number.parseFloat(drug?.quantity ?? 0) <= Number.parseFloat(drug?.reorder_level ?? drug?.reorderLevel ?? 10)
      )
    },
    cloud: async () => {
      if (scopedBranchId) {
        const rows = await getAllDrugsViaTierAccess(false, scopedBranchId)
        return rows.filter((drug) => shouldAlertForDrug(drug) && isLowStockDrug(drug))
      }

      const { data, error } = await supabase
        .from('low_stock_drugs')
        .select('*')

      if (error) throw error
      return (data || []).filter(shouldAlertForDrug)
    },
    fallback: [],
  }), { force })
  // ✅ OFFLINE-FIRST PATCH END
}

// Get expiring drugs (within 30 days)
export const getExpiringDrugs = async ({ force = false, branchId = '' } = {}) => {
  const scopedBranchId = normalizeText(branchId)
  // ✅ OFFLINE-FIRST PATCH START
  return await getCachedInventoryAlert(`expiring:${scopedBranchId || 'all'}`, async () => await routeRead({
    label: 'expiring inventory alerts',
    local: async () => {
      const today = new Date()
      const soon = new Date(today)
      soon.setDate(soon.getDate() + 30)
      return (await getBranchInventory({ limit: 20000 })).filter((drug) => {
        if (!shouldAlertForDrug(drug) || !drug?.expiry_date) return false
        const expiry = new Date(drug.expiry_date)
        return expiry >= today && expiry <= soon
      })
    },
    cloud: async () => {
      if (scopedBranchId) {
        const rows = await getAllDrugsViaTierAccess(false, scopedBranchId)
        return rows.filter((drug) => shouldAlertForDrug(drug) && isExpiringSoonDrug(drug))
      }

      const { data, error } = await supabase
        .from('expiring_soon_drugs')
        .select('*')

      if (error) throw error
      return (data || []).filter(shouldAlertForDrug)
    },
    fallback: [],
  }), { force })
  // ✅ OFFLINE-FIRST PATCH END
}

// Get expired drugs
export const getExpiredDrugs = async () => {
  const { data, error } = await supabase
    .from('expired_drugs')
    .select('*')
  
  if (error) throw error
  return (data || []).filter(shouldAlertForDrug)
}

// Calculate drug status based on quantity and expiry
export const calculateDrugStatus = (drug) => {
  if (isDefaultCatalogDrug(drug) && Number.parseFloat(drug.quantity ?? 0) <= 0) {
    return 'catalog'
  }

  const today = new Date()
  const expiryDate = new Date(drug.expiry_date)
  const daysUntilExpiry = Math.ceil((expiryDate - today) / (1000 * 60 * 60 * 24))
  
  // Check if expired
  if (daysUntilExpiry < 0) {
    return 'expired'
  }
  
  // Check if expiring soon (within 30 days)
  if (daysUntilExpiry <= 30) {
    return 'expiring'
  }
  
  // Check if low stock
  const reorderLevel = drug.reorder_level || 10
  if (drug.quantity <= reorderLevel) {
    return 'low'
  }
  
  return 'good'
}
