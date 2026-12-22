// Pure helpers for the online facility backup (no Deno or network calls, so they can be tested).
//
// A backup is a folder <organization-id>/<run name>/ holding part files (one table chunk each),
// a progress.json while it is being made, and manifest.json written LAST. A folder without a
// manifest is an unfinished backup and is never listed as a backup.

export const BACKUP_BUCKET = 'facility-backups'
export const BACKUP_PAGE_SIZE = 1000
// One backup step reads at most this many rows (a few pages), then saves what it read and
// stops. A big pharmacy is therefore saved over many short steps instead of one long one
// that runs out of server time.
export const BACKUP_ROWS_PER_STEP = 5000
export const BACKUP_BYTES_PER_STEP = 12 * 1024 * 1024

export const AUTO_BACKUP_PREFIX = 'healthflow-auto-backup-'
export const MANUAL_BACKUP_PREFIX = 'healthflow-online-backup-'
export const AUTO_BACKUPS_TO_KEEP = 7
// A pharmacy is backed up again once its newest automatic backup is this old.
export const AUTO_BACKUP_DUE_AFTER_HOURS = 20
// An unfinished automatic backup older than this is given up on and a new one is started.
export const UNFINISHED_BACKUP_GIVE_UP_HOURS = 8
// After this many failed steps a pharmacy is skipped for the rest of that backup, so one broken
// pharmacy cannot hold up all the others.
export const MAX_STEP_FAILURES = 3
export const MANIFEST_FILE = 'manifest.json'
export const PROGRESS_FILE = 'progress.json'

export type BackupTableSpec = {
  table: string
  filter: 'id' | 'organization_id' | 'seller_organization_id' | 'buyer_organization_id'
  // Unique column used to read the table in order, page by page. Defaults to "id".
  orderBy?: string
  // Columns to save, when a few columns are far too big to copy (see BACKUP_LEFT_OUT). Defaults to all.
  columns?: string
  // Rows to leave out: those where this column holds this value.
  leaveOut?: { column: string; value: string }
  // Rows read at a time, for tables whose rows are very big.
  pageSize?: number
  // For a table with no pharmacy column of its own: its rows belong to the pharmacy through this
  // parent table. The parent's ids are read a few at a time and then their rows in this table.
  parent?: { table: string; column: string }
}

// The scanned prescription/claim file kept inside each NHIS claim is a huge text (about 8 GB at the
// biggest pharmacy, against 17 MB for everything else in the claims). Copying it nightly would
// overload the server, so it is left out and said so in every backup's manifest. The original
// prescription image stays in file storage and the file name/type are still saved.
export const BACKUP_LEFT_OUT = [
  { table: 'nhis_claims', what: 'column claimit_attachment_base64 (copy of the scanned claim attachment)' },
  { table: 'nhis_claim_corrections', what: 'history rows for changes to claimit_attachment_base64 (each holds a whole attachment)' },
]

const NHIS_CLAIMS_COLUMNS =
  'id,organization_id,branch_id,claim_number,patient_id,member_no,hin,surname,other_names,folder_no,gender,date_of_birth,ccc_no,service_date_from,service_date_to,referring_facility,referral_code,physician_name,pre_auth_codes,total_amount,status,rejection_reason,submission_month,notes,created_by,created_at,updated_at,patient_address,child_weight_kg,diagnosis,diagnosis_details,prescription_file_url,prescription_file_path,prescription_file_name,prescription_file_type,prescription_file_size,claimit_attachment_file_name,claimit_attachment_file_type,claimit_attachment_mime_type,nhia_transaction_id,nhia_eligibility_start_date,nhia_eligibility_end_date,nhia_attendance_date,nhia_member_status,nhia_member_lookup_payload,card_type,nhia_auth_id,nhia_auth_type,nhia_new_ccc_status,nhia_otac,nhia_attendance_verification_status,nhia_attendance_verification_source,mca_edit_reopened_until,mca_edit_reopen_reason,mca_edit_reopened_by,mca_edit_reopened_at,nhis_return_override_reason,nhis_return_previous_claim_id,serving_status,serving_reviewed_by,serving_reviewed_at,prescription_document_type,prescription_verified,prescription_verified_by,prescription_verified_at,direct_served_by,direct_served_at,prescriber_id,prescribing_facility_id,prescription_date,prescription_reference,prescriber_name_snapshot,prescriber_license_snapshot,prescribing_facility_name_snapshot,prescribing_facility_code_snapshot,encounter_outcome,no_medicine_reason,no_lab_reason,no_procedure_reason,external_prescription_status,prescription_entered_by,prescription_entered_at,prescription_updated_by,prescription_updated_at,prescription_entry_user_name,prescription_update_user_name,unserved_medicines_note,ccc_attendance_request_id,patient_phone'

export const BACKUP_TABLES: BackupTableSpec[] = [
  { table: 'organizations', filter: 'id' },
  { table: 'pharmacy_settings', filter: 'organization_id' },
  { table: 'branches', filter: 'organization_id' },
  { table: 'users', filter: 'organization_id' },
  { table: 'drugs', filter: 'organization_id' },
  { table: 'patients', filter: 'organization_id' },
  { table: 'sales', filter: 'organization_id' },
  { table: 'sale_items', filter: 'organization_id' },
  { table: 'sale_medicine_instructions', filter: 'organization_id', orderBy: 'sale_id' },
  { table: 'claims', filter: 'organization_id' },
  { table: 'nhis_claims', filter: 'organization_id', columns: NHIS_CLAIMS_COLUMNS, pageSize: 200 },
  { table: 'nhis_claim_medicines', filter: 'organization_id', parent: { table: 'nhis_claims', column: 'claim_id' }, pageSize: 50 },
  { table: 'nhis_claim_services', filter: 'organization_id', parent: { table: 'nhis_claims', column: 'claim_id' }, pageSize: 50 },
  {
    table: 'nhis_claim_corrections',
    filter: 'organization_id',
    leaveOut: { column: 'field_name', value: 'claimit_attachment_base64' },
  },
  { table: 'nhis_claim_signatures', filter: 'organization_id' },
  { table: 'nhis_claim_remediation', filter: 'organization_id', orderBy: 'claim_id' },
  { table: 'nhis_duplicate_reviews', filter: 'organization_id' },
  { table: 'nhis_early_refill_approvals', filter: 'organization_id' },
  { table: 'nhis_serving_events', filter: 'organization_id' },
  { table: 'nhis_inventory_ledger', filter: 'organization_id' },
  { table: 'nhis_inventory_claim_references', filter: 'organization_id', orderBy: 'claim_id' },
  { table: 'nhis_prescribers', filter: 'organization_id' },
  { table: 'nhis_prescribing_facilities', filter: 'organization_id' },
  { table: 'nhis_prescriber_facilities', filter: 'organization_id' },
  { table: 'nhis_clinical_rules', filter: 'organization_id' },
  { table: 'nhia_configuration', filter: 'organization_id' },
  { table: 'organization_ccc_policy', filter: 'organization_id', orderBy: 'organization_id' },
  { table: 'organization_nehfams_connection', filter: 'organization_id', orderBy: 'organization_id' },
  { table: 'purchases', filter: 'organization_id' },
  { table: 'purchase_items', filter: 'organization_id', parent: { table: 'purchases', column: 'purchase_id' }, pageSize: 50 },
  { table: 'purchase_receipts', filter: 'organization_id' },
  { table: 'branch_stock_requests', filter: 'organization_id' },
  { table: 'branch_stock_request_items', filter: 'organization_id' },
  { table: 'branch_stock_transfers', filter: 'organization_id' },
  { table: 'branch_stock_transfer_items', filter: 'organization_id' },
  { table: 'restricted_inventory', filter: 'organization_id' },
  { table: 'insurance_providers', filter: 'organization_id' },
  { table: 'insurance_provider_prices', filter: 'organization_id' },
  { table: 'insurance_bills', filter: 'organization_id' },
  { table: 'expenses', filter: 'organization_id' },
  { table: 'expense_categories', filter: 'organization_id' },
  { table: 'cashbook_entries', filter: 'organization_id' },
  { table: 'shifts', filter: 'organization_id' },
  { table: 'receivables', filter: 'organization_id' },
  { table: 'receivable_payments', filter: 'organization_id' },
  { table: 'deleted_records', filter: 'organization_id', pageSize: 10 },
  { table: 'audit_logs', filter: 'organization_id' },
  { table: 'epharmacy_orders', filter: 'seller_organization_id' },
  { table: 'epharmacy_order_items', filter: 'seller_organization_id' },
]

const pad = (value: number) => String(value).padStart(2, '0')

// 2026-12-22T02:03:04.567Z -> 20261222T020304Z
export const backupStamp = (date: Date) =>
  `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
  `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`

export type BackupKind = 'automatic' | 'manual'

// The folder name of one backup run, e.g. healthflow-auto-backup-20261222T020304Z
export const backupRunName = (kind: BackupKind, date: Date) =>
  `${kind === 'automatic' ? AUTO_BACKUP_PREFIX : MANUAL_BACKUP_PREFIX}${backupStamp(date)}`

export const backupKindFromName = (name: string): BackupKind =>
  String(name || '').startsWith(AUTO_BACKUP_PREFIX) ? 'automatic' : 'manual'

// The time a backup was started, read from its name (with or without ".json"). Null if not a backup name.
export const backupTimeFromName = (name: string): Date | null => {
  const match = String(name || '').match(
    /^healthflow-(?:auto|online)-backup-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:\.json)?$/
  )
  if (!match) return null
  const [, year, month, day, hour, minute, second] = match.map(Number)
  const time = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return Number.isNaN(time.getTime()) ? null : time
}

export const isAutomaticRunName = (name: string) =>
  String(name || '').startsWith(AUTO_BACKUP_PREFIX) && backupTimeFromName(name) !== null

const ageHours = (name: string, now: Date) => {
  const time = backupTimeFromName(name)
  return time ? (now.getTime() - time.getTime()) / (60 * 60 * 1000) : Infinity
}

// Is this pharmacy due a new automatic backup, given its newest COMPLETE automatic backup?
export const isAutoBackupDue = (
  latestCompleteName: string | null | undefined,
  now: Date,
  dueAfterHours = AUTO_BACKUP_DUE_AFTER_HOURS
) => (latestCompleteName ? ageHours(latestCompleteName, now) >= dueAfterHours : true)

export type RunFolder = { name: string; complete: boolean }

// What the nightly run should do for one pharmacy, from its automatic backup folders.
//   { action: 'skip' }                      nothing to do tonight
//   { action: 'continue', runName }         carry on an unfinished backup
//   { action: 'start' }                     begin a new one
export const planAutomaticBackup = (
  runs: RunFolder[],
  now: Date,
  failuresOf: (runName: string) => number = () => 0
): { action: 'skip' } | { action: 'continue'; runName: string } | { action: 'start' } => {
  const automatic = runs
    .filter((run) => isAutomaticRunName(run.name))
    .sort((a, b) => b.name.localeCompare(a.name))

  const latestComplete = automatic.find((run) => run.complete)
  if (latestComplete && !isAutoBackupDue(latestComplete.name, now)) return { action: 'skip' }

  const unfinished = automatic.find(
    (run) => !run.complete && ageHours(run.name, now) < UNFINISHED_BACKUP_GIVE_UP_HOURS
  )
  if (unfinished) {
    return failuresOf(unfinished.name) >= MAX_STEP_FAILURES
      ? { action: 'skip' }
      : { action: 'continue', runName: unfinished.name }
  }

  // Nothing unfinished that is still worth finishing. If this pharmacy already gave up on a run
  // tonight we would start over every minute; the name carries the time so "tonight" is 8 hours.
  return { action: 'start' }
}

// Which backup folders to delete: automatic backups beyond the newest `keep` complete ones, and
// any unfinished backup (automatic or manual) older than a day. A finished manual backup is never listed.
export const backupRunsToDelete = (
  runs: RunFolder[],
  now: Date,
  keep = AUTO_BACKUPS_TO_KEEP
): string[] => {
  const automatic = runs
    .filter((run) => isAutomaticRunName(run.name))
    .sort((a, b) => b.name.localeCompare(a.name))

  const complete = automatic.filter((run) => run.complete).map((run) => run.name)
  const tooOld = complete.slice(Math.max(0, keep))
  const abandoned = runs
    .filter((run) => !run.complete && ageHours(run.name, now) >= 24)
    .map((run) => run.name)
  return [...tooOld, ...abandoned]
}

// ---- Stepping through a backup -----------------------------------------------------------

export type BackupPart = { file: string; table: string; rows: number; bytes: number }

export type BackupState = {
  version: 2
  runName: string
  kind: BackupKind
  organizationId: string
  startedAt: string
  createdBy: { id: string | null; email: string; role: string }
  tableIndex: number
  lastKey: string | null
  seq: number
  parts: BackupPart[]
  rowCounts: Record<string, number>
  skippedTables: Array<{ table: string; reason: string }>
  totalBytes: number
  failures: number
  lockedUntil: string | null
}

export const newBackupState = (
  organizationId: string,
  kind: BackupKind,
  now: Date,
  createdBy: BackupState['createdBy'] | null
): BackupState => ({
  version: 2,
  runName: backupRunName(kind, now),
  kind,
  organizationId,
  startedAt: now.toISOString(),
  createdBy: createdBy || { id: null, email: 'automatic-nightly-backup', role: 'system' },
  tableIndex: 0,
  lastKey: null,
  seq: 0,
  parts: [],
  rowCounts: {},
  skippedTables: [],
  totalBytes: 0,
  failures: 0,
  lockedUntil: null,
})

type PageResult = {
  rows: Record<string, unknown>[]
  error: { message?: string; code?: string } | null
  // Only for tables read through a parent: where to continue from, and whether the table is finished.
  nextKey?: string | null
  finished?: boolean
}

export type BackupIo = {
  // Next page of a table, after lastKey, in orderBy order.
  readPage: (spec: BackupTableSpec, lastKey: string | null, limit: number) => Promise<PageResult>
  // Saves one part file and returns its size in bytes.
  writePart: (file: string, content: { table: string; rows: unknown[] }) => Promise<number>
}

const isMissingTableError = (error: { message?: string; code?: string }) => {
  const message = String(error.message || '').toLowerCase()
  return (
    error.code === '42P01' ||
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    error.code === 'PGRST205' ||
    message.includes('does not exist') ||
    message.includes('schema cache')
  )
}

export const backupPartName = (seq: number, table: string) =>
  `${String(seq).padStart(5, '0')}-${table}.json`

export type StepResult = { state: BackupState; done: boolean }

// Reads up to one step's worth of rows, saves them as part files, and returns the new state.
// Throws if a page cannot be read (the caller records the failure and tries again later).
export const advanceBackupRun = async (
  state: BackupState,
  io: BackupIo,
  {
    tables = BACKUP_TABLES,
    pageSize = BACKUP_PAGE_SIZE,
    rowsPerStep = BACKUP_ROWS_PER_STEP,
    bytesPerStep = BACKUP_BYTES_PER_STEP,
  } = {}
): Promise<StepResult> => {
  const next: BackupState = {
    ...state,
    parts: [...state.parts],
    rowCounts: { ...state.rowCounts },
    skippedTables: [...state.skippedTables],
  }
  let rowsThisStep = 0
  let bytesThisStep = 0

  while (next.tableIndex < tables.length && rowsThisStep < rowsPerStep && bytesThisStep < bytesPerStep) {
    const spec = tables[next.tableIndex]
    const orderBy = spec.orderBy || 'id'
    const limit = Math.min(spec.pageSize || pageSize, rowsPerStep - rowsThisStep)
    const result = await io.readPage(spec, next.lastKey, limit)

    if (result.error) {
      if (isMissingTableError(result.error)) {
        next.skippedTables.push({ table: spec.table, reason: result.error.message || 'Table or column unavailable.' })
        next.tableIndex += 1
        next.lastKey = null
        continue
      }
      throw new Error(`${spec.table}: ${result.error.message || 'Unable to read table.'}`)
    }

    const rows = result.rows
    if (rows.length) {
      const file = backupPartName(next.seq, spec.table)
      const bytes = await io.writePart(file, { table: spec.table, rows })
      next.parts.push({ file, table: spec.table, rows: rows.length, bytes })
      next.seq += 1
      next.rowCounts[spec.table] = (next.rowCounts[spec.table] || 0) + rows.length
      next.totalBytes += bytes
      rowsThisStep += rows.length
      bytesThisStep += bytes
      if (result.nextKey === undefined) {
        const lastRow = rows[rows.length - 1]
        next.lastKey = lastRow[orderBy] === undefined || lastRow[orderBy] === null ? null : String(lastRow[orderBy])
      }
    }
    if (result.nextKey !== undefined) next.lastKey = result.nextKey

    if (rows.length > 0 && next.lastKey === null && !result.finished) {
      throw new Error(`${spec.table}: rows have no ${orderBy} value to continue reading from.`)
    }

    // Asked for `limit` rows and got fewer: the table is finished. A full page may or may not be
    // the end, so the next read simply asks again (an empty page finishes the table).
    if (result.finished ?? rows.length < limit) {
      next.rowCounts[spec.table] = next.rowCounts[spec.table] || 0
      next.tableIndex += 1
      next.lastKey = null
    }
  }

  return { state: next, done: next.tableIndex >= tables.length }
}

export const buildManifest = (state: BackupState, completedAt: Date, tablesTotal: number) => ({
  version: 2,
  kind: 'healthflow-online-facility-backup',
  backupType: state.kind,
  complete: true,
  runName: state.runName,
  organizationId: state.organizationId,
  startedAt: state.startedAt,
  completedAt: completedAt.toISOString(),
  createdBy: state.createdBy,
  tablesTotal,
  rowCounts: state.rowCounts,
  skippedTables: state.skippedTables,
  leftOut: BACKUP_LEFT_OUT,
  totalBytes: state.totalBytes,
  parts: state.parts,
})

export const backupProgress = (state: BackupState, tablesTotal = BACKUP_TABLES.length) => ({
  tablesDone: Math.min(state.tableIndex, tablesTotal),
  tablesTotal,
  rowsSaved: Object.values(state.rowCounts).reduce((sum, count) => sum + count, 0),
})
