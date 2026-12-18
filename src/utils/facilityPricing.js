// Suggested monthly charge from a facility's size. Rates are adjustable on screen; these are starting points.
export const defaultRates = { base: 150, extraBranch: 50, staffIncluded: 3, perExtraStaff: 10, per100Sales: 5, per10Claims: 5, roundTo: 5 }

const num = value => Number(value) || 0

export function suggestPrice(facility, rates = defaultRates) {
  const r = Object.fromEntries(Object.entries(rates).map(([key, value]) => [key, num(value)]))
  const extraBranches = Math.max(0, num(facility.branches) - 1)
  const extraStaff = Math.max(0, num(facility.staff) - r.staffIncluded)
  const raw = r.base + extraBranches * r.extraBranch + extraStaff * r.perExtraStaff
    + (num(facility.sales) / 100) * r.per100Sales + (num(facility.claims) / 10) * r.per10Claims
  const step = r.roundTo > 0 ? r.roundTo : 1
  return Math.ceil(raw / step) * step
}
