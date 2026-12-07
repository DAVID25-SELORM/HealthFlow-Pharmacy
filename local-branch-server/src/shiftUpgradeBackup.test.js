// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'

const openServerDatabase = (databasePath) => {
  const dbUrl = JSON.stringify(pathToFileURL(path.resolve('local-branch-server/src/db.js')).href)
  execFileSync(process.execPath, ['--input-type=module', '--eval', `
    const { closeDatabase } = await import(${dbUrl}); closeDatabase();
  `], { cwd: path.resolve('local-branch-server'), env: { ...process.env, HEALTHFLOW_DB_PATH: databasePath } })
}

const backups = (directory) => {
  const folder = path.join(directory, 'backups')
  return fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.includes('before-shift-sync-upgrade')) : []
}

describe('database backup before the shift sync upgrade', () => {
  it('copies an existing pharmacy database once, and not a new or already upgraded one', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-upgrade-backup-'))
    const databasePath = path.join(directory, 'branch.sqlite')
    try {
      openServerDatabase(databasePath)
      expect(backups(directory)).toEqual([])

      // Put the database back to how the previous version left it, with a medicine in it.
      const old = new Database(databasePath)
      old.prepare("INSERT INTO drugs (id, name, quantity, price) VALUES ('d1', 'Test', 3, 1)").run()
      old.exec('ALTER TABLE local_pos_sessions DROP COLUMN sync_status')
      old.close()

      openServerDatabase(databasePath)
      const [copy] = backups(directory)
      const saved = new Database(path.join(directory, 'backups', copy), { readonly: true })
      expect(saved.prepare('SELECT quantity FROM drugs').get().quantity).toBe(3)
      saved.close()

      openServerDatabase(databasePath)
      expect(backups(directory)).toHaveLength(1)
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
})
