import { getEffectiveSellingPrice } from './drugPricing'

// INVENTORY-003: a medicine imported without an expiry date is stored with this placeholder date.
// Keep it equal to NOT_SET_EXPIRY_DATE in supabase/functions/_shared/drugInventory.ts.
export const NOT_SET_EXPIRY_DATE = '2099-12-31'

const expiryOf = (drug) => String(drug?.expiry_date || drug?.expiryDate || drug?.expiry || '').slice(0, 10)

export const isExpiryNotSet = (drug) => expiryOf(drug) >= '2099-01-01'

// A medicine with no selling price (and no NHIS catalogue price to fall back on) cannot be sold.
export const isPriceMissing = (drug) => getEffectiveSellingPrice(drug) <= 0

// Catalogue placeholders are not stock the pharmacy has entered, so they are never "incomplete".
const isCatalogueBatch = (drug) => /^(PDF-IMP-|NHIS-)/i.test(String(drug?.batch_number || drug?.batch || ''))

export const getMissingDetails = (drug) => {
  if (!drug || drug.status === 'inactive' || isCatalogueBatch(drug)) return []
  const missing = []
  if (isPriceMissing(drug)) missing.push('price')
  if (isExpiryNotSet(drug)) missing.push('expiry date')
  return missing
}

export const getIncompleteDrugs = (drugs) =>
  (Array.isArray(drugs) ? drugs : []).filter((drug) => getMissingDetails(drug).length > 0)

export const NO_PRICE_SALE_MESSAGE = (name) =>
  `${name || 'This medicine'} has no selling price yet, so it cannot be sold. Set its price in Inventory first.`
