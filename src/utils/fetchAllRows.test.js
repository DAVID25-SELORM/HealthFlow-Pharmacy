import { describe, expect, it } from 'vitest'
import { fetchAllRows } from './fetchAllRows'

const source = (total) => {
  const rows = Array.from({ length: total }, (_, index) => ({ id: index }))
  return () => ({ range: async (from, to) => ({ data: rows.slice(from, to + 1), error: null }) })
}

describe('fetchAllRows', () => {
  it('reads past the first 1,000 rows', async () => {
    expect(await fetchAllRows(source(2501))).toHaveLength(2501)
    expect(await fetchAllRows(source(1000))).toHaveLength(1000)
    expect(await fetchAllRows(source(0))).toEqual([])
  })

  it('fails instead of totalling only part of the records', async () => {
    const query = () => ({ range: async () => ({ data: null, error: new Error('offline') }) })
    await expect(fetchAllRows(query)).rejects.toThrow('offline')
  })
})
