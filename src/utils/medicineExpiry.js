// A medicine may be sold up to and including its expiry date, the same rule stock transfers use.
// Dates are compared in UTC, which is Ghana time and what the database uses.
const expiryOf = (drug) => String(drug?.expiry_date || drug?.expiryDate || drug?.expiry || '').slice(0, 10)

export const isExpiredMedicine = (drug, now = new Date()) => {
  const expiry = expiryOf(drug)
  return Boolean(expiry) && expiry < now.toISOString().slice(0, 10)
}

export const formatExpiryDate = (drug) => {
  const expiry = expiryOf(drug)
  if (!expiry) return ''
  return new Date(`${expiry}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

export const getExpiredSaleMessage = (drug) =>
  `${drug?.name || 'This medicine'} expired on ${formatExpiryDate(drug)} and cannot be sold. If the date is wrong, correct it in Inventory.`
