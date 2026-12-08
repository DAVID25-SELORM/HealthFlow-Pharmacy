// One rule for "low stock", used by the Dashboard, Inventory, Reports and reordering:
// at or below a reorder level above zero. A catalogue row that has never been stocked is not
// low, it is simply not stocked, and neither is an inactive medicine.
const CATALOGUE_BATCH_PREFIX = 'PDF-IMP-'

export const isLowStock = (drug = {}) => {
  if (String(drug.status || 'active').toLowerCase() === 'inactive') return false
  const quantity = Number.parseFloat(drug.quantity ?? 0) || 0
  const batch = String(drug.batch_number || drug.batchNumber || drug.batch || '').toUpperCase()
  if (batch.startsWith(CATALOGUE_BATCH_PREFIX) && quantity <= 0) return false
  const level = Number.parseFloat(drug.reorder_level ?? drug.reorderLevel ?? 10) || 0
  return level > 0 && quantity <= level
}
