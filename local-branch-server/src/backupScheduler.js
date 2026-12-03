import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { config } from './config.js'
import { db } from './db.js'

// A pharmacy may run for months without internet or an administrator, so the local database protects itself: one
// verified online backup a day, with older automatic copies pruned so the disk never fills up. Backups that a person
// made, and the ones made before an import or an update, are never pruned here.
// A backup holds the same patient records as the database, so it is kept in the same protected data folder.
export const AUTO_BACKUP_LABEL = 'auto-daily'
const HOUR_MS = 60 * 60 * 1000
const CHECK_INTERVAL_MS = HOUR_MS
const MIN_FREE_BYTES_MARGIN = 100 * 1024 * 1024

let backupTimer = null
let firstBackupTimer = null
let backupInFlight = null

const backupDirectory = () => path.join(path.dirname(config.sqlitePath), 'backups')

const timestampForFile = (value = new Date()) => {
  const pad = (part) => String(part).padStart(2, '0')
  return `${value.getFullYear()}${pad(value.getMonth() + 1)}${pad(value.getDate())}-${pad(value.getHours())}${pad(value.getMinutes())}${pad(value.getSeconds())}`
}

export const listAutomaticBackups = () => {
  const directory = backupDirectory()
  if (!fs.existsSync(directory)) return []
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.includes(`-${AUTO_BACKUP_LABEL}-`) && !entry.name.includes('.partial'))
    .map((entry) => {
      const filePath = path.join(directory, entry.name)
      return { name: entry.name, path: filePath, modifiedAt: fs.statSync(filePath).mtime }
    })
    .sort((left, right) => right.modifiedAt - left.modifiedAt)
}

export const isAutomaticBackupDue = (now = Date.now()) => {
  const [latest] = listAutomaticBackups()
  if (!latest) return true
  return now - latest.modifiedAt.getTime() >= config.autoBackup.intervalHours * HOUR_MS
}

// Free space on the disk that holds the backups, or null when it cannot be read.
const readFreeBytes = (directory) => {
  try {
    const stats = fs.statfsSync(directory)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch {
    return null
  }
}

// A backup is only started when there is room for it, with some left over for the pharmacy to keep working.
export const hasRoomForBackup = ({ freeBytes = readFreeBytes(backupDirectory()), databaseBytes = null } = {}) => {
  if (freeBytes === null) return true
  const size = databaseBytes ?? (fs.existsSync(config.sqlitePath) ? fs.statSync(config.sqlitePath).size : 0)
  return freeBytes >= size * 2 + MIN_FREE_BYTES_MARGIN
}

const verifyBackupFile = (filePath) => {
  const copy = new Database(filePath, { fileMustExist: true })
  try {
    // The copy inherits WAL mode. Make it one self-contained file, so a restore never needs side files.
    copy.pragma('journal_mode = DELETE')
    const result = copy.prepare('PRAGMA quick_check').pluck().get()
    if (result !== 'ok') throw new Error(`Backup verification failed: ${result}`)
  } finally {
    copy.close()
  }
}

export const pruneAutomaticBackups = (keep = config.autoBackup.keep) => {
  const removed = []
  for (const backup of listAutomaticBackups().slice(Math.max(1, keep))) {
    fs.rmSync(backup.path, { force: true })
    removed.push(backup.name)
  }
  return removed
}

export const createAutomaticBackup = async () => {
  if (backupInFlight) return backupInFlight
  backupInFlight = (async () => {
    const directory = backupDirectory()
    fs.mkdirSync(directory, { recursive: true })
    const parsed = path.parse(config.sqlitePath)
    const finalPath = path.join(directory, `${parsed.name}-${AUTO_BACKUP_LABEL}-${timestampForFile()}${parsed.ext}`)
    const partialPath = `${finalPath}.partial`
    try {
      // SQLite's online backup: consistent even while sales are being saved.
      await db.backup(partialPath)
      verifyBackupFile(partialPath)
      fs.renameSync(partialPath, finalPath)
    } catch (error) {
      for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(`${partialPath}${suffix}`, { force: true })
      throw error
    }
    const pruned = pruneAutomaticBackups()
    return { fileName: path.basename(finalPath), createdAt: new Date().toISOString(), verified: true, pruned }
  })()
  try {
    return await backupInFlight
  } finally {
    backupInFlight = null
  }
}

export const runAutomaticBackupIfDue = async ({ roomCheck = hasRoomForBackup } = {}) => {
  if (!config.autoBackup.enabled || !isAutomaticBackupDue()) return null
  if (!roomCheck()) {
    console.error('Automatic database backup skipped: not enough free disk space. Free some space on this computer.')
    return null
  }
  try {
    const result = await createAutomaticBackup()
    console.log(`Automatic database backup created: ${result.fileName}`)
    return result
  } catch (error) {
    console.error('Automatic database backup failed:', error)
    return null
  }
}

export const startBackupScheduler = () => {
  if (backupTimer || !config.autoBackup.enabled) return
  firstBackupTimer = setTimeout(() => void runAutomaticBackupIfDue(), 2 * 60 * 1000)
  firstBackupTimer.unref()
  backupTimer = setInterval(() => void runAutomaticBackupIfDue(), CHECK_INTERVAL_MS)
  backupTimer.unref()
}

export const stopBackupScheduler = () => {
  if (backupTimer) {
    clearInterval(backupTimer)
    backupTimer = null
  }
  if (firstBackupTimer) {
    clearTimeout(firstBackupTimer)
    firstBackupTimer = null
  }
}

export const waitForBackupIdle = () => backupInFlight || Promise.resolve()
