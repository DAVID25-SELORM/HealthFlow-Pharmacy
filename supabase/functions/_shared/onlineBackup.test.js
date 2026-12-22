import { describe, expect, it } from 'vitest'
import {
  AUTO_BACKUPS_TO_KEEP,
  BACKUP_TABLES,
  autoBackupTime,
  autoBackupsToDelete,
  backupFileName,
  backupKindFromName,
  isAutoBackupDue,
  readAllBackupPages,
} from './onlineBackup.ts'

const autoName = (day, hour = 2) =>
  backupFileName('automatic', new Date(Date.UTC(2026, 11, day, hour, 0, 0)))

describe('backup file names', () => {
  it('names automatic and manual backups differently', () => {
    const date = new Date(Date.UTC(2026, 11, 22, 2, 3, 4, 567))
    expect(backupFileName('automatic', date)).toBe('healthflow-auto-backup-20261222T020304Z.json')
    expect(backupFileName('manual', date)).toBe('healthflow-online-backup-20261222T020304Z.json')
    expect(backupKindFromName('healthflow-auto-backup-20261222T020304Z.json')).toBe('automatic')
    expect(backupKindFromName('healthflow-online-backup-20261222T020304Z.json')).toBe('manual')
  })

  it('reads the time back out of an automatic name', () => {
    expect(autoBackupTime(autoName(22))?.toISOString()).toBe('2026-12-22T02:00:00.000Z')
    expect(autoBackupTime('healthflow-online-backup-20261222T020304Z.json')).toBeNull()
    expect(autoBackupTime('notes.txt')).toBeNull()
  })
})

describe('keeping only the newest 7 automatic backups', () => {
  it('keeps seven by default', () => {
    expect(AUTO_BACKUPS_TO_KEEP).toBe(7)
  })

  it('deletes the oldest automatic ones and leaves manual backups alone', () => {
    const names = [
      ...Array.from({ length: 10 }, (_, index) => autoName(10 + index)),
      'healthflow-online-backup-20260101T000000Z.json',
      'something-else.json',
    ]
    const doomed = autoBackupsToDelete(names)
    expect(doomed).toEqual([autoName(12), autoName(11), autoName(10)])
    expect(doomed.every((name) => name.startsWith('healthflow-auto-backup-'))).toBe(true)
  })

  it('deletes nothing when there are seven or fewer', () => {
    expect(autoBackupsToDelete(Array.from({ length: 7 }, (_, index) => autoName(10 + index)))).toEqual([])
    expect(autoBackupsToDelete([])).toEqual([])
  })

  it('works whatever order the names arrive in', () => {
    const names = Array.from({ length: 9 }, (_, index) => autoName(10 + index)).reverse()
    expect(autoBackupsToDelete(names)).toEqual([autoName(11), autoName(10)])
  })
})

describe('deciding whether a pharmacy is due a backup', () => {
  const now = new Date(Date.UTC(2026, 11, 23, 2, 0, 0))

  it('is due when it has never had an automatic backup', () => {
    expect(isAutoBackupDue(undefined, now)).toBe(true)
    expect(isAutoBackupDue('healthflow-online-backup-20261222T020000Z.json', now)).toBe(true)
  })

  it('is not due again within the same night', () => {
    expect(isAutoBackupDue(autoName(23, 2), new Date(Date.UTC(2026, 11, 23, 4, 0, 0)))).toBe(false)
  })

  it('is due again the next night', () => {
    expect(isAutoBackupDue(autoName(22, 2), now)).toBe(true)
  })
})

describe('the tables that are backed up', () => {
  const names = BACKUP_TABLES.map((spec) => spec.table)

  it('lists each table once', () => {
    expect(new Set(names).size).toBe(names.length)
  })

  it('now includes transfers, insurance billing, the Recycle Bin and NHIS history', () => {
    for (const table of [
      'branch_stock_transfers',
      'branch_stock_transfer_items',
      'insurance_bills',
      'deleted_records',
      'nhis_inventory_ledger',
      'nhis_claim_signatures',
      'purchase_receipts',
      'sale_medicine_instructions',
    ]) {
      expect(names).toContain(table)
    }
  })

  it('still includes the core records', () => {
    for (const table of ['drugs', 'sales', 'sale_items', 'patients', 'nhis_claims', 'audit_logs']) {
      expect(names).toContain(table)
    }
  })
})

describe('reading a whole table', () => {
  const makeReader = (total, { missingColumn = false } = {}) => {
    const calls = []
    const reader = async (from, to, orderBy) => {
      calls.push({ from, to, orderBy })
      if (missingColumn && orderBy) return { data: null, error: { code: '42703', message: `column x.${orderBy} does not exist` } }
      const rows = []
      for (let index = from; index <= to && index < total; index += 1) rows.push({ index })
      return { data: rows, error: null }
    }
    return { reader, calls }
  }

  it('reads every page in order', async () => {
    const { reader, calls } = makeReader(2500)
    const result = await readAllBackupPages(reader, 'id', { pageSize: 1000, maxPages: 100 })
    expect(result.rows).toHaveLength(2500)
    expect(result.truncated).toBe(false)
    expect(result.error).toBeNull()
    expect(calls.map((call) => call.orderBy)).toEqual(['id', 'id', 'id'])
  })

  it('says so when a table is bigger than the limit', async () => {
    const { reader } = makeReader(10000)
    const result = await readAllBackupPages(reader, 'id', { pageSize: 1000, maxPages: 3 })
    expect(result.rows).toHaveLength(3000)
    expect(result.truncated).toBe(true)
  })

  it('does not call a table cut off when it fits exactly', async () => {
    const { reader } = makeReader(2500)
    const result = await readAllBackupPages(reader, 'id', { pageSize: 1000, maxPages: 3 })
    expect(result.rows).toHaveLength(2500)
    expect(result.truncated).toBe(false)
  })

  it('falls back to unordered reading when the order column is missing', async () => {
    const { reader } = makeReader(1500, { missingColumn: true })
    const result = await readAllBackupPages(reader, 'id', { pageSize: 1000, maxPages: 5 })
    expect(result.rows).toHaveLength(1500)
    expect(result.unordered).toBe(true)
    expect(result.error).toBeNull()
  })

  it('reports an error instead of returning half a table', async () => {
    let calls = 0
    const reader = async () => {
      calls += 1
      if (calls === 2) return { data: null, error: { message: 'canceling statement due to timeout' } }
      return { data: Array.from({ length: 1000 }, (_, index) => ({ index })), error: null }
    }
    const result = await readAllBackupPages(reader, 'id', { pageSize: 1000, maxPages: 5 })
    expect(result.error).toMatch(/timeout/)
    expect(result.rows).toEqual([])
  })
})
