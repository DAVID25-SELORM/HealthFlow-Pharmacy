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

  it('INVENTORY-003 imports a row with a blank price, expiry date or quantity and warns about it', () => {
    const result = validateImportData([
      { name: 'No Price', expiry_date: '2030-01-01', quantity: 5, price: '' },
      { name: 'No Date', expiry_date: '', quantity: 5, price: 3 },
      { name: 'No Quantity', expiry_date: '2030-01-01', quantity: '', price: 3 },
      { name: 'Complete', expiry_date: '2030-01-01', quantity: 5, price: 3 },
      { name: 'Bad Price', expiry_date: '2030-01-01', quantity: 5, price: 'GHS 5' },
      { name: 'Bad Date', expiry_date: '31/12/2030', quantity: 5, price: 3 },
    ])
    expect(result.validCount).toBe(4)
    expect(result.invalidCount).toBe(2)
    expect(result.incompleteCount).toBe(3)
    expect(result.incompleteRows.map((row) => row.missing)).toEqual([['price'], ['expiry date'], ['quantity']])
    expect(result.validRows[0]).toMatchObject({ name: 'No Price', price: '' })
  })

  it('INVENTORY-003 a blank price, expiry date or quantity never erases what an existing medicine holds', () => {
    const blank = { name: 'Paracetamol', quantity: '', price: '', expiry_date: '' }
    const blankValues = { ...values, quantity: 0, price: 0, expiry_date: '2099-12-31' }
    expect(buildImportUpdate(blankValues, blank, existing, 'replace')).toEqual({ name: 'Paracetamol' })
    expect(buildImportUpdate(blankValues, blank, existing, 'add').quantity).toBe(40)
    expect(buildImportUpdate({ ...blankValues, price: 9 }, { ...blank, price: 9 }, existing, 'replace')).toMatchObject({ price: 9 })
  })

  it('sends a big file in small batches, joins the results and reports progress', async () => {
    invoke.mockReset()
    invoke.mockImplementation(async ({ drugs }) => ({
      created: drugs, reactivated: [], updated: [], successful: drugs, failed: [],
    }))
    const rows = Array.from({ length: 120 }, (_, index) => ({ name: `Drug ${index}`, quantity: 1, price: 2, expiry_date: '2030-01-01' }))
    const progress = []
    const result = await importDrugs(rows, { branchId: 'b2', quantityMode: 'replace', onProgress: (step) => progress.push(step) })
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(invoke.mock.calls.map(([call]) => call.drugs.length)).toEqual([50, 50, 20])
    expect(result.successful).toHaveLength(120)
    expect(result.created).toHaveLength(120)
    expect(progress).toEqual([{ done: 50, total: 120 }, { done: 100, total: 120 }, { done: 120, total: 120 }])
  })

  it('stops at the first batch that fails and says how to finish without counting stock twice', async () => {
    invoke.mockReset()
    invoke
      .mockResolvedValueOnce({ created: [], reactivated: [], updated: [], successful: [{}], failed: [] })
      .mockRejectedValueOnce(new Error('Function failed due to not having enough compute resources'))
    const rows = Array.from({ length: 120 }, (_, index) => ({ name: `Drug ${index}`, quantity: 1, price: 2, expiry_date: '2030-01-01' }))
    await expect(importDrugs(rows, { quantityMode: 'add' })).rejects.toMatchObject({
      savedRows: 50,
      message: expect.stringContaining('Replace current stock'),
    })
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('sends the chosen branch and quantity choice, and refuses to guess', async () => {
    await expect(importDrugs([sourceRow], { branchId: 'b2' })).rejects.toThrow('add to or replace')
    await importDrugs([sourceRow], { branchId: 'b2', quantityMode: 'add' })
    expect(invoke).toHaveBeenCalledWith({
      action: 'bulk_import_drugs', drugs: [sourceRow], quantityMode: 'add', branchId: 'b2',
    })
  })
})
