import { describe, expect, it, vi } from 'vitest'
import { buildImportUpdate } from '../../supabase/functions/_shared/drugInventory.ts'

const invoke = vi.fn()
vi.mock('./tierAccessService', () => ({ invokeTierAccess: (...args) => invoke(...args) }))

const { importDrugs, validateImportData } = await import('./drugImportService')

const existing = { status: 'active', quantity: '40.00' }
// What tier-access builds from a row that only has the required columns.
const values = {
  name: 'Paracetamol', quantity: 10, price: 6, expiry_date: '2030-01-01', cost_price: 0, nhis_code: null,
  nhis_price: null, is_nhis_listed: false, medicine_access_level: null, chemical_shop_sale_permitted: false,
  supplier: null, reorder_level: 10, unit: 'tablet',
}
const sourceRow = { name: 'Paracetamol', quantity: 10, price: 6, expiry_date: '2030-01-01' }

describe('INVENTORY-002 Excel import into an existing medicine', () => {
  it('changes only what the file provides', () => {
    expect(buildImportUpdate(values, sourceRow, existing, 'replace')).toEqual({
      name: 'Paracetamol', quantity: 10, price: 6, expiry_date: '2030-01-01',
    })
    expect(buildImportUpdate({ ...values, unit: 'box' }, { ...sourceRow, cost_price: 0, unit: 'box' }, existing, 'replace'))
      .toMatchObject({ cost_price: 0, unit: 'box' })
  })

  it('adds a delivery to current stock, or replaces it', () => {
    expect(buildImportUpdate(values, sourceRow, existing, 'add').quantity).toBe(50)
    expect(buildImportUpdate(values, sourceRow, existing, 'replace').quantity).toBe(10)
    // An older page sends no choice and keeps the old replace behaviour.
    expect(buildImportUpdate(values, sourceRow, existing, undefined).quantity).toBe(10)
  })

  it('does not add to stock left on a removed medicine', () => {
    expect(buildImportUpdate(values, sourceRow, { status: 'deleted', quantity: 40 }, 'add').quantity).toBe(10)
  })

  it('leaves blank optional cells out of the upload', () => {
    const [row] = validateImportData([{ ...sourceRow, supplier: '', cost_price: '', unit: '' }]).validRows
    expect(Object.keys(row).sort()).toEqual(['batch_number', 'expiry_date', 'name', 'price', 'quantity', 'status'])
    expect(validateImportData([{ ...sourceRow, cost_price: 0 }]).validRows[0].cost_price).toBe(0)
  })

  it('sends the chosen branch and quantity choice, and refuses to guess', async () => {
    await expect(importDrugs([sourceRow], { branchId: 'b2' })).rejects.toThrow('add to or replace')
    await importDrugs([sourceRow], { branchId: 'b2', quantityMode: 'add' })
    expect(invoke).toHaveBeenCalledWith({
      action: 'bulk_import_drugs', drugs: [sourceRow], quantityMode: 'add', branchId: 'b2',
    })
  })
})
