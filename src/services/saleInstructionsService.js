// Keeps the till's medicine instructions with a cloud sale, so the slip can be printed again. A sale on the offline
// server keeps them with its own items instead.
import { supabase } from '../lib/supabase'
import { normalizeInstructions } from '../../local-branch-server/src/medicineInstructions.js'

const TABLE = 'sale_medicine_instructions'

// The app can be updated before the database change is applied. Until then sales work as before.
export const isSaleInstructionsNotInstalled = (error) =>
  ['PGRST205', '42P01'].includes(String(error?.code || '')) ||
  new RegExp(`(could not find the table|relation).*${TABLE}`, 'i').test(String(error?.message || ''))

export const toSaleInstructionLines = (items = []) => items
  .map((item) => ({
    drug_id: item.drugId || item.drug_id || null,
    name: String(item.name || item.drug_name || '').slice(0, 200),
    instructions: normalizeInstructions(item.instructions),
  }))
  .filter((line) => line.drug_id && line.instructions)

// Never fails the sale: the stock and money are already recorded when this runs.
export const saveSaleInstructions = async ({ saleId, organizationId, items }) => {
  const lines = toSaleInstructionLines(items)
  if (!lines.length || !saleId || !organizationId) return { saved: false, reason: 'nothing_to_save' }
  try {
    const { error } = await supabase.from(TABLE).insert({ sale_id: saleId, organization_id: organizationId, lines })
    if (error) throw error
    return { saved: true }
  } catch (error) {
    if (isSaleInstructionsNotInstalled(error)) return { saved: false, reason: 'not_installed' }
    console.warn('The sale was saved, but its medicine instructions were not.', { code: error?.code || null })
    return { saved: false, reason: 'failed' }
  }
}

// Reprinting a receipt must still work when the instructions cannot be read.
export const addSaleInstructions = async (sale) => {
  if (!sale?.id || !sale.sale_items?.length) return sale
  try {
    const { data, error } = await supabase.from(TABLE).select('lines').eq('sale_id', sale.id).maybeSingle()
    if (error) throw error
    const byDrug = new Map((data?.lines || []).map((line) => [String(line.drug_id), line.instructions]))
    if (!byDrug.size) return sale
    return {
      ...sale,
      sale_items: sale.sale_items.map((item) => (byDrug.has(String(item.drug_id))
        ? { ...item, instructions: byDrug.get(String(item.drug_id)) }
        : item)),
    }
  } catch (error) {
    if (!isSaleInstructionsNotInstalled(error)) {
      console.warn('Medicine instructions could not be loaded for this sale.', { code: error?.code || null })
    }
    return sale
  }
}
