import { describe, expect, it } from 'vitest'
import { describeIncompleteBackup, getAutomaticBackupStatus } from './onlineBackupStatus'

const now = new Date('2026-12-23T08:00:00Z')

describe('getAutomaticBackupStatus', () => {
  it('explains that none has run yet', () => {
    expect(getAutomaticBackupStatus(null, now)).toMatch(/No automatic backup has run yet/)
  })

  it('says nothing when last night\'s backup is there', () => {
    expect(getAutomaticBackupStatus({ createdAt: '2026-12-23T02:05:00Z' }, now)).toBe('')
  })

  it('still says nothing a day later, before the next night', () => {
    expect(getAutomaticBackupStatus({ createdAt: '2026-12-22T02:05:00Z' }, now)).toBe('')
  })

  it('warns when a night was missed', () => {
    expect(getAutomaticBackupStatus({ createdAt: '2026-12-21T02:05:00Z' }, now)).toMatch(/did not run/)
  })
})

describe('describeIncompleteBackup', () => {
  it('is silent for a complete backup', () => {
    expect(describeIncompleteBackup({ skippedTables: [], truncatedTables: [] })).toBe('')
    expect(describeIncompleteBackup(null)).toBe('')
  })

  it('ignores tables that simply do not exist in this database', () => {
    expect(describeIncompleteBackup({ skippedTables: [{ table: 'x', reason: 'relation "x" does not exist' }] })).toBe('')
  })

  it('names tables that were cut off or unreadable', () => {
    const message = describeIncompleteBackup({
      truncatedTables: [{ table: 'audit_logs', rowsSaved: 100000 }],
      skippedTables: [{ table: 'sales', reason: 'canceling statement due to statement timeout' }],
    })
    expect(message).toMatch(/audit_logs/)
    expect(message).toMatch(/sales/)
  })
})
