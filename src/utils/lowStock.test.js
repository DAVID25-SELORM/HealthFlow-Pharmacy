import { describe, expect, it } from 'vitest'
import { isLowStock } from './lowStock'

describe('isLowStock', () => {
  it('is at or below a reorder level above zero', () => {
    expect(isLowStock({ quantity: 5, reorder_level: 5 })).toBe(true)
    expect(isLowStock({ quantity: 0, reorder_level: 5 })).toBe(true)
    expect(isLowStock({ quantity: 6, reorder_level: 5 })).toBe(false)
    expect(isLowStock({ quantity: 0, reorder_level: 0 })).toBe(false)
    expect(isLowStock({ quantity: 3 })).toBe(true)
  })

  it('ignores unstocked catalogue rows and inactive medicines, but not stocked ones', () => {
    expect(isLowStock({ batch_number: 'PDF-IMP-0001', quantity: 0, reorder_level: 10 })).toBe(false)
    expect(isLowStock({ batch_number: 'PDF-IMP-0001', quantity: 2, reorder_level: 10 })).toBe(true)
    expect(isLowStock({ status: 'inactive', quantity: 1, reorder_level: 10 })).toBe(false)
  })

  it('counts a low medicine even when it is also close to expiry', () => {
    expect(isLowStock({ quantity: 1, reorder_level: 5, expiry_date: '2000-01-01' })).toBe(true)
  })
})
