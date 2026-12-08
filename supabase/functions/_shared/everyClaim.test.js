import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { fetchEveryClaim } from './everyClaim.ts'

// A table behind a service that returns at most `pageSize` rows per request.
const table = (rows, { failFrom = Infinity } = {}) => {
  const ranges = []
  const createQuery = () => ({
    range: async (from, to) => {
      ranges.push([from, to])
      if (from >= failFrom) return { data: null, error: new Error('page failed') }
      return { data: rows.slice(from, to + 1), error: null }
    },
  })
  return { createQuery, ranges }
}
const claims = (count) => Array.from({ length: count }, (_, index) => ({ id: `claim-${index}` }))

describe('fetchEveryClaim', () => {
  it('reads past the 1,000-row page', async () => {
    const { createQuery, ranges } = table(claims(2500))
    await expect(fetchEveryClaim(createQuery)).resolves.toHaveLength(2500)
    expect(ranges.map(([from]) => from)).toEqual([0, 1000, 2000])
  })

  it('lists a claim once when it turns up on two pages', async () => {
    const rows = claims(4)
    const { createQuery } = table([rows[0], rows[1], rows[1], rows[2], rows[3]])
    await expect(fetchEveryClaim(createQuery, 100, 2)).resolves.toEqual(rows)
  })

  it('fails when a later page cannot be read', async () => {
    const { createQuery } = table(claims(1500), { failFrom: 1000 })
    await expect(fetchEveryClaim(createQuery)).rejects.toThrow('page failed')
  })

  it('says so rather than cutting the list short', async () => {
    const { createQuery } = table(claims(5))
    await expect(fetchEveryClaim(createQuery, 4, 2)).rejects.toThrow('too many claims')
  })
})

describe('claim reads in tier-access', () => {
  it('reads the list and the counts in full, in a stable order', async () => {
    const source = (await fs.readFile(path.resolve('supabase/functions/tier-access/index.ts'), 'utf8')).replace(/\r\n/g, '\n')
    const list = source.slice(source.indexOf('const getClaims = async ('), source.indexOf('const getClaimsStatistics = async ('))
    const counts = source.slice(source.indexOf('const getClaimsStatistics = async ('), source.indexOf('const getClaimsStatisticsFromRows'))
    expect(list).toContain('await fetchEveryClaim(buildQuery)')
    expect(list).toContain(".order('id', { ascending: false })")
    expect(list).toContain('query = limitClaimsToBranch(query, branchScope)')
    expect(counts).toContain('await fetchEveryClaim(')
    expect(counts).toContain(".order('id', { ascending: false })")
  })
})
