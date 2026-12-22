import { createClient } from 'jsr:@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'
import {
  AUTO_BACKUP_PREFIX,
  AUTO_BACKUPS_TO_KEEP,
  BACKUP_BUCKET,
  BACKUP_TABLES,
  autoBackupsToDelete,
  backupFileName,
  backupKindFromName,
  isAutoBackupDue,
  readAllBackupPages,
} from '../_shared/onlineBackup.ts'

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

const readTableRows = async (
  adminClient: ReturnType<typeof createAdminClient>,
  spec: { table: string; filter: string; orderBy?: string },
  organizationId: string
) => {
  const result = await readAllBackupPages(
    async (from, to, orderBy) => {
      let query = adminClient.from(spec.table).select('*').eq(spec.filter, organizationId)
      if (orderBy) query = query.order(orderBy, { ascending: true })
      return await query.range(from, to)
    },
    spec.orderBy || 'id'
  )

  return { table: spec.table, ...result }
}

type BackupSummary = {
  bucket: string
  path: string
  fileName: string
  kind: 'automatic' | 'manual'
  sizeBytes: number
  createdAt: string
  startedAt: string
  rowCounts: Record<string, number>
  skippedTables: Array<{ table: string; reason: string }>
  truncatedTables: Array<{ table: string; rowsSaved: number }>
}

// Saves one pharmacy's records as a single file. Used by the Backup Online button and by the
// nightly run, so both produce the same kind of file.
const writeOnlineBackup = async (
  adminClient: ReturnType<typeof createAdminClient>,
  organizationId: string,
  kind: 'automatic' | 'manual',
  createdBy: { id: string; email: string; role: string } | null
): Promise<BackupSummary> => {
  await ensureBucket(adminClient)

  const startedAt = new Date().toISOString()
  const tables: Record<string, unknown[]> = {}
  const skippedTables: Array<{ table: string; reason: string }> = []
  const truncatedTables: Array<{ table: string; rowsSaved: number }> = []
  const unorderedTables: string[] = []

  for (const spec of BACKUP_TABLES) {
    const result = await readTableRows(adminClient, spec, organizationId)

    if (result.error) {
      skippedTables.push({ table: spec.table, reason: result.error })
      continue
    }

    tables[spec.table] = result.rows
    if (result.truncated) truncatedTables.push({ table: spec.table, rowsSaved: result.rows.length })
    if (result.unordered) unorderedTables.push(spec.table)
  }

  const completedDate = new Date()
  const completedAt = completedDate.toISOString()
  const rowCounts = Object.fromEntries(
    Object.entries(tables).map(([table, rows]) => [table, rows.length])
  )
  const payload = {
    version: 2,
    kind: 'healthflow-online-facility-backup',
    backupType: kind,
    createdAt: completedAt,
    organizationId,
    createdBy: createdBy || { id: null, email: 'automatic-nightly-backup', role: 'system' },
    rowCounts,
    skippedTables,
    truncatedTables,
    unorderedTables,
    tables,
  }
  const content = JSON.stringify(payload)
  const fileName = backupFileName(kind, completedDate)
  const path = `${organizationId}/${fileName}`

  const { error: uploadError } = await adminClient.storage
    .from(BACKUP_BUCKET)
    .upload(path, new Blob([content], { type: 'application/json' }), {
      contentType: 'application/json',
      upsert: false,
    })

  if (uploadError) throw uploadError

  return {
    bucket: BACKUP_BUCKET,
    path,
    fileName,
    kind,
    sizeBytes: new TextEncoder().encode(content).length,
    createdAt: completedAt,
    startedAt,
    rowCounts,
    skippedTables,
    truncatedTables,
  }
}

const createOnlineBackup = async (
  adminClient: ReturnType<typeof createAdminClient>,
  requesterProfile: RequesterProfile
) => {
  if (!requesterHasRole(requesterProfile, ['admin', 'super_admin'])) {
    return json({ error: 'Only admin or super admin users can create online backups.' }, 403)
  }
  if (!requesterProfile.organization_id) {
    return json({ error: 'Admin account is missing organization context.' }, 400)
  }

  const backup = await writeOnlineBackup(adminClient, requesterProfile.organization_id, 'manual', {
    id: requesterProfile.id,
    email: requesterProfile.email,
    role: requesterProfile.role,
  })

  return json({ backup }, 201)
}

// Names of every automatic backup a pharmacy has, newest first.
const listAutoBackupNames = async (
  adminClient: ReturnType<typeof createAdminClient>,
  organizationId: string
) => {
  const { data, error } = await adminClient.storage
    .from(BACKUP_BUCKET)
    .list(organizationId, {
      limit: 1000,
      search: AUTO_BACKUP_PREFIX,
      sortBy: { column: 'name', order: 'desc' },
    })

  if (error) throw error
  return (data || []).map((item) => item.name).filter((name) => name.startsWith(AUTO_BACKUP_PREFIX))
}

const deleteOldAutoBackups = async (
  adminClient: ReturnType<typeof createAdminClient>,
  organizationId: string
) => {
  const names = await listAutoBackupNames(adminClient, organizationId)
  const toDelete = autoBackupsToDelete(names, AUTO_BACKUPS_TO_KEEP)
  if (!toDelete.length) return 0

  const { error } = await adminClient.storage
    .from(BACKUP_BUCKET)
    .remove(toDelete.map((name) => `${organizationId}/${name}`))
  if (error) throw error
  return toDelete.length
}

// Called by the nightly timer. Backs up ONE pharmacy that has no automatic backup from the
// last 20 hours, then returns. The timer calls this every few minutes overnight, so each
// pharmacy gets its own short run and one big pharmacy cannot hold up the others.
const runScheduledBackup = async (adminClient: ReturnType<typeof createAdminClient>) => {
  const { data: organizations, error } = await adminClient
    .from('organizations')
    .select('id')
    .order('id', { ascending: true })

  if (error) throw error

  const now = new Date()
  for (const organization of organizations || []) {
    const names = await listAutoBackupNames(adminClient, organization.id)
    if (!isAutoBackupDue(names[0], now)) continue

    const backup = await writeOnlineBackup(adminClient, organization.id, 'automatic', null)
    let deleted = 0
    try {
      deleted = await deleteOldAutoBackups(adminClient, organization.id)
    } catch (cleanupError) {
      // The new backup is safe; old ones are removed on the next run.
      console.error('[backup-admin] cleanup failed', cleanupError)
    }
    if (backup.skippedTables.some((entry) => !/does not exist|schema cache/i.test(entry.reason))) {
      console.error('[backup-admin] some tables could not be read', organization.id, backup.skippedTables)
    }
    return json({
      backedUp: organization.id,
      fileName: backup.fileName,
      sizeBytes: backup.sizeBytes,
      truncatedTables: backup.truncatedTables,
      deletedOldBackups: deleted,
    })
  }

  return json({ backedUp: null, message: 'Every pharmacy already has a recent automatic backup.' })
}

const listOnlineBackups = async (
  adminClient: ReturnType<typeof createAdminClient>,
  requesterProfile: RequesterProfile
) => {
  if (!requesterHasRole(requesterProfile, ['admin', 'super_admin'])) {
    return json({ error: 'Only admin or super admin users can view online backups.' }, 403)
  }
  if (!requesterProfile.organization_id) {
    return json({ error: 'Admin account is missing organization context.' }, 400)
  }

  await ensureBucket(adminClient)
  const prefix = requesterProfile.organization_id
  const { data, error } = await adminClient.storage
    .from(BACKUP_BUCKET)
    .list(prefix, {
      limit: 100,
      sortBy: { column: 'created_at', order: 'desc' },
    })

  if (error) throw error

  return json({
    backups: (data || [])
      .filter((item) => item.name.endsWith('.json'))
      .map((item) => ({
        bucket: BACKUP_BUCKET,
        path: `${prefix}/${item.name}`,
        fileName: item.name,
        kind: backupKindFromName(item.name),
        sizeBytes: item.metadata?.size || 0,
        createdAt: item.created_at || item.updated_at || null,
        updatedAt: item.updated_at || null,
      })),
  })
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
      return await createOnlineBackup(adminClient, requesterProfile)
    }
    if (action === 'list_online_backups') {
      return await listOnlineBackups(adminClient, requesterProfile)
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
