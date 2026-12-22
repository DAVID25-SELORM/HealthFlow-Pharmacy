import { describe, expect, it } from 'vitest'
import { dateInZone, easterSunday, nthWeekday, occurrenceFor, resolveActiveCelebration, upcomingCelebrations } from './engine'

const base = { is_enabled: true, start_offset_days: 0, end_offset_days: 0, priority: 0 }
const christmas = { ...base, id: 'c', slug: 'christmas', rule_type: 'fixed', month: 12, day: 25, start_offset_days: -7, end_offset_days: 2, priority: 50 }
const newYear = { ...base, id: 'n', slug: 'new_year', rule_type: 'fixed', month: 1, day: 1, start_offset_days: -2, end_offset_days: 3, priority: 60 }
const easter = { ...base, id: 'e', slug: 'easter', rule_type: 'easter', start_offset_days: -2, end_offset_days: 1, priority: 50 }
const eid = { ...base, id: 'd', slug: 'eid', rule_type: 'dated', start_date: '2027-03-09', end_date: '2027-03-10', priority: 40 }
const all = [christmas, newYear, easter, eid]
const at = (iso) => new Date(`${iso}T12:00:00Z`)

describe('festive engine', () => {
  it('works out Easter Sunday for several years', () => {
    expect(easterSunday(2026)).toBe('2026-04-05')
    expect(easterSunday(2027)).toBe('2027-03-28')
    expect(easterSunday(2028)).toBe('2028-04-16')
  })

  it('shows nothing when no celebration is on', () => {
    expect(resolveActiveCelebration(all, {}, at('2026-06-10'))).toBeNull()
  })

  it('turns Christmas on, then off again by itself', () => {
    expect(resolveActiveCelebration(all, {}, at('2026-12-17'))).toBeNull()
    expect(resolveActiveCelebration(all, {}, at('2026-12-18'))?.slug).toBe('christmas')
    expect(resolveActiveCelebration(all, {}, at('2026-12-27'))?.slug).toBe('christmas')
    expect(resolveActiveCelebration(all, {}, at('2026-12-28'))).toBeNull()
  })

  it('carries New Year across the turn of the year and prefers it over Christmas', () => {
    expect(resolveActiveCelebration(all, {}, at('2026-12-30'))?.slug).toBe('new_year')
    expect(resolveActiveCelebration(all, {}, at('2027-01-04'))?.slug).toBe('new_year')
    expect(resolveActiveCelebration(all, {}, at('2027-01-05'))).toBeNull()
  })

  it('moves Easter with the year and uses admin-entered dates', () => {
    expect(resolveActiveCelebration(all, {}, at('2027-03-26'))?.slug).toBe('easter')
    expect(resolveActiveCelebration(all, {}, at('2027-03-29'))?.slug).toBe('easter')
    expect(resolveActiveCelebration(all, {}, at('2026-04-03'))?.slug).toBe('easter')
    expect(resolveActiveCelebration(all, {}, at('2027-03-09'))?.slug).toBe('eid')
    // Changing the saved dates changes the answer without any code change.
    const moved = [{ ...eid, start_date: '2027-03-10', end_date: '2027-03-11' }]
    expect(resolveActiveCelebration(moved, {}, at('2027-03-09'))).toBeNull()
    expect(resolveActiveCelebration(moved, {}, at('2027-03-11'))?.slug).toBe('eid')
  })

  it('uses Accra time, not the computer clock', () => {
    expect(dateInZone(new Date('2026-12-17T23:30:00Z'))).toBe('2026-12-17')
    expect(dateInZone(new Date('2026-12-17T23:30:00Z'), 'Pacific/Kiritimati')).toBe('2026-12-18')
  })

  it('honours the master switch and disabled celebrations', () => {
    expect(resolveActiveCelebration(all, { auto_enabled: false }, at('2026-12-20'))).toBeNull()
    expect(resolveActiveCelebration([{ ...christmas, is_enabled: false }], {}, at('2026-12-20'))).toBeNull()
  })

  it('lets an administrator force a celebration or restore normal, until it runs out', () => {
    const now = at('2026-06-10')
    const forced = { force_celebration_id: 'c', force_until: '2026-06-11T00:00:00Z' }
    expect(resolveActiveCelebration(all, forced, now)?.forced).toBe(true)
    expect(resolveActiveCelebration(all, forced, at('2026-06-12'))).toBeNull()
    const suppressed = { suppress_until: '2026-12-26T00:00:00Z' }
    expect(resolveActiveCelebration(all, suppressed, at('2026-12-20'))).toBeNull()
    expect(resolveActiveCelebration(all, suppressed, at('2026-12-27'))?.slug).toBe('christmas')
  })

  it('handles overlaps by priority, then by most recent start', () => {
    const a = { ...christmas, slug: 'a', priority: 10 }
    const b = { ...christmas, slug: 'b', priority: 20, start_offset_days: -1 }
    expect(resolveActiveCelebration([a, b], {}, at('2026-12-24'))?.slug).toBe('b')
    const c = { ...a, slug: 'c', priority: 20, start_offset_days: -2 }
    expect(resolveActiveCelebration([c, b], {}, at('2026-12-24'))?.slug).toBe('b')
  })

  it('finds the Nth weekday of a month', () => {
    const mothers = { ...base, id: 'm', slug: 'mothers_day', rule_type: 'weekday', month: 5, weekday: 0, nth: 2, start_offset_days: -1 }
    expect(nthWeekday(2027, 5, 0, 2)).toBe('2027-05-09')
    expect(nthWeekday(2026, 12, 5, 1)).toBe('2026-12-04')
    expect(nthWeekday(2027, 5, 0, -1)).toBe('2027-05-30')
    expect(nthWeekday(2027, 2, 1, 5)).toBeNull()
    expect(occurrenceFor(mothers, 2027)).toEqual({ start: '2027-05-08', end: '2027-05-09' })
    expect(resolveActiveCelebration([mothers], {}, at('2027-05-09'))?.slug).toBe('mothers_day')
    expect(resolveActiveCelebration([mothers], {}, at('2027-05-10'))).toBeNull()
  })

  it('skips 29 February in a normal year and lists what is coming', () => {
    expect(occurrenceFor({ rule_type: 'fixed', month: 2, day: 29 }, 2027)).toBeNull()
    expect(upcomingCelebrations(all, at('2026-12-28')).map((c) => c.slug).slice(0, 2)).toEqual(['new_year', 'eid'])
  })
})
