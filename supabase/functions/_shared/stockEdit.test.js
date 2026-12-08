import { describe, expect, it } from 'vitest'
import { planStockEdit } from './stockEdit.ts'

describe('planStockEdit', () => {
  it('leaves stock alone when only other details were edited', () => {
    // 10 on the form, 3 sold while it was open
    expect(planStockEdit({ entered: 10, original: 10, current: 7 })).toBeNull()
  })

  it('writes a new quantity when nothing moved meanwhile', () => {
    expect(planStockEdit({ entered: 25, original: 10, current: '10.00' })).toBe(25)
  })

  it('refuses a new quantity worked out from stock that has since changed', () => {
    expect(() => planStockEdit({ entered: 25, original: 10, current: 7 })).toThrow('it was 10 and is now 7')
  })

  it('keeps the old behaviour for a screen that does not say what it showed', () => {
    expect(planStockEdit({ entered: 25, original: undefined, current: 10 })).toBe(25)
    expect(planStockEdit({ entered: 10, original: undefined, current: 10 })).toBeNull()
  })
})
