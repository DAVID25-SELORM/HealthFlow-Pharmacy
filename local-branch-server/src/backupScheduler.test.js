// @vitest-environment node
// Automatic database backups, against a real temporary database. Invented records only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-backups-'))
const databasePath = path.join(directory, 'data', 'branch.sqlite')
const backups = path.join(directory, 'data', 'backups')
const HOUR = 60 * 60 * 1000
let config
let db
let closeDatabase
let scheduler
let previousPath

const ageOf = (fileName, hours) => {
  const when = new Date(Date.now() - hours * HOUR)
  fs.utimesSync(path.join(backups, fileName), when, when)
}
const names = () => fs.existsSync(backups) ? fs.readdirSync(backups).sort() : []
const clearBackups = () => fs.rmSync(backups, { recursive: true, force: true })

beforeAll(async () => {
  previousPath = process.env.HEALTHFLOW_DB_PATH
  process.env.HEALTHFLOW_DB_PATH = databasePath
  vi.resetModules()
  ;({ config } = await import('./config.js'))
  ;({ db, closeDatabase } = await import('./db.js'))
  scheduler = await import('./backupScheduler.js')
  db.prepare("INSERT INTO patients (id, full_name) VALUES ('p1', 'Invented Patient')").run()
})

afterAll(() => {
  closeDatabase?.()
  if (previousPath === undefined) delete process.env.HEALTHFLOW_DB_PATH
  else process.env.HEALTHFLOW_DB_PATH = previousPath
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

describe('automatic database backups', () => {
  it('make a complete copy that opens on its own and holds the records', async () => {
    clearBackups()
    const result = await scheduler.createAutomaticBackup()
    expect(result).toMatchObject({ verified: true })
    expect(names()).toEqual([result.fileName])
    const copy = new Database(path.join(backups, result.fileName), { readonly: true })
    try {
      expect(copy.prepare('SELECT full_name FROM patients').pluck().get()).toBe('Invented Patient')
      expect(copy.prepare('PRAGMA quick_check').pluck().get()).toBe('ok')
    } finally {
      copy.close()
    }
  })

  it('are made once a day, and skipped when the newest is recent', async () => {
    clearBackups()
    expect(scheduler.isAutomaticBackupDue()).toBe(true)
    const first = await scheduler.runAutomaticBackupIfDue()
    expect(first).not.toBeNull()
    expect(scheduler.isAutomaticBackupDue()).toBe(false)
    expect(await scheduler.runAutomaticBackupIfDue()).toBeNull()
    expect(names()).toHaveLength(1)

    ageOf(first.fileName, config.autoBackup.intervalHours + 1)
    expect(scheduler.isAutomaticBackupDue()).toBe(true)
  })

  it('remove only old automatic copies, never the ones a person or an update made', async () => {
    clearBackups()
    fs.mkdirSync(backups, { recursive: true })
    const manual = ['branch-manual-20300101-000000.sqlite', 'branch-pre-update-20300101-000000.sqlite']
    for (const name of manual) fs.writeFileSync(path.join(backups, name), 'kept')
    for (let day = 1; day <= 6; day += 1) {
      const name = `branch-${scheduler.AUTO_BACKUP_LABEL}-2030010${day}-000000.sqlite`
      fs.writeFileSync(path.join(backups, name), 'old copy')
      ageOf(name, day * 24)
    }
    const removed = scheduler.pruneAutomaticBackups(3)
    expect(removed).toHaveLength(3)
    const left = names()
    expect(left.filter((name) => name.includes(scheduler.AUTO_BACKUP_LABEL))).toHaveLength(3)
    for (const name of manual) expect(left).toContain(name)
    // The newest automatic copies are the ones kept.
    expect(left).toContain(`branch-${scheduler.AUTO_BACKUP_LABEL}-20300101-000000.sqlite`)
    expect(removed).toContain(`branch-${scheduler.AUTO_BACKUP_LABEL}-20300106-000000.sqlite`)
  })

  it('never keep fewer than one copy, however low the limit is set', () => {
    clearBackups()
    fs.mkdirSync(backups, { recursive: true })
    for (let day = 1; day <= 3; day += 1) {
      const name = `branch-${scheduler.AUTO_BACKUP_LABEL}-2030010${day}-000000.sqlite`
      fs.writeFileSync(path.join(backups, name), 'copy')
      ageOf(name, day * 24)
    }
    scheduler.pruneAutomaticBackups(0)
    expect(names()).toHaveLength(1)
  })

  it('leave nothing half-written in the list, and are not counted until complete', () => {
    clearBackups()
    fs.mkdirSync(backups, { recursive: true })
    fs.writeFileSync(path.join(backups, `branch-${scheduler.AUTO_BACKUP_LABEL}-20300101-000000.sqlite.partial`), 'half')
    expect(scheduler.listAutomaticBackups()).toEqual([])
    expect(scheduler.isAutomaticBackupDue()).toBe(true)
  })

  it('are not made when the switch is off', async () => {
    clearBackups()
    config.autoBackup.enabled = false
    try {
      expect(await scheduler.runAutomaticBackupIfDue()).toBeNull()
      expect(names()).toEqual([])
    } finally {
      config.autoBackup.enabled = true
    }
  })

  it('are skipped, and say so, when the disk has too little room', async () => {
    clearBackups()
    expect(scheduler.hasRoomForBackup({ freeBytes: 10 * 1024 * 1024, databaseBytes: 50 * 1024 * 1024 })).toBe(false)
    expect(scheduler.hasRoomForBackup({ freeBytes: 500 * 1024 * 1024, databaseBytes: 50 * 1024 * 1024 })).toBe(true)
    expect(scheduler.hasRoomForBackup({ freeBytes: null, databaseBytes: 50 * 1024 * 1024 })).toBe(true)
    const spoken = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await scheduler.runAutomaticBackupIfDue({ roomCheck: () => false })).toBeNull()
      expect(spoken.mock.calls.flat().join(' ')).toMatch(/not enough free disk space/)
      expect(names()).toEqual([])
    } finally {
      spoken.mockRestore()
    }
  })

  it('two requests at once make one copy', async () => {
    clearBackups()
    const [one, two] = await Promise.all([scheduler.createAutomaticBackup(), scheduler.createAutomaticBackup()])
    expect(one.fileName).toBe(two.fileName)
    expect(names()).toHaveLength(1)
  })
})
