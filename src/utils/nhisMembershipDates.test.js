import { describe, expect, it } from 'vitest'
import { getNhisMembershipDateWarning } from './nhisMembershipDates'

const period = { startDate: '2025-07-13', endDate: '2026-07-12' }

describe('getNhisMembershipDateWarning', () => {
  it('stays quiet when the visit is inside the period, including both end days', () => {
    for (const visitDate of ['2025-07-13', '2026-01-01', '2026-07-12']) {
      expect(getNhisMembershipDateWarning({ ...period, visitDate })).toBe('')
    }
  })

  it('warns when the membership ended before the visit', () => {
    const warning = getNhisMembershipDateWarning({ ...period, visitDate: '2026-07-13' })
    expect(warning).toContain('ended on 12/07/2026')
    expect(warning).toContain('13/07/2026')
  })

  it('warns when the membership starts after the visit', () => {
    expect(getNhisMembershipDateWarning({ ...period, visitDate: '2025-07-12' })).toContain('starts on 13/07/2025')
  })

  it('reads day/month/year and timestamp values', () => {
    expect(getNhisMembershipDateWarning({ endDate: '30/06/2026', visitDate: '2026-07-01' })).toContain('ended on 30/06/2026')
    expect(getNhisMembershipDateWarning({ endDate: '2026-07-01T00:00:00', visitDate: '2026-07-01' })).toBe('')
  })

  it('stays quiet when a date is missing or unreadable', () => {
    expect(getNhisMembershipDateWarning()).toBe('')
    expect(getNhisMembershipDateWarning({ visitDate: '2026-07-01' })).toBe('')
    expect(getNhisMembershipDateWarning({ ...period, visitDate: '' })).toBe('')
    expect(getNhisMembershipDateWarning({ endDate: 'Jul 2026', visitDate: '2026-08-01' })).toBe('')
  })
})
