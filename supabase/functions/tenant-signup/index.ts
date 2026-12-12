import { createClient } from 'jsr:@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'
import { buildDefaultMedicationRowsForOrganization } from '../_shared/defaultMedicationCatalog.ts'
import { readAllRows } from '../_shared/defaultCatalogSync.ts'
import { getPasswordIssue } from '../_shared/passwordRules.ts'
import { getClientAddress, isWithinRateLimit, TOO_MANY_REQUESTS_MESSAGE } from '../_shared/rateLimit.ts'
import { provisionNhisCatalogForOrganization } from '../_shared/nhisCatalogProvisioning.ts'
import { fetchCappedRows } from '../_shared/reportData.ts'

const USERS_PER_PAGE = 200
const MAX_USER_PAGES = 10
const SUBDOMAIN_PATTERN = /^[a-z0-9-]+$/
const DEFAULT_CATALOG_SYNC_BATCH_SIZE = 200
const VALID_TIERS = ['trial', 'basic', 'pro', 'enterprise'] as const
const VALID_STATUSES = ['trial', 'active', 'suspended', 'cancelled'] as const
const VALID_PLAN_CODES = ['starter', 'professional', 'premium'] as const
const VALID_BILLING_STATUSES = ['trial', 'active', 'past_due', 'suspended', 'cancelled'] as const
const VALID_SUPPORT_LEVELS = ['standard', 'priority', 'premium'] as const
const VALID_ORGANIZATION_TYPES = ['pharmacy', 'hospital', 'chemical_shop'] as const
const VALID_NHIS_TOP_UP_POLICIES = ['not_allowed', 'allowed', 'required_when_nhis_below_selling_value'] as const
// ✅ NHIS PHARMACY LEVEL PATCH START
const VALID_PHARMACY_LEVELS = ['P1', 'P2', 'LCS', 'HP'] as const
// ✅ NHIS PHARMACY LEVEL PATCH END
const ORGANIZATION_SELECT_FIELDS = '*'
const COUNTED_ROW_LIMIT = 100000

const TENANT_USER_SELECT_FIELDS =
  'id, email, full_name, role, assigned_roles, is_active, organization_id, created_at'

type TenantSignupAction =
  | 'check_subdomain'
  | 'register_signup'
  | 'create_tenant'
  | 'check_organization_readiness'
  | 'get_tenant_admin_dashboard'
  | 'get_tenant_users'
  | 'update_tenant_organization'
  | 'delete_tenant'
  | 'list_branch_sync_setup_options'
  | 'register_branch_sync_client'
  | 'list_branch_sync_clients'
  | 'deactivate_branch_sync_client'
  | 'list_epharmacy_registrations'
  | 'review_epharmacy_registration'

type RequesterProfile = {
  id: string
  role: string
  organization_id: string | null
}

type OrganizationReadiness = {
  contract: 'ORG-READY-001'
  organizationId: string
  ready: boolean
  blockers: string[]
  warnings: string[]
}

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  })

const normalizeText = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const normalizeNhisTopUpPolicy = (value: unknown, fallback = 'not_allowed') => {
  const normalized = normalizeText(value).toLowerCase()
  if (!normalized) return fallback
  if (!VALID_NHIS_TOP_UP_POLICIES.includes(normalized as typeof VALID_NHIS_TOP_UP_POLICIES[number])) {
    throw new Error('Select a valid NHIS top-up policy.')
  }
  return normalized
}

const getErrorMessage = (error: unknown) => {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error) {
    return normalizeText((error as { message?: unknown }).message)
  }
  return ''
}

const getErrorCode = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error
    ? normalizeText((error as { code?: unknown }).code)
    : ''

const isMissingColumnError = (error: unknown, column: string) => {
  const message = getErrorMessage(error).toLowerCase()
  const code = getErrorCode(error)
  return ['42703', 'PGRST204'].includes(code) && message.includes(column.toLowerCase())
}

const GHANA_REGIONS = [
  'Ahafo',
  'Ashanti',
  'Bono',
  'Bono East',
  'Central',
  'Eastern',
  'Greater Accra',
  'North East',
  'Northern',
  'Oti',
  'Savannah',
  'Upper East',
  'Upper West',
  'Volta',
  'Western',
  'Western North',
] as const

const normalizeRegionKey = (value: unknown) =>
  normalizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')

const REGION_BY_KEY = new Map(GHANA_REGIONS.map((region) => [normalizeRegionKey(region), region]))

const normalizeGhanaRegion = (value: unknown) => {
  const normalized = normalizeText(value)
  return REGION_BY_KEY.get(normalizeRegionKey(normalized)) || normalized
}

const validateEmail = (value: string, label: string) => {
  const normalized = normalizeText(value).toLowerCase()

  if (!normalized || !normalized.includes('@')) {
    throw new Error(`${label} is required.`)
  }

  return normalized
}

const validateSubdomain = (value: unknown) => {
  const normalized = normalizeText(value).toLowerCase()

  if (!normalized) {
    throw new Error('Subdomain is required.')
  }

  if (!SUBDOMAIN_PATTERN.test(normalized)) {
    throw new Error('Subdomain can only contain lowercase letters, numbers, and hyphens.')
  }

  if (normalized.length < 3 || normalized.length > 50) {
    throw new Error('Subdomain must be between 3 and 50 characters.')
  }

  return normalized
}

const normalizeSubscriptionTier = (value: unknown, fallback: (typeof VALID_TIERS)[number]) => {
  const normalized = normalizeText(value).toLowerCase()
  const mapped =
    normalized === 'standard' || normalized === 'professional'
      ? 'pro'
      : normalized === 'free'
        ? 'basic'
        : normalized

  if (!mapped) {
    return fallback
  }

  if (VALID_TIERS.includes(mapped as (typeof VALID_TIERS)[number])) {
    return mapped as (typeof VALID_TIERS)[number]
  }

  throw new Error('Subscription tier must be trial, basic, pro, or enterprise.')
}

const normalizeOrganizationStatus = (
  value: unknown,
  fallback: (typeof VALID_STATUSES)[number]
) => {
  const normalized = normalizeText(value).toLowerCase()
  const mapped = normalized === 'inactive' ? 'cancelled' : normalized

  if (!mapped) {
    return fallback
  }

  if (VALID_STATUSES.includes(mapped as (typeof VALID_STATUSES)[number])) {
    return mapped as (typeof VALID_STATUSES)[number]
  }

  throw new Error('Organization status must be trial, active, suspended, or cancelled.')
}

const normalizePlanCode = (value: unknown, fallback: (typeof VALID_PLAN_CODES)[number]) => {
  const normalized = normalizeText(value).toLowerCase()

  if (!normalized) {
    return fallback
  }

  if (VALID_PLAN_CODES.includes(normalized as (typeof VALID_PLAN_CODES)[number])) {
    return normalized as (typeof VALID_PLAN_CODES)[number]
  }

  throw new Error('Plan must be starter, professional, or premium.')
}

const normalizeBillingStatus = (
  value: unknown,
  fallback: (typeof VALID_BILLING_STATUSES)[number]
) => {
  const normalized = normalizeText(value).toLowerCase()

  if (!normalized) {
    return fallback
  }

  if (VALID_BILLING_STATUSES.includes(normalized as (typeof VALID_BILLING_STATUSES)[number])) {
    return normalized as (typeof VALID_BILLING_STATUSES)[number]
  }

  throw new Error('Billing status must be trial, active, past_due, suspended, or cancelled.')
}

const normalizeSupportLevel = (
  value: unknown,
  fallback: (typeof VALID_SUPPORT_LEVELS)[number]
) => {
  const normalized = normalizeText(value).toLowerCase()

  if (!normalized) {
    return fallback
  }

  if (VALID_SUPPORT_LEVELS.includes(normalized as (typeof VALID_SUPPORT_LEVELS)[number])) {
    return normalized as (typeof VALID_SUPPORT_LEVELS)[number]
  }

  throw new Error('Support level must be standard, priority, or premium.')
}

const normalizeOrganizationType = (
  value: unknown,
  fallback: (typeof VALID_ORGANIZATION_TYPES)[number]
) => {
  const normalized = normalizeText(value).toLowerCase()

  if (!normalized) {
    return fallback
  }

  if (VALID_ORGANIZATION_TYPES.includes(normalized as (typeof VALID_ORGANIZATION_TYPES)[number])) {
    return normalized as (typeof VALID_ORGANIZATION_TYPES)[number]
  }

  throw new Error('Organization type must be pharmacy, hospital, or chemical shop.')
}

// ✅ NHIS PHARMACY LEVEL PATCH START
const normalizePharmacyLevel = (value: unknown) => {
  const normalized = normalizeText(value).toUpperCase()
  return VALID_PHARMACY_LEVELS.includes(normalized as (typeof VALID_PHARMACY_LEVELS)[number])
    ? normalized
    : null
}
// ✅ NHIS PHARMACY LEVEL PATCH END

const normalizeOptionalIsoDate = (value: unknown) => {
  const normalized = normalizeText(value)
  if (!normalized) {
    return null
  }

  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('Invalid organization date value.')
  }

  return parsed.toISOString()
}

const assertValidSubscriptionLifecycle = (input: {
  status: (typeof VALID_STATUSES)[number]
  subscriptionTier: (typeof VALID_TIERS)[number]
  trialEndsAt: string | null
  subscriptionEndsAt: string | null
}) => {
  const { status, subscriptionTier, trialEndsAt, subscriptionEndsAt } = input

  if (status === 'trial' && !trialEndsAt) {
    throw new Error('Trial organizations must include a trial end date.')
  }

  if (status !== 'trial' && subscriptionTier === 'trial') {
    throw new Error('Only organizations in trial status can use the trial tier.')
  }

  if (trialEndsAt && subscriptionEndsAt) {
    const trialEndTime = new Date(trialEndsAt).getTime()
    const subscriptionEndTime = new Date(subscriptionEndsAt).getTime()

    if (
      Number.isFinite(trialEndTime) &&
      Number.isFinite(subscriptionEndTime) &&
      subscriptionEndTime < trialEndTime
    ) {
      throw new Error('Subscription end date cannot be earlier than the trial end date.')
    }
  }
}

const getFunctionEnv = (requireAnonKey = false) => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceRoleKey =
    Deno.env.get('SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Missing Supabase function environment. Set SUPABASE_URL and SERVICE_ROLE_KEY.')
  }

  if (requireAnonKey && !supabaseAnonKey) {
    throw new Error('Missing Supabase function environment. Set SUPABASE_ANON_KEY.')
  }

  return {
    supabaseUrl,
    supabaseAnonKey: supabaseAnonKey || '',
    serviceRoleKey,
  }
}

const createAdminClient = (supabaseUrl: string, serviceRoleKey: string) =>
  createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  })

const createUserClient = (supabaseUrl: string, supabaseAnonKey: string, authorization: string) =>
  createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      headers: {
        Authorization: authorization,
      },
    },
  })

const findAuthUserByEmail = async (
  adminClient: ReturnType<typeof createAdminClient>,
  email: string
) => {
  for (let page = 1; page <= MAX_USER_PAGES; page += 1) {
    const { data, error } = await adminClient.auth.admin.listUsers({
      page,
      perPage: USERS_PER_PAGE,
    })

    if (error) {
      throw error
    }

    const matchedUser = data.users.find(
      (user) => normalizeText(user.email).toLowerCase() === email.toLowerCase()
    )

    if (matchedUser) {
      return matchedUser
    }

    if (data.users.length < USERS_PER_PAGE) {
      break
    }
  }

  return null
}

const getOrganizationBySubdomain = async (
  adminClient: ReturnType<typeof createAdminClient>,
  subdomain: string
) => {
  const { data, error } = await adminClient
    .from('organizations')
    .select('id, name, subdomain')
    .eq('subdomain', subdomain)
    .maybeSingle()

  if (error) {
    throw error
  }

  return data
}

const getRequesterProfile = async (
  adminClient: ReturnType<typeof createAdminClient>,
  userId: string
): Promise<RequesterProfile | null> => {
  const { data, error } = await adminClient
    .from('users')
    .select('id, role, organization_id')
    .eq('id', userId)
    .maybeSingle()

  if (error) {
    throw error
  }

  if (!data) {
    return null
  }

  return {
    id: data.id,
    role: normalizeText(data.role).toLowerCase(),
    organization_id: normalizeText(data.organization_id) || null,
  }
}

const requireSuperAdmin = async (
  request: Request,
  adminClient: ReturnType<typeof createAdminClient>,
  supabaseUrl: string,
  supabaseAnonKey: string
) => {
  const authorization = request.headers.get('Authorization')
  if (!authorization) {
    return { error: json({ error: 'Missing authorization header.' }, 401) }
  }

  const userClient = createUserClient(supabaseUrl, supabaseAnonKey, authorization)
  const {
    data: { user },
    error: authError,
  } = await userClient.auth.getUser()

  if (authError || !user) {
    return { error: json({ error: 'You must be signed in to manage tenant onboarding.' }, 401) }
  }

  const requesterProfile = await getRequesterProfile(adminClient, user.id)
  if (!requesterProfile || requesterProfile.role !== 'super_admin') {
    return { error: json({ error: 'Only super admins can create tenant pharmacies.' }, 403) }
  }

  return { requesterProfile }
}

const EPHARMACY_REGISTRATION_FIELDS =
  'id, name, organization_type, city, region, phone, email, status, license_number, epharmacy_enabled, ' +
  'epharmacy_certificate_number, epharmacy_license_status, pharmacist_in_charge_name, pharmacist_in_charge_reg_no, ' +
  'epharmacy_contact_phone, epharmacy_contact_email, epharmacy_updated_at'

// EPHARM-002: facilities that asked to sell online, or already do, for a platform administrator to review.
const listEpharmacyRegistrations = async (adminClient: ReturnType<typeof createAdminClient>) => {
  const { data, error } = await adminClient
    .from('organizations')
    .select(EPHARMACY_REGISTRATION_FIELDS)
    .or('epharmacy_enabled.eq.true,epharmacy_license_status.neq.not_registered')
    .order('epharmacy_updated_at', { ascending: false, nullsFirst: false })
    .limit(500)
  if (error) throw error
  return { registrations: data || [] }
}

const EPHARMACY_REVIEW_RULES: Record<string, { from: string[]; to: string }> = {
  approve: { from: ['pending_review', 'suspended'], to: 'registered' },
  reject: { from: ['pending_review'], to: 'not_registered' },
  suspend: { from: ['registered', 'pending_review'], to: 'suspended' },
}

const reviewEpharmacyRegistration = async (
  adminClient: ReturnType<typeof createAdminClient>,
  requesterProfile: RequesterProfile,
  payload: Record<string, unknown>
) => {
  const organizationId = normalizeText(payload.organizationId)
  const decision = normalizeText(payload.decision).toLowerCase()
  const note = normalizeText(payload.note).slice(0, 500)
  const rule = EPHARMACY_REVIEW_RULES[decision]
  if (!organizationId) throw new Error('Choose a facility to review.')
  if (!rule) throw new Error('Choose approve, reject or suspend.')

  const { data: facility, error: facilityError } = await adminClient
    .from('organizations')
    .select(EPHARMACY_REGISTRATION_FIELDS)
    .eq('id', organizationId)
    .maybeSingle()
  if (facilityError) throw facilityError
  if (!facility) throw new Error('Facility not found.')

  const currentStatus = normalizeText(facility.epharmacy_license_status) || 'not_registered'
  if (!rule.from.includes(currentStatus)) {
    throw new Error(`A facility that is "${currentStatus.replace(/_/g, ' ')}" cannot be ${decision}d.`)
  }
  if (decision === 'approve') {
    const complete = [
      facility.license_number,
      facility.epharmacy_certificate_number,
      facility.pharmacist_in_charge_name,
      facility.pharmacist_in_charge_reg_no,
    ].every((value) => normalizeText(value))
    if (!facility.epharmacy_enabled || !complete) {
      throw new Error('Only a facility that has asked to be listed, with licence, certificate and pharmacist details, can be approved.')
    }
  }

  const { data: updated, error: updateError } = await adminClient
    .from('organizations')
    .update({
      epharmacy_license_status: rule.to,
      ...(decision === 'reject' ? { epharmacy_enabled: false } : {}),
      epharmacy_updated_at: new Date().toISOString(),
    })
    .eq('id', organizationId)
    .eq('epharmacy_license_status', currentStatus)
    .select(EPHARMACY_REGISTRATION_FIELDS)
    .maybeSingle()
  if (updateError) throw updateError
  if (!updated) throw new Error('This facility was changed by someone else. Refresh and try again.')

  try {
    await adminClient.from('audit_logs').insert({
      actor_user_id: requesterProfile.id,
      event_type: 'epharmacy.registration.reviewed',
      entity_type: 'organizations',
      entity_id: organizationId,
      action: decision,
      details: { previous_status: currentStatus, next_status: rule.to, note: note || null },
      organization_id: organizationId,
      created_at: new Date().toISOString(),
    })
  } catch (error) {
    console.warn('tenant-signup audit warning:', getErrorMessage(error))
  }

  return { registration: updated }
}

const buildCountsByOrganization = (
  rows: Array<{
    organization_id?: string | null
  }>
) =>
  rows.reduce<Record<string, number>>((acc, row) => {
    const organizationId = normalizeText(row.organization_id)
    if (!organizationId) {
      return acc
    }

    acc[organizationId] = (acc[organizationId] || 0) + 1
    return acc
  }, {})

const syncPharmacySettingsFromOrganization = async (
  adminClient: ReturnType<typeof createAdminClient>,
  organization: {
    id: string
    name: string
    phone?: string | null
    email?: string | null
    address?: string | null
    city?: string | null
    region?: string | null
    logo_url?: string | null
    slogan?: string | null
    license_number?: string | null
  }
) => {
  const payload = {
    pharmacy_name: organization.name,
    phone: normalizeText(organization.phone) || null,
    email: normalizeText(organization.email) || null,
    address: normalizeText(organization.address) || null,
    city: normalizeText(organization.city) || null,
    region: normalizeGhanaRegion(organization.region) || null,
    logo_url: normalizeText(organization.logo_url) || null,
    slogan: normalizeText(organization.slogan) || null,
    license_number: normalizeText(organization.license_number) || null,
    updated_at: new Date().toISOString(),
  }

  const { data: existingSettings, error: existingSettingsError } = await adminClient
    .from('pharmacy_settings')
    .select('id')
    .eq('organization_id', organization.id)
    .order('updated_at', { ascending: false })
    .limit(1)

  if (existingSettingsError) {
    throw existingSettingsError
  }

  const existingSettingsId = existingSettings?.[0]?.id
  if (existingSettingsId) {
    const { error: updateSettingsError } = await adminClient
      .from('pharmacy_settings')
      .update(payload)
      .eq('id', existingSettingsId)

    if (updateSettingsError) {
      throw updateSettingsError
    }

    return
  }

  const { error: insertSettingsError } = await adminClient.from('pharmacy_settings').insert([
    {
      organization_id: organization.id,
      ...payload,
    },
  ])

  if (insertSettingsError) {
    throw insertSettingsError
  }
}

// Seeds standard Ghana NHIS configuration defaults so new facilities don't
// start with a completely blank NHIA settings page.
// Facility-specific credentials (API key, secret) are left empty — the admin
// fills those in after receiving them from NHIA/CLAIM-it.
const seedNhiaConfiguration = async (
  adminClient: ReturnType<typeof createAdminClient>,
  organization: {
    id: string
    organization_type: string
    license_number?: string | null
    pharmacy_level?: string | null
  },
  adminFullName: string
) => {
  const { error: existingError, data: existing } = await adminClient
    .from('nhia_configuration')
    .select('id')
    .eq('organization_id', organization.id)
    .is('branch_id', null)
    .maybeSingle()

  if (existingError && existingError.code !== '42P01') throw existingError
  if (existing) return   // already seeded — don't overwrite

  const isHospital = normalizeText(organization.organization_type).toLowerCase() === 'hospital'
  const facilityType = isHospital ? 'Hospital' : 'Pharmacy'
  const pharmacyLevel = normalizeText(organization.pharmacy_level).toUpperCase()
  const pharmacyFacilityLevel = ['P1', 'P2', 'LCS', 'HP'].includes(pharmacyLevel) ? pharmacyLevel : (isHospital ? '' : 'P1')

  const { error } = await adminClient.from('nhia_configuration').insert([{
    organization_id: organization.id,
    branch_id: null,
    mode: 'ONLINE_CLOUD',
    scheme_name: 'National Health Insurance',
    // NHIA eligibility API (member lookup / genCCC)
    api_base_url: 'https://elig.nhia.gov.gh:5000',
    // CLAIM-it local software (claim submission) stored in production_base_url
    production_base_url: 'http://localhost:31719/json-api',
    member_lookup_endpoint_path: '/api/hmis/genCCC',
    member_lookup_endpoint: '/api/hmis/genCCC',
    claim_endpoint_path: '/claims',
    claim_submit_endpoint: '/claims',
    integration_mode: 'claimit_assisted',
    connection_profile: 'local_server',
    validation_mode: 'validate_before_submit',
    claim_control_mode: 'manual',
    credential_mode: 'claimit_token',
    token_endpoint_path: '/token',
    api_key_header_name: 'x-nhia-apikey',
    api_secret_header_name: 'x-nhia-apisecret',
    facility_type: facilityType,
    pharmacy_facility_level: pharmacyFacilityLevel || null,
    license_number: normalizeText(organization.license_number) || null,
    admission_payment_option: 'nhis_pays_admission',
    claimit_validation_enabled: true,
    claims_officer_name: adminFullName || null,
    direct_api_enabled: false,
    export_format: 'json',
    nhis_member_digits: 8,
    ghana_card_digits: 10,
    max_retry_attempts: 3,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }])

  // Table may not exist on older deployments — log and continue, don't block onboarding
  if (error && error.code !== '42P01' && error.code !== 'PGRST205') {
    console.warn('nhia_configuration seed warning:', error.message)
  }
}

const seedDefaultMedicationCatalog = async (
  adminClient: ReturnType<typeof createAdminClient>,
  organizationId: string,
  branchId: string | null = null
) => {
  // CATALOG-DUP: read every row, not just the first 1,000, or a repeat run adds the catalogue again.
  const existingDrugs = await readAllRows(() =>
    adminClient.from('drugs').select('batch_number').eq('organization_id', organizationId)
  )

  const existingBatchNumbers = new Set(
    existingDrugs
      .map((row) => normalizeText(row.batch_number).toUpperCase())
      .filter(Boolean)
  )

  const missingRows = buildDefaultMedicationRowsForOrganization(organizationId, existingBatchNumbers)
    .map((row) => ({ ...row, branch_id: branchId }))
  for (let index = 0; index < missingRows.length; index += DEFAULT_CATALOG_SYNC_BATCH_SIZE) {
    const batch = missingRows.slice(index, index + DEFAULT_CATALOG_SYNC_BATCH_SIZE)
    const { error: insertError } = await adminClient.from('drugs').insert(batch)

    if (insertError) {
      throw insertError
    }
  }
}

const getTenantAdminDashboard = async (adminClient: ReturnType<typeof createAdminClient>) => {
  const { data: organizations, error: organizationsError } = await adminClient
    .from('organizations')
    .select(ORGANIZATION_SELECT_FIELDS)
    .order('created_at', { ascending: false })

  if (organizationsError) {
    throw organizationsError
  }

  const organizationIds = (organizations || [])
    .map((organization) => normalizeText(organization.id))
    .filter(Boolean)

  let userCounts: Record<string, number> = {}
  let branchCounts: Record<string, number> = {}

  if (organizationIds.length > 0) {
    // One request returns at most about 1,000 rows, so the rows being counted are read in pages.
    const everyRow = (table: string) =>
      fetchCappedRows(() => adminClient
        .from(table)
        .select('organization_id')
        .in('organization_id', organizationIds)
        .order('id', { ascending: true }), COUNTED_ROW_LIMIT)
    const [{ data: userRows, error: usersError }, { data: branchRows, error: branchesError }] =
      await Promise.all([everyRow('users'), everyRow('branches')])

    if (usersError) {
      throw usersError
    }

    if (branchesError) {
      throw branchesError
    }

    userCounts = buildCountsByOrganization(userRows || [])
    branchCounts = buildCountsByOrganization(branchRows || [])
  }

  return {
    organizations: organizations || [],
    userCounts,
    branchCounts,
  }
}

const getTenantUsers = async (
  adminClient: ReturnType<typeof createAdminClient>,
  payload: Record<string, unknown>
) => {
  const organizationId = normalizeText(payload.orgId)
  if (!organizationId) {
    throw new Error('Organization id is required.')
  }

  const { data: organization, error: organizationError } = await adminClient
    .from('organizations')
    .select('id')
    .eq('id', organizationId)
    .maybeSingle()

  if (organizationError) {
    throw organizationError
  }

  if (!organization) {
    throw new Error('Organization not found.')
  }

  const { data: users, error: usersError } = await adminClient
    .from('users')
    .select(TENANT_USER_SELECT_FIELDS)
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false })

  if (usersError) {
    throw usersError
  }

  return {
    users: users || [],
  }
}

const generateBranchSyncToken = () => {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  let binary = ''
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte)
  })
  return btoa(binary)
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const listBranchSyncSetupOptions = async (adminClient: ReturnType<typeof createAdminClient>) => {
  const { data: organizations, error: organizationsError } = await adminClient
    .from('organizations')
    .select('id, name, subdomain, status, created_at')
    .order('created_at', { ascending: false })

  if (organizationsError) {
    throw organizationsError
  }

  const organizationIds = (organizations || [])
    .map((organization) => normalizeText(organization.id))
    .filter(Boolean)

  let branches: Array<Record<string, unknown>> = []
  if (organizationIds.length > 0) {
    const { data: branchRows, error: branchesError } = await adminClient
      .from('branches')
      .select('id, name, code, organization_id, is_main, is_active, created_at')
      .in('organization_id', organizationIds)
      .order('is_main', { ascending: false })
      .order('name')

    if (branchesError) {
      throw branchesError
    }

    branches = branchRows || []
  }

  return {
    organizations: organizations || [],
    branches,
  }
}

const registerBranchSyncClient = async (
  adminClient: ReturnType<typeof createAdminClient>,
  payload: Record<string, unknown>
) => {
  const organizationId = normalizeText(payload.organizationId)
  const requestedBranchId = normalizeText(payload.branchId)
  const branchAutoGenerated = payload.branchAutoGenerated === true
  const name = normalizeText(payload.name) || 'Branch server'
  const branchNameInput = normalizeText(payload.branchName)
  const token = normalizeText(payload.branchSyncToken) || generateBranchSyncToken()

  if (!organizationId) {
    throw new Error('Organization is required.')
  }

  if (requestedBranchId && !UUID_PATTERN.test(requestedBranchId)) {
    throw new Error('Branch id must be a valid UUID.')
  }

  if (token.length < 32) {
    throw new Error('Branch sync token must be at least 32 characters.')
  }

  const { data: organization, error: organizationError } = await adminClient
    .from('organizations')
    .select('id, name')
    .eq('id', organizationId)
    .maybeSingle()

  if (organizationError) {
    throw organizationError
  }

  if (!organization) {
    throw new Error('Organization not found.')
  }

  let branch: { id: string; name?: string | null; organization_id: string } | null = null
  let branchCreated = false

  if (requestedBranchId) {
    const { data: requestedBranch, error: requestedBranchError } = await adminClient
      .from('branches')
      .select('id, name, organization_id')
      .eq('id', requestedBranchId)
      .eq('organization_id', organizationId)
      .maybeSingle()

    if (requestedBranchError) {
      throw requestedBranchError
    }

    branch = requestedBranch
  }

  if (!branch && branchAutoGenerated) {
    const { data: existingBranches, error: existingBranchesError } = await adminClient
      .from('branches')
      .select('id, name, organization_id')
      .eq('organization_id', organizationId)
      .eq('is_active', true)
      .order('is_main', { ascending: false })
      .order('created_at', { ascending: true })
      .limit(1)

    if (existingBranchesError) {
      throw existingBranchesError
    }

    branch = existingBranches?.[0] || null
  }

  if (!branch && branchAutoGenerated) {
    const branchId = requestedBranchId || crypto.randomUUID()
    const branchName = branchNameInput || `${normalizeText(organization.name) || 'Main'} Main branch`

    const { data: insertedBranch, error: insertBranchError } = await adminClient
      .from('branches')
      .insert([
        {
          id: branchId,
          organization_id: organizationId,
          name: branchName,
          code: 'MAIN',
          is_main: true,
          is_active: true,
        },
      ])
      .select('id, name, organization_id')
      .single()

    if (insertBranchError) {
      throw insertBranchError
    }

    branch = insertedBranch
    branchCreated = true
  }

  if (!branch) {
    throw new Error('Branch does not belong to the selected organization.')
  }

  const { data: confirmedBranch, error: branchError } = await adminClient
    .from('branches')
    .select('id, organization_id')
    .eq('id', branch.id)
    .eq('organization_id', organizationId)
    .maybeSingle()

  if (branchError) {
    throw branchError
  }

  if (!confirmedBranch) {
    throw new Error('Branch does not belong to the selected organization.')
  }

  const { data: syncClientId, error: rpcError } = await adminClient.rpc(
    'create_branch_sync_client',
    {
      p_name: name,
      p_organization_id: organizationId,
      p_branch_id: branch.id,
      p_plain_token: token,
    }
  )

  if (rpcError) {
    throw rpcError
  }

  const { data: createdClient, error: createdClientError } = await adminClient
    .from('branch_sync_clients')
    .select('activation_expires_at')
    .eq('id', syncClientId)
    .maybeSingle()

  if (createdClientError) {
    throw createdClientError
  }

  return {
    syncClientId,
    organizationId,
    branchId: branch.id,
    branchName: branch.name || null,
    branchCreated,
    branchSyncToken: token,
    activationExpiresAt: createdClient?.activation_expires_at || null,
  }
}

const OFFLINE_SETUP_STATUS_LABELS: Record<string, string> = {
  download_requested: 'Installer downloaded',
  installer_started: 'Installing',
  installer_completed: 'Installed',
  service_started: 'Service running',
  machine_registered: 'Machine registered',
  initial_sync_started: 'Syncing',
  initial_sync_completed: 'Sync complete',
  readiness_passed: 'Offline ready',
  installation_failed: 'Setup failed',
}

const listBranchSyncClients = async (
  adminClient: ReturnType<typeof createAdminClient>,
  payload: Record<string, unknown>
) => {
  const organizationId = normalizeText(payload.organizationId)
  if (!organizationId) {
    throw new Error('Organization is required.')
  }

  const { data: organization, error: organizationError } = await adminClient
    .from('organizations')
    .select('id')
    .eq('id', organizationId)
    .maybeSingle()

  if (organizationError) throw organizationError
  if (!organization) throw new Error('Organization not found.')

  const { data, error } = await adminClient
    .from('branch_sync_clients')
    .select('id, name, organization_id, branch_id, is_active, created_at, last_seen_at, branches(name, code)')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false })

  if (error) throw error

  const clientIds = (data || []).map((client) => client.id)
  const latestSetupStatusByClient = new Map<string, string>()

  if (clientIds.length > 0) {
    const { data: setupEvents, error: setupEventsError } = await adminClient
      .from('offline_installer_installation_events')
      .select('sync_client_id, event_status, created_at')
      .in('sync_client_id', clientIds)
      .order('created_at', { ascending: false })

    if (setupEventsError) throw setupEventsError

    for (const event of setupEvents || []) {
      const syncClientId = normalizeText(event.sync_client_id)
      if (syncClientId && !latestSetupStatusByClient.has(syncClientId)) {
        latestSetupStatusByClient.set(syncClientId, event.event_status)
      }
    }
  }

  return {
    clients: (data || []).map((client) => {
      const setupStatus = latestSetupStatusByClient.get(client.id) || null
      return {
        id: client.id,
        name: client.name,
        organizationId: client.organization_id,
        branchId: client.branch_id,
        branchName: Array.isArray(client.branches)
          ? client.branches[0]?.name || ''
          : (client.branches as Record<string, unknown> | null)?.name || '',
        branchCode: Array.isArray(client.branches)
          ? client.branches[0]?.code || ''
          : (client.branches as Record<string, unknown> | null)?.code || '',
        isActive: client.is_active !== false,
        createdAt: client.created_at,
        lastSeenAt: client.last_seen_at,
        setupStatus,
        setupStatusLabel: setupStatus
          ? OFFLINE_SETUP_STATUS_LABELS[setupStatus] || setupStatus
          : 'Not started',
      }
    }),
  }
}

const deactivateBranchSyncClient = async (
  adminClient: ReturnType<typeof createAdminClient>,
  payload: Record<string, unknown>
) => {
  const organizationId = normalizeText(payload.organizationId)
  const syncClientId = normalizeText(payload.syncClientId)
  if (!organizationId || !syncClientId) {
    throw new Error('Organization and sync client are required.')
  }

  const { data, error } = await adminClient
    .from('branch_sync_clients')
    .update({ is_active: false })
    .eq('id', syncClientId)
    .eq('organization_id', organizationId)
    .select('id, is_active')
    .maybeSingle()

  if (error) throw error
  if (!data) throw new Error('Branch sync client not found.')

  return {
    syncClientId: data.id,
    isActive: data.is_active !== false,
  }
}

// FACILITY-DELETE: every row goes in one database transaction, so a refusal leaves the facility whole.
const describeFacilityDeleteFailure = (error: { code?: string | null; message?: string | null }) => {
  if (error.code === 'PGRST202' || error.code === '42883') {
    return 'Nothing was deleted. Facility deletion needs a database update that has not been applied yet.'
  }

  if (error.code === '23503') {
    return `Nothing was deleted. This facility has records that must be kept, so it cannot be deleted. Set its status to Cancelled instead. (${error.message})`
  }

  return `Nothing was deleted. ${error.message || 'The facility could not be deleted.'}`
}

const deleteTenant = async (
  adminClient: ReturnType<typeof createAdminClient>,
  requesterProfile: RequesterProfile,
  payload: Record<string, unknown>
) => {
  const organizationId = normalizeText(payload.orgId)
  const confirmationName = normalizeText(payload.confirmationName)

  if (!organizationId) {
    throw new Error('Organization id is required.')
  }

  if (requesterProfile.organization_id === organizationId) {
    throw new Error('You cannot delete your own organization.')
  }

  const { data: organization, error: organizationError } = await adminClient
    .from('organizations')
    .select('id, name, owner_user_id')
    .eq('id', organizationId)
    .maybeSingle()

  if (organizationError) {
    throw organizationError
  }

  if (!organization) {
    throw new Error('Organization not found.')
  }

  if (confirmationName !== normalizeText(organization.name)) {
    throw new Error('Pharmacy name confirmation did not match.')
  }

  const { data: users, error: usersError } = await adminClient
    .from('users')
    .select('id')
    .eq('organization_id', organizationId)

  if (usersError) {
    throw usersError
  }

  const authUserIds = (users || []).map((user) => normalizeText(user.id)).filter(Boolean)

  const { error: deleteRecordsError } = await adminClient.rpc('delete_facility_records', {
    p_organization_id: organizationId,
  })

  if (deleteRecordsError) {
    throw new Error(describeFacilityDeleteFailure(deleteRecordsError))
  }

  const authDeleteFailures: string[] = []
  for (const authUserId of authUserIds) {
    const { error: deleteUserError } = await adminClient.auth.admin.deleteUser(authUserId)
    if (deleteUserError) {
      console.error('tenant delete auth cleanup failed:', authUserId, deleteUserError)
      authDeleteFailures.push(authUserId)
    }
  }

  return {
    success: true,
    deletedOrganizationId: organizationId,
    deletedAuthUsers: authUserIds.length - authDeleteFailures.length,
    authDeleteFailures,
  }
}

const updateTenantOrganization = async (
  adminClient: ReturnType<typeof createAdminClient>,
  payload: Record<string, unknown>
) => {
  const organizationId = normalizeText(payload.orgId)
  if (!organizationId) {
    throw new Error('Organization id is required.')
  }

  const organizationInput = (payload.organization || {}) as Record<string, unknown>
  const { data: existingOrganization, error: existingOrganizationError } = await adminClient
    .from('organizations')
    .select('id, subdomain, organization_type, status, subscription_tier, trial_ends_at, subscription_ends_at')
    .eq('id', organizationId)
    .maybeSingle()

  if (existingOrganizationError) {
    throw existingOrganizationError
  }

  if (!existingOrganization) {
    throw new Error('Organization not found.')
  }

  const nextName =
    organizationInput.name !== undefined ? normalizeText(organizationInput.name) : undefined
  if (organizationInput.name !== undefined && !nextName) {
    throw new Error('Organization name is required.')
  }

  const nextEmail =
    organizationInput.email !== undefined
      ? normalizeText(organizationInput.email)
        ? validateEmail(String(organizationInput.email), 'Organization email')
        : null
      : undefined

  const nextSubdomain =
    organizationInput.subdomain !== undefined
      ? validateSubdomain(organizationInput.subdomain)
      : undefined

  if (nextSubdomain && nextSubdomain !== normalizeText(existingOrganization.subdomain)) {
    const conflictingOrganization = await getOrganizationBySubdomain(adminClient, nextSubdomain)
    if (conflictingOrganization && normalizeText(conflictingOrganization.id) !== organizationId) {
      throw new Error('This subdomain is already taken.')
    }
  }

  const updatePayload: Record<string, string | boolean | null> = {
    name: nextName ?? null,
    organization_type:
      organizationInput.organizationType !== undefined
        ? normalizeOrganizationType(organizationInput.organizationType, 'pharmacy')
        : null,
    subdomain: nextSubdomain ?? null,
    phone: organizationInput.phone !== undefined ? normalizeText(organizationInput.phone) || null : null,
    email: nextEmail ?? null,
    address:
      organizationInput.address !== undefined ? normalizeText(organizationInput.address) || null : null,
    city: organizationInput.city !== undefined ? normalizeText(organizationInput.city) || null : null,
    region: organizationInput.region !== undefined ? normalizeGhanaRegion(organizationInput.region) || null : null,
    logo_url:
      organizationInput.logoUrl !== undefined
        ? normalizeText(organizationInput.logoUrl) || null
        : null,
    slogan: organizationInput.slogan !== undefined ? normalizeText(organizationInput.slogan) || null : null,
    license_number:
      organizationInput.licenseNumber !== undefined
        ? normalizeText(organizationInput.licenseNumber) || null
        : null,
    // ✅ NHIS PHARMACY LEVEL PATCH START
    pharmacy_level:
      organizationInput.pharmacyLevel !== undefined
        ? normalizePharmacyLevel(organizationInput.pharmacyLevel)
        : null,
    // ✅ NHIS PHARMACY LEVEL PATCH END
    status:
      organizationInput.status !== undefined
        ? normalizeOrganizationStatus(organizationInput.status, 'trial')
        : null,
    subscription_tier:
      organizationInput.subscriptionTier !== undefined
        ? normalizeSubscriptionTier(organizationInput.subscriptionTier, 'basic')
        : null,
    plan_code:
      organizationInput.planCode !== undefined
        ? normalizePlanCode(organizationInput.planCode, 'starter')
        : null,
    billing_status:
      organizationInput.billingStatus !== undefined
        ? normalizeBillingStatus(organizationInput.billingStatus, 'trial')
        : null,
    support_level:
      organizationInput.supportLevel !== undefined
        ? normalizeSupportLevel(organizationInput.supportLevel, 'standard')
        : null,
    can_use_claims:
      organizationInput.canUseClaims !== undefined
        ? Boolean(organizationInput.canUseClaims)
        : null,
    can_use_purchases:
      organizationInput.canUsePurchases !== undefined
        ? Boolean(organizationInput.canUsePurchases)
        : null,
    can_use_nhis:
      organizationInput.canUseNhis !== undefined
        ? Boolean(organizationInput.canUseNhis)
        : null,
    can_use_nhis_topups:
      organizationInput.canUseNhisTopups !== undefined
        ? Boolean(organizationInput.canUseNhis && organizationInput.canUseNhisTopups)
        : null,
    nhis_top_up_policy:
      organizationInput.nhisTopUpPolicy !== undefined
        ? normalizeNhisTopUpPolicy(organizationInput.nhisTopUpPolicy)
        : null,
    can_use_accounting:
      organizationInput.canUseAccounting !== undefined
        ? Boolean(organizationInput.canUseAccounting)
        : null,
    can_use_multi_branch:
      organizationInput.canUseMultiBranch !== undefined
        ? Boolean(organizationInput.canUseMultiBranch)
        : null,
    can_use_offline_installer:
      organizationInput.canUseOfflineInstaller !== undefined
        ? Boolean(organizationInput.canUseOfflineInstaller)
        : null,
    billing_notes:
      organizationInput.billingNotes !== undefined
        ? normalizeText(organizationInput.billingNotes) || null
        : null,
    last_payment_at:
      organizationInput.lastPaymentAt !== undefined
        ? normalizeOptionalIsoDate(organizationInput.lastPaymentAt)
        : null,
    next_payment_due_at:
      organizationInput.nextPaymentDueAt !== undefined
        ? normalizeOptionalIsoDate(organizationInput.nextPaymentDueAt)
        : null,
    trial_ends_at:
      organizationInput.trialEndsAt !== undefined
        ? normalizeOptionalIsoDate(organizationInput.trialEndsAt)
        : null,
    subscription_ends_at:
      organizationInput.subscriptionEndsAt !== undefined
        ? normalizeOptionalIsoDate(organizationInput.subscriptionEndsAt)
        : null,
    updated_at: new Date().toISOString(),
  }

  const nextOrganizationType = organizationInput.organizationType !== undefined
    ? normalizeOrganizationType(organizationInput.organizationType, 'pharmacy')
    : normalizeOrganizationType(existingOrganization.organization_type, 'pharmacy')

  if (nextOrganizationType === 'chemical_shop') {
    updatePayload.organization_type = 'chemical_shop'
    updatePayload.pharmacy_level = null
    updatePayload.can_use_claims = false
    updatePayload.can_use_nhis = false
    updatePayload.can_use_nhis_topups = false
    updatePayload.nhis_top_up_policy = 'not_allowed'
  }

  Object.keys(updatePayload).forEach((key) => {
    if (key === 'updated_at') {
      return
    }

    if (
      organizationInput[key] === undefined &&
      key !== 'logo_url' &&
      key !== 'organization_type' &&
      key !== 'slogan' &&
      key !== 'license_number' &&
      key !== 'pharmacy_level' &&
      key !== 'subscription_tier' &&
      key !== 'plan_code' &&
      key !== 'billing_status' &&
      key !== 'support_level' &&
      key !== 'can_use_claims' &&
      key !== 'can_use_purchases' &&
      key !== 'can_use_nhis' &&
      key !== 'can_use_nhis_topups' &&
      key !== 'nhis_top_up_policy' &&
      key !== 'can_use_accounting' &&
      key !== 'can_use_multi_branch' &&
      key !== 'can_use_offline_installer' &&
      key !== 'billing_notes' &&
      key !== 'last_payment_at' &&
      key !== 'next_payment_due_at' &&
      key !== 'trial_ends_at' &&
      key !== 'subscription_ends_at'
    ) {
      delete updatePayload[key]
    }
  })

  if (organizationInput.logoUrl === undefined) {
    delete updatePayload.logo_url
  }

  if (organizationInput.organizationType === undefined) {
    delete updatePayload.organization_type
  }

  if (organizationInput.slogan === undefined) {
    delete updatePayload.slogan
  }

  if (organizationInput.licenseNumber === undefined) {
    delete updatePayload.license_number
  }

  // ✅ NHIS PHARMACY LEVEL PATCH START
  if (organizationInput.pharmacyLevel === undefined) {
    delete updatePayload.pharmacy_level
  }
  // ✅ NHIS PHARMACY LEVEL PATCH END

  if (organizationInput.subscriptionTier === undefined) {
    delete updatePayload.subscription_tier
  }

  if (organizationInput.planCode === undefined) {
    delete updatePayload.plan_code
  }

  if (organizationInput.billingStatus === undefined) {
    delete updatePayload.billing_status
  }

  if (organizationInput.supportLevel === undefined) {
    delete updatePayload.support_level
  }

  if (organizationInput.canUseClaims === undefined) {
    delete updatePayload.can_use_claims
  }

  if (organizationInput.canUsePurchases === undefined) {
    delete updatePayload.can_use_purchases
  }

  if (organizationInput.canUseNhis === undefined) {
    delete updatePayload.can_use_nhis
  }

  if (organizationInput.canUseNhisTopups === undefined) {
    delete updatePayload.can_use_nhis_topups
  }
  if (organizationInput.nhisTopUpPolicy === undefined) {
    delete updatePayload.nhis_top_up_policy
  }

  if (organizationInput.canUseAccounting === undefined) {
    delete updatePayload.can_use_accounting
  }

  if (organizationInput.canUseMultiBranch === undefined) {
    delete updatePayload.can_use_multi_branch
  }

  if (organizationInput.canUseOfflineInstaller === undefined) {
    delete updatePayload.can_use_offline_installer
  }

  if (organizationInput.billingNotes === undefined) {
    delete updatePayload.billing_notes
  }

  if (organizationInput.lastPaymentAt === undefined) {
    delete updatePayload.last_payment_at
  }

  if (organizationInput.nextPaymentDueAt === undefined) {
    delete updatePayload.next_payment_due_at
  }

  if (organizationInput.trialEndsAt === undefined) {
    delete updatePayload.trial_ends_at
  }

  if (organizationInput.subscriptionEndsAt === undefined) {
    delete updatePayload.subscription_ends_at
  }

  if (organizationInput.subdomain === undefined) {
    delete updatePayload.subdomain
  }

  if (organizationInput.name === undefined) {
    delete updatePayload.name
  }

  if (organizationInput.phone === undefined) {
    delete updatePayload.phone
  }

  if (organizationInput.email === undefined) {
    delete updatePayload.email
  }

  if (organizationInput.address === undefined) {
    delete updatePayload.address
  }

  if (organizationInput.city === undefined) {
    delete updatePayload.city
  }

  if (organizationInput.region === undefined) {
    delete updatePayload.region
  }

  if (organizationInput.status === undefined) {
    delete updatePayload.status
  }

  const nextLifecycleStatus =
    updatePayload.status !== undefined
      ? normalizeOrganizationStatus(updatePayload.status, 'trial')
      : normalizeOrganizationStatus(existingOrganization.status, 'trial')
  const nextLifecycleTier =
    updatePayload.subscription_tier !== undefined
      ? normalizeSubscriptionTier(updatePayload.subscription_tier, 'basic')
      : normalizeSubscriptionTier(existingOrganization.subscription_tier, 'basic')
  const nextTrialEndsAt =
    updatePayload.trial_ends_at !== undefined
      ? updatePayload.trial_ends_at
      : normalizeOptionalIsoDate(existingOrganization.trial_ends_at)
  const nextSubscriptionEndsAt =
    updatePayload.subscription_ends_at !== undefined
      ? updatePayload.subscription_ends_at
      : normalizeOptionalIsoDate(existingOrganization.subscription_ends_at)

  assertValidSubscriptionLifecycle({
    status: nextLifecycleStatus,
    subscriptionTier: nextLifecycleTier,
    trialEndsAt: nextTrialEndsAt,
    subscriptionEndsAt: nextSubscriptionEndsAt,
  })

  const { data: updatedOrganization, error: updateOrganizationError } = await adminClient
    .from('organizations')
    .update(updatePayload)
    .eq('id', organizationId)
    .select(ORGANIZATION_SELECT_FIELDS)
    .maybeSingle()

  if (updateOrganizationError) {
    throw updateOrganizationError
  }

  if (!updatedOrganization) {
    throw new Error('Organization could not be updated.')
  }

  await syncPharmacySettingsFromOrganization(adminClient, {
    id: updatedOrganization.id,
    name: updatedOrganization.name,
    phone: updatedOrganization.phone,
    email: updatedOrganization.email,
    address: updatedOrganization.address,
    city: updatedOrganization.city,
    region: updatedOrganization.region,
    logo_url: updatedOrganization.logo_url,
    slogan: updatedOrganization.slogan,
    license_number: updatedOrganization.license_number,
  })

  return {
    organization: updatedOrganization,
  }
}

const checkSubdomain = async (
  adminClient: ReturnType<typeof createAdminClient>,
  payload: Record<string, unknown>
) => {
  const subdomain = validateSubdomain(payload.subdomain)
  const existingOrganization = await getOrganizationBySubdomain(adminClient, subdomain)

  if (existingOrganization) {
    return {
      available: false,
      message: 'This subdomain is already taken.',
    }
  }

  return {
    available: true,
    message: 'Subdomain is available!',
  }
}

const checkOrganizationReadiness = async (
  adminClient: ReturnType<typeof createAdminClient>,
  organizationIdInput: unknown
): Promise<OrganizationReadiness> => {
  const organizationId = normalizeText(organizationIdInput)
  if (!organizationId) throw new Error('Organization ID is required.')

  const blockers: string[] = []
  const warnings: string[] = []
  const [organizationResult, adminsResult, branchesResult, settingsResult, drugsResult, nhisDrugsResult, facilitiesResult, prescribersResult] =
    await Promise.all([
      adminClient
        .from('organizations')
        .select('id, status, owner_user_id, can_use_nhis')
        .eq('id', organizationId)
        .maybeSingle(),
      adminClient
        .from('users')
        .select('id, branch_id')
        .eq('organization_id', organizationId)
        .eq('role', 'admin')
        .eq('is_active', true),
      adminClient
        .from('branches')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('is_main', true)
        .eq('is_active', true),
      adminClient
        .from('pharmacy_settings')
        .select('organization_id')
        .eq('organization_id', organizationId)
        .limit(1),
      adminClient
        .from('drugs')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId),
      adminClient
        .from('nhis_drugs')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('is_active', true),
      adminClient
        .from('nhis_prescribing_facilities')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId),
      adminClient
        .from('nhis_prescribers')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId),
    ])

  for (const result of [organizationResult, adminsResult, branchesResult, settingsResult, drugsResult, nhisDrugsResult, facilitiesResult, prescribersResult]) {
    if (result.error) throw result.error
  }

  const organization = organizationResult.data
  const admins = adminsResult.data || []
  const mainBranches = branchesResult.data || []

  if (!organization) blockers.push('Organization record is missing.')
  if (organization && !['active', 'trial'].includes(normalizeText(organization.status).toLowerCase())) {
    blockers.push('Organization is not active or in trial.')
  }
  if (!admins.length) blockers.push('No active organization administrator exists.')
  if (organization && !organization.owner_user_id) {
    blockers.push('Organization owner is missing.')
  } else if (organization?.owner_user_id && !admins.some((admin) => admin.id === organization.owner_user_id)) {
    blockers.push('Organization owner is not an active administrator.')
  }
  if (mainBranches.length !== 1) blockers.push('Exactly one active main branch is required.')
  if (admins.some((admin) => !admin.branch_id)) blockers.push('An active administrator has no branch assignment.')
  if (!(settingsResult.data || []).length) blockers.push('Facility settings are missing.')
  if ((drugsResult.count || 0) === 0) warnings.push('The default medication catalogue is empty.')

  if (organization?.can_use_nhis) {
    if ((nhisDrugsResult.count || 0) === 0) blockers.push('Active NHIS medicine catalogue is missing.')
    const nhiaResult = await adminClient
      .from('nhia_configuration')
      .select('id')
      .eq('organization_id', organizationId)
      .is('branch_id', null)
      .limit(1)
    if (nhiaResult.error) throw nhiaResult.error
    if (!(nhiaResult.data || []).length) blockers.push('NHIA configuration is missing.')
    if ((facilitiesResult.count || 0) === 0) warnings.push('No external prescribing facility has been added yet.')
    if ((prescribersResult.count || 0) === 0) warnings.push('No organization prescriber has been added yet.')
  }

  return {
    contract: 'ORG-READY-001',
    organizationId,
    ready: blockers.length === 0,
    blockers,
    warnings,
  }
}

const bootstrapOrganization = async (
  adminClient: ReturnType<typeof createAdminClient>,
  payload: Record<string, unknown>,
  defaults: {
    defaultStatus: (typeof VALID_STATUSES)[number]
    defaultTier: (typeof VALID_TIERS)[number]
    allowCustomStatus: boolean
    allowCustomTier: boolean
    defaultTrialEndsAt?: string | null
    defaultSubscriptionEndsAt?: string | null
  }
) => {
  const organizationInput = (payload.organization || {}) as Record<string, unknown>
  const adminUserInput = (payload.adminUser || {}) as Record<string, unknown>

  const organizationName = normalizeText(organizationInput.name)
  if (!organizationName) {
    throw new Error('Organization name is required.')
  }

  const subdomain = validateSubdomain(organizationInput.subdomain)
  const adminEmail = validateEmail(String(adminUserInput.email || ''), 'Admin email')
  const adminFullName = normalizeText(adminUserInput.fullName)
  const adminPassword = normalizeText(adminUserInput.password)

  if (!adminFullName) {
    throw new Error('Admin full name is required.')
  }

  const adminPasswordIssue = getPasswordIssue(adminPassword, { email: adminEmail })
  if (adminPasswordIssue) {
    throw new Error(adminPasswordIssue)
  }

  const organizationStatus = defaults.allowCustomStatus
    ? normalizeOrganizationStatus(organizationInput.status, defaults.defaultStatus)
    : defaults.defaultStatus

  const subscriptionTier = defaults.allowCustomTier
    ? normalizeSubscriptionTier(organizationInput.subscriptionTier, defaults.defaultTier)
    : defaults.defaultTier
  const organizationType = normalizeOrganizationType(organizationInput.organizationType, 'pharmacy')
  // ✅ NHIS PHARMACY LEVEL PATCH START
  const pharmacyLevel = organizationType === 'pharmacy'
    ? normalizePharmacyLevel(organizationInput.pharmacyLevel)
    : null
  // ✅ NHIS PHARMACY LEVEL PATCH END
  const planCode = normalizePlanCode(organizationInput.planCode, 'starter')
  const billingStatus = normalizeBillingStatus(organizationInput.billingStatus, organizationStatus)
  const supportLevel = normalizeSupportLevel(organizationInput.supportLevel, 'standard')

  const trialEndsAt =
    normalizeOptionalIsoDate(organizationInput.trialEndsAt) ?? defaults.defaultTrialEndsAt ?? null
  const subscriptionEndsAt =
    normalizeOptionalIsoDate(organizationInput.subscriptionEndsAt) ??
    defaults.defaultSubscriptionEndsAt ??
    null
  const lastPaymentAt = normalizeOptionalIsoDate(organizationInput.lastPaymentAt)
  const nextPaymentDueAt = normalizeOptionalIsoDate(organizationInput.nextPaymentDueAt)

  assertValidSubscriptionLifecycle({
    status: organizationStatus,
    subscriptionTier,
    trialEndsAt,
    subscriptionEndsAt,
  })

  const subdomainCheck = await checkSubdomain(adminClient, { subdomain })
  if (!subdomainCheck.available) {
    throw new Error(String(subdomainCheck.message || 'This subdomain is already taken.'))
  }

  const existingAuthUser = await findAuthUserByEmail(adminClient, adminEmail)
  if (existingAuthUser) {
    throw new Error('An account with this email already exists.')
  }

  const { data: existingPublicUser, error: existingPublicUserError } = await adminClient
    .from('users')
    .select('id')
    .eq('email', adminEmail)
    .maybeSingle()

  if (existingPublicUserError) {
    throw existingPublicUserError
  }

  if (existingPublicUser) {
    throw new Error('An account with this email already exists.')
  }

  let organizationId: string | null = null
  let authUserId: string | null = null
  let mainBranchId: string | null = null
  let provisioningStage = 'create organization'

  try {
    const organizationInsert = {
          name: organizationName,
          organization_type: organizationType,
          subdomain,
          address: normalizeText(organizationInput.address) || null,
          city: normalizeText(organizationInput.city) || null,
          region: normalizeGhanaRegion(organizationInput.region) || null,
          phone: normalizeText(organizationInput.phone) || null,
          email: normalizeText(organizationInput.email) || adminEmail,
          logo_url: normalizeText(organizationInput.logoUrl) || null,
          slogan: normalizeText(organizationInput.slogan) || null,
          license_number: normalizeText(organizationInput.licenseNumber) || null,
          // ✅ NHIS PHARMACY LEVEL PATCH START
          pharmacy_level: pharmacyLevel,
          // ✅ NHIS PHARMACY LEVEL PATCH END
          status: organizationStatus,
          subscription_tier: subscriptionTier,
          plan_code: planCode,
          billing_status: billingStatus,
          support_level: supportLevel,
          can_use_claims: organizationType === 'chemical_shop' ? false : Boolean(organizationInput.canUseClaims),
          can_use_purchases: Boolean(organizationInput.canUsePurchases),
          can_use_nhis: organizationType === 'chemical_shop' ? false : Boolean(organizationInput.canUseNhis),
          can_use_nhis_topups: Boolean(
            organizationType !== 'chemical_shop' && organizationInput.canUseNhis && organizationInput.canUseNhisTopups
          ),
          nhis_top_up_policy: normalizeNhisTopUpPolicy(
            organizationType === 'chemical_shop' ? 'not_allowed' : organizationInput.nhisTopUpPolicy,
            organizationType !== 'chemical_shop' && organizationInput.canUseNhisTopups ? 'allowed' : 'not_allowed'
          ),
          can_use_accounting: Boolean(organizationInput.canUseAccounting),
          can_use_multi_branch: Boolean(organizationInput.canUseMultiBranch),
          can_use_offline_installer: Boolean(organizationInput.canUseOfflineInstaller),
          billing_notes: normalizeText(organizationInput.billingNotes) || null,
          last_payment_at: lastPaymentAt,
          next_payment_due_at: nextPaymentDueAt,
          trial_ends_at: trialEndsAt,
          subscription_ends_at: subscriptionEndsAt,
        }

    let organizationResult = await adminClient
      .from('organizations')
      .insert([organizationInsert])
      .select(ORGANIZATION_SELECT_FIELDS)
      .single()

    // Older linked projects may not yet have the optional installer privilege
    // column. Preserve tenant creation and default downloads to disabled there.
    if (isMissingColumnError(organizationResult.error, 'can_use_offline_installer')) {
      const { can_use_offline_installer: _unsupported, ...compatibleInsert } = organizationInsert
      organizationResult = await adminClient
        .from('organizations')
        .insert([compatibleInsert])
        .select(ORGANIZATION_SELECT_FIELDS)
        .single()
    }

    const { data: organization, error: organizationError } = organizationResult

    if (organizationError) {
      throw organizationError
    }

    organizationId = organization.id

    provisioningStage = 'create main branch'
    const { data: mainBranch, error: mainBranchError } = await adminClient
      .from('branches')
      .insert([{
        organization_id: organizationId,
        name: `${organizationName} Main branch`,
        code: 'MAIN',
        phone: normalizeText(organizationInput.phone) || null,
        email: normalizeText(organizationInput.email) || adminEmail,
        address: normalizeText(organizationInput.address) || null,
        city: normalizeText(organizationInput.city) || null,
        region: normalizeGhanaRegion(organizationInput.region) || null,
        is_main: true,
        is_active: true,
      }])
      .select('id')
      .single()

    if (mainBranchError || !mainBranch) {
      throw mainBranchError || new Error('Unable to create the main branch.')
    }
    mainBranchId = mainBranch.id

    provisioningStage = 'create administrator login'
    const { data: createdUserData, error: createUserError } =
      await adminClient.auth.admin.createUser({
        email: adminEmail,
        password: adminPassword,
        email_confirm: true,
        user_metadata: {
          full_name: adminFullName,
          phone: normalizeText(adminUserInput.phone) || null,
        },
        app_metadata: {
          role: 'admin',
        },
      })

    if (createUserError || !createdUserData.user) {
      throw createUserError || new Error('Unable to create the admin user.')
    }

    authUserId = createdUserData.user.id

    provisioningStage = 'create administrator profile'
    const { error: publicUserError } = await adminClient.from('users').insert([
      {
        id: authUserId,
        email: adminEmail,
        full_name: adminFullName,
        phone: normalizeText(adminUserInput.phone) || null,
        role: 'admin',
        organization_id: organizationId,
        branch_id: mainBranchId,
        is_active: true,
      },
    ])

    if (publicUserError) {
      throw publicUserError
    }

    provisioningStage = 'assign organization owner'
    const { error: ownerError } = await adminClient
      .from('organizations')
      .update({
        owner_user_id: authUserId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', organizationId)

    if (ownerError) {
      throw ownerError
    }

    provisioningStage = 'create facility settings'
    const { error: settingsError } = await adminClient.from('pharmacy_settings').insert([
      {
        organization_id: organizationId,
        pharmacy_name: organizationName,
        phone: normalizeText(organizationInput.phone) || null,
        email: normalizeText(organizationInput.email) || adminEmail,
        address: normalizeText(organizationInput.address) || null,
        city: normalizeText(organizationInput.city) || null,
        region: normalizeGhanaRegion(organizationInput.region) || null,
        logo_url: normalizeText(organizationInput.logoUrl) || null,
        slogan: normalizeText(organizationInput.slogan) || null,
        license_number: normalizeText(organizationInput.licenseNumber) || null,
        // ✅ NHIS PHARMACY LEVEL PATCH START
        pharmacy_level: pharmacyLevel,
        // ✅ NHIS PHARMACY LEVEL PATCH END
      },
    ])

    if (settingsError) {
      throw settingsError
    }

    provisioningStage = 'seed medication catalogue'
    await seedDefaultMedicationCatalog(adminClient, organizationId, mainBranchId)

    if (organizationType !== 'chemical_shop' && organizationInput.canUseNhis === true) {
      provisioningStage = 'seed NHIS medicine catalogue'
      await provisionNhisCatalogForOrganization(adminClient, organizationId, {
        actorUserId: authUserId,
        source: 'tenant_signup',
      })
    }

    provisioningStage = 'seed NHIA configuration'
    await seedNhiaConfiguration(adminClient, {
      id: organizationId,
      organization_type: organizationType,
      license_number: normalizeText(organizationInput.licenseNumber) || null,
      pharmacy_level: pharmacyLevel || null,
    }, adminFullName)

    if (defaults.allowCustomTier && organizationInput.cccProvider === 'otac') {
      provisioningStage = 'configure CCC provider'
      const { error } = await adminClient.from('organization_ccc_policy').insert({ organization_id: organizationId, provider: 'otac', enabled: false })
      if (error) throw error
    }
    provisioningStage = 'verify organization readiness'
    const readiness = await checkOrganizationReadiness(adminClient, organizationId)
    if (!readiness.ready) {
      throw new Error(`Organization provisioning did not complete: ${readiness.blockers.join(' ')}`)
    }

    return {
      organization,
      user: {
        id: authUserId,
        email: adminEmail,
        full_name: adminFullName,
        role: 'admin',
        organization_id: organizationId,
        branch_id: mainBranchId,
      },
      readiness,
    }
  } catch (error) {
    if (authUserId) {
      const { error: deleteUserError } = await adminClient.auth.admin.deleteUser(authUserId)
      if (deleteUserError) {
        console.error('tenant-signup cleanup failed for auth user:', deleteUserError)
      }
    }

    if (organizationId) {
      const { error: deleteOrganizationError } = await adminClient
        .from('organizations')
        .delete()
        .eq('id', organizationId)

      if (deleteOrganizationError) {
        console.error('tenant-signup cleanup failed for organization:', deleteOrganizationError)
      }
    }

    const message = getErrorMessage(error) || 'Unexpected tenant provisioning error.'
    const code = getErrorCode(error)
    const stagedError = new Error(`Tenant creation failed while attempting to ${provisioningStage}: ${message}`)
    Object.assign(stagedError, { code, stage: provisioningStage })
    throw stagedError
  }
}

const registerSignup = async (
  adminClient: ReturnType<typeof createAdminClient>,
  payload: Record<string, unknown>
) =>
  bootstrapOrganization(adminClient, payload, {
    defaultStatus: 'trial',
    defaultTier: 'trial',
    allowCustomStatus: false,
    allowCustomTier: false,
    defaultTrialEndsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    defaultSubscriptionEndsAt: null,
  })

const createTenant = async (
  adminClient: ReturnType<typeof createAdminClient>,
  payload: Record<string, unknown>
) =>
  bootstrapOrganization(adminClient, payload, {
    defaultStatus: 'trial',
    defaultTier: 'basic',
    allowCustomStatus: true,
    allowCustomTier: true,
    defaultTrialEndsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    defaultSubscriptionEndsAt: null,
  })

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (request.method !== 'POST') {
    return json({ error: 'Method not allowed.' }, 405)
  }

  try {
    const payload = (await request.json()) as Record<string, unknown>
    const action = normalizeText(payload.action) as TenantSignupAction

    if (action === 'check_subdomain' || action === 'register_signup') {
      const { supabaseUrl, serviceRoleKey } = getFunctionEnv(false)
      const adminClient = createAdminClient(supabaseUrl, serviceRoleKey)

      // Public actions: limit how often one visitor can use them.
      const visitor = getClientAddress(request)
      if (action === 'check_subdomain') {
        if (!await isWithinRateLimit(adminClient, 'check_subdomain', visitor, 60, 600)) {
          return json({ error: TOO_MANY_REQUESTS_MESSAGE }, 429)
        }
        return json(await checkSubdomain(adminClient, payload))
      }

      const signupEmail = normalizeText((payload.adminUser as { email?: unknown } | undefined)?.email)
      if (
        !await isWithinRateLimit(adminClient, 'register_signup_visitor', visitor, 5, 3600) ||
        (signupEmail && !await isWithinRateLimit(adminClient, 'register_signup_email', signupEmail, 3, 86400))
      ) {
        return json({ error: TOO_MANY_REQUESTS_MESSAGE }, 429)
      }

      return json(await registerSignup(adminClient, payload))
    }

    if (action === 'create_tenant' || action === 'check_organization_readiness') {
      const { supabaseUrl, supabaseAnonKey, serviceRoleKey } = getFunctionEnv(true)
      const adminClient = createAdminClient(supabaseUrl, serviceRoleKey)
      const authorizationResult = await requireSuperAdmin(
        request,
        adminClient,
        supabaseUrl,
        supabaseAnonKey
      )

      if ('error' in authorizationResult) {
        return authorizationResult.error
      }

      if (action === 'check_organization_readiness') {
        return json(await checkOrganizationReadiness(adminClient, payload.organizationId))
      }

      return json(await createTenant(adminClient, payload))
    }

    if (
      action === 'get_tenant_admin_dashboard' ||
      action === 'get_tenant_users' ||
      action === 'update_tenant_organization' ||
      action === 'delete_tenant' ||
      action === 'list_branch_sync_setup_options' ||
      action === 'register_branch_sync_client' ||
      action === 'list_branch_sync_clients' ||
      action === 'deactivate_branch_sync_client' ||
      action === 'list_epharmacy_registrations' ||
      action === 'review_epharmacy_registration'
    ) {
      const { supabaseUrl, supabaseAnonKey, serviceRoleKey } = getFunctionEnv(true)
      const adminClient = createAdminClient(supabaseUrl, serviceRoleKey)
      const authorizationResult = await requireSuperAdmin(
        request,
        adminClient,
        supabaseUrl,
        supabaseAnonKey
      )

      if ('error' in authorizationResult) {
        return authorizationResult.error
      }

      if (action === 'get_tenant_admin_dashboard') {
        return json(await getTenantAdminDashboard(adminClient))
      }

      if (action === 'get_tenant_users') {
        return json(await getTenantUsers(adminClient, payload))
      }

      if (action === 'list_branch_sync_setup_options') {
        return json(await listBranchSyncSetupOptions(adminClient))
      }

      if (action === 'register_branch_sync_client') {
        return json(await registerBranchSyncClient(adminClient, payload))
      }

      if (action === 'list_branch_sync_clients') {
        return json(await listBranchSyncClients(adminClient, payload))
      }

      if (action === 'list_epharmacy_registrations') {
        return json(await listEpharmacyRegistrations(adminClient))
      }

      if (action === 'review_epharmacy_registration') {
        return json(await reviewEpharmacyRegistration(adminClient, authorizationResult.requesterProfile, payload))
      }

      if (action === 'deactivate_branch_sync_client') {
        return json(await deactivateBranchSyncClient(adminClient, payload))
      }

      if (action === 'delete_tenant') {
        return json(await deleteTenant(adminClient, authorizationResult.requesterProfile, payload))
      }

      return json(await updateTenantOrganization(adminClient, payload))
    }

    return json({ error: 'Unsupported tenant signup action.' }, 400)
  } catch (error) {
    console.error('tenant-signup error:', error)
    const message = getErrorMessage(error) || 'Unexpected tenant signup error.'
    const code = getErrorCode(error)
    const stage = error && typeof error === 'object' && 'stage' in error
      ? normalizeText((error as { stage?: unknown }).stage)
      : ''
    return json({ error: message, code: code || null, stage: stage || null }, 400)
  }
})
