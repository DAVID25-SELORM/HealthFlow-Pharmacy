import { describe, expect, it } from 'vitest'
import {
  AUTO_BACKUPS_TO_KEEP,
  BACKUP_LEFT_OUT,
  BACKUP_TABLES,
  advanceBackupRun,
  backupKindFromName,
  backupPartName,
  backupProgress,
  backupRunName,
  backupRunsToDelete,
  backupTimeFromName,
  buildManifest,
  isAutoBackupDue,
  newBackupState,
  planAutomaticBackup,
} from './onlineBackup.ts'

const runAt = (day, hour = 2, kind = 'automatic') =>
  backupRunName(kind, new Date(Date.UTC(2026, 11, day, hour, 0, 0)))

describe('backup folder names', () => {
  it('names automatic and manual backups differently', () => {
    const date = new Date(Date.UTC(2026, 11, 22, 2, 3, 4, 567))
    expect(backupRunName('automatic', date)).toBe('healthflow-auto-backup-20261222T020304Z')
    expect(backupRunName('manual', date)).toBe('healthflow-online-backup-20261222T020304Z')
    expect(backupKindFromName('healthflow-auto-backup-20261222T020304Z')).toBe('automatic')
    expect(backupKindFromName('healthflow-online-backup-20261222T020304Z.json')).toBe('manual')
  })

  it('reads the start time back out of a name, with or without .json', () => {
    expect(backupTimeFromName(runAt(22))?.toISOString()).toBe('2026-12-22T02:00:00.000Z')
    expect(backupTimeFromName('healthflow-online-backup-20261222T020304Z.json')?.toISOString()).toBe('2026-12-22T02:03:04.000Z')
    expect(backupTimeFromName('notes.txt')).toBeNull()
  })

  it('names part files in order', () => {
    expect(backupPartName(7, 'drugs')).toBe('00007-drugs.json')
  })
})

describe('deciding what the nightly run does for a pharmacy', () => {
  const now = new Date(Date.UTC(2026, 11, 23, 2, 30, 0))

  it('starts a backup when there is none', () => {
    expect(planAutomaticBackup([], now)).toEqual({ action: 'start' })
    expect(isAutoBackupDue(undefined, now)).toBe(true)
  })

  it('skips a pharmacy that already has tonight\'s backup', () => {
    expect(planAutomaticBackup([{ name: runAt(23, 2), complete: true }], now)).toEqual({ action: 'skip' })
  })

  it('starts a new backup the next night', () => {
    expect(planAutomaticBackup([{ name: runAt(22, 2), complete: true }], now)).toEqual({ action: 'start' })
  })

  it('carries on an unfinished backup from tonight', () => {
    const plan = planAutomaticBackup(
      [{ name: runAt(23, 2), complete: false }, { name: runAt(22, 2), complete: true }],
      now
    )
    expect(plan).toEqual({ action: 'continue', runName: runAt(23, 2) })
  })

  it('gives up on a backup that keeps failing', () => {
    const plan = planAutomaticBackup([{ name: runAt(23, 2), complete: false }], now, () => 3)
    expect(plan).toEqual({ action: 'skip' })
  })

  it('starts fresh when an unfinished backup is too old to finish', () => {
    const late = new Date(Date.UTC(2026, 11, 23, 12, 0, 0))
    expect(planAutomaticBackup([{ name: runAt(23, 2), complete: false }], late)).toEqual({ action: 'start' })
  })

  it('ignores manual backups', () => {
    expect(planAutomaticBackup([{ name: runAt(23, 2, 'manual'), complete: true }], now)).toEqual({ action: 'start' })
  })
})

describe('keeping only the newest 7 automatic backups', () => {
  const now = new Date(Date.UTC(2026, 11, 30, 3, 0, 0))

  it('keeps seven by default', () => {
    expect(AUTO_BACKUPS_TO_KEEP).toBe(7)
  })

  it('deletes the oldest automatic ones and never a finished manual one', () => {
    const runs = [
      ...Array.from({ length: 10 }, (_, index) => ({ name: runAt(20 + index), complete: true })),
      { name: runAt(1, 2, 'manual'), complete: true },
    ]
    expect(backupRunsToDelete(runs, now)).toEqual([runAt(22), runAt(21), runAt(20)])
  })

  it('deletes nothing when there are seven or fewer', () => {
    expect(backupRunsToDelete(Array.from({ length: 7 }, (_, index) => ({ name: runAt(20 + index), complete: true })), now)).toEqual([])
    expect(backupRunsToDelete([], now)).toEqual([])
  })

  it('clears an unfinished backup older than a day, but not a recent one', () => {
    const runs = [
      { name: runAt(30, 2), complete: false },
      { name: runAt(27, 2), complete: false },
      { name: runAt(2, 2, 'manual'), complete: false },
    ]
    expect(backupRunsToDelete(runs, now)).toEqual([runAt(27, 2), runAt(2, 2, 'manual')])
  })
})

describe('the tables that are backed up', () => {
  const names = BACKUP_TABLES.map((spec) => spec.table)

  it('lists each table once', () => {
    expect(new Set(names).size).toBe(names.length)
  })

  it('includes transfers, insurance billing, the Recycle Bin and NHIS history', () => {
    for (const table of [
      'branch_stock_transfers',
      'insurance_bills',
      'deleted_records',
      'nhis_inventory_ledger',
      'nhis_claim_signatures',
      'purchase_receipts',
      'sale_medicine_instructions',
      'drugs',
      'sales',
      'sale_items',
      'patients',
      'nhis_claims',
      'audit_logs',
    ]) {
      expect(names).toContain(table)
    }
  })
})

// A fake database: each table is a sorted list of rows with an "id".
const makeIo = (data, { failOn } = {}) => {
  const writes = []
  const reads = []
  return {
    writes,
    reads,
    io: {
      readPage: async (spec, lastKey, limit) => {
        reads.push({ table: spec.table, lastKey, limit })
        if (failOn === spec.table) return { rows: [], error: { message: 'canceling statement due to statement timeout' } }
        if (data[spec.table] === 'missing') return { rows: [], error: { code: '42P01', message: `relation "${spec.table}" does not exist` } }
        const all = data[spec.table] || []
        const key = (row) => row[spec.orderBy || 'id']
        const rows = all.filter((row) => lastKey === null || key(row) > lastKey).slice(0, limit)
        return { rows, error: null }
      },
      writePart: async (file, content) => {
        writes.push({ file, table: content.table, rows: content.rows.length })
        return JSON.stringify(content).length
      },
    },
  }
}

const rowsOf = (count, prefix = 'r') =>
  Array.from({ length: count }, (_, index) => ({ id: `${prefix}${String(index).padStart(6, '0')}` }))

const specs = [
  { table: 'drugs', filter: 'organization_id' },
  { table: 'sales', filter: 'organization_id' },
  { table: 'audit_logs', filter: 'organization_id' },
]

const startState = () => newBackupState('org-1', 'automatic', new Date(Date.UTC(2026, 11, 23, 2, 0, 0)), null)

const runToEnd = async (io, options) => {
  let state = startState()
  let steps = 0
  for (;;) {
    steps += 1
    const result = await advanceBackupRun(state, io, options)
    state = result.state
    if (result.done) return { state, steps }
    if (steps > 100) throw new Error('did not finish')
  }
}

describe('saving a backup in steps', () => {
  it('saves a small pharmacy in one step', async () => {
    const { io } = makeIo({ drugs: rowsOf(10), sales: rowsOf(3), audit_logs: [] })
    const result = await advanceBackupRun(startState(), io, { tables: specs })
    expect(result.done).toBe(true)
    expect(result.state.rowCounts).toEqual({ drugs: 10, sales: 3, audit_logs: 0 })
  })

  it('splits a big table over several steps and saves every row once', async () => {
    const { io, writes } = makeIo({ drugs: rowsOf(10), sales: rowsOf(12000), audit_logs: rowsOf(4000) })
    const { state, steps } = await runToEnd(io, { tables: specs, pageSize: 1000, rowsPerStep: 5000 })
    expect(steps).toBeGreaterThan(3)
    expect(state.rowCounts).toEqual({ drugs: 10, sales: 12000, audit_logs: 4000 })
    expect(writes.reduce((sum, part) => sum + part.rows, 0)).toBe(16010)
    // no step wrote more than its budget
    expect(Math.max(...writes.map((part) => part.rows))).toBeLessThanOrEqual(1000)
  })

  it('reads each page after the last key, so no row is skipped or repeated', async () => {
    const { io, reads } = makeIo({ drugs: rowsOf(2500), sales: [], audit_logs: [] })
    await runToEnd(io, { tables: specs, pageSize: 1000, rowsPerStep: 1000 })
    const drugReads = reads.filter((read) => read.table === 'drugs')
    expect(drugReads[0].lastKey).toBeNull()
    expect(drugReads[1].lastKey).toBe('r000999')
    expect(drugReads[2].lastKey).toBe('r001999')
  })

  it('stops a step at its row budget and remembers where it got to', async () => {
    const { io } = makeIo({ drugs: rowsOf(9000), sales: [], audit_logs: [] })
    const result = await advanceBackupRun(startState(), io, { tables: specs, pageSize: 1000, rowsPerStep: 3000 })
    expect(result.done).toBe(false)
    expect(result.state.tableIndex).toBe(0)
    expect(result.state.lastKey).toBe('r002999')
    expect(backupProgress(result.state, 3)).toEqual({ tablesDone: 0, tablesTotal: 3, rowsSaved: 3000 })
  })

  it('numbers part files without gaps', async () => {
    const { io, writes } = makeIo({ drugs: rowsOf(2500), sales: rowsOf(5), audit_logs: [] })
    await runToEnd(io, { tables: specs, pageSize: 1000, rowsPerStep: 1500 })
    expect(writes.map((part) => part.file)).toEqual([
      '00000-drugs.json',
      '00001-drugs.json',
      '00002-drugs.json',
      '00003-sales.json',
    ])
  })

  it('skips a table that does not exist and says so', async () => {
    const { io } = makeIo({ drugs: rowsOf(3), sales: 'missing', audit_logs: rowsOf(2) })
    const { state } = await runToEnd(io, { tables: specs })
    expect(state.skippedTables).toEqual([{ table: 'sales', reason: 'relation "sales" does not exist' }])
    expect(state.rowCounts).toEqual({ drugs: 3, audit_logs: 2 })
  })

  it('stops with an error (instead of saving half a table) when a page cannot be read', async () => {
    const { io } = makeIo({ drugs: rowsOf(3), sales: rowsOf(3), audit_logs: rowsOf(3) }, { failOn: 'sales' })
    await expect(advanceBackupRun(startState(), io, { tables: specs })).rejects.toThrow(/sales: canceling statement/)
  })

  it('uses the table\'s own order column when it has one', async () => {
    const { io, reads } = makeIo({ sale_medicine_instructions: [{ sale_id: 'a' }, { sale_id: 'b' }] })
    const result = await advanceBackupRun(
      startState(),
      io,
      { tables: [{ table: 'sale_medicine_instructions', filter: 'organization_id', orderBy: 'sale_id' }], pageSize: 1 }
    )
    expect(result.done).toBe(true)
    expect(reads.map((read) => read.lastKey)).toEqual([null, 'a', 'b'])
  })

  it('resumes from saved progress after a failure', async () => {
    const data = { drugs: rowsOf(3), sales: rowsOf(3), audit_logs: rowsOf(3) }
    const first = makeIo(data, { failOn: 'sales' })
    let state = startState()
    const partial = await advanceBackupRun(state, first.io, { tables: [specs[0]] })
    state = partial.state
    const second = makeIo(data)
    const result = await advanceBackupRun(state, second.io, { tables: specs })
    expect(result.done).toBe(true)
    expect(result.state.rowCounts).toEqual({ drugs: 3, sales: 3, audit_logs: 3 })
  })
})

describe('the finished manifest', () => {
  it('lists every part and says it is complete', async () => {
    const { io } = makeIo({ drugs: rowsOf(5), sales: rowsOf(2), audit_logs: [] })
    const { state } = await runToEnd(io, { tables: specs })
    const manifest = buildManifest(state, new Date(Date.UTC(2026, 11, 23, 2, 5, 0)), 3)
    expect(manifest.complete).toBe(true)
    expect(manifest.backupType).toBe('automatic')
    expect(manifest.organizationId).toBe('org-1')
    expect(manifest.parts.map((part) => part.table)).toEqual(['drugs', 'sales'])
    expect(manifest.rowCounts).toEqual({ drugs: 5, sales: 2, audit_logs: 0 })
    expect(manifest.completedAt).toBe('2026-12-23T02:05:00.000Z')
  })
})

describe('very large columns', () => {
  const spec = (table) => BACKUP_TABLES.find((item) => item.table === table)

  it('does not copy the claim attachment text, but copies everything else on a claim', () => {
    const columns = spec('nhis_claims').columns.split(',')
    expect(columns).not.toContain('claimit_attachment_base64')
    expect(columns).toEqual(expect.arrayContaining(['id', 'organization_id', 'claim_number', 'status', 'ccc_no', 'claimit_attachment_file_name']))
    expect(new Set(columns).size).toBe(columns.length)
  })

  it('leaves out the history rows that each hold a whole attachment', () => {
    expect(spec('nhis_claim_corrections').leaveOut).toEqual({ column: 'field_name', value: 'claimit_attachment_base64' })
  })

  it('reads big-row tables in small pages', async () => {
    const { io, reads } = makeIo({ deleted_records: rowsOf(25) })
    await runToEnd(io, { tables: [spec('deleted_records')] })
    expect(Math.max(...reads.map((read) => read.limit))).toBe(10)
  })

  it('says in every manifest what was left out', async () => {
    const { io } = makeIo({ drugs: rowsOf(1), sales: [], audit_logs: [] })
    const { state } = await runToEnd(io, { tables: specs })
    const manifest = buildManifest(state, new Date(Date.UTC(2026, 11, 23, 2, 5, 0)), 3)
    expect(manifest.leftOut).toEqual(BACKUP_LEFT_OUT)
    expect(manifest.leftOut.length).toBeGreaterThan(0)
  })
})

describe('tables that belong to a pharmacy through a parent table', () => {
  const spec = (table) => BACKUP_TABLES.find((item) => item.table === table)

  it('reads claim medicines, claim services and purchase items through their parents', () => {
    expect(spec('nhis_claim_medicines').parent).toEqual({ table: 'nhis_claims', column: 'claim_id' })
    expect(spec('nhis_claim_services').parent).toEqual({ table: 'nhis_claims', column: 'claim_id' })
    expect(spec('purchase_items').parent).toEqual({ table: 'purchases', column: 'purchase_id' })
  })

  // A fake database that answers the way the real reader does: a page is the next few parents and
  // all of their children, and may hold no rows at all.
  const parentIo = (children, parentCount) => {
    const parents = Array.from({ length: parentCount }, (_, i) => `p${String(i).padStart(4, '0')}`)
    return {
      writes: [],
      io: {
        readPage: async (item, lastKey, limit) => {
          const page = parents.filter((id) => lastKey === null || id > lastKey).slice(0, limit)
          if (!page.length) return { rows: [], error: null, nextKey: lastKey, finished: true }
          const rows = children.filter((child) => page.includes(child.parent))
          return { rows, error: null, nextKey: page[page.length - 1], finished: page.length < limit }
        },
        writePart: async (file, content) => JSON.stringify(content).length,
      },
    }
  }

  it('saves every child row exactly once, including pages with no rows', async () => {
    const children = []
    // parents p0000..p0129; only every third one has children
    for (let i = 0; i < 130; i += 3) for (let k = 0; k < 2; k += 1) children.push({ id: `c${i}-${k}`, parent: `p${String(i).padStart(4, '0')}` })
    const { io } = parentIo(children, 130)
    const tables = [{ table: 'nhis_claim_medicines', filter: 'organization_id', parent: { table: 'nhis_claims', column: 'parent' }, pageSize: 50 }]
    let state = startState()
    let done = false
    let guard = 0
    while (!done && guard < 50) {
      const result = await advanceBackupRun(state, io, { tables })
      state = result.state
      done = result.done
      guard += 1
    }
    expect(done).toBe(true)
    expect(state.rowCounts.nhis_claim_medicines).toBe(children.length)
  })

  it('finishes cleanly when the pharmacy has no parent rows at all', async () => {
    const { io } = parentIo([], 0)
    const tables = [{ table: 'purchase_items', filter: 'organization_id', parent: { table: 'purchases', column: 'purchase_id' }, pageSize: 50 }]
    const result = await advanceBackupRun(startState(), io, { tables })
    expect(result.done).toBe(true)
    expect(result.state.rowCounts.purchase_items).toBe(0)
  })
})
