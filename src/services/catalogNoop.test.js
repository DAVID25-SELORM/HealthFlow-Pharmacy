import { expect, it } from 'vitest'
import { hasCatalogChanges } from '../../supabase/functions/_shared/drugInventory.ts'
it('skips unchanged catalog data despite a fresh timestamp', () => {
  expect(hasCatalogChanges({ price: 2, quantity: 4, updated_at: 'old' }, { price: 2, quantity: 4, updated_at: 'new' })).toBe(false)
})
it('retains real price, stock, status and null-value corrections', () => {
  for (const values of [{ price: 3 }, { quantity: 5 }, { status: 'active' }, { nhis_code: 'A' }]) {
    expect(hasCatalogChanges({ price: 2, quantity: 4, status: 'inactive', nhis_code: null }, values)).toBe(true)
  }
})
