// Plain-words status for the online cloud backup card on Settings.

export const AUTOMATIC_BACKUP_LATE_AFTER_HOURS = 36

const MISSING_TABLE_REASON = /does not exist|schema cache/i

export const getAutomaticBackupStatus = (latestAutomatic, now = new Date()) => {
  if (!latestAutomatic) {
    return 'No automatic backup has run yet. The first one runs overnight (about 2 AM).'
  }

  const madeAt = new Date(latestAutomatic.createdAt || latestAutomatic.updatedAt || '')
  if (Number.isNaN(madeAt.getTime())) return ''

  const hours = (now.getTime() - madeAt.getTime()) / (60 * 60 * 1000)
  if (hours > AUTOMATIC_BACKUP_LATE_AFTER_HOURS) {
    return 'The last automatic backup is more than a day and a half old, so last night\'s did not run. Press "Backup Online" now and tell support.'
  }

  return ''
}

// A backup that left something out must say so. Returns '' when it is complete.
export const describeIncompleteBackup = (backup) => {
  const parts = []

  const truncated = Array.isArray(backup?.truncatedTables) ? backup.truncatedTables : []
  if (truncated.length) {
    parts.push(`only partly saved because they are very large: ${truncated.map((entry) => entry.table).join(', ')}`)
  }

  const skipped = (Array.isArray(backup?.skippedTables) ? backup.skippedTables : [])
    .filter((entry) => !MISSING_TABLE_REASON.test(String(entry?.reason || '')))
  if (skipped.length) {
    parts.push(`could not be read: ${skipped.map((entry) => entry.table).join(', ')}`)
  }

  return parts.length ? `The backup was saved, but some records are incomplete (${parts.join('; ')}). Tell support.` : ''
}
