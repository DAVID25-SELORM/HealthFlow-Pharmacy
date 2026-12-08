import { describe, expect, it } from 'vitest'
import { countedPurchaseTotal, receivedPurchaseQuantity } from './purchaseCounting'

describe('purchase counting', () => {
  it('leaves drafts and cancelled orders out of the money total', () => {
    expect(countedPurchaseTotal([
      { status: 'draft', total_amount: 100 },
      { status: 'cancelled', total_amount: 200 },
      { status: 'ordered', total_amount: 30 },
      { status: 'partially_received', total_amount: '20' },
      { status: 'completed', totalAmount: 5 },
    ])).toBe(55)
  })

  it('counts only stock that arrived', () => {
    expect(receivedPurchaseQuantity({ status: 'ordered' }, { quantity: 10, received_quantity: 0 })).toBe(0)
    expect(receivedPurchaseQuantity({ status: 'draft' }, { quantity: 10 })).toBe(0)
    expect(receivedPurchaseQuantity({ status: 'partially_received' }, { quantity: 10, received_quantity: 4 })).toBe(4)
    expect(receivedPurchaseQuantity({ status: 'completed' }, { quantity: 10, received_quantity: 0 })).toBe(10)
    expect(receivedPurchaseQuantity({ status: 'cancelled' }, { quantity: 10, received_quantity: 3 })).toBe(3)
  })
})
