import { formatNhiaDisplayDate } from './nhiaDisplayDates'

// NHIA sends dates as year-month-day; older saved values may be day/month/year.
// Anything else is ignored: no warning is better than a wrong one.
const toIsoDate = (value) => {
  const text = String(value ?? '').trim()
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(text)
  if (iso) return iso[1]
  const local = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text)
  return local ? `${local[3]}-${local[2]}-${local[1]}` : ''
}

// The part of the membership period that does not cover the visit date, or null when it does.
// NHIA sends the dates when the member is looked up, so a member who renewed since needs a fresh lookup.
export const getNhisMembershipDateProblem = ({ startDate, endDate, visitDate } = {}) => {
  const visit = toIsoDate(visitDate)
  if (!visit) return null
  const start = toIsoDate(startDate)
  const end = toIsoDate(endDate)
  let problem = ''
  if (end && visit > end) problem = `ended on ${formatNhiaDisplayDate(end)}, before`
  else if (start && visit < start) problem = `starts on ${formatNhiaDisplayDate(start)}, after`
  if (!problem) return null
  return { problem, visitLabel: formatNhiaDisplayDate(visit) }
}

// A warning when the membership period NHIA returned does not cover the visit date.
// It warns only: the dates are as they were when looked up, and the member may have renewed since.
export const getNhisMembershipDateWarning = (input = {}) => {
  const found = getNhisMembershipDateProblem(input)
  if (!found) return ''
  return `NHIS membership ${found.problem} this visit date (${found.visitLabel}). NHIA may reject this claim as an inactive member. Check the membership before serving.`
}
