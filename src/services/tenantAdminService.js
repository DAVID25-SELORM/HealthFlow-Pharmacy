import { invokeSupabaseFunction } from '../lib/supabase'
import { normalizeGhanaRegion } from '../utils/ghanaRegions'

const TENANT_SIGNUP_FUNCTION = 'tenant-signup'
const STAFF_ADMIN_FUNCTION = 'staff-admin'
const VALID_STATUSES = ['trial', 'active', 'suspended', 'cancelled']
const VALID_TIERS = ['trial', 'basic', 'pro', 'enterprise']
const VALID_PLAN_CODES = ['starter', 'professional', 'premium']
const VALID_BILLING_STATUSES = ['trial', 'active', 'past_due', 'suspended', 'cancelled']
const VALID_SUPPORT_LEVELS = ['standard', 'priority', 'premium']
const VALID_ORGANIZATION_TYPES = ['pharmacy', 'hospital', 'chemical_shop']
const VALID_NHIS_TOP_UP_POLICIES = ['not_allowed', 'allowed', 'required_when_nhis_below_selling_value']

const normalizeText = (value) => (typeof value === 'string' ? value.trim() : '')

const normalizeOrganizationStatus = (status, fallback = 'trial') => {
  const normalized = normalizeText(status).toLowerCase()
  const mapped = normalized === 'inactive' ? 'cancelled' : normalized

  if (!mapped) {
    return fallback
  }

  if (!VALID_STATUSES.includes(mapped)) {
    throw new Error('Select a valid organization status.')
  }

  return mapped
}

const normalizeSubscriptionTier = (tier, fallback = 'basic') => {
  const normalized = normalizeText(tier).toLowerCase()
  const mapped =
    normalized === 'standard' || normalized === 'professional'
      ? 'pro'
      : normalized === 'free'
        ? 'basic'
        : normalized

  if (!mapped) {
    return fallback
  }

  if (!VALID_TIERS.includes(mapped)) {
    throw new Error('Select a valid subscription tier.')
  }

  return mapped
}

const normalizeChoice = (value, validValues, fallback, label) => {
  const normalized = normalizeText(value).toLowerCase()
  if (!normalized) {
    return fallback
  }

  if (!validValues.includes(normalized)) {
    throw new Error(`Select a valid ${label}.`)
  }

  return normalized
}

const normalizeOrganizationType = (value, fallback = 'pharmacy') =>
  normalizeChoice(value, VALID_ORGANIZATION_TYPES, fallback, 'organization type')

const normalizeNhisTopUpPolicy = (value, fallback = 'not_allowed') =>
  normalizeChoice(value, VALID_NHIS_TOP_UP_POLICIES, fallback, 'NHIS top-up policy')

const normalizeOptionalIsoDate = (value) => {
  const normalized = normalizeText(value)
  if (!normalized) {
    return null
  }

  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('Enter a valid date.')
  }

  return parsed.toISOString()
}

const invokeFunction = async (name, payload) => {
  const { data, error } = await invokeSupabaseFunction(name, {
    body: payload,
  })

  if (error) {
    throw error
  }

  if (data?.error) {
    throw new Error(data.error)
  }

  return data
}

const normalizeOrganizations = (organizations = []) =>
  organizations.map((organization) => ({
    ...organization,
    status: normalizeOrganizationStatus(organization.status),
    subscription_tier: normalizeSubscriptionTier(
      organization.subscription_tier,
      organization.status === 'trial' ? 'trial' : 'basic'
    ),
    region: normalizeGhanaRegion(organization.region),
    organization_type: normalizeOrganizationType(organization.organization_type, 'pharmacy'),
    plan_code: normalizeChoice(organization.plan_code, VALID_PLAN_CODES, 'starter', 'plan'),
    billing_status: normalizeChoice(
      organization.billing_status,
      VALID_BILLING_STATUSES,
      organization.status === 'active' ? 'active' : 'trial',
      'billing status'
    ),
    support_level: normalizeChoice(
      organization.support_level,
      VALID_SUPPORT_LEVELS,
      'standard',
      'support level'
    ),
  }))

export const getTenantAdminDashboard = async () => {
  const response = await invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'get_tenant_admin_dashboard',
  })

  return {
    organizations: normalizeOrganizations(response.organizations || []),
    userCounts: response.userCounts || {},
    branchCounts: response.branchCounts || {},
  }
}

export const checkOrganizationReadiness = async (organizationId) =>
  invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'check_organization_readiness',
    organizationId: normalizeText(organizationId),
  })

export const listBranchSyncSetupOptions = async () => {
  const response = await invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'list_branch_sync_setup_options',
  })

  return {
    organizations: normalizeOrganizations(response.organizations || []),
    branches: response.branches || [],
  }
}

// Token hashes stay unique even after a client is deactivated, so a token can never be registered twice.
const DUPLICATE_SYNC_TOKEN_CONSTRAINT = 'branch_sync_clients_token_hash_key'
export const DUPLICATE_SYNC_TOKEN_MESSAGE =
  'This branch sync token has already been used. Clear the Branch sync token field, then register again to generate a new one.'

export const registerBranchSyncClient = async ({
  organizationId,
  branchId,
  branchName,
  branchAutoGenerated,
  name,
  branchSyncToken,
}) => {
  try {
    return await invokeFunction(TENANT_SIGNUP_FUNCTION, {
      action: 'register_branch_sync_client',
      organizationId: normalizeText(organizationId),
      branchId: normalizeText(branchId),
      branchName: normalizeText(branchName),
      branchAutoGenerated: Boolean(branchAutoGenerated),
      name: normalizeText(name),
      branchSyncToken: normalizeText(branchSyncToken),
    })
  } catch (error) {
    if (String(error?.message || '').includes(DUPLICATE_SYNC_TOKEN_CONSTRAINT)) {
      throw new Error(DUPLICATE_SYNC_TOKEN_MESSAGE, { cause: error })
    }
    throw error
  }
}

export const listBranchSyncClients = async (organizationId) => {
  const response = await invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'list_branch_sync_clients',
    organizationId: normalizeText(organizationId),
  })
  return response.clients || []
}

export const deactivateBranchSyncClient = async ({ organizationId, syncClientId }) =>
  invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'deactivate_branch_sync_client',
    organizationId: normalizeText(organizationId),
    syncClientId: normalizeText(syncClientId),
  })

/**
 * Get all organizations with their user counts
 */
export const getAllOrganizations = async () => (await getTenantAdminDashboard()).organizations

/**
 * Get user count per organization
 */
export const getOrganizationUserCounts = async (orgIds) => {
  if (!orgIds.length) return {}
  const { userCounts } = await getTenantAdminDashboard()
  return orgIds.reduce((acc, orgId) => {
    acc[orgId] = userCounts[orgId] || 0
    return acc
  }, {})
}

/**
 * Create a new pharmacy organization + admin account
 */
export const createPharmacyTenant = async ({ pharmacy, admin }) =>
  invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'create_tenant',
    organization: {
      name: normalizeText(pharmacy.name),
      cccProvider: pharmacy.cccProvider === 'otac' ? 'otac' : 'existing',
      organizationType: normalizeOrganizationType(pharmacy.organizationType, 'pharmacy'),
      subdomain: normalizeText(pharmacy.subdomain).toLowerCase(),
      phone: normalizeText(pharmacy.phone) || null,
      email: normalizeText(pharmacy.email) || null,
      address: normalizeText(pharmacy.address) || null,
      city: normalizeText(pharmacy.city) || null,
      region: normalizeGhanaRegion(pharmacy.region) || null,
      logoUrl: normalizeText(pharmacy.logoUrl) || null,
      slogan: normalizeText(pharmacy.slogan) || null,
      licenseNumber: normalizeText(pharmacy.licenseNumber) || null,
      status: 'trial',
      subscriptionTier: normalizeSubscriptionTier(pharmacy.subscriptionTier, 'basic'),
      planCode: normalizeChoice(pharmacy.planCode, VALID_PLAN_CODES, 'starter', 'plan'),
      billingStatus: normalizeChoice(pharmacy.billingStatus, VALID_BILLING_STATUSES, 'trial', 'billing status'),
      supportLevel: normalizeChoice(pharmacy.supportLevel, VALID_SUPPORT_LEVELS, 'standard', 'support level'),
      canUseClaims: Boolean(pharmacy.canUseClaims),
      canUsePurchases: Boolean(pharmacy.canUsePurchases),
      canUseNhis: Boolean(pharmacy.canUseNhis),
      canUseNhisTopups: Boolean(pharmacy.canUseNhis && pharmacy.canUseNhisTopups),
      nhisTopUpPolicy: normalizeNhisTopUpPolicy(
        pharmacy.nhisTopUpPolicy,
        pharmacy.canUseNhisTopups ? 'allowed' : 'not_allowed'
      ),
      canUseAccounting: Boolean(pharmacy.canUseAccounting),
      canUseMultiBranch: Boolean(pharmacy.canUseMultiBranch),
      canUseOfflineInstaller: Boolean(pharmacy.canUseOfflineInstaller),
      nextPaymentDueAt: pharmacy.nextPaymentDueAt || null,
      billingNotes: normalizeText(pharmacy.billingNotes) || null,
    },
    adminUser: {
      fullName: normalizeText(admin.fullName),
      email: normalizeText(admin.email).toLowerCase(),
      phone: normalizeText(admin.phone) || null,
      password: normalizeText(admin.temporaryPassword),
    },
  })

/**
 * Update organization status (activate / suspend / cancel / set trial)
 */
export const updateOrganizationStatus = async (orgId, status) => {
  const response = await invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'update_tenant_organization',
    orgId,
    organization: {
      status: normalizeOrganizationStatus(status),
    },
  })

  return response.organization
}

/**
 * Update subscription tier
 */
export const updateSubscriptionTier = async (orgId, tier) => {
  const response = await invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'update_tenant_organization',
    orgId,
    organization: {
      subscriptionTier: normalizeSubscriptionTier(tier),
    },
  })

  return response.organization
}

/**
 * Get all users for a specific organization
 */
export const getOrganizationUsers = async (orgId) => {
  const response = await invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'get_tenant_users',
    orgId,
  })

  return response.users || []
}

/**
 * Check subdomain availability
 */
export const checkSubdomainAvailable = async (subdomain) => {
  const normalized = normalizeText(subdomain).toLowerCase()

  if (!/^[a-z0-9-]+$/.test(normalized)) {
    return false
  }

  if (normalized.length < 3 || normalized.length > 50) {
    return false
  }

  const result = await invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'check_subdomain',
    subdomain: normalized,
  })

  return Boolean(result?.available)
}

/**
 * Update full organization details (name, contact, address, license, tier, status, trial end)
 */
export const updateOrganizationDetails = async (orgId, fields) => {
  const organization = {
    name: normalizeText(fields.name) || undefined,
    organizationType:
      fields.organizationType !== undefined
        ? normalizeOrganizationType(fields.organizationType, 'pharmacy')
        : undefined,
    phone: fields.phone !== undefined ? normalizeText(fields.phone) || null : undefined,
    email: fields.email !== undefined ? normalizeText(fields.email) || null : undefined,
    address: fields.address !== undefined ? normalizeText(fields.address) || null : undefined,
    city: fields.city !== undefined ? normalizeText(fields.city) || null : undefined,
    region: fields.region !== undefined ? normalizeGhanaRegion(fields.region) || null : undefined,
    logoUrl: fields.logoUrl !== undefined ? normalizeText(fields.logoUrl) || null : undefined,
    slogan: fields.slogan !== undefined ? normalizeText(fields.slogan) || null : undefined,
    licenseNumber:
      fields.licenseNumber !== undefined ? normalizeText(fields.licenseNumber) || null : undefined,
    status:
      fields.status !== undefined ? normalizeOrganizationStatus(fields.status) : undefined,
    subscriptionTier:
      fields.subscriptionTier !== undefined
        ? normalizeSubscriptionTier(fields.subscriptionTier)
        : undefined,
    planCode:
      fields.planCode !== undefined
        ? normalizeChoice(fields.planCode, VALID_PLAN_CODES, 'starter', 'plan')
        : undefined,
    billingStatus:
      fields.billingStatus !== undefined
        ? normalizeChoice(fields.billingStatus, VALID_BILLING_STATUSES, 'trial', 'billing status')
        : undefined,
    supportLevel:
      fields.supportLevel !== undefined
        ? normalizeChoice(fields.supportLevel, VALID_SUPPORT_LEVELS, 'standard', 'support level')
        : undefined,
    canUseClaims:
      fields.canUseClaims !== undefined ? Boolean(fields.canUseClaims) : undefined,
    canUsePurchases:
      fields.canUsePurchases !== undefined ? Boolean(fields.canUsePurchases) : undefined,
    canUseNhis:
      fields.canUseNhis !== undefined ? Boolean(fields.canUseNhis) : undefined,
    canUseNhisTopups:
      fields.canUseNhisTopups !== undefined
        ? Boolean(fields.canUseNhis && fields.canUseNhisTopups)
        : undefined,
    nhisTopUpPolicy:
      fields.nhisTopUpPolicy !== undefined
        ? normalizeNhisTopUpPolicy(fields.nhisTopUpPolicy)
        : undefined,
    canUseAccounting:
      fields.canUseAccounting !== undefined ? Boolean(fields.canUseAccounting) : undefined,
    canUseMultiBranch:
      fields.canUseMultiBranch !== undefined ? Boolean(fields.canUseMultiBranch) : undefined,
    canUseOfflineInstaller:
      fields.canUseOfflineInstaller !== undefined ? Boolean(fields.canUseOfflineInstaller) : undefined,
    billingNotes:
      fields.billingNotes !== undefined ? normalizeText(fields.billingNotes) || null : undefined,
    lastPaymentAt:
      fields.lastPaymentAt !== undefined ? normalizeOptionalIsoDate(fields.lastPaymentAt) : undefined,
    nextPaymentDueAt:
      fields.nextPaymentDueAt !== undefined ? normalizeOptionalIsoDate(fields.nextPaymentDueAt) : undefined,
    trialEndsAt:
      fields.trialEndsAt !== undefined ? normalizeOptionalIsoDate(fields.trialEndsAt) : undefined,
    subscriptionEndsAt:
      fields.subscriptionEndsAt !== undefined
        ? normalizeOptionalIsoDate(fields.subscriptionEndsAt)
        : undefined,
  }

  Object.keys(organization).forEach((key) => organization[key] === undefined && delete organization[key])

  const response = await invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'update_tenant_organization',
    orgId,
    organization,
  })

  return response.organization
}

/**
 * Permanently delete a pharmacy tenant and its staff/auth accounts.
 */
export const deletePharmacyTenant = async (orgId, confirmationName) => {
  const response = await invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'delete_tenant',
    orgId,
    confirmationName: normalizeText(confirmationName),
  })

  return response
}

/**
 * Update a user's details and sync Supabase Auth + public.users
 */
export const updateOrganizationUser = async (userId, fields) => {
  const response = await invokeFunction(STAFF_ADMIN_FUNCTION, {
    action: 'update_staff_user',
    userId,
    fullName: normalizeText(fields.fullName),
    email: normalizeText(fields.email).toLowerCase(),
    role: normalizeText(fields.role).toLowerCase(),
    assignedRoles: Array.isArray(fields.assignedRoles) ? fields.assignedRoles : [],
    isActive: Boolean(fields.isActive),
  })

  return response.user
}

// EPHARM-002: facilities that asked to sell online (or already do), for a platform administrator to review.
export const listEpharmacyRegistrations = async () => {
  const response = await invokeFunction(TENANT_SIGNUP_FUNCTION, { action: 'list_epharmacy_registrations' })
  return Array.isArray(response?.registrations) ? response.registrations : []
}

export const reviewEpharmacyRegistration = async ({ organizationId, decision, note = '' }) => {
  const choice = normalizeText(decision).toLowerCase()
  if (!['approve', 'reject', 'suspend'].includes(choice)) {
    throw new Error('Choose approve, reject or suspend.')
  }
  if (!normalizeText(organizationId)) {
    throw new Error('Choose a facility to review.')
  }
  return invokeFunction(TENANT_SIGNUP_FUNCTION, {
    action: 'review_epharmacy_registration',
    organizationId: normalizeText(organizationId),
    decision: choice,
    note: normalizeText(note),
  })
}
