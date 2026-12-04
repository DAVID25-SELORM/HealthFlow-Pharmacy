import {
  buildDefaultMedicationRowsForOrganization,
  DEFAULT_MEDICATION_BATCH_PREFIX,
} from './defaultMedicationCatalog.ts'

// CATALOG-DUP: the regular medication catalogue is "repaired" whenever Inventory opens. It used to read at most the
// first 1,000 existing rows across every organisation, so it believed the list was missing and added it again; for a
// user without a branch those copies had no branch, which the unique key does not catch. Read this organisation's
// rows completely, and put the catalogue in its main branch.

const READ_PAGE_SIZE = 1000
const WRITE_BATCH_SIZE = 200

const normalizeText = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

// deno-lint-ignore no-explicit-any
type Client = any

export const readAllRows = async (buildQuery: () => Client, pageSize = READ_PAGE_SIZE) => {
  const rows: Record<string, unknown>[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery().order('id').range(from, from + pageSize - 1)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < pageSize) return rows
  }
}

const findCatalogBranchId = async (client: Client, organizationId: string) => {
  const { data, error } = await client
    .from('branches')
    .select('id, is_main, created_at')
    .eq('organization_id', organizationId)
    .eq('is_active', true)
    .order('is_main', { ascending: false })
    .order('created_at', { ascending: true })
    .limit(1)
  if (error) throw error
  return normalizeText(data?.[0]?.id) || null
}

const batchKey = (row: Record<string, unknown>) => normalizeText(row.batch_number).toUpperCase()

export const syncDefaultMedicationCatalog = async (
  client: Client,
  organizationId: string,
  requestedBranchId: string | null = null,
  { pageSize = READ_PAGE_SIZE } = {}
) => {
  const branchId = requestedBranchId || (await findCatalogBranchId(client, organizationId))
  const catalogRows = () =>
    client
      .from('drugs')
      .select('id, organization_id, branch_id, batch_number, status')
      .ilike('batch_number', `${DEFAULT_MEDICATION_BATCH_PREFIX}%`)

  const ownRows = await readAllRows(() => catalogRows().eq('organization_id', organizationId), pageSize)
  const targetRows = ownRows.filter((row) => !branchId || normalizeText(row.branch_id) === branchId)
  const existingBatchNumbers = new Set(targetRows.map(batchKey).filter(Boolean))

  // Rows from before organisations existed are adopted only for a request that named no branch, as before.
  let claimableIds: string[] = []
  if (!requestedBranchId) {
    const orphans = await readAllRows(() => catalogRows().is('organization_id', null), pageSize)
    const claimable = orphans.filter((row) => batchKey(row) && !existingBatchNumbers.has(batchKey(row)))
    claimableIds = claimable.map((row) => String(row.id))
    for (const row of claimable) existingBatchNumbers.add(batchKey(row))
  }

  for (let index = 0; index < claimableIds.length; index += WRITE_BATCH_SIZE) {
    const { error } = await client
      .from('drugs')
      .update({ organization_id: organizationId, branch_id: branchId, status: 'active', updated_at: new Date().toISOString() })
      .in('id', claimableIds.slice(index, index + WRITE_BATCH_SIZE))
    if (error) throw error
  }

  const inactiveIds = targetRows
    .filter((row) => normalizeText(row.status).toLowerCase() !== 'active')
    .map((row) => String(row.id))
  for (let index = 0; index < inactiveIds.length; index += WRITE_BATCH_SIZE) {
    const { error } = await client
      .from('drugs')
      .update({ status: 'active', updated_at: new Date().toISOString() })
      .in('id', inactiveIds.slice(index, index + WRITE_BATCH_SIZE))
    if (error) throw error
  }

  const missingRows = buildDefaultMedicationRowsForOrganization(organizationId, existingBatchNumbers)
    .map((row) => ({ ...row, branch_id: branchId }))
  for (let index = 0; index < missingRows.length; index += WRITE_BATCH_SIZE) {
    const { error } = await client.from('drugs').upsert(missingRows.slice(index, index + WRITE_BATCH_SIZE), {
      onConflict: 'organization_id,branch_id,name,batch_number',
      ignoreDuplicates: true,
    })
    if (error) throw error
  }

  return { inserted: missingRows.length, reactivated: inactiveIds.length, claimed: claimableIds.length }
}
