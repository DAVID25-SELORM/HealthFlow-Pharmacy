// Private Insurance pricing at the till.
//
// The patient's bill is always the pharmacy's normal selling price. For each medicine the insurer covers its own
// agreed price when the pharmacy has recorded one for that insurer, otherwise the normal selling price. When the
// insurer's price is lower than the selling price the patient pays the difference. An insurer price above the
// selling price is capped at the selling price (an insurer never pays more than the bill). When the insurer has a
// per-visit limit the insurer's share is capped at the limit and the rest moves to the patient.

const money = (value) => Math.round((Number(value) || 0) * 100) / 100

export const normalizeMedicineKey = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

export const normalizeInsurerKey = (value) => normalizeMedicineKey(value)

/** Finds the pharmacy's configuration for an insurer by name (case and spacing ignored). */
export const findInsurerConfig = (providers = [], insurerName = '') => {
  const key = normalizeInsurerKey(insurerName)
  if (!key) return null
  return providers.find((provider) => normalizeInsurerKey(provider?.name) === key && provider?.is_active !== false) || null
}

const buildPriceIndex = (prices = []) => {
  const byDrugId = new Map()
  const byName = new Map()
  for (const row of prices) {
    const price = Number(row?.price)
    if (!Number.isFinite(price) || price < 0) continue
    if (row.drug_id) byDrugId.set(String(row.drug_id), price)
    const key = normalizeMedicineKey(row.medicine_name || row.medicine_key)
    if (key) byName.set(key, price)
  }
  return { byDrugId, byName }
}

/** The insurer's agreed unit price for a medicine, or null when the insurer has none for it. */
export const findInsurerUnitPrice = (priceIndex, item) => {
  if (!priceIndex) return null
  const drugId = item?.drugId ?? item?.drug_id ?? item?.id
  if (drugId && priceIndex.byDrugId.has(String(drugId))) return priceIndex.byDrugId.get(String(drugId))
  const key = normalizeMedicineKey(item?.name ?? item?.drug_name)
  if (key && priceIndex.byName.has(key)) return priceIndex.byName.get(key)
  return null
}

/**
 * Works out the insurer's share and the patient's share of a Private Insurance sale.
 *
 * @param {object} input
 * @param {Array<{drugId?:string,name:string,quantity:number,price:number}>} input.items selling-price lines
 * @param {number} [input.billTotal] the sale total after any discount (defaults to the sum of the lines)
 * @param {object|null} [input.insurer] { name, per_visit_limit, prices: [{ drug_id, medicine_name, price }] }
 */
export const calculatePrivateInsuranceCover = ({ items = [], billTotal, insurer = null } = {}) => {
  const priceIndex = insurer ? buildPriceIndex(insurer.prices || []) : null
  const lines = items.map((item) => {
    const quantity = Math.max(0, Number(item.quantity) || 0)
    const sellingUnitPrice = Math.max(0, money(item.price))
    const sellingLineTotal = money(quantity * sellingUnitPrice)
    const agreedUnitPrice = findInsurerUnitPrice(priceIndex, item)
    const usesInsurerPrice = agreedUnitPrice !== null
    const insurerUnitPrice = usesInsurerPrice ? Math.min(money(agreedUnitPrice), sellingUnitPrice) : sellingUnitPrice
    const insurerLineTotal = money(quantity * insurerUnitPrice)
    return {
      drugId: item.drugId ?? item.id ?? null,
      name: item.name,
      quantity,
      sellingUnitPrice,
      sellingLineTotal,
      usesInsurerPrice,
      agreedUnitPrice: usesInsurerPrice ? money(agreedUnitPrice) : null,
      insurerUnitPrice,
      insurerLineTotal,
      priceGap: money(sellingLineTotal - insurerLineTotal),
    }
  })

  const linesTotal = money(lines.reduce((sum, line) => sum + line.sellingLineTotal, 0))
  const bill = money(billTotal === undefined || billTotal === null ? linesTotal : Math.max(0, Number(billTotal) || 0))
  const insurerPriceTotal = money(lines.reduce((sum, line) => sum + line.insurerLineTotal, 0))
  const priceGapTotal = money(lines.reduce((sum, line) => sum + line.priceGap, 0))

  // A discount can bring the bill below the insurer's priced total; the insurer never pays more than the bill.
  const coverBeforeLimit = Math.min(insurerPriceTotal, bill)
  const limit = Number(insurer?.per_visit_limit)
  const hasLimit = Number.isFinite(limit) && limit > 0
  const insuranceCover = money(hasLimit ? Math.min(coverBeforeLimit, limit) : coverBeforeLimit)
  const limitApplied = hasLimit && coverBeforeLimit > limit + 0.004
  const amountOverLimit = limitApplied ? money(coverBeforeLimit - limit) : 0

  return {
    lines,
    billTotal: bill,
    insurerPriceTotal,
    priceGapTotal,
    insuranceCover,
    patientPays: money(bill - insuranceCover),
    perVisitLimit: hasLimit ? money(limit) : null,
    limitApplied,
    amountOverLimit,
    insurerHasPrices: Boolean(priceIndex && (priceIndex.byDrugId.size || priceIndex.byName.size)),
  }
}

/**
 * Claim lines for the insurer: each line carries the insurer's unit price, scaled down proportionally when the
 * final agreed cover is lower than the insurer-priced total (per-visit limit, discount, or a cashier adjustment),
 * so the claim lines always add up to the amount the insurer is asked to pay.
 */
export const buildPrivateInsuranceClaimItems = (cover, finalCover = cover.insuranceCover) => {
  const target = money(Math.max(0, Math.min(Number(finalCover) || 0, cover.billTotal)))
  const base = cover.insurerPriceTotal
  if (target <= 0 || base <= 0) return []
  const scale = Math.min(target / base, cover.billTotal / base)
  const items = cover.lines
    .filter((line) => line.quantity > 0)
    .map((line) => ({
      drugId: line.drugId,
      name: line.name,
      quantity: line.quantity,
      // Claim unit prices are stored to 2 decimals, so round here to keep the claim total the server stores.
      price: money(line.insurerUnitPrice * scale),
    }))
  return items
}
