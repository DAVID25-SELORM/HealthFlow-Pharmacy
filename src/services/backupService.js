import { Zip, ZipDeflate } from 'fflate'
import { invokeSupabaseFunction, invokeSupabaseFunctionResponse } from '../lib/supabase'

const BACKUP_ADMIN_FUNCTION = 'backup-admin'

const invokeBackupAdmin = async (payload) => {
  const { data, error } = await invokeSupabaseFunction(BACKUP_ADMIN_FUNCTION, {
    body: payload,
  })

  if (error) {
    throw error
  }

  if (data?.error) {
    throw new Error(data.error)
  }

  return data
}

export const listOnlineBackups = async () => {
  const response = await invokeBackupAdmin({ action: 'list_online_backups' })
  return Array.isArray(response.backups) ? response.backups : []
}

// Backups are made a few thousand rows at a time (a big pharmacy cannot be saved in one go),
// so this keeps asking for the next step until the server says the backup is finished.
// onProgress receives { tablesDone, tablesTotal, rowsSaved } after every step.
export const MAX_BACKUP_STEPS = 600
const BUSY_RETRY_MS = 4000

export const createOnlineBackup = async ({ onProgress, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) => {
  let response = await invokeBackupAdmin({ action: 'create_online_backup' })
  const runName = response.runName

  for (let step = 0; step < MAX_BACKUP_STEPS; step += 1) {
    if (response.done) return response.backup || null
    if (response.progress && onProgress) onProgress(response.progress)
    if (response.busy) await wait(BUSY_RETRY_MS)
    response = await invokeBackupAdmin({ action: 'continue_online_backup', runName })
  }

  throw new Error('The backup is taking too long. It has been saved so far; press Backup Online again to continue with a new one.')
}

const saveBlob = (blob, fileName) => {
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.setAttribute('download', fileName)
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(objectUrl)
}

// A folder backup is many part files. Fetch them and bundle them into one zip for the person.
export const zipBackupFiles = async (files, fetchFile = fetch) => {
  const chunks = []
  let failure = null
  const zip = new Zip((error, chunk) => {
    if (error) failure = error
    else chunks.push(chunk)
  })

  for (const file of files) {
    const response = await fetchFile(file.signedUrl)
    if (!response.ok) throw new Error(`Could not download ${file.name} (${response.status}).`)
    const entry = new ZipDeflate(file.name, { level: 3 })
    zip.add(entry)
    entry.push(new Uint8Array(await response.arrayBuffer()), true)
  }

  zip.end()
  if (failure) throw failure
  return new Blob(chunks, { type: 'application/zip' })
}

const downloadBackupFolder = async (backup) => {
  const response = await invokeBackupAdmin({
    action: 'create_backup_set_download_urls',
    runName: backup.fileName,
  })
  const files = Array.isArray(response.files) ? response.files : []
  if (!files.length) throw new Error('This backup has no files to download.')

  const blob = await zipBackupFiles(files)
  saveBlob(blob, `${response.fileName || backup.fileName}.zip`)
}

export const downloadOnlineBackup = async (backup) => {
  if (backup?.isSet) {
    await downloadBackupFolder(backup)
    return
  }

  const path = String(backup?.path || '').trim()
  if (!path) {
    throw new Error('Online backup path is missing.')
  }

  const response = await invokeSupabaseFunctionResponse(BACKUP_ADMIN_FUNCTION, {
    body: {
      action: 'download_online_backup',
      path,
    },
  })

  const fileName = getFileNameFromContentDisposition(response.headers.get('Content-Disposition')) ||
    backup.fileName ||
    'healthflow-online-backup.json'
  const blob = await response.blob()
  if (!blob.size) {
    throw new Error('Online backup download was empty. Please create a fresh backup and try again.')
  }

  saveBlob(blob, fileName)
}

const getFileNameFromContentDisposition = (value) => {
  const header = String(value || '')
  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i)
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1])
    } catch {
      return utf8Match[1]
    }
  }

  const match = header.match(/filename="?([^";]+)"?/i)
  return match?.[1] || ''
}

export const createOnlineBackupDownloadUrl = async (backup) => {
  const path = String(backup?.path || '').trim()
  if (!path) {
    throw new Error('Online backup path is missing.')
  }

  const response = await invokeBackupAdmin({
    action: 'create_online_backup_download_url',
    path,
  })

  if (!response.signedUrl) {
    throw new Error('Online backup download URL was not returned.')
  }

  return response
}
