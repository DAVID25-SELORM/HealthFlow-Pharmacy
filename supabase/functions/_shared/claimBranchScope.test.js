import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { getClaimBranchScope, isClaimInBranchScope, limitClaimsToBranch } from './claimBranchScope.ts'

const fakeClient = ({ multiBranch = true, activeBranches = 2, organizationError = null, branchError = null } = {}) => ({
  from(table) {
    const result =
      table === 'organizations'
        ? { data: { can_use_multi_branch: multiBranch }, error: organizationError }
        : { count: activeBranches, error: branchError }
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => result,
      then: (resolve) => resolve(result),
    }
    return query
  },
})

const scopeFor = (options, ownBranchId = 'branch-a', isAdministrator = false) =>
  getClaimBranchScope(fakeClient(options), 'org-1', ownBranchId, isAdministrator)

describe('BRANCH-004 who is limited to their branch', () => {
  it('limits branch staff at a pharmacy with more than one active branch', async () => {
    await expect(scopeFor({})).resolves.toBe('branch-a')
  })

  it.each([
    ['an administrator', {}, 'branch-a', true],
    ['staff with no branch', {}, null, false],
    ['a pharmacy without Multi-branch', { multiBranch: false }, 'branch-a', false],
    ['a pharmacy with one active branch', { activeBranches: 1 }, 'branch-a', false],
  ])('does not limit %s', async (_label, options, ownBranchId, isAdministrator) => {
    await expect(scopeFor(options, ownBranchId, isAdministrator)).resolves.toBeNull()
  })

  it.each([
    ['organisation', { organizationError: new Error('unreadable') }],
    ['branch', { branchError: new Error('unreadable') }],
  ])('fails rather than showing everything when the %s cannot be read', async (_label, options) => {
    await expect(scopeFor(options)).rejects.toThrow('unreadable')
  })
})

describe('BRANCH-004 which claims are visible', () => {
  it('keeps own-branch claims and claims with no branch', () => {
    expect(isClaimInBranchScope({ branch_id: 'branch-a' }, 'branch-a')).toBe(true)
    expect(isClaimInBranchScope({ branch_id: null }, 'branch-a')).toBe(true)
    expect(isClaimInBranchScope({ branch_id: 'branch-b' }, 'branch-a')).toBe(false)
    expect(isClaimInBranchScope({ branch_id: 'branch-b' }, null)).toBe(true)
  })

  it('filters a list only for limited staff', () => {
    const filters = []
    const query = { or: (value) => (filters.push(value), query) }
    limitClaimsToBranch(query, null)
    expect(filters).toEqual([])
    limitClaimsToBranch(query, 'branch-a')
    expect(filters).toEqual(['branch_id.is.null,branch_id.eq.branch-a'])
  })
})

describe('BRANCH-004 in tier-access', () => {
  const read = async () =>
    (await fs.readFile(path.resolve('supabase/functions/tier-access/index.ts'), 'utf8')).replace(/\r\n/g, '\n')
  const between = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))

  it('passes the scope to every claim read, edit and decision', async () => {
    const dispatch = between(
      await read(),
      "await requireTierFeature(adminClient, organizationId, 'claims')",
      "if (action === 'get_report_bundle')"
    )
    expect(dispatch).toContain('await getClaimBranchScope(')
    expect(dispatch.match(/getClaims\(adminClient, organizationId, [^\n]*branchScope\)/g)).toHaveLength(2)
    expect(dispatch).toContain('}, branchScope),')
    expect(dispatch).toContain('getClaimsStatistics(adminClient, organizationId, branchScope)')
    expect(dispatch).toContain('updateClaim(adminClient, requesterProfile, organizationId, claimId, payload, branchScope)')
    expect(dispatch.match(/payload,\n\s+branchScope/g)).toHaveLength(2)
  })

  it('refuses another branch\'s claim and never moves a claim when it is edited', async () => {
    const source = await read()
    const edit = between(source, 'const updateClaim = async (', 'const updateClaimStatus = async (')
    const decide = between(source, 'const updateClaimStatus = async (', 'const createDrug = async (')
    expect(edit).toContain('!isClaimInBranchScope(existingClaim, branchScope)')
    expect(decide).toContain('!isClaimInBranchScope(existingClaim, branchScope)')
    expect(edit).not.toContain('branch_id:')
  })
})
