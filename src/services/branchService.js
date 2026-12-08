import { getCurrentSupabaseUser, supabase } from '../lib/supabase'
import { normalizeGhanaRegion } from '../utils/ghanaRegions'

const normalizeText = (value) => (typeof value === 'string' ? value.trim() : '')

export const getCurrentOrganizationId = async () => {
  const user = await getCurrentSupabaseUser()

  if (!user) {
    throw new Error('You must be signed in to manage branches.')
  }

  const { data, error } = await supabase
    .from('users')
    .select('organization_id')
    .eq('id', user.id)
    .maybeSingle()

  if (error) {
    throw error
  }

  const organizationId = normalizeText(data?.organization_id)
  if (!organizationId) {
    throw new Error('Current account is missing organization context.')
  }

  return organizationId
}

// How many active branches the signed-in user's pharmacy has (row-level security limits the read to it).
export const getActiveBranchCount = async () => {
  const { count, error } = await supabase
    .from('branches')
    .select('id', { count: 'exact', head: true })
    .eq('is_active', true)

  if (error) {
    throw error
  }

  return Number(count || 0)
}

export const getUserBranchIdsByUserIds = async (userIds = []) => {
  const ids = [...new Set((userIds || []).filter(Boolean))]
  if (!ids.length) {
    return {}
  }

  const { data, error } = await supabase
    .from('users')
    .select('id, branch_id')
    .in('id', ids)

  if (error) {
    throw error
  }

  return (data || []).reduce((acc, row) => {
    acc[row.id] = row.branch_id || null
    return acc
  }, {})
}

/**
 * Get all branches for the current user's organization.
 * Main branch is always first, others sorted by name.
 */
export const getBranchUserIds = async (branchId) => {
  const { data, error } = await supabase.from('users').select('id').eq('branch_id', branchId)
  if (error) throw error
  return (data || []).map((user) => user.id)
}

export const getBranches = async () => {
  const { data, error } = await supabase
    .from('branches')
    .select('*')
    .order('is_main', { ascending: false })
    .order('name')

  if (error) throw error
  return data || []
}

/**
 * Get branch counts per organization (super_admin / TenantAdmin use).
 */
export const getBranchCountsByOrgIds = async (orgIds) => {
  if (!orgIds.length) return {}

  const { data, error } = await supabase
    .from('branches')
    .select('organization_id')
    .in('organization_id', orgIds)

  if (error) throw error

  return (data || []).reduce((acc, row) => {
    acc[row.organization_id] = (acc[row.organization_id] || 0) + 1
    return acc
  }, {})
}

/**
 * Create a new (non-main) branch in the current user's organization. Goes through the
 * create_pharmacy_branch function so administrators AND branch managers can add branches; the
 * function also enforces the multi-branch switch and rejects duplicate names.
 */
export const createBranch = async (fields) => {
  const { data, error } = await supabase.rpc('create_pharmacy_branch', {
    p_name: normalizeText(fields.name),
    p_code: normalizeText(fields.code) || null,
    p_phone: normalizeText(fields.phone) || null,
    p_email: normalizeText(fields.email) || null,
    p_address: normalizeText(fields.address) || null,
    p_city: normalizeText(fields.city) || null,
    p_region: normalizeGhanaRegion(fields.region) || null,
  })

  if (error) throw error
  return data
}

/**
 * Update an existing branch's details.
 */
export const updateBranch = async (id, fields) => {
  const payload = {
    name: normalizeText(fields.name) || undefined,
    code: fields.code !== undefined ? normalizeText(fields.code) || null : undefined,
    phone: fields.phone !== undefined ? normalizeText(fields.phone) || null : undefined,
    email: fields.email !== undefined ? normalizeText(fields.email) || null : undefined,
    address: fields.address !== undefined ? normalizeText(fields.address) || null : undefined,
    city: fields.city !== undefined ? normalizeText(fields.city) || null : undefined,
    region: fields.region !== undefined ? normalizeGhanaRegion(fields.region) || null : undefined,
    updated_at: new Date().toISOString(),
  }

  Object.keys(payload).forEach((key) => payload[key] === undefined && delete payload[key])

  const { data, error } = await supabase
    .from('branches')
    .update(payload)
    .eq('id', id)
    .select()
    .single()

  if (error) throw error
  return data
}

/**
 * Deactivate a branch (soft delete). Main branch cannot be deactivated.
 */
export const deactivateBranch = async (id) => {
  const { error } = await supabase
    .from('branches')
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq('id', id)

  if (error) throw error
}
