// Pure helpers for the online facility backup (no Deno or network calls, so they can be tested).

export const BACKUP_BUCKET = 'facility-backups'
export const BACKUP_PAGE_SIZE = 1000
// 100,000 rows per table. A table that is bigger than this is still saved, but the
// backup says so (truncatedTables) instead of quietly leaving rows out.
export const BACKUP_MAX_PAGES_PER_TABLE = 100

export const AUTO_BACKUP_PREFIX = 'healthflow-auto-backup-'
export const MANUAL_BACKUP_PREFIX = 'healthflow-online-backup-'
export const AUTO_BACKUPS_TO_KEEP = 7
// A pharmacy is backed up again once its newest automatic backup is this old.
export const AUTO_BACKUP_DUE_AFTER_HOURS = 20

export type BackupTableSpec = {
  table: string
  filter: 'id' | 'organization_id' | 'seller_organization_id' | 'buyer_organization_id'
  // Column used to read the table in a stable order. Defaults to "id".
  orderBy?: string
}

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
  { table: 'nhis_claims', filter: 'organization_id' },
  { table: 'nhis_claim_medicines', filter: 'organization_id' },
  { table: 'nhis_claim_services', filter: 'organization_id' },
  { table: 'nhis_claim_corrections', filter: 'organization_id' },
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
  { table: 'purchase_items', filter: 'organization_id' },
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
  { table: 'deleted_records', filter: 'organization_id' },
  { table: 'audit_logs', filter: 'organization_id' },
  { table: 'epharmacy_orders', filter: 'seller_organization_id' },
  { table: 'epharmacy_order_items', filter: 'seller_organization_id' },
]

const pad = (value: number) => String(value).padStart(2, '0')

// 2026-12-22T02:03:04.567Z -> 20261222T020304Z
export const backupStamp = (date: Date) =>
  `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
  `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`

export const backupFileName = (kind: 'automatic' | 'manual', date: Date) =>
  `${kind === 'automatic' ? AUTO_BACKUP_PREFIX : MANUAL_BACKUP_PREFIX}${backupStamp(date)}.json`

export const backupKindFromName = (name: string): 'automatic' | 'manual' =>
  String(name || '').startsWith(AUTO_BACKUP_PREFIX) ? 'automatic' : 'manual'

// The time an automatic backup was made, read from its file name. Null when it is not one.
export const autoBackupTime = (name: string): Date | null => {
  const match = String(name || '').match(/^healthflow-auto-backup-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.json$/)
  if (!match) return null
  const [, year, month, day, hour, minute, second] = match.map(Number)
  const time = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return Number.isNaN(time.getTime()) ? null : time
}

// Which automatic backups to delete so only the newest `keep` remain. Manual backups and
// any other file are never listed.
export const autoBackupsToDelete = (names: string[], keep = AUTO_BACKUPS_TO_KEEP): string[] => {
  const automatic = names
    .map((name) => ({ name, time: autoBackupTime(name) }))
    .filter((entry): entry is { name: string; time: Date } => entry.time !== null)
    .sort((a, b) => b.time.getTime() - a.time.getTime())
  return automatic.slice(Math.max(0, keep)).map((entry) => entry.name)
}

export const isAutoBackupDue = (
  latestName: string | null | undefined,
  now: Date,
  dueAfterHours = AUTO_BACKUP_DUE_AFTER_HOURS
) => {
  const latest = latestName ? autoBackupTime(latestName) : null
  if (!latest) return true
  return now.getTime() - latest.getTime() >= dueAfterHours * 60 * 60 * 1000
}

type PageResult = { data: unknown[] | null; error: { message?: string; code?: string } | null }
export type BackupPageReader = (from: number, to: number, orderBy: string | null) => Promise<PageResult>

export type ReadTableResult = {
  rows: unknown[]
  truncated: boolean
  unordered: boolean
  error: string | null
}

const isMissingOrderColumn = (error: { message?: string; code?: string }, orderBy: string) =>
  (error.code === '42703' || /column/i.test(String(error.message))) &&
  String(error.message || '').toLowerCase().includes(orderBy.toLowerCase())

// Reads every page of one table in a stable order. If the table has no such order column it
// is read unordered (and says so). Stops with an error rather than returning half a table.
export const readAllBackupPages = async (
  read: BackupPageReader,
  orderBy: string,
  { pageSize = BACKUP_PAGE_SIZE, maxPages = BACKUP_MAX_PAGES_PER_TABLE } = {}
): Promise<ReadTableResult> => {
  let order: string | null = orderBy
  let unordered = false
  const rows: unknown[] = []

  for (let page = 0; page < maxPages; page += 1) {
    const from = page * pageSize
    let result = await read(from, from + pageSize - 1, order)

    if (result.error && order && isMissingOrderColumn(result.error, order)) {
      order = null
      unordered = true
      result = await read(from, from + pageSize - 1, null)
    }

    if (result.error) {
      return { rows: [], truncated: false, unordered, error: result.error.message || 'Unable to read table.' }
    }

    const pageRows = result.data || []
    rows.push(...pageRows)
    if (pageRows.length < pageSize) return { rows, truncated: false, unordered, error: null }
  }

  return { rows, truncated: true, unordered, error: null }
}
