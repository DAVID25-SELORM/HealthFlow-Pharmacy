// Which purchases count as money spent, and how much of one has arrived.
const statusOf = (purchase = {}) => String(purchase.status || '').trim().toLowerCase()

// A draft was never ordered and a cancelled order will never be supplied.
export const isCountedPurchase = (purchase = {}) => !['draft', 'cancelled'].includes(statusOf(purchase))

export const countedPurchaseTotal = (purchases = []) =>
  purchases.filter(isCountedPurchase).reduce((sum, purchase) => {
    const amount = Number(purchase.total_amount ?? purchase.totalAmount ?? 0)
    return sum + (Number.isFinite(amount) ? amount : 0)
  }, 0)

// Orders completed in one step carry no received quantity, so completed means all of it arrived.
export const receivedPurchaseQuantity = (purchase = {}, item = {}) => {
  const received = Number(item.received_quantity ?? item.receivedQuantity ?? 0)
  if (received > 0) return received
  return statusOf(purchase) === 'completed' ? Number(item.quantity || 0) || 0 : 0
}
