import { describe, expect, it } from 'vitest'
import { getIncompleteDrugs, getMissingDetails, isExpiryNotSet, isPriceMissing, NOT_SET_EXPIRY_DATE } from './incompleteStock'
import { NOT_SET_EXPIRY_DATE as SERVER_NOT_SET_EXPIRY_DATE } from '../../supabase/functions/_shared/drugInventory.ts'

describe('INVENTORY-003 incomplete stock', () => {
  it('uses the same "not set" date as the server', () => {
    expect(NOT_SET_EXPIRY_DATE).toBe(SERVER_NOT_SET_EXPIRY_DATE)
  })

  it('finds a missing price and a not-set expiry date', () => {
    expect(isPriceMissing({ price: 0 })).toBe(true)
    expect(isPriceMissing({ price: 0, is_nhis_listed: true, nhis_code: 'A', nhis_price: 5 })).toBe(false)
    expect(isPriceMissing({ price: 12 })).toBe(false)
    expect(isExpiryNotSet({ expiry_date: NOT_SET_EXPIRY_DATE })).toBe(true)
    expect(isExpiryNotSet({ expiry_date: '2028-02-29' })).toBe(false)
    expect(isExpiryNotSet({})).toBe(false)
  })

  it('lists stock that needs details, not catalogue rows or removed medicines', () => {
    const drugs = [
      { id: 1, price: 0, expiry_date: '2028-01-01', status: 'active' },
      { id: 2, price: 5, expiry_date: NOT_SET_EXPIRY_DATE, status: 'active' },
      { id: 3, price: 5, expiry_date: '2028-01-01', status: 'active' },
      { id: 4, price: 0, expiry_date: NOT_SET_EXPIRY_DATE, batch_number: 'PDF-IMP-0001', status: 'active' },
      { id: 5, price: 0, expiry_date: '2028-01-01', status: 'inactive' },
    ]
    expect(getIncompleteDrugs(drugs).map((drug) => drug.id)).toEqual([1, 2])
    expect(getMissingDetails(drugs[0])).toEqual(['price'])
    expect(getMissingDetails(drugs[1])).toEqual(['expiry date'])
  })
})
