import { describe, expect, it } from 'vitest'
import { syncDefaultMedicationCatalog } from './defaultCatalogSync.ts'
import { buildDefaultMedicationRowsForOrganization } from './defaultMedicationCatalog.ts'

const CATALOG_SIZE = buildDefaultMedicationRowsForOrganization('org', new Set()).length

// A small stand-in for the database client. Like the real one, a single read returns at most 1,000 rows.
const fakeClient = (tables) => {
  let nextId = 0
  const from = (table) => {
    const filters = []
    let range = [0, 999]
    let change = null
    const matching = () => tables[table].filter((row) => filters.every((test) => test(row)))
    const query = {
      select: () => query,
      eq: (column, value) => (filters.push((row) => row[column] === value), query),
      is: (column, value) => (filters.push((row) => (row[column] ?? null) === value), query),
      in: (column, values) => (filters.push((row) => values.includes(row[column])), query),
      ilike: (column, pattern) => (filters.push((row) => String(row[column] || '').startsWith(pattern.replace('%', ''))), query),
      order: () => query,
      limit: (count) => ((range = [0, count - 1]), query),
      range: (a, b) => ((range = [a, Math.min(b, a + 999)]), query),
      update: (values) => ((change = values), query),
      upsert: async (rows) => {
        for (const row of rows) tables[table].push({ id: 'new-' + String(++nextId).padStart(6, '0'), ...row })
        return { error: null }
      },
      then: (resolve) => {
        if (change) {
          for (const row of matching()) Object.assign(row, change)
          return resolve({ error: null })
        }
        return resolve({ data: matching().slice(range[0], range[1] + 1), error: null })
      },
    }
    return query
  }
  return { from }
}

const otherOrganisationRows = () =>
  Array.from({ length: 1500 }, (_, i) => ({ id: 'other-' + i, organization_id: 'org-other', branch_id: 'branch-other', batch_number: 'PDF-IMP-' + i, status: 'active' }))

const setup = () => ({
  branches: [{ id: 'branch-main', organization_id: 'org-a', is_active: true, is_main: true }],
  drugs: otherOrganisationRows(),
})

const ownRows = (tables) => tables.drugs.filter((row) => row.organization_id === 'org-a')

describe('regular medication catalogue repair', () => {
  it('puts the catalogue in the main branch when the request names none, and never adds it twice', async () => {
    const tables = setup()
    const client = fakeClient(tables)
    const first = await syncDefaultMedicationCatalog(client, 'org-a', null)
    const second = await syncDefaultMedicationCatalog(client, 'org-a', null)
    const third = await syncDefaultMedicationCatalog(client, 'org-a', 'branch-main')

    expect(first.inserted).toBe(CATALOG_SIZE)
    expect(second.inserted).toBe(0)
    expect(third.inserted).toBe(0)
    expect(ownRows(tables)).toHaveLength(CATALOG_SIZE)
    expect(ownRows(tables).every((row) => row.branch_id === 'branch-main')).toBe(true)
  })

  it('does not repeat the catalogue for an organisation without a branch', async () => {
    const tables = { ...setup(), branches: [] }
    const client = fakeClient(tables)
    await syncDefaultMedicationCatalog(client, 'org-a', null)
    const again = await syncDefaultMedicationCatalog(client, 'org-a', null)

    expect(again.inserted).toBe(0)
    expect(ownRows(tables)).toHaveLength(CATALOG_SIZE)
  })
})
