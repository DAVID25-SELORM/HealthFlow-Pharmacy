// Money and quantity totals count completed sales only, as Accounting does. Refunded, cancelled and pending
// sales stay in the lists with their status.
export const isCompletedSale = (sale = {}) =>
  String(sale.payment_status || sale.paymentStatus || 'completed').toLowerCase() === 'completed'
