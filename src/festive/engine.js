// Decides which celebration (if any) is on today. Pure functions, no network, so they are easy to test.
export const FESTIVE_TIME_ZONE = 'Africa/Accra'

const DAY_MS = 86400000

// "2026-12-22" in the pharmacy's time zone, whatever the computer's own clock zone is.
export const dateInZone = (now = new Date(), timeZone = FESTIVE_TIME_ZONE) => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: FESTIVE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  }
}

const toUtcDay = (iso) => {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}
const fromUtcDay = (ms) => new Date(ms).toISOString().slice(0, 10)
export const addDays = (iso, days) => fromUtcDay(toUtcDay(iso) + days * DAY_MS)

// Easter Sunday for any year (Western churches; the standard Meeus/Jones/Butcher method).
export const easterSunday = (year) => {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

const pad = (n) => String(n).padStart(2, '0')

// "The second Sunday of May": weekday 0 = Sunday ... 6 = Saturday; nth 1 to 4, or -1 for the last one.
export const nthWeekday = (year, month, weekday, nth) => {
  if (!month || weekday == null || !nth) return null
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  let day
  if (nth === -1) {
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
    const lastWeekday = new Date(Date.UTC(year, month - 1, lastDay)).getUTCDay()
    day = lastDay - ((lastWeekday - weekday + 7) % 7)
  } else {
    day = 1 + ((weekday - first + 7) % 7) + 7 * (nth - 1)
    if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null
  }
  return `${year}-${pad(month)}-${pad(day)}`
}

// The start and end day (inclusive) of a celebration for one year, or null when it has none that year.
export const occurrenceFor = (celebration, year) => {
  const before = Number(celebration.start_offset_days) || 0
  const after = Number(celebration.end_offset_days) || 0
  if (celebration.rule_type === 'dated') {
    const start = String(celebration.start_date || '').slice(0, 10)
    const end = String(celebration.end_date || '').slice(0, 10)
    if (!start || !end || end < start) return null
    // An exact-date celebration belongs to the year it starts in.
    return Number(start.slice(0, 4)) === year ? { start, end } : null
  }
  let anchor
  if (celebration.rule_type === 'weekday') {
    anchor = nthWeekday(year, celebration.month, celebration.weekday, celebration.nth)
    if (!anchor) return null
  } else if (celebration.rule_type === 'easter') anchor = easterSunday(year)
  else if (celebration.rule_type === 'fixed' && celebration.month && celebration.day) {
    // 29 February in a non-leap year would roll into March; skip that year.
    if (new Date(Date.UTC(year, celebration.month - 1, celebration.day)).getUTCMonth() !== celebration.month - 1) return null
    anchor = `${year}-${pad(celebration.month)}-${pad(celebration.day)}`
  } else return null
  return { start: addDays(anchor, before), end: addDays(anchor, after) }
}

// Every window that could touch today (checks last year and next year too, so New Year spans the turn of the year).
export const occurrencesAround = (celebration, today) => {
  const year = Number(today.slice(0, 4))
  return [year - 1, year, year + 1]
    .map((y) => occurrenceFor(celebration, y))
    .filter(Boolean)
}

const rank = (a, b) =>
  (b.priority || 0) - (a.priority || 0) ||
  // Overlapping celebrations with the same priority: the one that started most recently wins.
  (b.start > a.start ? 1 : b.start < a.start ? -1 : 0) ||
  String(a.slug).localeCompare(String(b.slug))

// The celebration to show right now, or null for the normal HealthFlow look.
// settings: { auto_enabled, force_celebration_id, force_until, suppress_until }
export const resolveActiveCelebration = (celebrations, settings = {}, now = new Date()) => {
  const list = Array.isArray(celebrations) ? celebrations : []
  const clock = now.getTime()
  const until = (value) => (value ? new Date(value).getTime() : 0)

  // A manual "back to normal" wins, until it runs out.
  if (until(settings.suppress_until) > clock) return null

  // A manual switch-on shows that celebration until it runs out; the schedule carries on underneath.
  if (settings.force_celebration_id && until(settings.force_until) > clock) {
    const forced = list.find((c) => c.id === settings.force_celebration_id)
    if (forced) return { ...forced, start: null, end: null, forced: true, occurrenceKey: `${forced.slug}:forced` }
  }

  if (settings.auto_enabled === false) return null

  const today = dateInZone(now, settings.time_zone || FESTIVE_TIME_ZONE)
  const live = []
  list.forEach((celebration) => {
    if (celebration.is_enabled === false) return
    occurrencesAround(celebration, today).forEach((window) => {
      if (today >= window.start && today <= window.end) {
        live.push({ ...celebration, ...window, forced: false, occurrenceKey: `${celebration.slug}:${window.start}` })
      }
    })
  })
  live.sort(rank)
  return live[0] || null
}

// The next celebrations coming up, soonest first (used by the admin page and previews).
export const upcomingCelebrations = (celebrations, now = new Date(), count = 6) => {
  const today = dateInZone(now)
  const found = []
  ;(celebrations || []).forEach((celebration) => {
    if (celebration.is_enabled === false) return
    occurrencesAround(celebration, today)
      .filter((window) => window.end >= today)
      .forEach((window) => found.push({ ...celebration, ...window }))
  })
  return found.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0)).slice(0, count)
}
