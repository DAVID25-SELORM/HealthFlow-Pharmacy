// BRANCH-004: which branch's private insurance claims a member of staff is limited to.
// The same people as public.user_branch_scope() limits for stock and sales (BRANCH-002): staff who belong to a
// branch, are not administrators, at a pharmacy with Multi-branch on and more than one active branch.
// null means "not limited". A failed lookup throws, so a limited user is never shown everything by mistake.

type Row = Record<string, unknown>

export const getClaimBranchScope = async (
  // deno-lint-ignore no-explicit-any
  client: any,
  organizationId: string,
  ownBranchId: string | null | undefined,
  isAdministrator: boolean
): Promise<string | null> => {
  const branchId = String(ownBranchId || '').trim()
  if (!branchId || isAdministrator) return null

  const organization = await client
    .from('organizations')
    .select('can_use_multi_branch')
    .eq('id', organizationId)
    .maybeSingle()
  if (organization.error) throw organization.error
  if (!organization.data?.can_use_multi_branch) return null

  const branches = await client
    .from('branches')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .eq('is_active', true)
  if (branches.error) throw branches.error

  return (branches.count || 0) > 1 ? branchId : null
}

// Claims that carry no branch belong to the whole pharmacy and stay visible to everyone.
export const limitClaimsToBranch = <T extends { or: (filters: string) => T }>(query: T, scope: string | null): T =>
  scope ? query.or(`branch_id.is.null,branch_id.eq.${scope}`) : query

export const isClaimInBranchScope = (claim: Row, scope: string | null) =>
  !scope || !claim.branch_id || claim.branch_id === scope

// BRANCH-007: an insurance bill is visible to a limited user when it belongs to their branch, or to no branch and
// holds nothing of another branch. A bill for the whole pharmacy that mixes branches stays with administrators.
export const isBillInBranchScope = (bill: Row, scope: string | null) => {
  if (!scope) return true
  if (bill.branch_id && bill.branch_id !== scope) return false
  const claims = Array.isArray(bill.claims) ? (bill.claims as Row[]) : []
  return claims.every((claim) => isClaimInBranchScope(claim, scope))
}
