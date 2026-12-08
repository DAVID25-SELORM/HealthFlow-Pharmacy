// Who may refund a sale: administrators, and staff given "Process refunds" in Settings. The till uses this to
// show the Refund button and the refund itself uses it to accept the request, so the two cannot disagree.
export const mayRefundSales = (role, canRefund) =>
  String(role || '').trim().toLowerCase() === 'admin' || Boolean(canRefund)
