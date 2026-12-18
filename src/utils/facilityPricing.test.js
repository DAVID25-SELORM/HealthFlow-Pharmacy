import { describe, it, expect } from 'vitest'
import { suggestPrice, defaultRates } from './facilityPricing'

describe('suggested monthly charge', () => {
  it('charges the base for a small one-branch facility', () => {
    expect(suggestPrice({ branches: 1, staff: 3, sales: 0, claims: 0 })).toBe(150)
  })
  it('adds for extra branches, extra staff, sales and claims, rounded up', () => {
    // 150 + 2 extra branches*50 + 2 extra staff*10 + 200 sales/100*5 + 30 claims/10*5 = 295
    expect(suggestPrice({ branches: 3, staff: 5, sales: 200, claims: 30 })).toBe(295)
    expect(suggestPrice({ branches: 1, staff: 3, sales: 101, claims: 0 })).toBe(160)
  })
  it('uses edited rates and ignores missing figures', () => {
    expect(suggestPrice({}, { ...defaultRates, base: 100, roundTo: 10 })).toBe(100)
  })
})
