export const ACTIVE_DRUG_DUPLICATE_ERROR =
  'This medicine already exists in inventory. Search for it and update the stock instead.'

// Ignore bookkeeping timestamps when deciding whether catalog sync has work.
// Keep strict value comparisons: normalization differences are real updates.
export const hasCatalogChanges = (existing: Record<string, unknown>, values: Record<string, unknown>) =>
  Object.entries(values).some(([key, value]) => key !== 'updated_at' && existing[key] !== value)

const normalizeStatus = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

export const isActiveDrugRecord = (drug: Record<string, unknown> | null | undefined) =>
  normalizeStatus(drug?.status) === 'active'

export const getExistingDrugSaveAction = (
  drug: Record<string, unknown> | null | undefined
): 'create' | 'reactivate' | 'update_existing' => {
  if (!drug) {
    return 'create'
  }

  return isActiveDrugRecord(drug) ? 'update_existing' : 'reactivate'
}

// INVENTORY-003: a spreadsheet row with no expiry date is stored with this "not set" date until the real one is
// entered. It is far enough away that it never counts as expired or expiring, and screens show it as not set.
export const NOT_SET_EXPIRY_DATE = '2099-12-31'

// Fields a spreadsheet may leave out. A blank one must not erase what the medicine already holds.
const IMPORT_OPTIONAL_FIELDS = [
  'price', 'expiry_date', 'quantity', 'cost_price', 'nhis_code', 'nhis_price', 'nhis_unit', 'is_nhis_listed', 'medicine_access_level',
  'chemical_shop_sale_permitted', 'epharmacy_sale_class', 'supplier', 'category', 'description',
  'reorder_level', 'unit',
]

// INVENTORY-002. `quantityMode` 'add' is a delivery; anything else sets the stock to the file's number.
// Stock left on a removed medicine is not added to when the import restores it.
export const buildImportUpdate = (
  values: Record<string, unknown>,
  sourceRow: Record<string, unknown>,
  existing: Record<string, unknown>,
  quantityMode: unknown
) => {
  const update = Object.fromEntries(
    Object.entries(values).filter(
      ([key]) => !IMPORT_OPTIONAL_FIELDS.includes(key) || String(sourceRow[key] ?? '').trim() !== ''
    )
  )

  if (quantityMode === 'add' && isActiveDrugRecord(existing)) {
    update.quantity = Math.round((Number(existing.quantity || 0) + Number(values.quantity)) * 100) / 100
  }

  return update
}
