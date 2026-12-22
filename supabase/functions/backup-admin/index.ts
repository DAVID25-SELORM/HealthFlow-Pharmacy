import { createClient } from 'jsr:@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'
import {
  AUTO_BACKUP_PREFIX,
  AUTO_BACKUPS_TO_KEEP,
  BACKUP_BUCKET,
  BACKUP_PAGE_SIZE,
  BACKUP_TABLES,
  MANIFEST_FILE,
  PROGRESS_FILE,
  advanceBackupRun,
  backupKindFromName,
  backupProgress,
  backupRunsToDelete,
  buildManifest,
  newBackupState,
  planAutomaticBackup,
} from '../_shared/onlineBackup.ts'
import type { BackupKind, BackupState, BackupTableSpec, RunFolder } from '../_shared/onlineBackup.ts'

type RequesterProfile = {
  id: string
  email: string
  role: string
  assigned_roles: string[]
  organization_id: string | null
}

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  })

const normalizeText = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

const toSafeFileName = (value: string) =>
  normalizeText(value).replace(/[^a-zA-Z0-9._-]/g, '_') || 'healthflow-online-backup.json'

const getFunctionEnv = () => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceRoleKey =
    Deno.env.get('SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    throw new Error(
      'Missing Supabase function environment. Set SUPABASE_URL, SUPABASE_ANON_KEY, and SERVICE_ROLE_KEY.'
    )
  }

  return { supabaseUrl, supabaseAnonKey, serviceRoleKey }
}

const createUserClient = (authorization: string, supabaseUrl: string, supabaseAnonKey: string) =>
  createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  })

const createAdminClient = (supabaseUrl: string, serviceRoleKey: string) =>
  createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

const constantTimeEqual = (a: string, b: string) => {
  const left = new TextEncoder().encode(a)
  const right = new TextEncoder().encode(b)
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index]
  return difference === 0
}

const requesterHasRole = (profile: RequesterProfile, roles: string[]) =>
  roles.some((role) => role === profile.role || profile.assigned_roles.includes(role))

const getRequesterProfile = async (
  adminClient: ReturnType<typeof createAdminClient>,
  userId: string,
  email = ''
): Promise<RequesterProfile | null> => {
  const { data, error } = await adminClient
    .from('users')
    .select('id, email, role, assigned_roles, organization_id')
    .eq('id', userId)
    .maybeSingle()

  if (error) throw error
  if (!data) return null

  return {
    id: data.id,
    email: data.email || email,
    role: normalizeText(data.role).toLowerCase(),
    assigned_roles: Array.isArray(data.assigned_roles)
      ? data.assigned_roles.map((role: unknown) => normalizeText(role).toLowerCase()).filter(Boolean)
      : [],
    organization_id: data.organization_id || null,
  }
}

const ensureBucket = async (adminClient: ReturnType<typeof createAdminClient>) => {
  const { data: buckets, error } = await adminClient.storage.listBuckets()
  if (error) throw error

  if ((buckets || []).some((bucket) => bucket.name === BACKUP_BUCKET)) return

  const { error: createError } = await adminClient.storage.createBucket(BACKUP_BUCKET, {
    public: false,
    fileSizeLimit: 1024 * 1024 * 250,
    allowedMimeTypes: ['application/json'],
  })
  if (createError && !String(createError.message || '').toLowerCase().includes('already exists')) {
    throw createError
  }
}

type AdminClient = ReturnType<typeof createAdminClient>

const SET_NAME_PATTERN = /^healthflow-(?:auto|online)-backup-\d{8}T\d{6}Z$/
const MANUAL_SET_NAME_PATTERN = /^healthflow-online-backup-\d{8}T\d{6}Z$/
const STEP_LOCK_MINUTES = 3
const SIGNED_URL_SECONDS = 60 * 60

const backupFiles = (admin: AdminClient) => admin.storage.from(BACKUP_BUCKET)

const readJsonFile = async (admin: AdminClient, path: string) => {
  const { data, error } = await backupFiles(admin).download(path)
  if (error || !data) return null
  try {
    return JSON.parse(await data.text())
  } catch {
    return null
  }
}

// Saves a JSON file (replacing any earlier one of the same name) and returns its size in bytes.
const writeJsonFile = async (admin: AdminClient, path: string, value: unknown) => {
  const blob = new Blob([JSON.stringify(value)], { type: 'application/json' })
  const { error } = await backupFiles(admin).upload(path, blob, {
    contentType: 'application/json',
    upsert: true,
  })
  if (error) throw error
  return blob.size
}

// The backup folders a pharmacy has, newest first, each marked complete once it has a manifest.
const listRunFolders = async (
  admin: AdminClient,
  organizationId: string,
  search?: string
): Promise<RunFolder[]> => {
  const { data, error } = await backupFiles(admin).list(organizationId, {
    limit: 1000,
    ...(search ? { search } : {}),
    sortBy: { column: 'name', order: 'desc' },
  })
  if (error) throw error

  const folders = (data || [])
    .filter((item) => item.id === null && SET_NAME_PATTERN.test(item.name))
    .slice(0, 40)

  const runs: RunFolder[] = []
  for (const folder of folders) {
    const { data: inside, error: insideError } = await backupFiles(admin).list(
      `${organizationId}/${folder.name}`,
      { limit: 1, search: MANIFEST_FILE }
    )
    if (insideError) throw insideError
    runs.push({ name: folder.name, complete: (inside || []).some((file) => file.name === MANIFEST_FILE) })
  }
  return runs
}

// Rows of a table that has no pharmacy column (claim medicines, claim services, purchase items):
// read the next few parent ids of this pharmacy, then every row of the table that belongs to them.
// The answer carries where to continue from, because a page may hold no rows at all.
const readBackupPageThroughParent = async (
  admin: AdminClient,
  organizationId: string,
  spec: BackupTableSpec,
  lastKey: string | null,
  limit: number
) => {
  const parent = spec.parent!
  let parentQuery = admin
    .from(parent.table)
    .select('id')
    .eq('organization_id', organizationId)
    .order('id', { ascending: true })
    .limit(limit)
  if (lastKey !== null) parentQuery = parentQuery.gt('id', lastKey)
  const parents = await parentQuery
  if (parents.error) return { rows: [] as Record<string, unknown>[], error: parents.error }
  const ids = (parents.data || []).map((row: { id: string }) => row.id)
  if (!ids.length) return { rows: [] as Record<string, unknown>[], error: null, nextKey: lastKey, finished: true }

  const children = await admin.from(spec.table).select('*').in(parent.column, ids).limit(BACKUP_PAGE_SIZE)
  if (children.error) return { rows: [] as Record<string, unknown>[], error: children.error }
  const rows = (children.data || []) as Record<string, unknown>[]
  // The server returns at most this many rows at once; reaching it could mean rows were cut off.
  if (rows.length >= BACKUP_PAGE_SIZE) {
    return {
      rows: [] as Record<string, unknown>[],
      error: { message: `${spec.table}: too many rows for ${ids.length} ${parent.table} to read at once.` },
    }
  }
  return { rows, error: null, nextKey: ids[ids.length - 1] as string, finished: ids.length < limit }
}

const readBackupPage = async (
  admin: AdminClient,
  organizationId: string,
  spec: BackupTableSpec,
  lastKey: string | null,
  limit: number
) => {
  if (spec.parent) return readBackupPageThroughParent(admin, organizationId, spec, lastKey, limit)
  const orderBy = spec.orderBy || 'id'
  let query = admin
    .from(spec.table)
    .select(spec.columns || '*')
    .eq(spec.filter, organizationId)
    .order(orderBy, { ascending: true })
    .limit(limit)
  if (spec.leaveOut) query = query.neq(spec.leaveOut.column, spec.leaveOut.value)
  if (lastKey !== null) query = query.gt(orderBy, lastKey)

  const { data, error } = await query
  return { rows: (data || []) as Record<string, unknown>[], error }
}

const summarizeBackup = (manifest: Record<string, any>) => ({
  bucket: BACKUP_BUCKET,
  path: `${manifest.organizationId}/${manifest.runName}`,
  fileName: manifest.runName,
  kind: manifest.backupType === 'automatic' ? 'automatic' : 'manual',
  isSet: true,
  partCount: Array.isArray(manifest.parts) ? manifest.parts.length : 0,
  sizeBytes: manifest.totalBytes || 0,
  createdAt: manifest.completedAt,
  startedAt: manifest.startedAt,
  rowCounts: manifest.rowCounts || {},
  skippedTables: manifest.skippedTables || [],
})

type StepOutcome =
  | { busy: true; runName: string }
  | { busy: false; done: false; runName: string; progress: ReturnType<typeof backupProgress> }
  | { busy: false; done: true; runName: string; backup: ReturnType<typeof summarizeBackup> }

// Does one short step of a backup: reads a few thousand rows, saves them, and stops. A pharmacy
// is backed up by repeating this until it reports done (the browser repeats it for a manual
// backup; the nightly timer repeats it overnight).
const stepBackup = async (
  admin: AdminClient,
  organizationId: string,
  kind: BackupKind,
  createdBy: { id: string; email: string; role: string } | null,
  existingRunName?: string
): Promise<StepOutcome> => {
  await ensureBucket(admin)
  const now = new Date()

  if (existingRunName) {
    const finished = await readJsonFile(admin, `${organizationId}/${existingRunName}/${MANIFEST_FILE}`)
    if (finished) {
      return { busy: false, done: true, runName: existingRunName, backup: summarizeBackup(finished) }
    }
  }

  const progressPathOf = (runName: string) => `${organizationId}/${runName}/${PROGRESS_FILE}`
  const loaded: BackupState | null = existingRunName
    ? await readJsonFile(admin, progressPathOf(existingRunName))
    : null
  if (existingRunName && !loaded) {
    throw new Error('That backup could not be found. Start a new backup.')
  }
  if (loaded && loaded.organizationId !== organizationId) {
    throw new Error('That backup belongs to another pharmacy.')
  }

  const state: BackupState = loaded || newBackupState(organizationId, kind, now, createdBy)
  if (state.lockedUntil && new Date(state.lockedUntil).getTime() > now.getTime()) {
    return { busy: true, runName: state.runName }
  }

  const progressPath = progressPathOf(state.runName)
  await writeJsonFile(admin, progressPath, {
    ...state,
    lockedUntil: new Date(now.getTime() + STEP_LOCK_MINUTES * 60 * 1000).toISOString(),
  })

  try {
    const result = await advanceBackupRun(state, {
      readPage: (spec, lastKey, limit) => readBackupPage(admin, organizationId, spec, lastKey, limit),
      writePart: (file, content) =>
        writeJsonFile(admin, `${organizationId}/${state.runName}/${file}`, content),
    })
    const next: BackupState = { ...result.state, failures: 0, lockedUntil: null }

    if (!result.done) {
      await writeJsonFile(admin, progressPath, next)
      return { busy: false, done: false, runName: next.runName, progress: backupProgress(next) }
    }

    const manifest = buildManifest(next, new Date(), BACKUP_TABLES.length)
    await writeJsonFile(admin, `${organizationId}/${next.runName}/${MANIFEST_FILE}`, manifest)
    await backupFiles(admin).remove([progressPath])
    return { busy: false, done: true, runName: next.runName, backup: summarizeBackup(manifest) }
  } catch (error) {
    try {
      await writeJsonFile(admin, progressPath, {
        ...state,
        failures: state.failures + 1,
        lockedUntil: null,
      })
    } catch (writeError) {
      console.error('[backup-admin] could not record the failed step', writeError)
    }
    throw error
  }
}

const outcomeResponse = (outcome: StepOutcome) => {
  if (outcome.busy) {
    return json({ busy: true, done: false, runName: outcome.runName }, 202)
  }
  if (outcome.done) {
    return json({ done: true, runName: outcome.runName, backup: outcome.backup }, 200)
  }
  return json({ done: false, runName: outcome.runName, progress: outcome.progress }, 200)
}

const requireBackupAdmin = (requesterProfile: RequesterProfile, verb: string) => {
  if (!requesterHasRole(requesterProfile, ['admin', 'super_admin'])) {
    return json({ error: `Only admin or super admin users can ${verb} online backups.` }, 403)
  }
  if (!requesterProfile.organization_id) {
    return json({ error: 'Admin account is missing organization context.' }, 400)
  }
  return null
}

const startOnlineBackup = async (admin: AdminClient, requesterProfile: RequesterProfile) => {
  const denied = requireBackupAdmin(requesterProfile, 'create')
  if (denied) return denied

  const outcome = await stepBackup(admin, requesterProfile.organization_id!, 'manual', {
    id: requesterProfile.id,
    email: requesterProfile.email,
    role: requesterProfile.role,
  })
  return outcomeResponse(outcome)
}

const continueOnlineBackup = async (
  admin: AdminClient,
  requesterProfile: RequesterProfile,
  payload: Record<string, unknown>
) => {
  const denied = requireBackupAdmin(requesterProfile, 'create')
  if (denied) return denied

  const runName = normalizeText(payload.runName)
  if (!MANUAL_SET_NAME_PATTERN.test(runName)) {
    return json({ error: 'Invalid backup name.' }, 400)
  }

  const outcome = await stepBackup(admin, requesterProfile.organization_id!, 'manual', null, runName)
  return outcomeResponse(outcome)
}

// Deletes one backup folder (every file inside it).
const deleteBackupFolder = async (admin: AdminClient, organizationId: string, runName: string) => {
  const folder = `${organizationId}/${runName}`
  for (let round = 0; round < 20; round += 1) {
    const { data, error } = await backupFiles(admin).list(folder, { limit: 1000 })
    if (error) throw error
    const files = (data || []).filter((item) => item.id !== null).map((item) => `${folder}/${item.name}`)
    if (!files.length) return
    const { error: removeError } = await backupFiles(admin).remove(files)
    if (removeError) throw removeError
  }
}

const pruneAutomaticBackups = async (admin: AdminClient, organizationId: string) => {
  const runs = await listRunFolders(admin, organizationId)
  const doomed = backupRunsToDelete(runs, new Date(), AUTO_BACKUPS_TO_KEEP)
  for (const runName of doomed) await deleteBackupFolder(admin, organizationId, runName)
  return doomed.length
}

// Called by the nightly timer about once a minute. Does ONE step of ONE pharmacy's automatic
// backup (starting a new backup when a pharmacy has none from the last 20 hours), then returns.
const runScheduledBackup = async (admin: AdminClient) => {
  const { data: organizations, error } = await admin
    .from('organizations')
    .select('id')
    .order('id', { ascending: true })

  if (error) throw error

  const now = new Date()
  for (const organization of organizations || []) {
    const runs = await listRunFolders(admin, organization.id, AUTO_BACKUP_PREFIX)

    const failures: Record<string, number> = {}
    for (const run of runs.filter((entry) => !entry.complete).slice(0, 2)) {
      const progress = await readJsonFile(admin, `${organization.id}/${run.name}/${PROGRESS_FILE}`)
      failures[run.name] = Number(progress?.failures || 0)
    }

    const plan = planAutomaticBackup(runs, now, (runName) => failures[runName] || 0)
    if (plan.action === 'skip') continue

    let outcome: StepOutcome
    try {
      outcome = await stepBackup(
        admin,
        organization.id,
        'automatic',
        null,
        plan.action === 'continue' ? plan.runName : undefined
      )
    } catch (stepError) {
      // The failure is recorded on that backup; try the next pharmacy so one bad one cannot block the rest.
      console.error('[backup-admin] backup step failed', organization.id, stepError)
      continue
    }
    if (outcome.busy) continue

    let deleted = 0
    if (outcome.done) {
      try {
        deleted = await pruneAutomaticBackups(admin, organization.id)
      } catch (cleanupError) {
        console.error('[backup-admin] cleanup failed', cleanupError)
      }
      const skipped = outcome.backup.skippedTables.filter(
        (entry: { reason: string }) => !/does not exist|schema cache/i.test(entry.reason)
      )
      if (skipped.length) console.error('[backup-admin] some tables were not saved', organization.id, skipped)
    }

    return json({
      backedUp: organization.id,
      runName: outcome.runName,
      done: outcome.done,
      ...(outcome.done ? { sizeBytes: outcome.backup.sizeBytes, deletedOldBackups: deleted } : { progress: outcome.progress }),
    })
  }

  return json({ backedUp: null, message: 'Every pharmacy already has a recent automatic backup.' })
}

const listOnlineBackups = async (admin: AdminClient, requesterProfile: RequesterProfile) => {
  const denied = requireBackupAdmin(requesterProfile, 'view')
  if (denied) return denied

  await ensureBucket(admin)
  const organizationId = requesterProfile.organization_id!
  const { data, error } = await backupFiles(admin).list(organizationId, {
    limit: 100,
    sortBy: { column: 'name', order: 'desc' },
  })
  if (error) throw error

  const backups: Record<string, unknown>[] = []

  // Older backups: one file each.
  for (const item of data || []) {
    if (item.id !== null && item.name.endsWith('.json')) {
      backups.push({
        bucket: BACKUP_BUCKET,
        path: `${organizationId}/${item.name}`,
        fileName: item.name,
        kind: backupKindFromName(item.name),
        isSet: false,
        sizeBytes: item.metadata?.size || 0,
        createdAt: item.created_at || item.updated_at || null,
        updatedAt: item.updated_at || null,
      })
    }
  }

  // Newer backups: a folder of parts, listed once its manifest exists.
  const folders = (data || [])
    .filter((item) => item.id === null && SET_NAME_PATTERN.test(item.name))
    .slice(0, 25)
  for (const folder of folders) {
    const manifest = await readJsonFile(admin, `${organizationId}/${folder.name}/${MANIFEST_FILE}`)
    if (manifest?.complete) backups.push(summarizeBackup(manifest))
  }

  backups.sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  )
  return json({ backups: backups.slice(0, 30) })
}

// Signed links for every file of a folder backup, so the browser can bundle them into one zip.
const createSetDownloadUrls = async (
  admin: AdminClient,
  requesterProfile: RequesterProfile,
  payload: Record<string, unknown>
) => {
  const denied = requireBackupAdmin(requesterProfile, 'download')
  if (denied) return denied

  const organizationId = requesterProfile.organization_id!
  const runName = normalizeText(payload.runName)
  if (!SET_NAME_PATTERN.test(runName)) return json({ error: 'Invalid backup name.' }, 400)

  const manifest = await readJsonFile(admin, `${organizationId}/${runName}/${MANIFEST_FILE}`)
  if (!manifest?.complete) return json({ error: 'That backup is not finished or does not exist.' }, 404)

  const names: string[] = [MANIFEST_FILE, ...(manifest.parts || []).map((part: { file: string }) => part.file)]
  const paths = names.map((name) => `${organizationId}/${runName}/${name}`)
  const files: Array<{ name: string; signedUrl: string }> = []

  for (let index = 0; index < paths.length; index += 100) {
    const chunk = paths.slice(index, index + 100)
    const { data, error } = await backupFiles(admin).createSignedUrls(chunk, SIGNED_URL_SECONDS)
    if (error) throw error
    ;(data || []).forEach((entry, position) => {
      if (entry.signedUrl) files.push({ name: names[index + position], signedUrl: entry.signedUrl })
    })
  }

  return json({ fileName: runName, files })
}

const createDownloadUrl = async (
  adminClient: ReturnType<typeof createAdminClient>,
  requesterProfile: RequesterProfile,
  payload: Record<string, unknown>
) => {
  if (!requesterHasRole(requesterProfile, ['admin', 'super_admin'])) {
    return json({ error: 'Only admin or super admin users can download online backups.' }, 403)
  }
  if (!requesterProfile.organization_id) {
    return json({ error: 'Admin account is missing organization context.' }, 400)
  }

  const requestedPath = normalizeText(payload.path)
  const allowedPrefix = `${requesterProfile.organization_id}/`
  if (!requestedPath || !requestedPath.startsWith(allowedPrefix) || requestedPath.includes('..')) {
    return json({ error: 'Invalid backup path.' }, 400)
  }

  // 1 hour: a backup file can be large and links may be clicked/shared a little
  // later — a 60s expiry was too short and caused "token expired" download failures.
  const BACKUP_DOWNLOAD_URL_TTL_SECONDS = 60 * 60
  const { data, error } = await adminClient.storage
    .from(BACKUP_BUCKET)
    .createSignedUrl(requestedPath, BACKUP_DOWNLOAD_URL_TTL_SECONDS)

  if (error) throw error

  return json({
    signedUrl: data.signedUrl,
    fileName: requestedPath.split('/').pop() || 'healthflow-online-backup.json',
  })
}

const downloadOnlineBackup = async (
  adminClient: ReturnType<typeof createAdminClient>,
  requesterProfile: RequesterProfile,
  payload: Record<string, unknown>
) => {
  if (!requesterHasRole(requesterProfile, ['admin', 'super_admin'])) {
    return json({ error: 'Only admin or super admin users can download online backups.' }, 403)
  }
  if (!requesterProfile.organization_id) {
    return json({ error: 'Admin account is missing organization context.' }, 400)
  }

  const requestedPath = normalizeText(payload.path)
  const allowedPrefix = `${requesterProfile.organization_id}/`
  if (!requestedPath || !requestedPath.startsWith(allowedPrefix) || requestedPath.includes('..')) {
    return json({ error: 'Invalid backup path.' }, 400)
  }

  const { data, error } = await adminClient.storage
    .from(BACKUP_BUCKET)
    .download(requestedPath)

  if (error) throw error

  const fileName = toSafeFileName(requestedPath.split('/').pop() || 'healthflow-online-backup.json')
  return new Response(data, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Access-Control-Expose-Headers': 'Content-Disposition, Content-Length',
      'Content-Length': String(data.size),
      'Cache-Control': 'no-store',
    },
  })
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const { supabaseUrl, supabaseAnonKey, serviceRoleKey } = getFunctionEnv()

    // The nightly timer proves itself with a secret instead of a signed-in user.
    const cronSecretHeader = request.headers.get('x-backup-cron-secret')
    if (cronSecretHeader) {
      const expected = Deno.env.get('BACKUP_CRON_SECRET') || ''
      if (!expected || !constantTimeEqual(cronSecretHeader, expected)) {
        return json({ error: 'Invalid backup timer secret.' }, 401)
      }
      const cronPayload = (await request.json().catch(() => ({}))) as Record<string, unknown>
      if (normalizeText(cronPayload.action) !== 'run_scheduled_backups') {
        return json({ error: 'Unsupported backup timer action.' }, 400)
      }
      return await runScheduledBackup(createAdminClient(supabaseUrl, serviceRoleKey))
    }

    const authorization = request.headers.get('Authorization') || ''
    if (!authorization) {
      return json({ error: 'Authorization is required.' }, 401)
    }

    const userClient = createUserClient(authorization, supabaseUrl, supabaseAnonKey)
    const adminClient = createAdminClient(supabaseUrl, serviceRoleKey)
    const { data: userData, error: userError } = await userClient.auth.getUser()
    if (userError || !userData?.user?.id) {
      return json({ error: 'Invalid or expired session.' }, 401)
    }

    const requesterProfile = await getRequesterProfile(
      adminClient,
      userData.user.id,
      userData.user.email || ''
    )
    if (!requesterProfile) {
      return json({ error: 'Unable to determine your staff permissions.' }, 403)
    }

    const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const action = normalizeText(payload.action)

    if (action === 'create_online_backup') {
      return await startOnlineBackup(adminClient, requesterProfile)
    }
    if (action === 'continue_online_backup') {
      return await continueOnlineBackup(adminClient, requesterProfile, payload)
    }
    if (action === 'list_online_backups') {
      return await listOnlineBackups(adminClient, requesterProfile)
    }
    if (action === 'create_backup_set_download_urls') {
      return await createSetDownloadUrls(adminClient, requesterProfile, payload)
    }
    if (action === 'create_online_backup_download_url') {
      return await createDownloadUrl(adminClient, requesterProfile, payload)
    }
    if (action === 'download_online_backup') {
      return await downloadOnlineBackup(adminClient, requesterProfile, payload)
    }

    return json({ error: 'Unsupported backup action.' }, 400)
  } catch (error) {
    console.error('[backup-admin]', error)
    return json({ error: (error as Error)?.message || 'Online backup request failed.' }, 500)
  }
})
