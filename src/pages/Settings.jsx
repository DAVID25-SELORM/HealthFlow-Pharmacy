import { useEffect, useState } from 'react'
import { User, UserPlus, Lock, Bell, Building, Palette, Globe, GitBranch, Plus, KeyRound, Database, Download, RefreshCcw, Pencil, X, CreditCard } from 'lucide-react'
import { isSupabaseConfigured } from '../lib/supabase'
import UpgradeGate from '../components/UpgradeGate'
import TwoStepSetup from '../components/TwoStepSetup'
import ClaimExportSetting from '../components/ClaimExportSetting'
import FacilityNamePrivacySetting from '../components/FacilityNamePrivacySetting'
import GhanaRegionSelect from '../components/GhanaRegionSelect'
import {
  createStaffUser,
  getPharmacySettings,
  getUsers,
  updatePharmacySettings,
  updateStaffUser,
} from '../services/settingsService'
import { announceFacilityThemeUpdate } from '../utils/facilityTheme'
import { getBranches, createBranch, updateBranch, deactivateBranch } from '../services/branchService'
import {
  createBranchDatabaseBackup,
  downloadBranchDatabaseBackup,
  getBranchDatabaseStatus,
  getBranchDeploymentStatus,
  getBranchTlsStatus,
  getSavedBranchToken,
  enrollBranchOfflinePin,
  listBranchOfflineAccess,
  getBranchOfflinePasswordLogin,
  listBranchOfflineAuthAudit,
  setBranchOfflinePasswordLogin,
  resetBranchOfflinePin,
  renewBranchTlsCertificate,
  revokeBranchWorkstation,
  saveBranchTlsSettings,
  downloadBranchWorkstationBundle,
  saveBranchToken,
  testNhiaConfiguration as testBranchNhiaConfiguration,
  updateBranchOfflineAccess,
} from '../services/branchServerApi'
import { updateOrganization, getOrganizationStats } from '../services/organizationService'
import { buildClaimItConfigPreview, getNhiaApiSettings, removeNhiaApiCredentials, saveNhiaApiSettings, testClaimItConnection, validateNhiaConfigForMode } from '../services/nhisService'
import { createOnlineBackup, downloadOnlineBackup, listOnlineBackups } from '../services/backupService'
import { describeIncompleteBackup, getAutomaticBackupStatus } from '../utils/onlineBackupStatus'
import { requestAppConfirmation } from '../utils/appDialog'
import { MIN_PASSWORD_LENGTH } from '../utils/passwordRules'
import { getOnlinePaymentSettings, saveOnlinePaymentSettings } from '../services/paymentService'
import {
  DEFAULT_SETTINGS_GROUP,
  getAvailableSettingsGroups,
  resolveSettingsGroup,
  settingsGroupFromHash,
} from './settingsSections'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import { normalizeSubscriptionTier, useTenant } from '../context/TenantContext'
import { readLogoFileAsDataUrl, readSignatureFileAsDataUrl } from '../utils/imageUpload'
import { normalizeGhanaRegion } from '../utils/ghanaRegions'
import { getRoleLabel } from '../utils/roleLabels'
import { ROLE_OPTIONS } from '../utils/roles'
import { formatAppDateTime } from '../utils/date'
import {
  applyNhiaFacilityDefaults,
  getNhiaFacilityTypesForOrganization,
  getNhiaProviderClassLevelsForProviderType,
  getNhiaProviderProfileByDescription,
  getNhiaProviderProfileOptionsForOrganization,
  getNhiaProviderProfileValidation,
  getNhiaAccreditationDateGenerated,
  normalizeNhiaAccreditationExpiryDate,
  normalizeNhiaFacilityTypeForOrganization,
} from '../utils/nhiaFacilityDefaults'
// ✅ NHIS PHARMACY LEVEL PATCH START
import { PHARMACY_LEVELS } from '../utils/nhisPharmacyLevel'
// ✅ NHIS PHARMACY LEVEL PATCH END
import './Settings.css'
import { Link } from 'react-router-dom'
import { useBranchUpdateNotice } from '../hooks/useBranchUpdateNotice'
import { isServedByOfflineServer } from '../services/branchServerApi'
import NhiaAccreditationDatesFields from '../components/NhiaAccreditationDatesFields'

const NHIA_SECRET_MASK = '\u2022'.repeat(8)
const PAYMENT_SECRET_MASK = '********'
const NHIA_SECRET_FIELDS = new Set(['apiKey', 'apiSecret', 'username', 'password'])
const NHIA_SECRET_MASK_VALUES = new Set([NHIA_SECRET_MASK, '\u2022'.repeat(12)])
const isNhiaSecretMask = (value) => NHIA_SECRET_MASK_VALUES.has(String(value || '').trim())
const NHIA_API_INTEGRATION_MODES = ['claimit_bridge', 'claimit_assisted', 'direct_nhia_api', 'hybrid']
const NHIA_BRIDGE_MODES = ['claimit_bridge']
const NHIA_LOCAL_BRIDGE_PROFILES = ['local_server', 'lan_ip']
const CLAIMIT_PRODUCTION_BRIDGE_BASE_URL = String(import.meta.env.VITE_CLAIMIT_PRODUCTION_BRIDGE_BASE_URL || '').trim().replace(/\/+$/, '')
const FACILITY_TYPE_OPTIONS = [
  'Community Pharmacy',
  'Licensed Chemical Shop',
  'Hospital Pharmacy',
  'Clinic',
  'Hospital',
]

const normalizeFacilityType = (value, fallbackOrganizationType = 'pharmacy') => {
  const normalized = String(value || '').trim().toLowerCase()
  if (normalized.includes('chemical')) return 'Licensed Chemical Shop'
  if (normalized.includes('hospital') && normalized.includes('pharmacy')) return 'Hospital Pharmacy'
  if (normalized.includes('clinic')) return 'Clinic'
  if (normalized.includes('hospital')) return 'Hospital'
  if (normalized.includes('pharmacy')) return 'Community Pharmacy'
  if (fallbackOrganizationType === 'chemical_shop') return 'Licensed Chemical Shop'
  return fallbackOrganizationType === 'hospital' ? 'Hospital' : 'Community Pharmacy'
}

const getOrganizationTypeForFacilityType = (facilityType, fallback = 'pharmacy') => {
  const normalized = normalizeFacilityType(facilityType, fallback).toLowerCase()
  if (normalized.includes('chemical')) return 'chemical_shop'
  return normalized.includes('hospital') || normalized.includes('clinic') ? 'hospital' : 'pharmacy'
}

const toForm = (row, organization) => {
  const fallbackOrganizationType = ['hospital', 'chemical_shop'].includes(organization?.organization_type)
    ? organization.organization_type
    : 'pharmacy'

  return {
  pharmacyName: row?.pharmacy_name || 'Facility',
  phone: row?.phone || '',
  email: row?.email || '',
  website: row?.website || '',
  address: row?.address || '',
  city: row?.city || '',
  region: normalizeGhanaRegion(row?.region),
  facilityType: fallbackOrganizationType === 'chemical_shop'
    ? 'Licensed Chemical Shop'
    : normalizeFacilityType(row?.facility_type, fallbackOrganizationType),
  logoUrl: row?.logo_url || '',
  slogan: row?.slogan || '',
  licenseNumber: row?.license_number || '',
  // ✅ NHIS PHARMACY LEVEL PATCH START
  pharmacyLevel: row?.pharmacy_level || '',
  // ✅ NHIS PHARMACY LEVEL PATCH END
  taxRate: row?.tax_rate ?? 0,
  currency: row?.currency || 'GHS',
  defaultMarkupPercent: row?.default_markup_percent ?? 0,
  lowStockThreshold: row?.low_stock_threshold ?? 10,
  expiryAlertDays: row?.expiry_alert_days ?? 30,
  receiptFooter: row?.receipt_footer || '',
  reportFooter: row?.report_footer || '',
  themePrimaryColor: row?.theme_primary_color || '#16a085',
  themeSecondaryColor: row?.theme_secondary_color || '#0f766e',
  themeAccentColor: row?.theme_accent_color || '#f59e0b',
  customHeader: row?.custom_header || '',
  reportTemplate: row?.report_template || 'standard',
  nhisReturnAlertEnabled: row?.nhis_return_alert_enabled !== false,
  nhisReturnAlertWindowHours: [6, 12, 24, 48].includes(Number(row?.nhis_return_alert_window_hours))
    ? Number(row?.nhis_return_alert_window_hours)
    : 24,
  nhisReturnAlertRequireReason: row?.nhis_return_alert_require_reason !== false,
  nhisReturnAlertAllowedRoles: Array.isArray(row?.nhis_return_alert_allowed_roles) && row.nhis_return_alert_allowed_roles.length
    ? row.nhis_return_alert_allowed_roles
    : ['admin', 'claims_officer', 'assistant'],
  nhisDeductInventoryOnServe: row?.nhis_deduct_inventory_on_serve === true,
  }
}

const blankNhiaApiForm = {
  facilityCode: '',
  providerNumber: '',
  hpn: '',
  hpCode: '',
  schemeName: 'National Health Insurance',
  // ✅ NHIA CONFIG PATCH START
  facilityType: 'Pharmacy',
  pharmacyFacilityLevel: '',
  providerLevelCode: '',
  credentialCode: '',
  licenseNumber: '',
  accreditationExpiryDate: '',
  accreditationDateGenerated: '',
  // ✅ NHIA CONFIG PATCH END
  // ✅ NHIA API ARCHITECTURE PATCH START
  integrationMode: 'claimit_assisted',
  connectionProfile: 'local_server',
  validationMode: 'validate_before_submit',
  claimControlMode: 'manual',
  sandboxBaseUrl: '',
  productionBaseUrl: 'http://localhost:31719/json-api',
  // ✅ NHIA API ARCHITECTURE PATCH END
  providerTypeDescription: '',
  providerClassLevel: '',
  claimsOfficerName: '',
  admissionPaymentOption: 'nhis_pays_admission',
  claimitValidationEnabled: true,
  claimsOfficerSignatureUrl: '',
  submitterId: '',
  apiEnvironment: 'production',
  apiBaseUrl: 'https://elig.nhia.gov.gh:5000',
  claimitSubmitBaseUrl: 'http://localhost:31719/json-api',
  claimEndpointPath: '/claims',
  claimValidationEndpointPath: '',
  ccEndpointPath: '',
  ccCodeEndpointPath: '',
  claimStatusEndpointPath: '',
  memberLookupEndpointPath: '/api/hmis/genCCC',
  directApiEnabled: false,
  credentialMode: 'claimit_token',
  exportFormat: 'json',
  credentials: {
    apiKey: '',
    apiSecret: '',
    headerName: 'x-nhia-apikey',
    secretHeaderName: 'x-nhia-apisecret',
    headerPrefix: '',
    clientId: '',
    clientSecret: '',
    username: '',
    password: '',
    token: '',
    tokenEndpointPath: '/token',
    customIntegration: '',
  },
  hasApiKey: false,
  hasApiSecret: false,
  hasUsername: false,
  hasPassword: false,
}

const normalizeDateInputValue = (value) => {
  return normalizeNhiaAccreditationExpiryDate(value)
}

const logNhiaAccreditationExpiryDate = (action, value) => {
  if (import.meta.env.DEV) {
    console.info(`[NHIA settings] ${action} accreditationExpiryDate`, value || '')
  }
}

const logNhiaSettingsDebug = (event, details = {}) => {
  if (!import.meta.env.DEV) return
  console.info(`[NHIA settings] ${event}`, {
    organizationId: details.organizationId || details.organization_id || '',
    branchId: details.branchId || details.branch_id || '',
    table: details.table || 'nhia_configuration',
    source: details.source || details.configSource || '',
    hasApiKey: Boolean(details.hasApiKey),
    hasApiSecret: Boolean(details.hasApiSecret),
    apiBaseUrl: details.apiBaseUrl || details.api_base_url || '',
    memberLookupEndpointPath: details.memberLookupEndpointPath || details.member_lookup_endpoint_path || '',
    credentialMode: details.credentialMode || details.credential_mode || '',
  })
}

const isNhiaEligibilityBaseUrl = (value = '') =>
  String(value || '').trim().toLowerCase().includes('nhia.gov.gh')

const toNhiaApiForm = (settings, organization) => {
  const resolved = applyNhiaFacilityDefaults(settings, organization)
  const hasApiKey = Boolean(settings?.hasApiKey || settings?.has_api_key || settings?.credentialSummary?.apiKey)
  const hasApiSecret = Boolean(settings?.hasApiSecret || settings?.has_api_secret || settings?.credentialSummary?.apiSecret)
  const hasUsername = Boolean(settings?.hasUsername || settings?.has_username || settings?.credentialSummary?.username)
  const hasPassword = Boolean(settings?.hasPassword || settings?.has_password || settings?.credentialSummary?.password)
  const credentials = {
    ...blankNhiaApiForm.credentials,
    ...(resolved.credentials || {}),
  }

  if (hasApiKey) credentials.apiKey = NHIA_SECRET_MASK
  if (hasApiSecret) credentials.apiSecret = NHIA_SECRET_MASK
  if (hasUsername) credentials.username = NHIA_SECRET_MASK
  if (hasPassword) credentials.password = NHIA_SECRET_MASK
  const resolvedClaimItSubmitBaseUrl = resolved.claimitSubmitBaseUrl ||
    resolved.claimit_submit_base_url ||
    resolved.productionBaseUrl ||
    resolved.production_base_url ||
    ''

  return {
    ...blankNhiaApiForm,
    ...resolved,
    integrationMode: resolved.integrationMode || 'claimit_assisted',
    credentialMode: resolved.credentialMode || resolved.credential_mode || 'claimit_token',
    ccEndpointPath: resolved.ccEndpointPath || resolved.cc_endpoint_path || resolved.ccCodeEndpointPath || resolved.cc_code_endpoint_path || '',
    ccCodeEndpointPath: resolved.ccCodeEndpointPath || resolved.cc_code_endpoint_path || resolved.ccEndpointPath || resolved.cc_endpoint_path || '',
    memberLookupEndpointPath: resolved.memberLookupEndpointPath || resolved.member_lookup_endpoint_path || resolved.memberLookupEndpoint || resolved.member_lookup_endpoint || '/api/hmis/genCCC',
    claimitSubmitBaseUrl: isNhiaEligibilityBaseUrl(resolvedClaimItSubmitBaseUrl) ? '' : resolvedClaimItSubmitBaseUrl,
    accreditationExpiryDate: normalizeDateInputValue(resolved.accreditationExpiryDate),
    accreditationDateGenerated: normalizeDateInputValue(getNhiaAccreditationDateGenerated(resolved)),
    hasApiKey,
    hasApiSecret,
    hasUsername,
    hasPassword,
    credentials,
  }
}

const toNhiaCredentialState = (settings = {}) => ({
  hasApiKey: Boolean(settings?.hasApiKey || settings?.has_api_key || settings?.credentialSummary?.apiKey),
  hasApiSecret: Boolean(settings?.hasApiSecret || settings?.has_api_secret || settings?.credentialSummary?.apiSecret),
  hasUsername: Boolean(settings?.hasUsername || settings?.has_username || settings?.credentialSummary?.username),
  hasPassword: Boolean(settings?.hasPassword || settings?.has_password || settings?.credentialSummary?.password),
})

const buildNhiaCredentialsPayload = (credentials = {}) => {
  const payload = {}

  for (const [field, value] of Object.entries(credentials || {})) {
    if (NHIA_SECRET_FIELDS.has(field) && (!String(value || '').trim() || isNhiaSecretMask(value))) continue
    if (value !== undefined && value !== null && value !== '') {
      payload[field] = value
    }
  }

  return payload
}

const getNhiaPayloadKeysForLog = (payload = {}) =>
  Object.keys(payload || {})
    .filter((key) => key !== 'credentials')
    .sort()

const getNhiaCredentialKeysForLog = (payload = {}) =>
  Object.keys(payload.credentials && typeof payload.credentials === 'object' ? payload.credentials : {}).sort()

const hasOwnNhiaKey = (settings = {}, ...keys) =>
  keys.some((key) => Object.prototype.hasOwnProperty.call(settings || {}, key))

const getSavedNhiaCredentialFlag = (settings = {}, previousValue = false, credentialKey = 'apiKey') => {
  const camelKey = credentialKey === 'apiKey' ? 'hasApiKey' : 'hasApiSecret'
  const snakeKey = credentialKey === 'apiKey' ? 'has_api_key' : 'has_api_secret'
  const encryptedCamelKey = credentialKey === 'apiKey' ? 'apiKeyEncrypted' : 'apiSecretEncrypted'
  const encryptedSnakeKey = credentialKey === 'apiKey' ? 'api_key_encrypted' : 'api_secret_encrypted'

  if (hasOwnNhiaKey(settings, camelKey, snakeKey)) {
    return Boolean(settings?.[camelKey] || settings?.[snakeKey])
  }
  if (settings?.credentialSummary && hasOwnNhiaKey(settings.credentialSummary, credentialKey)) {
    return Boolean(settings.credentialSummary[credentialKey])
  }
  if (hasOwnNhiaKey(settings, encryptedCamelKey, encryptedSnakeKey)) {
    return Boolean(settings?.[encryptedCamelKey] || settings?.[encryptedSnakeKey])
  }

  return Boolean(previousValue)
}

const getFirstNhiaValue = (...values) =>
  values.find((value) => value !== undefined && value !== null && String(value).trim() !== '') ?? ''

const mergeNhiaSaveReadback = (submitted = {}, saved = {}) => ({
  ...submitted,
  ...(saved || {}),
  credentials: {
    ...(submitted.credentials || {}),
    ...((saved || {}).credentials || {}),
  },
  facilityCode: getFirstNhiaValue(saved?.facilityCode, saved?.facility_code, submitted.facilityCode),
  providerNumber: getFirstNhiaValue(saved?.providerNumber, saved?.provider_number, saved?.providerId, saved?.provider_id, submitted.providerNumber),
  providerId: getFirstNhiaValue(saved?.providerId, saved?.provider_id, saved?.providerNumber, saved?.provider_number, submitted.providerId, submitted.providerNumber),
  hpn: getFirstNhiaValue(saved?.hpn, saved?.HPN, submitted.hpn),
  hpCode: getFirstNhiaValue(saved?.hpCode, saved?.hp_code, saved?.HPCode, submitted.hpCode),
  schemeName: getFirstNhiaValue(saved?.schemeName, saved?.scheme_name, submitted.schemeName),
  facilityType: getFirstNhiaValue(saved?.facilityType, saved?.facility_type, submitted.facilityType),
  pharmacyFacilityLevel: getFirstNhiaValue(saved?.pharmacyFacilityLevel, saved?.pharmacy_facility_level, submitted.pharmacyFacilityLevel),
  providerLevelCode: getFirstNhiaValue(saved?.providerLevelCode, saved?.provider_level_code, submitted.providerLevelCode),
  credentialCode: getFirstNhiaValue(saved?.credentialCode, saved?.credential_code, submitted.credentialCode),
  licenseNumber: getFirstNhiaValue(saved?.licenseNumber, saved?.license_number, submitted.licenseNumber),
  providerTypeDescription: getFirstNhiaValue(saved?.providerTypeDescription, saved?.provider_type_description, submitted.providerTypeDescription),
  providerClassLevel: getFirstNhiaValue(saved?.providerClassLevel, saved?.provider_class_level, submitted.providerClassLevel),
  claimsOfficerName: getFirstNhiaValue(saved?.claimsOfficerName, saved?.claims_officer_name, submitted.claimsOfficerName),
  accreditationExpiryDate: getFirstNhiaValue(
    saved?.accreditationExpiryDate,
    saved?.accreditation_expiry_date,
    saved?.accreditationExpiry,
    saved?.nhiaAccreditationExpiry,
    submitted.accreditationExpiryDate
  ),
  accreditationDateGenerated: getFirstNhiaValue(
    saved?.accreditationDateGenerated,
    saved?.accreditationGeneratedDate,
    saved?.accreditation_date_generated,
    submitted.accreditationDateGenerated
  ),
})

const summarizeNhiaSettingsForLog = (settings = null) => ({
  table: 'nhia_configuration',
  hasSettings: Boolean(settings),
  keys: getNhiaPayloadKeysForLog(settings || {}),
  credentialKeys: getNhiaCredentialKeysForLog(settings || {}),
  hasApiKey: Boolean(settings?.hasApiKey || settings?.has_api_key || settings?.credentialSummary?.apiKey),
  hasApiSecret: Boolean(settings?.hasApiSecret || settings?.has_api_secret || settings?.credentialSummary?.apiSecret),
})

const normalizeNhiaText = (value) => String(value || '').trim()

const isLocalNhiaBridgeBaseUrl = (baseUrl = '') => {
  try {
    const hostname = new URL(normalizeNhiaText(baseUrl)).hostname.toLowerCase()
    return hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)
  } catch {
    return false
  }
}

const getNhiaActiveBaseUrl = (form = {}) => {
  if (NHIA_BRIDGE_MODES.includes(form.integrationMode)) {
    return form.claimitSubmitBaseUrl || form.claimit_submit_base_url || form.productionBaseUrl || form.production_base_url || form.sandboxBaseUrl
  }
  return form.apiEnvironment === 'sandbox'
    ? form.sandboxBaseUrl
    : form.productionBaseUrl
}

const isLocalNhiaBridgeProfile = (form = {}) =>
  NHIA_LOCAL_BRIDGE_PROFILES.includes(form.connectionProfile || form.connection_profile || 'local_server')

const withProductionClaimItBridgeDefaults = (form = {}) => {
  const isClaimItBridge = NHIA_BRIDGE_MODES.includes(form.integrationMode || form.integration_mode)
  if (!isClaimItBridge) return form

  const activeBaseUrl = getNhiaActiveBaseUrl(form)
  const shouldUseProductionProfile = !activeBaseUrl || !isLocalNhiaBridgeBaseUrl(activeBaseUrl)
  if (activeBaseUrl && !shouldUseProductionProfile) return form

  return {
    ...form,
    ...(shouldUseProductionProfile ? { connectionProfile: 'production_server' } : {}),
    ...(CLAIMIT_PRODUCTION_BRIDGE_BASE_URL
      ? {
          claimitSubmitBaseUrl: form.claimitSubmitBaseUrl || CLAIMIT_PRODUCTION_BRIDGE_BASE_URL,
          productionBaseUrl: CLAIMIT_PRODUCTION_BRIDGE_BASE_URL,
        }
      : {}),
  }
}

const createBlankStaffForm = () => ({
  fullName: '',
  email: '',
  phone: '',
  role: 'assistant',
  assignedRoles: ['assistant'],
  canRefund: false,
  canManageInventory: false,
  canViewReports: false,
  canManageClaims: false,
  canManagePurchases: false,
  canProcessSales: false,
  canManagePatients: false,
  canManageAccounting: false,
  canManageEpharmacy: false,
  canViewActivityLog: false,
  canAdjustStock: false,
  canApprovePurchases: false,
  canDeleteNhisClaims: false,
  temporaryPassword: '',
  branchId: '',
})

const blankPaymentSettingsForm = {
  enabled: false,
  defaultProvider: 'hubtel',
  returnUrl: '',
  hubtel: {
    clientId: '',
    clientSecret: '',
    merchantAccountNumber: '',
    webhookSecret: '',
  },
  paystack: {
    publicKey: '',
    secretKey: '',
  },
}

const toPaymentSettingsForm = (settings = null) => ({
  enabled: Boolean(settings?.enabled),
  defaultProvider: settings?.defaultProvider === 'paystack' ? 'paystack' : 'hubtel',
  returnUrl: settings?.returnUrl || '',
  hubtel: {
    clientId: settings?.hubtel?.clientId || '',
    clientSecret: settings?.hubtel?.hasClientSecret ? PAYMENT_SECRET_MASK : '',
    merchantAccountNumber: settings?.hubtel?.merchantAccountNumber || '',
    webhookSecret: settings?.hubtel?.hasWebhookSecret ? PAYMENT_SECRET_MASK : '',
  },
  paystack: {
    publicKey: settings?.paystack?.publicKey || '',
    secretKey: settings?.paystack?.hasSecretKey ? PAYMENT_SECRET_MASK : '',
  },
})

const toStaffEditForm = (row = {}) => ({
  id: row.id || '',
  fullName: row.full_name || '',
  email: row.email || '',
  phone: row.phone || '',
  role: row.role || 'assistant',
  assignedRoles: Array.isArray(row.assigned_roles) && row.assigned_roles.length
    ? row.assigned_roles
    : [row.role || 'assistant'],
  branchId: row.branch_id || '',
  isActive: row.is_active !== false,
  canRefund: Boolean(row.can_refund),
  canManageInventory: Boolean(row.can_manage_inventory),
  canViewReports: Boolean(row.can_view_reports),
  canManageClaims: Boolean(row.can_manage_claims),
  canManagePurchases: Boolean(row.can_manage_purchases),
  canProcessSales: Boolean(row.can_process_sales),
  canManagePatients: Boolean(row.can_manage_patients),
  canManageAccounting: Boolean(row.can_manage_accounting),
  canManageEpharmacy: Boolean(row.can_manage_epharmacy),
  canViewActivityLog: Boolean(row.can_view_activity_log),
  canAdjustStock: Boolean(row.can_adjust_stock),
  canApprovePurchases: Boolean(row.can_approve_purchases),
  canDeleteNhisClaims: Boolean(row.can_delete_nhis_claims),
  temporaryPassword: '',
})

const STAFF_PRIVILEGE_OPTIONS = [
  ['canRefund', 'Process refunds', 'can_refund', 'Refunds'],
  ['canManageInventory', 'Manage inventory', 'can_manage_inventory', 'Inventory'],
  ['canViewReports', 'View reports', 'can_view_reports', 'Reports'],
  ['canManageClaims', 'Submit insurance claims', 'can_manage_claims', 'Claims'],
  ['canManagePurchases', 'Manage purchases', 'can_manage_purchases', 'Purchases'],
  ['canProcessSales', 'Process sales (POS)', 'can_process_sales', 'Sales'],
  ['canManagePatients', 'Manage patients', 'can_manage_patients', 'Patients'],
  ['canManageAccounting', 'Manage accounting', 'can_manage_accounting', 'Accounting'],
  ['canManageEpharmacy', 'Manage E-Pharmacy', 'can_manage_epharmacy', 'E-Pharmacy'],
  ['canViewActivityLog', 'View activity log', 'can_view_activity_log', 'Activity log'],
  ['canAdjustStock', 'Adjust stock', 'can_adjust_stock', 'Stock adjustment'],
  ['canApprovePurchases', 'Approve purchases', 'can_approve_purchases', 'Purchase approval'],
  ['canDeleteNhisClaims', 'Delete NHIS claims', 'can_delete_nhis_claims', 'NHIS deletion'],
]

const NHIS_RETURN_ALERT_ROLE_OPTIONS = [
  ['admin', 'Admin'],
  ['claims_officer', 'Claims Officer'],
  ['assistant', 'Dispensary Assistant'],
]

const formatStaffLastLogin = (value) => value ? formatAppDateTime(value) : 'Never signed in'

const blankBranchForm = {
  name: '', code: '', phone: '', email: '', address: '', city: '', region: '',
}

const formatSubscriptionTier = (tier) => {
  const normalizedTier = normalizeSubscriptionTier(tier)

  if (normalizedTier === 'pro') {
    return 'Professional'
  }

  return normalizedTier.charAt(0).toUpperCase() + normalizedTier.slice(1)
}

const formatBytes = (value) => {
  const bytes = Number(value || 0)
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B'
  }

  const units = ['B', 'KB', 'MB', 'GB']
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / (1024 ** exponent)).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`
}

const getBackupFileName = (backup = {}) => backup.fileName || backup.name || ''

const Settings = () => {
  const { user, role, organization, refreshProfile } = useAuth()
  const branchUpdateNotice = useBranchUpdateNotice()
  const aboutVersionText = branchUpdateNotice?.currentVersion
    ? `Version ${branchUpdateNotice.currentVersion}`
    : isServedByOfflineServer()
      ? 'Version loading...'
      : 'Online version (always the latest)'
  const { notify } = useNotification()
  const {
    isTrialActive,
    isSubscriptionActive,
    daysUntilTrialExpires,
    tierLimits,
    canUseMultiBranch,
  } = useTenant()
  const isAdmin = role === 'admin'

  const [settingsId, setSettingsId] = useState('')
  const [formData, setFormData] = useState(toForm(null))
  const [staffForm, setStaffForm] = useState(() => createBlankStaffForm())
  const [users, setUsers] = useState([])
  const [orgStats, setOrgStats] = useState(null)
  const [branchTokenForm, setBranchTokenForm] = useState(() => getSavedBranchToken())
  const [databaseStatus, setDatabaseStatus] = useState(null)
  const [backupLoading, setBackupLoading] = useState(false)
  const [backupCreating, setBackupCreating] = useState(false)
  const [backupDownloading, setBackupDownloading] = useState('')
  const [onlineBackups, setOnlineBackups] = useState([])
  const [onlineBackupProgress, setOnlineBackupProgress] = useState(null)
  const [onlineBackupLoading, setOnlineBackupLoading] = useState(false)
  const [onlineBackupCreating, setOnlineBackupCreating] = useState(false)
  const [onlineBackupDownloading, setOnlineBackupDownloading] = useState('')
  const [paymentSettingsForm, setPaymentSettingsForm] = useState(blankPaymentSettingsForm)
  const [paymentSettingsLoading, setPaymentSettingsLoading] = useState(false)
  const [paymentSettingsSaving, setPaymentSettingsSaving] = useState(false)
  const [nhiaApiForm, setNhiaApiForm] = useState(blankNhiaApiForm)
  const [nhiaCredentialState, setNhiaCredentialState] = useState(toNhiaCredentialState(blankNhiaApiForm))
  const [savingNhiaApi, setSavingNhiaApi] = useState(false)
  const [removingNhiaCredentials, setRemovingNhiaCredentials] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [creatingStaff, setCreatingStaff] = useState(false)
  const [editingStaff, setEditingStaff] = useState(null)
  const [savingStaff, setSavingStaff] = useState(false)
  const [offlineAccessUsers, setOfflineAccessUsers] = useState([])
  const [offlinePasswordLogin, setOfflinePasswordLogin] = useState(true)
  const [offlineAudit, setOfflineAudit] = useState([])
  const [offlinePin, setOfflinePin] = useState('')
  const [offlinePinConfirm, setOfflinePinConfirm] = useState('')
  const [offlinePinSaving, setOfflinePinSaving] = useState(false)
  const [offlineAccessLoading, setOfflineAccessLoading] = useState(false)
  const [offlineAccessAction, setOfflineAccessAction] = useState('')
  const [tlsForm, setTlsForm] = useState({
    lanHostname: 'server-pc',
    lanIp: '',
    certPath: 'C:\\HealthFlowLocal\\certs\\server.crt',
    keyPath: 'C:\\HealthFlowLocal\\certs\\server.key',
  })
  const [tlsStatus, setTlsStatus] = useState(null)
  const [tlsLoading, setTlsLoading] = useState(false)
  const [tlsSaving, setTlsSaving] = useState(false)
  const [deploymentStatus, setDeploymentStatus] = useState(null)
  const [deploymentAction, setDeploymentAction] = useState('')
  const [error, setError] = useState('')

  // Branch state
  const [branches, setBranches] = useState([])
  const [showBranchForm, setShowBranchForm] = useState(false)
  const [branchForm, setBranchForm] = useState(blankBranchForm)
  const [creatingBranch, setCreatingBranch] = useState(false)
  const [editingBranchId, setEditingBranchId] = useState(null)
  const [editBranchForm, setEditBranchForm] = useState({})
  const [savingBranch, setSavingBranch] = useState(false)
  const atUserLimit = tierLimits.maxUsers !== Infinity && users.length >= tierLimits.maxUsers
  const activeBranches = branches.filter((branch) => branch.is_active !== false)
  const singleActiveBranch = activeBranches.length === 1 ? activeBranches[0] : null
  // ✅ NHIA CONFIG PATCH START
  const organizationType = organization?.organization_type === 'hospital' ? 'hospital' : 'pharmacy'
  const selectedOrganizationType = getOrganizationTypeForFacilityType(formData.facilityType, organizationType)
  const isHospitalOrganization = selectedOrganizationType === 'hospital'
  const nhiaFacilityTypeOptions = getNhiaFacilityTypesForOrganization(organizationType)
  const nhiaFacilityType = normalizeNhiaFacilityTypeForOrganization(nhiaApiForm.facilityType, organizationType)
  const nhiaProviderTypeOptions = getNhiaProviderProfileOptionsForOrganization(organizationType)
  const nhiaProviderTypeOptionsWithCurrent = nhiaApiForm.providerTypeDescription &&
    !nhiaProviderTypeOptions.some((profile) => profile.displayName === nhiaApiForm.providerTypeDescription)
      ? [
          {
            id: 'current-provider-type',
            displayName: nhiaApiForm.providerTypeDescription,
            claimScope: 'Saved provider type',
            defaultTariffFacilityGroup: '',
          },
          ...nhiaProviderTypeOptions,
        ]
      : nhiaProviderTypeOptions
  const activeNhiaProviderProfile = getNhiaProviderProfileByDescription(nhiaApiForm.providerTypeDescription)
  const providerClassLevelOptions = getNhiaProviderClassLevelsForProviderType(
    nhiaApiForm.providerTypeDescription,
    organizationType
  )
  const providerClassLevelOptionsWithCurrent = nhiaApiForm.providerClassLevel &&
    !providerClassLevelOptions.includes(nhiaApiForm.providerClassLevel)
      ? [nhiaApiForm.providerClassLevel, ...providerClassLevelOptions]
      : providerClassLevelOptions
  const nhiaProviderProfileValidation = getNhiaProviderProfileValidation({
    providerTypeDescription: nhiaApiForm.providerTypeDescription,
    providerClassLevel: nhiaApiForm.providerClassLevel,
    organizationType,
  })
  const claimItPreview = buildClaimItConfigPreview({
    ...nhiaApiForm,
    facilityType: nhiaFacilityType,
    facilityName: organization?.name || formData.pharmacyName,
  }, { organizationType })
  const isNhiaCommunityPharmacy = organizationType === 'pharmacy' && ['Pharmacy', 'Chemical Seller'].includes(nhiaFacilityType)
  const isNhiaHospitalPharmacy = isHospitalOrganization && nhiaFacilityType === 'Hospital Pharmacy'
  // Pharmacy medicine level shown for community pharmacies (P1/P2/LCS) and hospital pharmacies (HP).
  const showNhiaPharmacyLevel = isNhiaCommunityPharmacy || isNhiaHospitalPharmacy
  // Hospital provider class (B1–SM) shown for hospitals that are NOT a hospital pharmacy.
  const showNhiaProviderClassLevel = isHospitalOrganization && !isNhiaHospitalPharmacy
  const latestBackups = databaseStatus?.latestBackups || []
  const latestBackup = latestBackups[0] || null
  const latestOnlineBackup = onlineBackups[0] || null
  const latestAutomaticBackup = onlineBackups.find((backup) => backup.kind === 'automatic') || null
  const automaticBackupStatus = getAutomaticBackupStatus(latestAutomaticBackup)
  // ✅ NHIA CONFIG PATCH END

  useEffect(() => {
    void loadSettings()
  }, [])

  useEffect(() => {
    if (isAdmin) {
      void loadDatabaseStatus({ silent: true })
      void loadOnlineBackups({ silent: true })
      void loadPaymentSettings({ silent: true })
      void loadOfflineAccess({ silent: true })
      void loadTlsSettings({ silent: true })
    }
  }, [isAdmin])

  const loadOfflineAccess = async ({ silent = false } = {}) => {
    try {
      setOfflineAccessLoading(true)
      const [access, audit, passwordLogin] = await Promise.all([
        listBranchOfflineAccess(),
        listBranchOfflineAuthAudit(50),
        getBranchOfflinePasswordLogin().catch(() => true),
      ])
      setOfflineAccessUsers(access)
      setOfflineAudit(audit)
      setOfflinePasswordLogin(passwordLogin)
    } catch (offlineError) {
      if (!silent) {
        notify(offlineError.message || 'Unable to load offline PIN access.', 'error')
      }
    } finally {
      setOfflineAccessLoading(false)
    }
  }

  const loadTlsSettings = async ({ silent = false } = {}) => {
    try {
      setTlsLoading(true)
      const [status, deployment] = await Promise.all([
        getBranchTlsStatus(),
        getBranchDeploymentStatus(),
      ])
      setTlsStatus(status)
      setDeploymentStatus(deployment)
      setTlsForm({
        lanHostname: status.lanHostname || '',
        lanIp: status.lanIp || '',
        certPath: status.certPath || 'C:\\HealthFlowLocal\\certs\\server.crt',
        keyPath: status.keyPath || 'C:\\HealthFlowLocal\\certs\\server.key',
      })
    } catch (tlsError) {
      if (!silent) notify(tlsError.message || 'Unable to read Local Branch Server TLS status.', 'error')
    } finally {
      setTlsLoading(false)
    }
  }

  const handleDownloadWorkstationBundle = async () => {
    try {
      setDeploymentAction('download')
      await downloadBranchWorkstationBundle()
      notify('Workstation enrollment bundle downloaded.', 'success')
    } catch (deploymentError) {
      notify(deploymentError.message || 'Unable to download workstation enrollment bundle.', 'error')
    } finally {
      setDeploymentAction('')
    }
  }

  const handleRenewTlsCertificate = async () => {
    if (!(await requestAppConfirmation({
      title: 'Renew the facility TLS certificate now?',
      warning: 'The Local Branch Server will restart briefly.',
      confirmText: 'renew certificate',
    }))) return
    try {
      setDeploymentAction('renew')
      const result = await renewBranchTlsCertificate()
      notify(result.message || 'TLS certificate renewal started.', 'success', 6000)
    } catch (deploymentError) {
      notify(deploymentError.message || 'Unable to start TLS certificate renewal.', 'error')
    } finally {
      setDeploymentAction('')
    }
  }

  const handleRevokeWorkstation = async (workstation) => {
    if (!(await requestAppConfirmation({
      title: `Revoke offline access for ${workstation.computer_name}?`,
      warning: 'This workstation will need to be enrolled again before offline access works.',
      confirmText: 'revoke access',
    }))) return
    try {
      setDeploymentAction(`revoke:${workstation.id}`)
      await revokeBranchWorkstation(workstation.id)
      notify('Workstation access revoked.', 'success')
      await loadTlsSettings({ silent: true })
    } catch (deploymentError) {
      notify(deploymentError.message || 'Unable to revoke workstation.', 'error')
    } finally {
      setDeploymentAction('')
    }
  }

  const handleSaveTlsSettings = async (event) => {
    event.preventDefault()
    try {
      setTlsSaving(true)
      const result = await saveBranchTlsSettings(tlsForm)
      setTlsStatus((current) => ({ ...current, ...tlsForm, restartRequired: true }))
      notify(result.message || 'TLS settings saved. Restart the Local Branch Server.', 'success', 6000)
    } catch (tlsError) {
      notify(tlsError.message || 'Unable to save TLS settings.', 'error')
    } finally {
      setTlsSaving(false)
    }
  }

  const handleEnrollOfflinePin = async (event) => {
    event.preventDefault()
    if (!/^\d{6,12}$/.test(offlinePin)) {
      notify('Offline PIN must contain 6 to 12 digits.', 'error')
      return
    }
    if (offlinePin !== offlinePinConfirm) {
      notify('Offline PIN entries do not match.', 'error')
      return
    }
    try {
      setOfflinePinSaving(true)
      await enrollBranchOfflinePin(offlinePin)
      setOfflinePin('')
      setOfflinePinConfirm('')
      notify('Offline PIN enrolled on this facility server.', 'success')
      if (isAdmin) await loadOfflineAccess({ silent: true })
    } catch (offlineError) {
      notify(offlineError.message || 'Unable to enroll offline PIN.', 'error')
    } finally {
      setOfflinePinSaving(false)
    }
  }

  const handleOfflinePasswordLoginToggle = async (enabled) => {
    if (!enabled && !(await requestAppConfirmation({
      title: 'Turn off offline sign-in with passwords?',
      warning: 'Staff will not be able to sign in offline with their normal password at this pharmacy. Only staff who set an offline PIN can still sign in offline.',
      confirmText: 'turn off',
    }))) return
    try {
      setOfflineAccessAction('password-login')
      setOfflinePasswordLogin(await setBranchOfflinePasswordLogin(enabled))
      notify(`Offline sign-in with passwords turned ${enabled ? 'on' : 'off'}.`, 'success')
      await loadOfflineAccess({ silent: true })
    } catch (offlineError) {
      notify(offlineError.message || 'Unable to change offline sign-in with passwords.', 'error')
    } finally {
      setOfflineAccessAction('')
    }
  }

  const handleOfflineAccessToggle = async (staff, enabled) => {
    const action = enabled ? 'enable' : 'revoke'
    if (!enabled && !(await requestAppConfirmation({
      title: `Revoke offline PIN access for ${staff.fullName || staff.email}?`,
      warning: 'This staff member will not be able to use offline PIN login until access is enabled again.',
      confirmText: 'revoke PIN access',
    }))) return
    try {
      setOfflineAccessAction(`${staff.id}:${action}`)
      await updateBranchOfflineAccess(staff.id, enabled)
      notify(`Offline PIN access ${enabled ? 'enabled' : 'revoked'}.`, 'success')
      await loadOfflineAccess({ silent: true })
    } catch (offlineError) {
      notify(offlineError.message || `Unable to ${action} offline PIN access.`, 'error')
    } finally {
      setOfflineAccessAction('')
    }
  }

  const handleOfflinePinReset = async (staff) => {
    if (!(await requestAppConfirmation({
      title: `Reset the offline PIN for ${staff.fullName || staff.email}?`,
      warning: 'They must enroll a new PIN while online.',
      confirmText: 'reset offline PIN',
    }))) return
    try {
      setOfflineAccessAction(`${staff.id}:reset`)
      await resetBranchOfflinePin(staff.id)
      notify('Offline PIN reset. The staff member must enroll again while online.', 'success')
      await loadOfflineAccess({ silent: true })
    } catch (offlineError) {
      notify(offlineError.message || 'Unable to reset offline PIN.', 'error')
    } finally {
      setOfflineAccessAction('')
    }
  }

  const loadSettings = async () => {
    try {
      setLoading(true)
      setError('')

      if (!isSupabaseConfigured()) {
        setError('HealthFlow Cloud is not configured. Update .env to enable settings.')
        return
      }

      const settings = await getPharmacySettings()
      setSettingsId(settings.id)
      setFormData(toForm(settings, organization))

      if (isAdmin) {
        const [usersData, branchesData, nhiaApiSettings] = await Promise.all([
          getUsers(),
          getBranches(),
          getNhiaApiSettings({ organizationId: organization?.id || organization?.organization_id }).catch(() => null),
        ])
        const nextNhiaApiForm = toNhiaApiForm(nhiaApiSettings, organization)
        setUsers(usersData)
        setBranches(branchesData)
        setNhiaApiForm(nextNhiaApiForm)
        setNhiaCredentialState(toNhiaCredentialState(nhiaApiSettings || nextNhiaApiForm))
        if (nhiaApiSettings?.credentialWarning) {
          notify(nhiaApiSettings.credentialWarning, 'warning')
        }
        logNhiaAccreditationExpiryDate('loaded', nextNhiaApiForm.accreditationExpiryDate)

        // Load organization stats
        if (organization?.id) {
          const stats = await getOrganizationStats(organization.id)
          setOrgStats(stats)
        }
      }
    } catch (loadError) {
      console.error('Error loading settings:', loadError)
      setError(loadError.message || 'Unable to load settings.')
    } finally {
      setLoading(false)
    }
  }

  const handleSave = async (event) => {
    event.preventDefault()

    try {
      setSaving(true)
      setError('')
      const nextOrganizationType = getOrganizationTypeForFacilityType(formData.facilityType, organizationType)
      const settingsPayload = nextOrganizationType === 'pharmacy'
        ? formData
        : { ...formData, pharmacyLevel: '' }
      const savedSettings = await updatePharmacySettings(settingsId, settingsPayload)
      let savedOrganization = organization
      if (organization?.id) {
        savedOrganization = await updateOrganization(organization.id, {
          organizationType: nextOrganizationType,
          name: formData.pharmacyName,
          phone: formData.phone,
          email: formData.email,
          address: formData.address,
          city: formData.city,
          region: formData.region,
          logoUrl: formData.logoUrl,
          slogan: formData.slogan,
          licenseNumber: formData.licenseNumber,
          pharmacyLevel: nextOrganizationType === 'pharmacy' ? formData.pharmacyLevel : '',
        })
      }
      setFormData(toForm(savedSettings, savedOrganization))
      announceFacilityThemeUpdate(savedSettings)
      if (refreshProfile) {
        await refreshProfile()
      }
      notify('Facility settings saved.', 'success')
    } catch (saveError) {
      console.error('Error saving settings:', saveError)
      setError(saveError.message || 'Unable to save settings.')
    } finally {
      setSaving(false)
    }
  }

  const handleSaveBranchToken = (event) => {
    event.preventDefault()
    const savedToken = saveBranchToken(branchTokenForm)
    setBranchTokenForm(savedToken)
    notify(savedToken ? 'Branch token saved in this browser.' : 'Branch token removed from this browser.', 'success')
    if (savedToken) {
      void loadDatabaseStatus({ silent: true })
    } else {
      setDatabaseStatus(null)
    }
  }

  const loadDatabaseStatus = async ({ silent = false } = {}) => {
    try {
      setBackupLoading(true)
      const status = await getBranchDatabaseStatus()
      setDatabaseStatus(status)
      if (!silent) {
        notify('Local database status refreshed.', 'success')
      }
    } catch (statusError) {
      if (!silent) {
        notify(statusError.message || 'Unable to read local database status.', 'error')
      }
    } finally {
      setBackupLoading(false)
    }
  }

  const handleCreateDatabaseBackup = async () => {
    try {
      setBackupCreating(true)
      const result = await createBranchDatabaseBackup(`settings-${new Date().toISOString().slice(0, 10)}`)
      setDatabaseStatus(result.status || null)
      notify(`Backup created: ${getBackupFileName(result.backup) || 'latest backup'}`, 'success')
    } catch (backupError) {
      notify(backupError.message || 'Unable to create local database backup.', 'error')
    } finally {
      setBackupCreating(false)
    }
  }

  const handleDownloadDatabaseBackup = async (backup) => {
    const fileName = getBackupFileName(backup)
    if (!fileName) {
      notify('Backup file name is missing.', 'error')
      return
    }

    try {
      setBackupDownloading(fileName)
      await downloadBranchDatabaseBackup(fileName)
      notify(`Backup download started: ${fileName}`, 'success')
    } catch (downloadError) {
      notify(downloadError.message || 'Unable to download backup file.', 'error')
    } finally {
      setBackupDownloading('')
    }
  }

  const loadOnlineBackups = async ({ silent = false } = {}) => {
    try {
      setOnlineBackupLoading(true)
      const backups = await listOnlineBackups()
      setOnlineBackups(backups)
      if (!silent) {
        notify('Online backup list refreshed.', 'success')
      }
    } catch (onlineError) {
      if (!silent) {
        notify(onlineError.message || 'Unable to read online backups.', 'error')
      }
    } finally {
      setOnlineBackupLoading(false)
    }
  }

  const handleCreateOnlineBackup = async () => {
    try {
      setOnlineBackupCreating(true)
      setOnlineBackupProgress(null)
      const backup = await createOnlineBackup({ onProgress: setOnlineBackupProgress })
      await loadOnlineBackups({ silent: true })
      notify(`Online backup created: ${getBackupFileName(backup) || 'latest online backup'}`, 'success')
      const incomplete = describeIncompleteBackup(backup)
      if (incomplete) notify(incomplete, 'warning')
    } catch (onlineError) {
      notify(onlineError.message || 'Unable to create online backup.', 'error')
    } finally {
      setOnlineBackupCreating(false)
      setOnlineBackupProgress(null)
    }
  }

  const handleDownloadOnlineBackup = async (backup) => {
    const fileName = getBackupFileName(backup)
    if (!fileName) {
      notify('Online backup file name is missing.', 'error')
      return
    }

    try {
      setOnlineBackupDownloading(fileName)
      await downloadOnlineBackup(backup)
      notify(`Online backup download started: ${fileName}`, 'success')
    } catch (onlineError) {
      notify(onlineError.message || 'Unable to download online backup.', 'error')
    } finally {
      setOnlineBackupDownloading('')
    }
  }

  const loadPaymentSettings = async ({ silent = false } = {}) => {
    try {
      setPaymentSettingsLoading(true)
      const settings = await getOnlinePaymentSettings()
      setPaymentSettingsForm(toPaymentSettingsForm(settings))
      if (!silent) {
        notify('Online payment settings refreshed.', 'success')
      }
    } catch (paymentError) {
      if (!silent) {
        notify(paymentError.message || 'Unable to read online payment settings.', 'error')
      }
    } finally {
      setPaymentSettingsLoading(false)
    }
  }

  const updatePaymentProviderForm = (provider, field, value) => {
    setPaymentSettingsForm((current) => ({
      ...current,
      [provider]: {
        ...current[provider],
        [field]: value,
      },
    }))
  }

  const handleSavePaymentSettings = async (event) => {
    event.preventDefault()
    try {
      setPaymentSettingsSaving(true)
      setError('')
      const saved = await saveOnlinePaymentSettings(paymentSettingsForm)
      setPaymentSettingsForm(toPaymentSettingsForm(saved))
      notify('Online payment settings saved.', 'success')
    } catch (paymentError) {
      const message = paymentError.message || 'Unable to save online payment settings.'
      setError(message)
      notify(message, 'error')
    } finally {
      setPaymentSettingsSaving(false)
    }
  }

  const updateNhiaApiForm = (field, value) => {
    setNhiaApiForm((current) => ({ ...current, [field]: value }))
  }

  const updateNhiaFacilityType = (value) => {
    const facilityType = normalizeNhiaFacilityTypeForOrganization(value, organizationType)
    setNhiaApiForm((current) => ({
      ...current,
      facilityType,
      pharmacyFacilityLevel: isHospitalOrganization ? '' : current.pharmacyFacilityLevel,
    }))
  }

  // ✅ NHIA API ARCHITECTURE PATCH START
  const getNhiaFormWithSavedCredentialState = (form = nhiaApiForm) => ({
    ...form,
    hasApiKey: Boolean(nhiaCredentialState.hasApiKey || form.hasApiKey),
    hasApiSecret: Boolean(nhiaCredentialState.hasApiSecret || form.hasApiSecret),
  })

  const getNhiaIntegrationMissingFields = (form = nhiaApiForm) => {
    const formWithCredentialState = getNhiaFormWithSavedCredentialState(form)
    return validateNhiaConfigForMode({
      ...formWithCredentialState,
      providerId: formWithCredentialState.providerId || formWithCredentialState.providerNumber,
      facilityName: organization?.name || formData.pharmacyName,
    }).missing
  }

  const handleDirectNhiaToggle = (enabled) => {
    const nextForm = enabled
      ? withProductionClaimItBridgeDefaults({
          ...nhiaApiForm,
          directApiEnabled: true,
          integrationMode: NHIA_API_INTEGRATION_MODES.includes(nhiaApiForm.integrationMode)
            ? nhiaApiForm.integrationMode
            : 'claimit_assisted',
        })
      : {
          ...nhiaApiForm,
          directApiEnabled: false,
          integrationMode: NHIA_API_INTEGRATION_MODES.includes(nhiaApiForm.integrationMode)
            ? 'claimit_export'
            : nhiaApiForm.integrationMode,
        }

    if (enabled) {
      const missing = getNhiaIntegrationMissingFields(nextForm)
      if (missing.length) {
        setError(`Complete NHIA configuration before enabling API integration: ${missing.join(', ')}.`)
        return
      }
    }
    setNhiaApiForm(nextForm)
  }

  const handleNhiaIntegrationModeChange = (mode) => {
    const requiresDirectConfig = NHIA_API_INTEGRATION_MODES.includes(mode)
    const nextForm = withProductionClaimItBridgeDefaults({
      ...nhiaApiForm,
      integrationMode: mode,
      directApiEnabled: requiresDirectConfig,
      ...(NHIA_BRIDGE_MODES.includes(mode) && !getNhiaActiveBaseUrl(nhiaApiForm)
        ? { connectionProfile: 'production_server' }
        : {}),
    })
    setError('')
    setNhiaApiForm(nextForm)
  }

  const handleValidateNhiaConfig = () => {
    const missing = getNhiaIntegrationMissingFields()
    if (missing.length) {
      setError(`NHIA configuration is incomplete: ${missing.join(', ')}.`)
      return
    }
    setError('')
    notify('NHIA configuration has the required CLAIM-it identifiers.', 'success')
  }

  const handlePreviewClaimItMetadata = () => {
    notify(`CLAIM-it metadata preview ready for ${claimItPreview.providerID || 'provider'}.`, 'info')
  }

  const handleTestNhiaConnection = async () => {
    const baseUrl = getNhiaActiveBaseUrl(nhiaApiForm)
    if (!baseUrl) {
      setError('Enter a CLAIM-it bridge base URL before testing the connection.')
      return
    }
    try {
      setError('')
      const result = isLocalNhiaBridgeProfile(nhiaApiForm)
        ? await testBranchNhiaConfiguration()
        : await testClaimItConnection({
            ...nhiaApiForm,
            apiBaseUrl: baseUrl,
            credentials: buildNhiaCredentialsPayload(nhiaApiForm.credentials),
          })
      notify(result?.message || 'CLAIM-it bridge connection reached.', 'success')
    } catch (connectionError) {
      setError(connectionError.message || 'Unable to reach the CLAIM-it bridge service.')
    }
  }
  // ✅ NHIA API ARCHITECTURE PATCH END

  const updateNhiaCredential = (field, value) => {
    setNhiaApiForm((current) => ({
      ...current,
      credentials: {
        ...current.credentials,
        [field]: value,
      },
    }))
  }

  const handleSaveNhiaApi = async (event) => {
    event.preventDefault()

    try {
      setSavingNhiaApi(true)
      setError('')
      const providerProfileCheck = getNhiaProviderProfileValidation({
        providerTypeDescription: nhiaApiForm.providerTypeDescription,
        providerClassLevel: nhiaApiForm.providerClassLevel,
        organizationType,
      })
      if (!providerProfileCheck.valid) {
        throw new Error(providerProfileCheck.message)
      }
      logNhiaSettingsDebug('save started', {
        organizationId: organization?.id || organization?.organization_id || nhiaApiForm.organizationId || nhiaApiForm.organization_id,
        source: 'settings_form',
        hasApiKey: nhiaCredentialState.hasApiKey || nhiaApiForm.hasApiKey || nhiaApiForm.credentials?.apiKey,
        hasApiSecret: nhiaCredentialState.hasApiSecret || nhiaApiForm.hasApiSecret || nhiaApiForm.credentials?.apiSecret,
        apiBaseUrl: nhiaApiForm.apiBaseUrl,
        memberLookupEndpointPath: nhiaApiForm.memberLookupEndpointPath,
        credentialMode: nhiaApiForm.credentialMode,
      })
      // ✅ NHIA API ARCHITECTURE PATCH START
      const requiresDirectConfig = nhiaApiForm.directApiEnabled ||
        NHIA_API_INTEGRATION_MODES.includes(nhiaApiForm.integrationMode)
      if (requiresDirectConfig || nhiaApiForm.integrationMode === 'claimit_export') {
        const missing = getNhiaIntegrationMissingFields()
        if (missing.length) {
          throw new Error(`NHIA configuration is incomplete: ${missing.join(', ')}.`)
        }
      }
      const activeBaseUrl = getNhiaActiveBaseUrl(nhiaApiForm)
      const claimitSubmitBaseUrl = NHIA_BRIDGE_MODES.includes(nhiaApiForm.integrationMode)
        ? activeBaseUrl || nhiaApiForm.claimitSubmitBaseUrl
        : isNhiaEligibilityBaseUrl(nhiaApiForm.claimitSubmitBaseUrl)
          ? ''
          : nhiaApiForm.claimitSubmitBaseUrl
      const accreditationExpiryDate = normalizeDateInputValue(nhiaApiForm.accreditationExpiryDate)
      const accreditationDateGenerated = normalizeDateInputValue(nhiaApiForm.accreditationDateGenerated)
      const nhiaOrganizationId = organization?.id || organization?.organization_id || nhiaApiForm.organizationId || nhiaApiForm.organization_id
      const credentialPayload = buildNhiaCredentialsPayload(nhiaApiForm.credentials)
      const preservedCredentials = {
        ...nhiaApiForm.credentials,
      }
      const nhiaSettingsPayload = {
        ...getNhiaFormWithSavedCredentialState(nhiaApiForm),
        credentials: credentialPayload,
        organizationId: nhiaOrganizationId,
        organization_id: nhiaOrganizationId,
        accreditationExpiryDate,
        accreditationDateGenerated,
        claims_officer_name: nhiaApiForm.claimsOfficerName,
        facilityType: nhiaFacilityType,
        pharmacyFacilityLevel: isHospitalOrganization ? '' : nhiaApiForm.pharmacyFacilityLevel,
        apiBaseUrl: nhiaApiForm.apiBaseUrl,
        api_base_url: nhiaApiForm.apiBaseUrl,
        claimitSubmitBaseUrl,
        claimit_submit_base_url: claimitSubmitBaseUrl,
        productionBaseUrl: claimitSubmitBaseUrl,
        production_base_url: claimitSubmitBaseUrl,
        ccEndpointPath: nhiaApiForm.ccEndpointPath || nhiaApiForm.ccCodeEndpointPath,
        ccCodeEndpointPath: nhiaApiForm.ccCodeEndpointPath || nhiaApiForm.ccEndpointPath,
      }
      if (import.meta.env.DEV) {
        console.info('Saving NHIA API config payload keys only', {
          organizationId: nhiaOrganizationId,
          table: 'nhia_configuration',
          source: 'settings_form',
          keys: getNhiaPayloadKeysForLog(nhiaSettingsPayload),
          credentialKeys: getNhiaCredentialKeysForLog(nhiaSettingsPayload),
          hasApiKey: Boolean(nhiaSettingsPayload.hasApiKey || credentialPayload.apiKey),
          hasApiSecret: Boolean(nhiaSettingsPayload.hasApiSecret || credentialPayload.apiSecret),
          apiBaseUrl: nhiaSettingsPayload.apiBaseUrl,
          memberLookupEndpointPath: nhiaSettingsPayload.memberLookupEndpointPath,
          credentialMode: nhiaSettingsPayload.credentialMode,
        })
      }
      logNhiaAccreditationExpiryDate('saved', accreditationExpiryDate)
      const savedNhiaApiSettings = await saveNhiaApiSettings(nhiaSettingsPayload, { organizationId: nhiaOrganizationId })
      const readBackNhiaApiSettings = await getNhiaApiSettings({
        organizationId: nhiaOrganizationId,
        forceRefresh: true,
      }).catch(() => null)
      const effectiveNhiaApiSettings = readBackNhiaApiSettings || savedNhiaApiSettings || {}
      if (import.meta.env.DEV) {
        console.info('Saving NHIA API config cloud response/error', {
          response: summarizeNhiaSettingsForLog(effectiveNhiaApiSettings),
          error: null,
        })
      }
      const savedAccreditationExpiryDate = normalizeDateInputValue(
        effectiveNhiaApiSettings?.accreditationExpiryDate ??
          effectiveNhiaApiSettings?.accreditationExpiry ??
          effectiveNhiaApiSettings?.nhiaAccreditationExpiry ??
          effectiveNhiaApiSettings?.accreditation_expiry_date ??
          effectiveNhiaApiSettings?.expiryDate
      )
      const savedAccreditationDateGenerated = normalizeDateInputValue(
        getNhiaAccreditationDateGenerated(effectiveNhiaApiSettings)
      )
      const savedClaimsOfficerName = effectiveNhiaApiSettings?.claimsOfficerName ?? effectiveNhiaApiSettings?.claims_officer_name
      const hasSavedApiKey = getSavedNhiaCredentialFlag(
        effectiveNhiaApiSettings,
        nhiaApiForm.hasApiKey || credentialPayload.apiKey,
        'apiKey'
      )
      const hasSavedApiSecret = getSavedNhiaCredentialFlag(
        effectiveNhiaApiSettings,
        nhiaApiForm.hasApiSecret || credentialPayload.apiSecret,
        'apiSecret'
      )
      if ((credentialPayload.apiKey || nhiaSettingsPayload.hasApiKey) && hasSavedApiKey !== true) {
        throw new Error('NHIA API key save could not be confirmed by backend read-back.')
      }
      if ((credentialPayload.apiSecret || nhiaSettingsPayload.hasApiSecret) && hasSavedApiSecret !== true) {
        throw new Error('NHIA API secret save could not be confirmed by backend read-back.')
      }

      const rebuiltForm = toNhiaApiForm({
        ...mergeNhiaSaveReadback(nhiaSettingsPayload, effectiveNhiaApiSettings),
        hasApiKey: hasSavedApiKey,
        hasApiSecret: hasSavedApiSecret,
        accreditationExpiryDate: savedAccreditationExpiryDate || accreditationExpiryDate,
        accreditationDateGenerated: savedAccreditationDateGenerated || accreditationDateGenerated,
        claimsOfficerName: savedClaimsOfficerName !== undefined
          ? savedClaimsOfficerName
          : nhiaApiForm.claimsOfficerName,
      }, organization)

      rebuiltForm.credentials = {
        ...preservedCredentials,
        ...(rebuiltForm.credentials || {}),
      }

      setNhiaApiForm(rebuiltForm)
      setNhiaCredentialState({
        hasApiKey: hasSavedApiKey,
        hasApiSecret: hasSavedApiSecret,
        hasUsername: Boolean(effectiveNhiaApiSettings?.hasUsername || effectiveNhiaApiSettings?.has_username || effectiveNhiaApiSettings?.credentialSummary?.username),
        hasPassword: Boolean(effectiveNhiaApiSettings?.hasPassword || effectiveNhiaApiSettings?.has_password || effectiveNhiaApiSettings?.credentialSummary?.password),
      })
      // ✅ NHIA API ARCHITECTURE PATCH END
      logNhiaSettingsDebug('saved successfully', {
        organizationId: nhiaOrganizationId,
        table: 'nhia_configuration',
        source: effectiveNhiaApiSettings.configSource || 'cloud_supabase',
        hasApiKey: hasSavedApiKey,
        hasApiSecret: hasSavedApiSecret,
        apiBaseUrl: rebuiltForm.apiBaseUrl,
        memberLookupEndpointPath: rebuiltForm.memberLookupEndpointPath,
        credentialMode: rebuiltForm.credentialMode,
      })
      if (effectiveNhiaApiSettings.credentialWarning) {
        notify(effectiveNhiaApiSettings.credentialWarning, 'warning')
      } else if (effectiveNhiaApiSettings.syncWarning) {
        notify(effectiveNhiaApiSettings.syncWarning, 'warning')
      } else {
        notify('NHIA API settings saved. API Key Saved. API Secret Saved.', 'success')
      }
    } catch (saveError) {
      if (import.meta.env.DEV) {
        console.error('Saving NHIA API config cloud response/error', {
          response: null,
          error: {
            table: 'nhia_configuration',
            message: saveError?.message || 'Unable to save NHIA API settings.',
            code: saveError?.code || saveError?.status || saveError?.statusCode || '',
          },
        })
      }
      setError(saveError.message || 'Unable to save NHIA API settings.')
      notify(saveError.message || 'Unable to save NHIA API settings.', 'error')
    } finally {
      setSavingNhiaApi(false)
    }
  }

  const handleRemoveNhiaApiCredentials = async () => {
    try {
      setRemovingNhiaCredentials(true)
      setError('')
      const nhiaOrganizationId = organization?.id || organization?.organization_id || nhiaApiForm.organizationId || nhiaApiForm.organization_id
      const savedNhiaApiSettings = await removeNhiaApiCredentials({ organizationId: nhiaOrganizationId })
      const nextForm = toNhiaApiForm({
        ...mergeNhiaSaveReadback(nhiaApiForm, savedNhiaApiSettings || {}),
        hasApiKey: false,
        hasApiSecret: false,
      }, organization)
      setNhiaApiForm(nextForm)
      setNhiaCredentialState({ hasApiKey: false, hasApiSecret: false, hasUsername: false, hasPassword: false })
      notify('Saved NHIA API credentials removed.', 'success')
    } catch (removeError) {
      setError(removeError.message || 'Unable to remove saved NHIA API credentials.')
      notify(removeError.message || 'Unable to remove saved NHIA API credentials.', 'error')
    } finally {
      setRemovingNhiaCredentials(false)
    }
  }

  const handleLogoChange = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return

    try {
      setError('')
      const logoUrl = await readLogoFileAsDataUrl(file)
      setFormData((current) => ({ ...current, logoUrl }))
    } catch (logoError) {
      setError(logoError.message || 'Unable to upload logo.')
    } finally {
      event.target.value = ''
    }
  }

  const handleNhiaSignatureChange = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return

    try {
      setError('')
      const signatureUrl = await readSignatureFileAsDataUrl(file)
      setNhiaApiForm((current) => ({ ...current, claimsOfficerSignatureUrl: signatureUrl }))
    } catch (signatureError) {
      setError(signatureError.message || 'Unable to upload claims officer signature.')
    } finally {
      event.target.value = ''
    }
  }

  const handleCreateStaff = async (event) => {
    event.preventDefault()

    try {
      setCreatingStaff(true)
      setError('')
      const selectedBranchId = staffForm.branchId || singleActiveBranch?.id || ''
      if (activeBranches.length > 1 && !selectedBranchId) {
        throw new Error('Select the staff member branch before creating the account.')
      }
      const createdUser = await createStaffUser({
        ...staffForm,
        branchId: selectedBranchId,
      })
      notify(
        `Staff account ready for ${createdUser.email}. Share the temporary password securely.`,
        'success',
        5000
      )
      setStaffForm(createBlankStaffForm())
      await loadSettings()
    } catch (createError) {
      setError(createError.message || 'Unable to create staff account.')
    } finally {
      setCreatingStaff(false)
    }
  }

  const handleSaveStaff = async (event) => {
    event.preventDefault()
    if (!editingStaff?.id) return

    try {
      setSavingStaff(true)
      setError('')
      await updateStaffUser(editingStaff.id, editingStaff)
      if (editingStaff.id === user?.id && refreshProfile) {
        await refreshProfile()
      }
      notify(`${editingStaff.fullName} updated successfully.`, 'success')
      setEditingStaff(null)
      await loadSettings()
    } catch (staffError) {
      const message = staffError.message || 'Unable to update staff account.'
      setError(message)
      notify(message, 'error')
    } finally {
      setSavingStaff(false)
    }
  }

  const handleCreateBranch = async (e) => {
    e.preventDefault()
    if (!branchForm.name.trim()) return setError('Branch name is required')
    if (!canUseMultiBranch && activeBranches.length >= 1) {
      return setError('Multi-branch is locked for this pharmacy. Enable it from Tenant Admin before adding another branch.')
    }
    setCreatingBranch(true)
    setError('')
    try {
      await createBranch(branchForm)
      notify(`Branch "${branchForm.name}" created`, 'success')
      setBranchForm(blankBranchForm)
      setShowBranchForm(false)
      await loadSettings()
    } catch (err) {
      setError(err.message || 'Failed to create branch')
    } finally {
      setCreatingBranch(false)
    }
  }

  const openEditBranch = (br) => {
    setEditingBranchId(br.id)
    setEditBranchForm({
      name: br.name || '',
      code: br.code || '',
      phone: br.phone || '',
      email: br.email || '',
      address: br.address || '',
      city: br.city || '',
      region: normalizeGhanaRegion(br.region),
    })
  }

  const handleSaveBranch = async (e, branchId) => {
    e.preventDefault()
    if (!editBranchForm.name.trim()) return setError('Branch name is required')
    setSavingBranch(true)
    setError('')
    try {
      await updateBranch(branchId, editBranchForm)
      notify('Branch updated', 'success')
      setEditingBranchId(null)
      await loadSettings()
    } catch (err) {
      setError(err.message || 'Failed to update branch')
    } finally {
      setSavingBranch(false)
    }
  }

  const handleDeactivateBranch = async (branch) => {
    const confirmed = await requestAppConfirmation({
      title: `Deactivate "${branch.name}"?`,
      warning: 'This takes effect at once. A branch that still holds stock or has transfers on the way cannot be deactivated. Move its staff to another branch first.',
      confirmText: 'Deactivate branch',
    })
    if (!confirmed) return

    setError('')
    try {
      await deactivateBranch(branch.id)
      notify('Branch deactivated', 'info')
      await loadSettings()
    } catch (err) {
      setError(err.message || 'Failed to deactivate branch')
    }
  }

  const availableGroups = getAvailableSettingsGroups({ isAdmin })
  const [requestedGroup, setRequestedGroup] = useState(() => (
    settingsGroupFromHash(typeof window !== 'undefined' ? window.location.hash : '') || DEFAULT_SETTINGS_GROUP
  ))
  const activeGroup = resolveSettingsGroup(requestedGroup, availableGroups)
  const activeGroupInfo = availableGroups.find((group) => group.id === activeGroup) || availableGroups[0]

  useEffect(() => {
    const openFromHash = () => {
      const hash = window.location.hash
      const group = settingsGroupFromHash(hash)
      if (group) setRequestedGroup(group)
      const anchorId = hash.replace(/^#/, '')
      if (anchorId) {
        window.setTimeout(() => document.getElementById(anchorId)?.scrollIntoView?.({ block: 'start' }), 0)
      }
    }
    openFromHash()
    window.addEventListener('hashchange', openFromHash)
    return () => window.removeEventListener('hashchange', openFromHash)
  }, [loading])

  if (loading) {
    return (
      <div className="settings-page">
        <div className="page-header">
          <h1>Loading settings...</h1>
        </div>
      </div>
    )
  }

  return (
    <div className="settings-page">
      <div className="page-header">
        <h1>Settings</h1>
        <p>Manage facility branding, operations, staff access, and integrations</p>
      </div>

      {error && <div className="settings-alert">{error}</div>}

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {availableGroups.map((group) => (
            <button
              key={group.id}
              type="button"
              className={`settings-nav-item${group.id === activeGroup ? ' active' : ''}`}
              aria-current={group.id === activeGroup ? 'page' : undefined}
              onClick={() => setRequestedGroup(group.id)}
            >
              {group.label}
            </button>
          ))}
        </nav>
        <div className="settings-content">
          <div className="settings-section-head">
            <h2>{activeGroupInfo.label}</h2>
            <p>{activeGroupInfo.description}</p>
          </div>
      <div className="settings-grid" data-group={activeGroup}>
        <div className="settings-card settings-card--row sg-facility">
          <div className="card-icon">
            <Building size={24} />
          </div>
          <h3>Facility Branding</h3>
          <form className="settings-form settings-form--grid" onSubmit={handleSave}>
            <input
              placeholder="Facility name"
              value={formData.pharmacyName}
              onChange={(event) =>
                setFormData({ ...formData, pharmacyName: event.target.value })
              }
              disabled={!isAdmin}
            />
            <label className="settings-field">
              <span>Facility type</span>
              <select
                value={formData.facilityType}
                onChange={(event) => setFormData({ ...formData, facilityType: event.target.value })}
                disabled={!isAdmin}
              >
                <option value="">Select facility type</option>
                {FACILITY_TYPE_OPTIONS.map((facilityType) => (
                  <option key={facilityType} value={facilityType}>{facilityType}</option>
                ))}
              </select>
            </label>
            <input
              placeholder="Phone"
              value={formData.phone}
              onChange={(event) => setFormData({ ...formData, phone: event.target.value })}
              disabled={!isAdmin}
            />
            <input
              placeholder="Email"
              value={formData.email}
              onChange={(event) => setFormData({ ...formData, email: event.target.value })}
              disabled={!isAdmin}
            />
            <input
              placeholder="Website"
              value={formData.website}
              onChange={(event) => setFormData({ ...formData, website: event.target.value })}
              disabled={!isAdmin}
            />
            <input
              placeholder="Address"
              value={formData.address}
              onChange={(event) =>
                setFormData({ ...formData, address: event.target.value })
              }
              disabled={!isAdmin}
            />
            <div className="settings-form-row">
              <input
                placeholder="City"
                value={formData.city}
                onChange={(event) => setFormData({ ...formData, city: event.target.value })}
                disabled={!isAdmin}
              />
              <GhanaRegionSelect
                value={formData.region}
                onChange={(event) => setFormData({ ...formData, region: event.target.value })}
                disabled={!isAdmin}
              />
            </div>
            <div className="settings-form-row">
              <input
                placeholder="Facility slogan"
                value={formData.slogan}
                onChange={(event) =>
                  setFormData({ ...formData, slogan: event.target.value })
                }
                disabled={!isAdmin}
                maxLength={120}
              />
              <input
                placeholder="License number"
                value={formData.licenseNumber}
                onChange={(event) =>
                  setFormData({ ...formData, licenseNumber: event.target.value })
                }
                disabled={!isAdmin}
              />
            </div>
            {/* ✅ NHIS PHARMACY LEVEL PATCH START */}
            {!isHospitalOrganization && (
              <label className="settings-field">
                <span>Pharmacy medicine level</span>
                <select
                  value={formData.pharmacyLevel}
                  onChange={(event) => setFormData({ ...formData, pharmacyLevel: event.target.value })}
                  disabled={!isAdmin}
                >
                  <option value="">Level not configured</option>
                  {PHARMACY_LEVELS.map((level) => (
                    <option key={level.value} value={level.value}>{level.label}</option>
                  ))}
                </select>
              </label>
            )}
            {/* ✅ NHIS PHARMACY LEVEL PATCH END */}
            <label className="settings-field">
              <span>Currency</span>
              <input
                placeholder="Currency"
                value={formData.currency}
                onChange={(event) =>
                  setFormData({ ...formData, currency: event.target.value })
                }
                disabled={!isAdmin}
              />
            </label>
            <div className="logo-upload-field">
              {formData.logoUrl && (
                <img src={formData.logoUrl} alt="Facility logo preview" className="settings-logo-preview" />
              )}
              <label htmlFor="pharmacyLogo">Facility logo</label>
              <input
                id="pharmacyLogo"
                type="file"
                accept="image/*"
                onChange={handleLogoChange}
                disabled={!isAdmin}
              />
              {isAdmin && formData.logoUrl && (
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setFormData({ ...formData, logoUrl: '' })}
                >
                  Remove Logo
                </button>
              )}
            </div>
            <div className="settings-form-row">
              <label className="settings-field">
                <span>Tax rate (%)</span>
                <input
                  type="number"
                  step="0.01"
                  placeholder="0"
                  value={formData.taxRate}
                  onChange={(event) =>
                    setFormData({ ...formData, taxRate: event.target.value })
                  }
                  disabled={!isAdmin}
                />
              </label>
              <label className="settings-field">
                <span>Default markup (%)</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="0"
                  value={formData.defaultMarkupPercent}
                  onChange={(event) =>
                    setFormData({
                      ...formData,
                      defaultMarkupPercent: event.target.value,
                    })
                  }
                  disabled={!isAdmin}
                />
              </label>
            </div>
            <div className="settings-form-row">
              <label className="settings-field">
                <span>Low stock threshold</span>
                <input
                  type="number"
                  placeholder="10"
                  value={formData.lowStockThreshold}
                  onChange={(event) =>
                    setFormData({
                      ...formData,
                      lowStockThreshold: event.target.value,
                    })
                  }
                  disabled={!isAdmin}
                />
              </label>
              <label className="settings-field">
                <span>Expiry alert days</span>
                <input
                  type="number"
                  placeholder="30"
                  value={formData.expiryAlertDays}
                  onChange={(event) =>
                    setFormData({ ...formData, expiryAlertDays: event.target.value })
                  }
                  disabled={!isAdmin}
                />
              </label>
            </div>
            <div className="settings-card-inline">
              <div className="settings-privileges-heading">
                <strong>NHIS Inventory</strong>
                <span>Choose whether medicines actually served through NHIS claims consume normal facility inventory.</span>
              </div>
              <label className="settings-checkbox-label">
                <input
                  type="checkbox"
                  checked={formData.nhisDeductInventoryOnServe}
                  onChange={(event) => setFormData({ ...formData, nhisDeductInventoryOnServe: event.target.checked })}
                  disabled={!isAdmin}
                />
                Deduct NHIS medicines from stock when served
              </label>
              <p className="settings-helper">
                {formData.nhisDeductInventoryOnServe
                  ? 'NHIS dispensing is linked to inventory. Only serving a claim deducts stock — prescribing, saving, scrubbing, and exporting do not.'
                  : 'NHIS dispensing is currently not linked to inventory. Prescribing or adding a medicine to a claim never deducts stock.'}
              </p>
            </div>
            <div className="settings-card-inline">
              <div className="settings-privileges-heading">
                <strong>NHIS Patient Return Alert</strong>
                <span>Warn staff when an NHIS patient returns within the selected window.</span>
              </div>
              <label className="settings-checkbox-label">
                <input
                  type="checkbox"
                  checked={formData.nhisReturnAlertEnabled}
                  onChange={(event) => setFormData({ ...formData, nhisReturnAlertEnabled: event.target.checked })}
                  disabled={!isAdmin}
                />
                Enable 24-hour patient return alert
              </label>
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>Alert window</span>
                  <select
                    value={formData.nhisReturnAlertWindowHours}
                    onChange={(event) => setFormData({ ...formData, nhisReturnAlertWindowHours: Number(event.target.value) })}
                    disabled={!isAdmin || !formData.nhisReturnAlertEnabled}
                  >
                    <option value={6}>6 hours</option>
                    <option value={12}>12 hours</option>
                    <option value={24}>24 hours</option>
                    <option value={48}>48 hours</option>
                  </select>
                </label>
                <label className="settings-checkbox-label settings-checkbox-label--inline">
                  <input
                    type="checkbox"
                    checked={formData.nhisReturnAlertRequireReason}
                    onChange={(event) => setFormData({ ...formData, nhisReturnAlertRequireReason: event.target.checked })}
                    disabled={!isAdmin || !formData.nhisReturnAlertEnabled}
                  />
                  Require reason before continuing
                </label>
              </div>
              <div className="settings-roles-group">
                <p className="settings-helper">Roles allowed to continue after verification</p>
                <div className="settings-role-options">
                  {NHIS_RETURN_ALERT_ROLE_OPTIONS.map(([value, label]) => (
                    <label className="settings-checkbox-label" key={value}>
                      <input
                        type="checkbox"
                        checked={(formData.nhisReturnAlertAllowedRoles || []).includes(value)}
                        onChange={(event) => {
                          const existing = formData.nhisReturnAlertAllowedRoles || []
                          const nextRoles = event.target.checked
                            ? [...new Set([...existing, value])]
                            : existing.filter((roleValue) => roleValue !== value)
                          setFormData({ ...formData, nhisReturnAlertAllowedRoles: nextRoles })
                        }}
                        disabled={!isAdmin || !formData.nhisReturnAlertEnabled}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <textarea
              placeholder="Receipt footer message (optional)"
              value={formData.receiptFooter}
              onChange={(event) =>
                setFormData({ ...formData, receiptFooter: event.target.value })
              }
              disabled={!isAdmin}
              rows={3}
              style={{ resize: 'vertical', fontFamily: 'inherit' }}
            />
            <textarea
              placeholder="Report footer message (optional)"
              value={formData.reportFooter}
              onChange={(event) =>
                setFormData({ ...formData, reportFooter: event.target.value })
              }
              disabled={!isAdmin}
              rows={3}
              style={{ resize: 'vertical', fontFamily: 'inherit' }}
            />
            <textarea
              placeholder="Custom document header text (optional)"
              value={formData.customHeader}
              onChange={(event) =>
                setFormData({ ...formData, customHeader: event.target.value })
              }
              disabled={!isAdmin}
              rows={2}
              style={{ resize: 'vertical', fontFamily: 'inherit' }}
            />
            <label className="settings-field">
              <span>Report template</span>
              <select
                value={formData.reportTemplate}
                onChange={(event) => setFormData({ ...formData, reportTemplate: event.target.value })}
                disabled={!isAdmin}
              >
                <option value="standard">Standard</option>
                <option value="compact">Compact</option>
                <option value="letterhead">Letterhead</option>
              </select>
            </label>
            <div className="settings-form-row">
              <label className="settings-field">
                <span>Primary color</span>
                <input
                  type="color"
                  value={formData.themePrimaryColor}
                  onChange={(event) =>
                    setFormData({ ...formData, themePrimaryColor: event.target.value })
                  }
                  disabled={!isAdmin}
                />
              </label>
              <label className="settings-field">
                <span>Secondary color</span>
                <input
                  type="color"
                  value={formData.themeSecondaryColor}
                  onChange={(event) =>
                    setFormData({ ...formData, themeSecondaryColor: event.target.value })
                  }
                  disabled={!isAdmin}
                />
              </label>
              <label className="settings-field">
                <span>Accent color</span>
                <input
                  type="color"
                  value={formData.themeAccentColor}
                  onChange={(event) =>
                    setFormData({ ...formData, themeAccentColor: event.target.value })
                  }
                  disabled={!isAdmin}
                />
              </label>
            </div>
            {isAdmin && (
              <div className="settings-save-bar">
                <span>Save facility branding, document footers, and theme details.</span>
                <button className="btn btn-primary" type="submit" disabled={saving}>
                  {saving ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            )}
          </form>
        </div>

        <ClaimExportSetting />

        <FacilityNamePrivacySetting />

        {isAdmin && organization && (
          <div className="settings-card settings-card--row sg-facility">
            <div className="card-icon">
              <Globe size={24} />
            </div>
            <h3>Organization</h3>
            <div className="org-info">
              <div className="org-info-row">
                <span className="org-label">Organization Name:</span>
                <span className="org-value">{organization.name}</span>
              </div>
              <div className="org-info-row">
                <span className="org-label">Subdomain:</span>
                <span className="org-value">{organization.subdomain}.healthflow.app</span>
              </div>
              <div className="org-info-row">
                <span className="org-label">Status:</span>
                <span className={`org-status-badge ${organization.status}`}>
                  {organization.status === 'trial' && isTrialActive
                    ? `Trial (${daysUntilTrialExpires} days left)`
                    : organization.status === 'active' && isSubscriptionActive
                      ? 'Active Subscription'
                      : organization.status === 'suspended'
                        ? 'Suspended'
                        : organization.status === 'cancelled'
                          ? 'Cancelled'
                          : organization.status}
                </span>
              </div>
              <div className="org-info-row">
                <span className="org-label">Subscription Tier:</span>
                <span className="org-value">{formatSubscriptionTier(organization.subscription_tier)}</span>
              </div>
              {organization.license_number && (
                <div className="org-info-row">
                  <span className="org-label">License Number:</span>
                  <span className="org-value">{organization.license_number}</span>
                </div>
              )}
              {orgStats && (
                <>
                  <div className="org-divider"></div>
                  <h4 className="org-stats-title">Usage Statistics</h4>
                  <div className="org-stats-grid">
                    <div className="org-stat">
                      <span className="org-stat-value">{orgStats.totalUsers}</span>
                      <span className="org-stat-label">Users</span>
                    </div>
                    <div className="org-stat">
                      <span className="org-stat-value">{orgStats.totalDrugs}</span>
                      <span className="org-stat-label">Drugs</span>
                    </div>
                    <div className="org-stat">
                      <span className="org-stat-value">{orgStats.totalPatients}</span>
                      <span className="org-stat-label">Patients</span>
                    </div>
                    <div className="org-stat">
                      <span className="org-stat-value">{orgStats.totalSales}</span>
                      <span className="org-stat-label">Sales</span>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {isAdmin && (
          <div className="settings-card settings-card--row sg-branches">
            <div className="card-icon">
              <GitBranch size={24} />
            </div>
            <h3>Local Branch Server</h3>
            <p className="settings-note">
              Save the browser token used for protected local server API requests.
            </p>
            <form className="settings-form" onSubmit={handleSaveBranchToken}>
              <label className="settings-field">
                <span>Branch token</span>
                <input
                  type="password"
                  value={branchTokenForm}
                  onChange={(event) => setBranchTokenForm(event.target.value)}
                  placeholder="Paste the local branch token"
                  autoComplete="new-password"
                />
              </label>
              <div className="settings-save-bar">
                <span>Stored only in this browser as healthflow_branch_token.</span>
                <button className="btn btn-primary" type="submit">
                  Save Branch Token
                </button>
              </div>
            </form>
          </div>
        )}

        {isAdmin && (
          <div className="settings-card settings-card--full settings-backup-card sg-data">
            <div className="card-icon">
              <Database size={24} />
            </div>
            <h3>Data Backup & Recovery</h3>
            <p className="settings-note">
              Create a full local SQLite backup for offline recovery, then download it to an external drive or secure cloud folder.
            </p>
            <div className="backup-status-grid">
              <div>
                <span>Database</span>
                <strong>{databaseStatus?.ok ? 'Healthy' : databaseStatus ? 'Needs attention' : 'Not connected'}</strong>
              </div>
              <div>
                <span>Size</span>
                <strong>{formatBytes(databaseStatus?.estimatedSizeBytes || databaseStatus?.database?.sizeBytes)}</strong>
              </div>
              <div>
                <span>Backups</span>
                <strong>{databaseStatus?.backupCount ?? 0}</strong>
              </div>
              <div>
                <span>Latest</span>
                <strong>{latestBackup ? formatAppDateTime(latestBackup.modifiedAt) : '-'}</strong>
              </div>
            </div>

            <div className="backup-action-row">
              <button
                className="btn btn-outline"
                type="button"
                onClick={() => loadDatabaseStatus()}
                disabled={backupLoading}
              >
                <RefreshCcw size={16} />
                {backupLoading ? 'Checking...' : 'Check Status'}
              </button>
              <button
                className="btn btn-primary"
                type="button"
                onClick={handleCreateDatabaseBackup}
                disabled={backupCreating}
              >
                <Database size={16} />
                {backupCreating ? 'Creating...' : 'Backup Now'}
              </button>
              <button
                className="btn btn-outline"
                type="button"
                onClick={() => handleDownloadDatabaseBackup(latestBackup)}
                disabled={!latestBackup || Boolean(backupDownloading)}
              >
                <Download size={16} />
                {backupDownloading ? 'Downloading...' : 'Download Latest'}
              </button>
            </div>

            {latestBackups.length > 0 ? (
              <div className="backup-list">
                {latestBackups.map((backup) => {
                  const fileName = getBackupFileName(backup)
                  return (
                    <div className="backup-list-row" key={fileName}>
                      <div>
                        <strong>{fileName}</strong>
                        <span>{formatBytes(backup.sizeBytes)} - {formatAppDateTime(backup.modifiedAt)}</span>
                      </div>
                      <button
                        className="btn btn-outline"
                        type="button"
                        onClick={() => handleDownloadDatabaseBackup(backup)}
                        disabled={backupDownloading === fileName}
                      >
                        <Download size={14} />
                        Save
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="backup-empty-state">No local backups found yet.</div>
            )}

            <p className="settings-helper">
              Recovery file: local-branch-server/data/healthflow-branch.sqlite. Restore by stopping the branch server, replacing the SQLite file with a trusted backup, then starting the server again.
            </p>

            <div className="online-backup-section">
              <div className="online-backup-header">
                <div>
                  <h4>Online Cloud Backup</h4>
                  <p className="settings-note">
                    Create an admin-only facility snapshot in private HealthFlow Cloud Storage for online-only users.
                    A backup is also made automatically every night (about 2 AM), and the last 7 nightly backups are kept.
                  </p>
                </div>
                <span className="online-backup-count">
                  {onlineBackups.length} saved
                </span>
              </div>

              <div className="backup-status-grid">
                <div>
                  <span>Storage</span>
                  <strong>HealthFlow Cloud</strong>
                </div>
                <div>
                  <span>Latest</span>
                  <strong>{latestOnlineBackup ? formatAppDateTime(latestOnlineBackup.createdAt || latestOnlineBackup.updatedAt) : '-'}</strong>
                </div>
                <div>
                  <span>Last automatic</span>
                  <strong>{latestAutomaticBackup ? formatAppDateTime(latestAutomaticBackup.createdAt || latestAutomaticBackup.updatedAt) : 'Not yet'}</strong>
                </div>
                <div>
                  <span>Access</span>
                  <strong>Admin only</strong>
                </div>
              </div>

              {automaticBackupStatus && (
                <div className="backup-auto-warning" role="status">{automaticBackupStatus}</div>
              )}

              <div className="backup-action-row">
                <button
                  className="btn btn-outline"
                  type="button"
                  onClick={() => loadOnlineBackups()}
                  disabled={onlineBackupLoading}
                >
                  <RefreshCcw size={16} />
                  {onlineBackupLoading ? 'Checking...' : 'Check Online'}
                </button>
                <button
                  className="btn btn-primary"
                  type="button"
                  onClick={handleCreateOnlineBackup}
                  disabled={onlineBackupCreating}
                >
                  <Database size={16} />
                  {onlineBackupCreating
                    ? (onlineBackupProgress
                      ? `Backing up... ${onlineBackupProgress.tablesDone}/${onlineBackupProgress.tablesTotal} tables`
                      : 'Creating...')
                    : 'Backup Online'}
                </button>
                <button
                  className="btn btn-outline"
                  type="button"
                  onClick={() => handleDownloadOnlineBackup(latestOnlineBackup)}
                  disabled={!latestOnlineBackup || Boolean(onlineBackupDownloading)}
                >
                  <Download size={16} />
                  {onlineBackupDownloading ? 'Downloading...' : 'Download Online'}
                </button>
              </div>

              {onlineBackups.length > 0 ? (
                <div className="backup-list">
                  {onlineBackups.map((backup) => {
                    const fileName = getBackupFileName(backup)
                    return (
                      <div className="backup-list-row" key={backup.path || fileName}>
                        <div>
                          <strong>{fileName}</strong>
                          <span>
                            {backup.kind === 'automatic' ? 'Automatic' : 'Manual'} - {formatBytes(backup.sizeBytes)} - {formatAppDateTime(backup.createdAt || backup.updatedAt)}
                          </span>
                        </div>
                        <button
                          className="btn btn-outline"
                          type="button"
                          onClick={() => handleDownloadOnlineBackup(backup)}
                          disabled={onlineBackupDownloading === fileName}
                        >
                          <Download size={14} />
                          {backup.isSet ? 'Save (zip)' : 'Save'}
                        </button>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="backup-empty-state">No online backups found yet.</div>
              )}

              <p className="settings-helper">
                Online backups are stored privately under facility-backups/&lt;organization-id&gt;/ and downloaded through short-lived signed links.
              </p>
            </div>
          </div>
        )}

        {isAdmin && (
          <div className="settings-card settings-card--full settings-payment-card sg-integrations">
            <div className="card-icon">
              <CreditCard size={24} />
            </div>
            <div className="online-payment-header">
              <div>
                <h3>Online Payments</h3>
                <p className="settings-note">
                  Configure facility-level checkout providers. Hubtel is primary for Mobile Money; Paystack is the fallback provider.
                </p>
              </div>
              <span className={`online-payment-state ${paymentSettingsForm.enabled ? 'enabled' : 'disabled'}`}>
                {paymentSettingsForm.enabled ? 'Enabled' : 'Disabled'}
              </span>
            </div>

            <form className="settings-form" onSubmit={handleSavePaymentSettings}>
              <div className="payment-settings-toolbar">
                <label className="settings-checkbox-label">
                  <input
                    type="checkbox"
                    checked={paymentSettingsForm.enabled}
                    onChange={(event) =>
                      setPaymentSettingsForm({ ...paymentSettingsForm, enabled: event.target.checked })
                    }
                    disabled={paymentSettingsSaving}
                  />
                  Enable online payments
                </label>
                <label className="settings-field">
                  <span>Default provider</span>
                  <select
                    value={paymentSettingsForm.defaultProvider}
                    onChange={(event) =>
                      setPaymentSettingsForm({ ...paymentSettingsForm, defaultProvider: event.target.value })
                    }
                    disabled={paymentSettingsSaving}
                  >
                    <option value="hubtel">Hubtel</option>
                    <option value="paystack">Paystack</option>
                  </select>
                </label>
              </div>

              <div className="payment-provider-grid">
                <section className="payment-provider-box payment-provider-box-primary">
                  <div className="payment-provider-title">
                    <strong>Hubtel</strong>
                    <span>Primary Mobile Money</span>
                  </div>
                  <label className="settings-field">
                    <span>Client ID</span>
                    <input
                      value={paymentSettingsForm.hubtel.clientId}
                      onChange={(event) => updatePaymentProviderForm('hubtel', 'clientId', event.target.value)}
                      placeholder="Hubtel client ID"
                      disabled={paymentSettingsSaving}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Client secret</span>
                    <input
                      type="password"
                      value={paymentSettingsForm.hubtel.clientSecret}
                      onChange={(event) => updatePaymentProviderForm('hubtel', 'clientSecret', event.target.value)}
                      placeholder="Leave masked value to keep saved secret"
                      autoComplete="new-password"
                      disabled={paymentSettingsSaving}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Merchant account number (optional)</span>
                    <input
                      value={paymentSettingsForm.hubtel.merchantAccountNumber}
                      onChange={(event) => updatePaymentProviderForm('hubtel', 'merchantAccountNumber', event.target.value)}
                      placeholder="Hubtel merchant account, if issued"
                      disabled={paymentSettingsSaving}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Webhook secret</span>
                    <input
                      type="password"
                      value={paymentSettingsForm.hubtel.webhookSecret}
                      onChange={(event) => updatePaymentProviderForm('hubtel', 'webhookSecret', event.target.value)}
                      placeholder="Used to verify Hubtel callbacks"
                      autoComplete="new-password"
                      disabled={paymentSettingsSaving}
                    />
                  </label>
                </section>

                <section className="payment-provider-box">
                  <div className="payment-provider-title">
                    <strong>Paystack</strong>
                    <span>Fallback / Card</span>
                  </div>
                  <label className="settings-field">
                    <span>Public key</span>
                    <input
                      value={paymentSettingsForm.paystack.publicKey}
                      onChange={(event) => updatePaymentProviderForm('paystack', 'publicKey', event.target.value)}
                      placeholder="Paystack public key"
                      disabled={paymentSettingsSaving}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Secret key</span>
                    <input
                      type="password"
                      value={paymentSettingsForm.paystack.secretKey}
                      onChange={(event) => updatePaymentProviderForm('paystack', 'secretKey', event.target.value)}
                      placeholder="Leave masked value to keep saved secret"
                      autoComplete="new-password"
                      disabled={paymentSettingsSaving}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Return URL</span>
                    <input
                      value={paymentSettingsForm.returnUrl}
                      onChange={(event) =>
                        setPaymentSettingsForm({ ...paymentSettingsForm, returnUrl: event.target.value })
                      }
                      placeholder="Optional payment return URL"
                      disabled={paymentSettingsSaving}
                    />
                  </label>
                  <p className="settings-helper">
                    Provider credentials are saved at facility level and used automatically by permitted online POS users.
                  </p>
                </section>
              </div>

              <div className="settings-save-bar">
                <span>Cloud POS uses Hubtel first for Mobile Money. Local branch-server payments still work separately when available.</span>
                <div className="payment-settings-actions">
                  <button
                    className="btn btn-outline"
                    type="button"
                    onClick={() => loadPaymentSettings()}
                    disabled={paymentSettingsLoading || paymentSettingsSaving}
                  >
                    <RefreshCcw size={16} />
                    {paymentSettingsLoading ? 'Checking...' : 'Refresh'}
                  </button>
                  <button className="btn btn-primary" type="submit" disabled={paymentSettingsSaving}>
                    {paymentSettingsSaving ? 'Saving...' : 'Save Online Payments'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}

        {isAdmin && organization?.can_use_nhis && (
          <div className="settings-card settings-card--full sg-integrations">
            <div className="card-icon">
              <KeyRound size={24} />
            </div>
            <h3>NHIA API</h3>
            <p className="settings-note">
              Store the NHIA/CLAIM-it issued API details for CCC/CC generation and direct claim submission.
            </p>
            <form className="settings-form" onSubmit={handleSaveNhiaApi}>
              {/* ── 1. Enable & Integration mode ── */}
              <label className="settings-checkbox-label">
                <input
                  type="checkbox"
                  checked={Boolean(nhiaApiForm.directApiEnabled)}
                  onChange={(event) => handleDirectNhiaToggle(event.target.checked)}
                />
                Enable NHIA integration
              </label>
              <p className="settings-note">
                Direct NHIA integration depends on approved NHIA/CLAIM-it credentials.
              </p>
              <label className="settings-field">
                <span>Integration mode</span>
                <select
                  value={nhiaApiForm.integrationMode}
                  onChange={(event) => handleNhiaIntegrationModeChange(event.target.value)}
                >
                  <option value="claimit_export">CLAIM-it CXF Export (offline batch only)</option>
                  <option value="claimit_assisted">CLAIM-it Assisted Submission</option>
                  <option value="claimit_bridge">CLAIM-it Local Bridge API</option>
                  <option value="direct_nhia_api">Direct NHIA API (future)</option>
                </select>
                <p className="settings-helper">How HealthFlow connects to NHIA. Use CLAIM-it CXF Export to prepare offline batch files.</p>
              </label>

              {/* ── 2. API connection (shown for all modes that need a URL) ── */}
              {nhiaApiForm.integrationMode !== 'claimit_export' && (
                <>
                  <label className="settings-field">
                    <span>API environment</span>
                    <select
                      value={nhiaApiForm.apiEnvironment}
                      onChange={(event) => updateNhiaApiForm('apiEnvironment', event.target.value)}
                    >
                      <option value="production">Production</option>
                      <option value="sandbox">Sandbox / Test</option>
                    </select>
                    <p className="settings-helper">Production for live claims; Sandbox for testing only.</p>
                  </label>
                  <p className="settings-note">
                    <strong>NHIA eligibility API</strong> — for CC/CCC code generation via member lookup (genCCC).
                  </p>
                  <label className="settings-field">
                    <span>NHIA API base URL</span>
                    <input
                      placeholder="NHIA API base URL (e.g. https://elig.nhia.gov.gh:5000)"
                      value={nhiaApiForm.apiBaseUrl}
                      onChange={(event) => updateNhiaApiForm('apiBaseUrl', event.target.value)}
                    />
                    <p className="settings-helper">Main NHIA eligibility server address, e.g. https://elig.nhia.gov.gh:5000.</p>
                  </label>
                  <div className="settings-form-row">
                    <label className="settings-field">
                      <span>Sandbox / test base URL</span>
                      <input
                        placeholder="Sandbox/Test base URL"
                        value={nhiaApiForm.sandboxBaseUrl}
                        onChange={(event) => updateNhiaApiForm('sandboxBaseUrl', event.target.value)}
                      />
                      <p className="settings-helper">Address used when the environment is Sandbox.</p>
                    </label>
                    <label className="settings-field">
                      <span>Production base URL</span>
                      <input
                        placeholder="Production base URL"
                        value={nhiaApiForm.productionBaseUrl}
                        onChange={(event) => updateNhiaApiForm('productionBaseUrl', event.target.value)}
                      />
                      <p className="settings-helper">Address used when the environment is Production.</p>
                    </label>
                  </div>
                  <div className="settings-form-row">
                    <label className="settings-field">
                      <span>Member lookup / genCCC endpoint</span>
                      <input
                        placeholder="Member lookup / genCCC endpoint (e.g. /api/hmis/genCCC)"
                        value={nhiaApiForm.memberLookupEndpointPath}
                        onChange={(event) => updateNhiaApiForm('memberLookupEndpointPath', event.target.value)}
                      />
                      <p className="settings-helper">Path used to look up members and generate CC codes, e.g. /api/hmis/genCCC.</p>
                    </label>
                    <label className="settings-field">
                      <span>CC/CCC endpoint path</span>
                      <input
                        placeholder="CC/CCC endpoint path (leave blank — genCCC is used instead)"
                        value={nhiaApiForm.ccEndpointPath || nhiaApiForm.ccCodeEndpointPath}
                        onChange={(event) => {
                          updateNhiaApiForm('ccEndpointPath', event.target.value)
                          updateNhiaApiForm('ccCodeEndpointPath', event.target.value)
                        }}
                      />
                      <p className="settings-helper">Leave blank to use genCCC instead.</p>
                    </label>
                  </div>
                  <p className="settings-note">
                    <strong>CLAIM-it local software</strong> — for claim submission to the local CLAIM-it desktop app.
                  </p>
                  <label className="settings-field">
                    <span>CLAIM-it local submit base URL</span>
                    <input
                      placeholder="CLAIM-it local submit base URL (e.g. http://localhost:31719/json-api)"
                      value={nhiaApiForm.claimitSubmitBaseUrl || ''}
                      onChange={(event) => updateNhiaApiForm('claimitSubmitBaseUrl', event.target.value)}
                    />
                    <p className="settings-helper">Address of the CLAIM-it desktop app on this network, e.g. http://localhost:31719/json-api.</p>
                  </label>
                  <div className="settings-form-row">
                    <label className="settings-field">
                      <span>Claim submit endpoint path</span>
                      <input
                        placeholder="Claim submit endpoint path (e.g. /claims)"
                        value={nhiaApiForm.claimEndpointPath}
                        onChange={(event) => updateNhiaApiForm('claimEndpointPath', event.target.value)}
                      />
                      <p className="settings-helper">Path used to submit claims, e.g. /claims.</p>
                    </label>
                    <label className="settings-field">
                      <span>Claim validation endpoint path</span>
                      <input
                        placeholder="Claim validation endpoint path"
                        value={nhiaApiForm.claimValidationEndpointPath}
                        onChange={(event) => updateNhiaApiForm('claimValidationEndpointPath', event.target.value)}
                      />
                      <p className="settings-helper">Path used to validate a claim before submitting.</p>
                    </label>
                  </div>
                  <div className="settings-form-row">
                    <label className="settings-field">
                      <span>Claim status endpoint path</span>
                      <input
                        placeholder="Claim status endpoint path"
                        value={nhiaApiForm.claimStatusEndpointPath}
                        onChange={(event) => updateNhiaApiForm('claimStatusEndpointPath', event.target.value)}
                      />
                      <p className="settings-helper">Path used to check the status of a submitted claim.</p>
                    </label>
                  </div>

                  {/* ── 3. Authentication ── */}
                  <p className="settings-note">
                    <strong>NHIA CCC credentials</strong> - used only for eligibility/member lookup and CC code generation.
                  </p>
                  <div className="settings-form-row">
                    <label className="settings-field">
                      <span>NHIA CCC API key</span>
                      <input
                        placeholder={nhiaCredentialState.hasApiKey ? 'Saved NHIA CCC API key - leave blank to keep existing' : 'NHIA CCC API key'}
                        type="password"
                        autoComplete="new-password"
                        value={nhiaApiForm.credentials.apiKey || ''}
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(event) => updateNhiaCredential('apiKey', event.target.value)}
                      />
                      <p className="settings-helper">
                        {nhiaCredentialState.hasApiKey ? 'NHIA CCC API Key Saved' : 'NHIA CCC API Key Not Saved'}
                      </p>
                    </label>
                    <label className="settings-field">
                      <span>NHIA CCC API secret</span>
                      <input
                        placeholder={nhiaCredentialState.hasApiSecret ? 'Saved NHIA CCC API secret - leave blank to keep existing' : 'NHIA CCC API secret'}
                        type="password"
                        autoComplete="new-password"
                        value={nhiaApiForm.credentials.apiSecret || ''}
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(event) => updateNhiaCredential('apiSecret', event.target.value)}
                      />
                      <p className="settings-helper">
                        {nhiaCredentialState.hasApiSecret ? 'NHIA CCC API Secret Saved' : 'NHIA CCC API Secret Not Saved'}
                      </p>
                    </label>
                  </div>
                  <div className="settings-form-row">
                    <label className="settings-field">
                      <span>NHIA API key header name</span>
                      <input
                        placeholder="NHIA API key header name"
                        value={nhiaApiForm.credentials.headerName || 'x-nhia-apikey'}
                        onChange={(event) => updateNhiaCredential('headerName', event.target.value)}
                      />
                      <p className="settings-helper">HTTP header that carries the NHIA CCC API key.</p>
                    </label>
                    <label className="settings-field">
                      <span>NHIA API secret header name</span>
                      <input
                        placeholder="NHIA API secret header name"
                        value={nhiaApiForm.credentials.secretHeaderName || 'x-nhia-apisecret'}
                        onChange={(event) => updateNhiaCredential('secretHeaderName', event.target.value)}
                      />
                      <p className="settings-helper">HTTP header that carries the NHIA CCC API secret.</p>
                    </label>
                  </div>
                  <p className="settings-note">
                    <strong>CLAIM-it submission credentials</strong> - used for /token and then Authorization on /claims.
                  </p>
                  <label className="settings-field">
                    <span>CLAIM-it authentication mode</span>
                    <select
                      value={nhiaApiForm.credentialMode}
                      onChange={(event) => updateNhiaApiForm('credentialMode', event.target.value)}
                    >
                      <option value="">CLAIM-it authentication mode</option>
                      <option value="claimit_token">CLAIM-it credentials (username + password)</option>
                      <option value="api_key">API key</option>
                      <option value="bearer_token">Bearer token</option>
                      <option value="oauth_client">OAuth / client token</option>
                      <option value="basic_auth">Basic auth (username / password)</option>
                      <option value="custom">Custom integration</option>
                    </select>
                    <p className="settings-helper">How HealthFlow signs in to CLAIM-it. CLAIM-it credentials (username + password) is the usual choice.</p>
                  </label>
                </>
              )}
              {/* Credential fields — only when a live integration mode is selected */}
              {nhiaApiForm.integrationMode !== 'claimit_export' && (
                <>
                  {nhiaApiForm.credentialMode === 'api_key' && (
                    <>
                      <div className="settings-form-row">
                        <label className="settings-field">
                          <span>API key</span>
                          <input
                            placeholder={nhiaCredentialState.hasApiKey ? 'Saved API key — leave blank to keep existing' : 'Enter API key'}
                            type="password"
                            autoComplete="new-password"
                            value={nhiaApiForm.credentials.apiKey || ''}
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) => updateNhiaCredential('apiKey', event.target.value)}
                          />
                          <p className="settings-helper">
                            {nhiaCredentialState.hasApiKey ? 'API Key Saved' : 'API Key Not Saved'}
                          </p>
                        </label>
                        <label className="settings-field">
                          <span>API key header name</span>
                          <input
                            placeholder="API key header name (e.g. x-nhia-apikey)"
                            value={nhiaApiForm.credentials.headerName || ''}
                            onChange={(event) => updateNhiaCredential('headerName', event.target.value)}
                          />
                          <p className="settings-helper">HTTP header that carries the API key.</p>
                        </label>
                      </div>
                      <div className="settings-form-row">
                        <label className="settings-field">
                          <span>API secret</span>
                          <input
                            placeholder={nhiaCredentialState.hasApiSecret ? 'Saved API secret — leave blank to keep existing' : 'Enter API secret'}
                            type="password"
                            autoComplete="new-password"
                            value={nhiaApiForm.credentials.apiSecret || ''}
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) => updateNhiaCredential('apiSecret', event.target.value)}
                          />
                          <p className="settings-helper">
                            {nhiaCredentialState.hasApiSecret ? 'API Secret Saved' : 'API Secret Not Saved'}
                          </p>
                        </label>
                        <label className="settings-field">
                          <span>Secret header name</span>
                          <input
                            placeholder="Secret header name (e.g. x-nhia-apisecret)"
                            value={nhiaApiForm.credentials.secretHeaderName || ''}
                            onChange={(event) => updateNhiaCredential('secretHeaderName', event.target.value)}
                          />
                          <p className="settings-helper">HTTP header that carries the API secret.</p>
                        </label>
                      </div>
                      <div className="settings-form-row">
                        <label className="settings-field">
                          <span>Username</span>
                          <input
                            placeholder={nhiaCredentialState.hasUsername ? 'Saved username - type to replace' : 'Username (optional)'}
                            type="password"
                            autoComplete="new-password"
                            value={nhiaApiForm.credentials.username || ''}
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) => updateNhiaCredential('username', event.target.value)}
                          />
                          <p className="settings-helper">Stored securely; type to replace.</p>
                        </label>
                        <label className="settings-field">
                          <span>Password</span>
                          <input
                            placeholder={nhiaCredentialState.hasPassword ? 'Saved password — leave blank to keep existing' : 'Password (optional)'}
                            type="password"
                            autoComplete="new-password"
                            value={nhiaApiForm.credentials.password || ''}
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) => updateNhiaCredential('password', event.target.value)}
                          />
                          <p className="settings-helper">Leave blank to keep the saved password.</p>
                        </label>
                      </div>
                    </>
                  )}
                  {nhiaApiForm.credentialMode === 'bearer_token' && (
                    <label className="settings-field">
                      <span>Bearer token</span>
                      <input
                        placeholder="Bearer token"
                        type="password"
                        autoComplete="new-password"
                        value={nhiaApiForm.credentials.apiKey || nhiaApiForm.credentials.token || ''}
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(event) => {
                          updateNhiaCredential('apiKey', event.target.value)
                          updateNhiaCredential('token', event.target.value)
                        }}
                      />
                      <p className="settings-helper">Stored securely and never shown again.</p>
                    </label>
                  )}
                  {nhiaApiForm.credentialMode === 'basic_auth' && (
                    <div className="settings-form-row">
                      <label className="settings-field">
                        <span>Username</span>
                        <input
                          placeholder={nhiaCredentialState.hasUsername ? 'Saved username - type to replace' : 'Username'}
                          type="password"
                          autoComplete="new-password"
                          value={nhiaApiForm.credentials.username || ''}
                          onFocus={(event) => event.currentTarget.select()}
                          onChange={(event) => updateNhiaCredential('username', event.target.value)}
                        />
                        <p className="settings-helper">Stored securely; type to replace.</p>
                      </label>
                      <label className="settings-field">
                        <span>Password</span>
                        <input
                          placeholder={nhiaCredentialState.hasPassword ? 'Saved password — leave blank to keep existing' : 'Password'}
                          type="password"
                          autoComplete="new-password"
                          value={nhiaApiForm.credentials.password || ''}
                          onFocus={(event) => event.currentTarget.select()}
                          onChange={(event) => updateNhiaCredential('password', event.target.value)}
                        />
                        <p className="settings-helper">Leave blank to keep the saved password.</p>
                      </label>
                    </div>
                  )}
                  {nhiaApiForm.credentialMode === 'claimit_token' && (
                    <>
                      <div className="settings-form-row">
                        <label className="settings-field">
                          <span>CLAIM-it username</span>
                          <input
                            placeholder={nhiaCredentialState.hasUsername ? 'Saved CLAIM-it username - type to replace' : 'CLAIM-it username'}
                            type="password"
                            autoComplete="new-password"
                            value={nhiaApiForm.credentials.username || ''}
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) => updateNhiaCredential('username', event.target.value)}
                          />
                          <p className="settings-helper">Your CLAIM-it login. Stored securely; type to replace.</p>
                        </label>
                        <label className="settings-field">
                          <span>CLAIM-it password</span>
                          <input
                            placeholder={nhiaCredentialState.hasPassword ? 'Saved password — leave blank to keep existing' : 'CLAIM-it password'}
                            type="password"
                            autoComplete="new-password"
                            value={nhiaApiForm.credentials.password || ''}
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) => updateNhiaCredential('password', event.target.value)}
                          />
                          <p className="settings-helper">Leave blank to keep the saved password.</p>
                        </label>
                      </div>
                      <label className="settings-field">
                        <span>Token endpoint path</span>
                        <input
                          placeholder="Token endpoint path (/token)"
                          value={nhiaApiForm.credentials.tokenEndpointPath || ''}
                          onChange={(event) => updateNhiaCredential('tokenEndpointPath', event.target.value)}
                        />
                        <p className="settings-helper">Path used to obtain a login token, e.g. /token.</p>
                      </label>
                    </>
                  )}
                  {nhiaApiForm.credentialMode === 'oauth_client' && (
                    <>
                      <label className="settings-field">
                        <span>OAuth access token</span>
                        <input
                          placeholder="OAuth access token"
                          type="password"
                          autoComplete="new-password"
                          value={nhiaApiForm.credentials.token || nhiaApiForm.credentials.apiKey || ''}
                          onChange={(event) => {
                            updateNhiaCredential('token', event.target.value)
                            updateNhiaCredential('apiKey', event.target.value)
                          }}
                        />
                        <p className="settings-helper">Stored securely and never shown again.</p>
                      </label>
                      <div className="settings-form-row">
                        <label className="settings-field">
                          <span>Client ID</span>
                          <input
                            placeholder="Client ID"
                            value={nhiaApiForm.credentials.clientId || ''}
                            onChange={(event) => updateNhiaCredential('clientId', event.target.value)}
                          />
                          <p className="settings-helper">OAuth client identifier.</p>
                        </label>
                        <label className="settings-field">
                          <span>Client secret</span>
                          <input
                            placeholder="Client secret"
                            type="password"
                            autoComplete="new-password"
                            value={nhiaApiForm.credentials.clientSecret || ''}
                            onChange={(event) => updateNhiaCredential('clientSecret', event.target.value)}
                          />
                          <p className="settings-helper">OAuth client secret. Stored securely and never shown again.</p>
                        </label>
                      </div>
                    </>
                  )}
                  {nhiaApiForm.credentialMode === 'custom' && (
                    <label className="settings-field">
                      <span>Custom integration reference</span>
                      <input
                        placeholder="Custom integration reference"
                        value={nhiaApiForm.credentials.customIntegration || ''}
                        onChange={(event) => updateNhiaCredential('customIntegration', event.target.value)}
                      />
                      <p className="settings-helper">Reference supplied for a custom integration.</p>
                    </label>
                  )}
                </>
              )}

              {/* ── 4. Facility & provider details ── */}
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>Scheme name</span>
                  <input
                    placeholder="Scheme name"
                    value={nhiaApiForm.schemeName}
                    onChange={(event) => updateNhiaApiForm('schemeName', event.target.value)}
                  />
                  <p className="settings-helper">Insurance scheme name, e.g. NHIS.</p>
                </label>
                <label className="settings-field">
                  <span>Facility code</span>
                  <input
                    placeholder="Facility code"
                    value={nhiaApiForm.facilityCode}
                    onChange={(event) => updateNhiaApiForm('facilityCode', event.target.value)}
                  />
                  <p className="settings-helper">Code NHIA assigned to this facility.</p>
                </label>
              </div>
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>Provider number</span>
                  <input
                    placeholder="Provider number"
                    value={nhiaApiForm.providerNumber}
                    onChange={(event) => updateNhiaApiForm('providerNumber', event.target.value)}
                  />
                  <p className="settings-helper">Provider number on your NHIA accreditation.</p>
                </label>
                <label className="settings-field">
                  <span>Submitter ID</span>
                  <input
                    placeholder="Submitter ID"
                    value={nhiaApiForm.submitterId}
                    onChange={(event) => updateNhiaApiForm('submitterId', event.target.value)}
                  />
                  <p className="settings-helper">Identifier used when submitting claims.</p>
                </label>
              </div>
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>NeHFAMS HPN (Health Provider Number)</span>
                  <input
                    placeholder="NeHFAMS HPN"
                    value={nhiaApiForm.hpn}
                    onChange={(event) => updateNhiaApiForm('hpn', event.target.value)}
                  />
                  <p className="settings-helper">Health Provider Number from NeHFAMS, as shown on your accreditation.</p>
                </label>
                <label className="settings-field">
                  <span>NeHFAMS HP Code</span>
                  <input
                    placeholder="NeHFAMS HP Code"
                    value={nhiaApiForm.hpCode}
                    onChange={(event) => updateNhiaApiForm('hpCode', event.target.value)}
                  />
                  <p className="settings-helper">Health Provider code from NeHFAMS.</p>
                </label>
              </div>
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>Facility type</span>
                  <select
                    value={nhiaFacilityType}
                    onChange={(event) => updateNhiaFacilityType(event.target.value)}
                  >
                    {nhiaFacilityTypeOptions.map((facilityType) => (
                      <option key={facilityType} value={facilityType}>{facilityType}</option>
                    ))}
                  </select>
                  <p className="settings-helper">Type of facility, e.g. Community Pharmacy or Chemical Seller.</p>
                </label>
                {showNhiaPharmacyLevel && (
                  <label className="settings-field">
                    <span>Pharmacy medicine level</span>
                    <select
                      value={nhiaApiForm.pharmacyFacilityLevel}
                      onChange={(event) => updateNhiaApiForm('pharmacyFacilityLevel', event.target.value)}
                    >
                      <option value="">Pharmacy medicine level</option>
                      {isNhiaHospitalPharmacy ? (
                        <option value="HP">HP - Hospital Pharmacy</option>
                      ) : (
                        <>
                          <option value="P1">P1 - Full pharmacy / higher pharmacy service level</option>
                          <option value="P2">P2 - Restricted or lower pharmacy service level</option>
                          {nhiaFacilityType === 'Chemical Seller' && (
                            <option value="LCS">LCS - Licensed Chemical Seller</option>
                          )}
                        </>
                      )}
                    </select>
                    <p className="settings-helper">Pharmacy level on the accreditation (P1, P2, HP or LCS).</p>
                  </label>
                )}
              </div>
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>CLAIM-it credential code</span>
                  <input
                    placeholder="CLAIM-it credential code"
                    value={nhiaApiForm.credentialCode}
                    onChange={(event) => updateNhiaApiForm('credentialCode', event.target.value)}
                  />
                  <p className="settings-helper">Full accreditation code from CLAIM-it. The Effective Date below is read from it.</p>
                </label>
                <label className="settings-field">
                  <span>Provider level code</span>
                  <input
                    placeholder="Provider level code"
                    value={nhiaApiForm.providerLevelCode}
                    onChange={(event) => updateNhiaApiForm('providerLevelCode', event.target.value)}
                  />
                  <p className="settings-helper">Level code from the accreditation, e.g. D1 or A1.</p>
                </label>
              </div>
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>License number</span>
                  <input
                    placeholder="License number"
                    value={nhiaApiForm.licenseNumber}
                    onChange={(event) => updateNhiaApiForm('licenseNumber', event.target.value)}
                  />
                  <p className="settings-helper">Facility license number.</p>
                </label>
              </div>
              <NhiaAccreditationDatesFields
                credentialCode={nhiaApiForm.credentialCode}
                generatedDate={nhiaApiForm.accreditationDateGenerated}
                expiryDate={nhiaApiForm.accreditationExpiryDate}
                requireGenerated
                onCredentialCodeChange={(value) => updateNhiaApiForm('credentialCode', value)}
                onChange={(field, value) => updateNhiaApiForm(field, normalizeDateInputValue(value))}
              />
              {showNhiaProviderClassLevel && (
                <div className="settings-form-row">
                  <label className="settings-field">
                    <span>Hospital provider class / level</span>
                    <select
                      value={nhiaApiForm.providerClassLevel}
                      onChange={(event) => updateNhiaApiForm('providerClassLevel', event.target.value)}
                    >
                      <option value="">Hospital provider class / level</option>
                      {providerClassLevelOptionsWithCurrent.map((providerClassLevel) => (
                        <option key={providerClassLevel} value={providerClassLevel}>
                          {providerClassLevel}
                        </option>
                      ))}
                    </select>
                    <p className="settings-helper">Class of hospital provider, as accredited.</p>
                  </label>
                </div>
              )}
              {showNhiaProviderClassLevel && !nhiaProviderProfileValidation.valid && (
                <p className="settings-alert">{nhiaProviderProfileValidation.message}</p>
              )}
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>Provider type description</span>
                  <select
                    value={nhiaApiForm.providerTypeDescription}
                    onChange={(event) => updateNhiaApiForm('providerTypeDescription', event.target.value)}
                  >
                    <option value="">Provider type description</option>
                    {nhiaProviderTypeOptionsWithCurrent.map((profile) => (
                      <option key={profile.id} value={profile.displayName}>
                        {profile.displayName === 'Pharmacy' ? 'Community Pharmacy' : profile.displayName}
                      </option>
                    ))}
                  </select>
                  <p className="settings-helper">Type of provider as written on the accreditation.</p>
                </label>
                <label className="settings-field">
                  <span>Admission payment option</span>
                  <select
                    value={nhiaApiForm.admissionPaymentOption}
                    onChange={(event) => updateNhiaApiForm('admissionPaymentOption', event.target.value)}
                  >
                    <option value="nhis_pays_admission">NHIS pays admission</option>
                    <option value="patient_pays_admission">Patient pays admission</option>
                    <option value="not_applicable">Not applicable</option>
                  </select>
                  <p className="settings-helper">Who pays admission costs for inpatient claims.</p>
                </label>
              </div>
              {activeNhiaProviderProfile && (
                <p className="settings-helper">
                  Provider profile: {activeNhiaProviderProfile.claimScope}. Tariff set: {activeNhiaProviderProfile.defaultTariffFacilityGroup || 'configured separately'}.
                </p>
              )}

              {/* ── 5. Claims officer ── */}
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>Claims officer name</span>
                  <input
                    placeholder="Claims officer name"
                    value={nhiaApiForm.claimsOfficerName}
                    onChange={(event) => updateNhiaApiForm('claimsOfficerName', event.target.value)}
                  />
                  <p className="settings-helper">Name printed on claim forms as the claims officer.</p>
                </label>
                <div className="signature-upload-field">
                  {nhiaApiForm.claimsOfficerSignatureUrl && (
                    <img
                      src={nhiaApiForm.claimsOfficerSignatureUrl}
                      alt="Claims officer signature preview"
                      className="settings-signature-preview"
                    />
                  )}
                  <label htmlFor="nhiaSignature">Claims officer signature</label>
                  <input
                    id="nhiaSignature"
                    type="file"
                    accept="image/*"
                    onChange={handleNhiaSignatureChange}
                  />
                  {nhiaApiForm.claimsOfficerSignatureUrl && (
                    <button
                      className="btn btn-outline btn-sm"
                      type="button"
                      onClick={() => updateNhiaApiForm('claimsOfficerSignatureUrl', '')}
                    >
                      Remove signature
                    </button>
                  )}
                </div>
              </div>

              {/* ── 6. Advanced / submission options ── */}
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>Connection profile</span>
                  <select
                    value={nhiaApiForm.connectionProfile}
                    onChange={(event) => updateNhiaApiForm('connectionProfile', event.target.value)}
                  >
                    <option value="production_server">Production bridge server</option>
                    <option value="local_server">Local server</option>
                    <option value="lan_ip">LAN IP</option>
                  </select>
                  <p className="settings-helper">Where the CLAIM-it bridge runs. Production bridge for live use; local/LAN for branch-machine testing.</p>
                </label>
                <label className="settings-field">
                  <span>Validation mode</span>
                  <select
                    value={nhiaApiForm.validationMode}
                    onChange={(event) => updateNhiaApiForm('validationMode', event.target.value)}
                  >
                    <option value="validate_before_submit">Validate before submit</option>
                    <option value="submit_only">Submit without bridge validation</option>
                  </select>
                  <p className="settings-helper">Whether claims are validated through the bridge before they are submitted.</p>
                </label>
              </div>
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>CC/CCC entry mode</span>
                  <select
                    value={nhiaApiForm.claimControlMode}
                    onChange={(event) => updateNhiaApiForm('claimControlMode', event.target.value)}
                  >
                    <option value="manual">Manual CC/CCC entry</option>
                    <option value="direct_api">NHIA API — auto-generate via genCCC</option>
                    <option value="claimit_bridge">CLAIM-it Bridge CC/CCC</option>
                  </select>
                  <p className="settings-helper">How claim control codes are obtained: typed in, generated by NHIA, or from the CLAIM-it bridge.</p>
                </label>
                <label className="settings-field">
                  <span>Submission payload format</span>
                  <select
                    value={nhiaApiForm.exportFormat}
                    onChange={(event) => updateNhiaApiForm('exportFormat', event.target.value)}
                  >
                    <option value="json">Submit JSON payload</option>
                    <option value="xml">Submit XML payload</option>
                  </select>
                  <p className="settings-helper">Format of the payload sent on submission (JSON or XML).</p>
                </label>
              </div>
              <label className="settings-checkbox-label">
                <input
                  type="checkbox"
                  checked={nhiaApiForm.claimitValidationEnabled !== false}
                  onChange={(event) => updateNhiaApiForm('claimitValidationEnabled', event.target.checked)}
                />
                Allow CLAIM-it validation
              </label>
              <p className="settings-note">
                Production bridge mode uses a network-accessible CLAIM-it bridge; local server and LAN profiles are for branch-machine testing.
              </p>

              {/* ── 7. Metadata preview + Test buttons ── */}
              <div className="settings-note">
                <strong>CLAIM-it metadata preview</strong>
                <div>facilityName: {claimItPreview.facilityName || 'Not configured'}</div>
                <div>providerLevel: {claimItPreview.providerLevel || 'Not configured'}</div>
                <div>providerClass: {claimItPreview.providerClassLevel || 'Not configured'}</div>
                <div>facilityCode: {claimItPreview.facilityCode || 'Not configured'}</div>
                <div>providerNumber: {claimItPreview.providerID || 'Not configured'}</div>
                <div>submitterId: {nhiaApiForm.submitterId || 'Not configured'}</div>
                <div>credentialCode: {claimItPreview.credentialCode || 'Not configured'}</div>
              </div>
              <div className="settings-form-row">
                <button className="btn btn-outline btn-sm" type="button" onClick={handleTestNhiaConnection}>
                  Test CLAIM-it Connection
                </button>
                <button className="btn btn-outline btn-sm" type="button" onClick={handleValidateNhiaConfig}>
                  Validate NHIA Configuration
                </button>
              </div>
              <button className="btn btn-outline btn-sm" type="button" onClick={handlePreviewClaimItMetadata}>
                Preview CLAIM-it Metadata
              </button>
              <div className="settings-save-bar">
                <span>Leave secret fields blank to keep the saved values.</span>
                {(nhiaCredentialState.hasApiKey || nhiaCredentialState.hasApiSecret) && (
                  <button
                    className="btn btn-outline"
                    type="button"
                    onClick={handleRemoveNhiaApiCredentials}
                    disabled={removingNhiaCredentials || savingNhiaApi}
                  >
                    {removingNhiaCredentials ? 'Removing...' : 'Remove Saved Credentials'}
                  </button>
                )}
                <button className="btn btn-primary" type="submit" disabled={savingNhiaApi}>
                  {savingNhiaApi ? 'Saving...' : 'Save NHIA API'}
                </button>
              </div>
            </form>
          </div>
        )}

        {isAdmin && (
          <div className="settings-card settings-card--full branch-card sg-branches">
            <div className="card-icon">
              <Lock size={24} />
            </div>
            <div className="tls-settings-heading">
              <div>
                <h3>Facility LAN TLS</h3>
                <p className="settings-note">
                  HTTPS is required when staff use offline mode from multiple facility computers.
                </p>
              </div>
              <span className={`user-status-badge ${tlsStatus?.ready ? 'active' : 'inactive'}`}>
                TLS: {tlsStatus?.status || (tlsLoading ? 'Checking...' : 'Not Configured')}
              </span>
            </div>
            <form className="settings-form" onSubmit={handleSaveTlsSettings}>
              <div className="settings-form-row">
                <label className="settings-field">
                  <span>LAN server hostname</span>
                  <input
                    value={tlsForm.lanHostname}
                    onChange={(event) => setTlsForm({ ...tlsForm, lanHostname: event.target.value })}
                    placeholder="server-pc"
                  />
                </label>
                <label className="settings-field">
                  <span>LAN server IP</span>
                  <input
                    value={tlsForm.lanIp}
                    onChange={(event) => setTlsForm({ ...tlsForm, lanIp: event.target.value })}
                    placeholder="192.168.1.10"
                  />
                </label>
              </div>
              <label className="settings-field">
                <span>Certificate path</span>
                <input
                  value={tlsForm.certPath}
                  onChange={(event) => setTlsForm({ ...tlsForm, certPath: event.target.value })}
                  placeholder="C:\HealthFlowLocal\certs\server.crt"
                />
              </label>
              <label className="settings-field">
                <span>Private key path</span>
                <input
                  value={tlsForm.keyPath}
                  onChange={(event) => setTlsForm({ ...tlsForm, keyPath: event.target.value })}
                  placeholder="C:\HealthFlowLocal\certs\server.key"
                />
              </label>
              {tlsStatus?.ready ? (
                <p className="settings-note">
                  Ready: {tlsStatus.publicUrl || 'HTTPS is active on the configured LAN address.'}
                  {tlsStatus.certificateExpiresAt
                    ? ` Certificate expires ${formatAppDateTime(tlsStatus.certificateExpiresAt)}.`
                    : ''}
                </p>
              ) : (
                <div className="settings-alert">
                  {tlsStatus?.warning || 'TLS Not Configured. Multi-computer offline access requires a trusted TLS certificate.'}
                  {tlsStatus?.error ? ` ${tlsStatus.error}` : ''}
                </div>
              )}
              {tlsStatus?.restartRequired && (
                <p className="settings-note">Restart the Local Branch Server to apply these settings.</p>
              )}
              <div className="settings-form-row">
                <button className="btn btn-outline" type="button" onClick={() => loadTlsSettings()} disabled={tlsLoading}>
                  <RefreshCcw size={15} />
                  {tlsLoading ? 'Checking...' : 'Check TLS status'}
                </button>
                <button className="btn btn-primary" type="submit" disabled={tlsSaving}>
                  {tlsSaving ? 'Saving...' : 'Save TLS settings'}
                </button>
              </div>
            </form>
            <div className="tls-deployment-actions">
              <button
                className="btn btn-outline"
                type="button"
                onClick={handleDownloadWorkstationBundle}
                disabled={!deploymentStatus?.workstationBundleReady || Boolean(deploymentAction)}
              >
                <Download size={15} />
                {deploymentAction === 'download' ? 'Downloading...' : 'Connect This Computer'}
              </button>
              <button
                className="btn btn-outline"
                type="button"
                onClick={handleRenewTlsCertificate}
                disabled={!tlsStatus?.ready || Boolean(deploymentAction)}
              >
                <RefreshCcw size={15} />
                {deploymentAction === 'renew' ? 'Starting...' : 'Renew Certificate'}
              </button>
            </div>
            <div className="tls-completion-checks">
              {Object.entries(deploymentStatus?.completionChecks || {}).map(([key, passed]) => (
                <span key={key} className={`user-status-badge ${passed ? 'active' : 'inactive'}`}>
                  {key.replace(/([A-Z])/g, ' $1')}: {passed ? 'Ready' : 'Needs attention'}
                </span>
              ))}
            </div>
            <div className="offline-audit-header">
              <h4>Connected workstations</h4>
              <small>{deploymentStatus?.workstations?.length || 0} enrolled</small>
            </div>
            <div className="offline-audit-list">
              {(deploymentStatus?.workstations || []).map((workstation) => (
                <div key={workstation.id} className="tls-workstation-row">
                  <div>
                    <strong>{workstation.computer_name}</strong>
                    <small>
                      Last seen {formatAppDateTime(workstation.last_seen_at)}
                      {workstation.ip_address ? ` · ${workstation.ip_address}` : ''}
                    </small>
                  </div>
                  <span className={`user-status-badge ${workstation.status === 'active' ? 'active' : 'inactive'}`}>
                    {workstation.status}
                  </span>
                  {workstation.status === 'active' && (
                    <button
                      className="btn btn-outline btn-sm"
                      type="button"
                      onClick={() => handleRevokeWorkstation(workstation)}
                      disabled={Boolean(deploymentAction)}
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
              {!deploymentStatus?.workstations?.length && (
                <p className="muted">No workstations have enrolled yet.</p>
              )}
            </div>
          </div>
        )}

        {isAdmin && (
          <div className="settings-card settings-card--full branch-card sg-branches">
            <div className="card-icon">
              <GitBranch size={24} />
            </div>
            <h3>Branch Locations</h3>
            <p className="settings-note">
              Manage all physical locations. Staff can be assigned to a specific branch at onboarding.
            </p>
            <div className="branch-list">
              {branches.map((br) => (
                <div key={br.id} className={`branch-row${!br.is_active ? ' branch-inactive' : ''}`}>
                  {editingBranchId === br.id ? (
                    <form onSubmit={(e) => handleSaveBranch(e, br.id)} className="branch-edit-form">
                      <div className="settings-form-row">
                        <input
                          placeholder="Branch name *"
                          value={editBranchForm.name}
                          onChange={(e) => setEditBranchForm({ ...editBranchForm, name: e.target.value })}
                          required
                        />
                        <input
                          placeholder="Code (e.g. EAST)"
                          value={editBranchForm.code}
                          onChange={(e) => setEditBranchForm({ ...editBranchForm, code: e.target.value })}
                        />
                      </div>
                      <div className="settings-form-row">
                        <input
                          placeholder="Phone"
                          value={editBranchForm.phone}
                          onChange={(e) => setEditBranchForm({ ...editBranchForm, phone: e.target.value })}
                        />
                        <input
                          type="email"
                          placeholder="Email"
                          value={editBranchForm.email}
                          onChange={(e) => setEditBranchForm({ ...editBranchForm, email: e.target.value })}
                        />
                      </div>
                      <input
                        placeholder="Address"
                        value={editBranchForm.address}
                        onChange={(e) => setEditBranchForm({ ...editBranchForm, address: e.target.value })}
                      />
                      <div className="settings-form-row">
                        <input
                          placeholder="City"
                          value={editBranchForm.city}
                          onChange={(e) => setEditBranchForm({ ...editBranchForm, city: e.target.value })}
                        />
                        <GhanaRegionSelect
                          value={editBranchForm.region}
                          onChange={(e) => setEditBranchForm({ ...editBranchForm, region: e.target.value })}
                        />
                      </div>
                      <div className="branch-form-actions">
                        <button type="submit" className="btn btn-primary btn-sm" disabled={savingBranch}>
                          {savingBranch ? 'Saving...' : 'Save'}
                        </button>
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditingBranchId(null)}>
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="branch-info">
                      <div className="branch-header">
                        <span className="branch-name">{br.name}</span>
                        {br.is_main && <span className="branch-badge-main">Main</span>}
                        {!br.is_active && <span className="branch-badge-inactive">Inactive</span>}
                      </div>
                      {(br.code || br.city) && (
                        <div className="branch-meta">
                          {br.code && <span>Code: {br.code}</span>}
                          {br.city && <span>{br.city}{br.region ? `, ${br.region}` : ''}</span>}
                        </div>
                      )}
                      <div className="branch-actions">
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => openEditBranch(br)}>
                          Edit
                        </button>
                        {!br.is_main && br.is_active && (
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => handleDeactivateBranch(br)}
                          >
                            Deactivate
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
              {branches.length === 0 && <p className="branch-empty">No branches yet.</p>}
            </div>

            {!canUseMultiBranch && activeBranches.length >= 1 && (
              <p className="settings-note">
                Multi-branch is locked for this pharmacy. The main branch can be managed, but
                new branches require the Multi-branch module.
              </p>
            )}

            {showBranchForm ? (
              <form className="settings-form branch-add-form" onSubmit={handleCreateBranch}>
                <div className="settings-form-row">
                  <input
                    placeholder="Branch name *"
                    value={branchForm.name}
                    onChange={(e) => setBranchForm({ ...branchForm, name: e.target.value })}
                    required
                    disabled={creatingBranch}
                  />
                  <input
                    placeholder="Code (e.g. EAST)"
                    value={branchForm.code}
                    onChange={(e) => setBranchForm({ ...branchForm, code: e.target.value })}
                    disabled={creatingBranch}
                  />
                </div>
                <div className="settings-form-row">
                  <input
                    placeholder="Phone"
                    value={branchForm.phone}
                    onChange={(e) => setBranchForm({ ...branchForm, phone: e.target.value })}
                    disabled={creatingBranch}
                  />
                  <input
                    type="email"
                    placeholder="Email"
                    value={branchForm.email}
                    onChange={(e) => setBranchForm({ ...branchForm, email: e.target.value })}
                    disabled={creatingBranch}
                  />
                </div>
                <input
                  placeholder="Address"
                  value={branchForm.address}
                  onChange={(e) => setBranchForm({ ...branchForm, address: e.target.value })}
                  disabled={creatingBranch}
                />
                <div className="settings-form-row">
                  <input
                    placeholder="City"
                    value={branchForm.city}
                    onChange={(e) => setBranchForm({ ...branchForm, city: e.target.value })}
                    disabled={creatingBranch}
                  />
                  <GhanaRegionSelect
                    value={branchForm.region}
                    onChange={(e) => setBranchForm({ ...branchForm, region: e.target.value })}
                    disabled={creatingBranch}
                  />
                </div>
                <div className="branch-form-actions">
                  <button type="submit" className="btn btn-primary" disabled={creatingBranch}>
                    {creatingBranch ? 'Creating...' : 'Create Branch'}
                  </button>
                  <button type="button" className="btn btn-outline" onClick={() => setShowBranchForm(false)}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setShowBranchForm(true)}
                disabled={!canUseMultiBranch && activeBranches.length >= 1}
              >
                <Plus size={14} />
                Add Branch
              </button>
            )}
          </div>
        )}

        {isAdmin && (
          <div className="settings-card settings-card--full settings-staff-onboarding-card sg-staff">
            <div className="card-icon">
              <UserPlus size={24} />
            </div>
            <h3>Staff Onboarding</h3>
            <p className="settings-note">
              Create staff logins without leaving the app. New staff can sign
              in immediately with the temporary password below.
            </p>
            {tierLimits.maxUsers !== Infinity && (
              <p className={`settings-user-limit ${atUserLimit ? 'at-limit' : ''}`}>
                {users.length} / {tierLimits.maxUsers} users used
                {atUserLimit && ' — upgrade to add more'}
              </p>
            )}
            <UpgradeGate locked={atUserLimit} feature={`More than ${tierLimits.maxUsers} users`} requiredTier="pro">
            <form className="settings-form settings-staff-form" onSubmit={handleCreateStaff} autoComplete="off">
              <div className="staff-autofill-decoy" aria-hidden="true">
                <input
                  type="text"
                  name="username"
                  tabIndex={-1}
                  autoComplete="username"
                  readOnly
                />
                <input
                  type="password"
                  name="password"
                  tabIndex={-1}
                  autoComplete="current-password"
                  readOnly
                />
              </div>
              <input
                placeholder="Full name"
                name="staff-onboarding-full-name"
                autoComplete="off"
                value={staffForm.fullName}
                onChange={(event) =>
                  setStaffForm({ ...staffForm, fullName: event.target.value })
                }
                disabled={creatingStaff}
              />
              <input
                type="email"
                placeholder="Email address"
                name="staff-onboarding-email"
                autoComplete="off"
                value={staffForm.email}
                onChange={(event) =>
                  setStaffForm({ ...staffForm, email: event.target.value })
                }
                disabled={creatingStaff}
              />
              <div className="settings-form-row">
                <input
                  placeholder="Phone (optional)"
                  name="staff-onboarding-phone"
                  autoComplete="off"
                  value={staffForm.phone}
                  onChange={(event) =>
                    setStaffForm({ ...staffForm, phone: event.target.value })
                  }
                  disabled={creatingStaff}
                />
                <select
                  value={staffForm.role}
                  onChange={(event) =>
                    setStaffForm({
                      ...staffForm,
                      role: event.target.value,
                      assignedRoles: [...new Set([event.target.value, ...staffForm.assignedRoles])],
                      canRefund: false,
                      canManageInventory: false,
                      canViewReports: false,
                      canManageClaims: false,
                      canManagePurchases: ['pharmacist', 'inventory_officer', 'procurement', 'branch_manager'].includes(event.target.value),
                      canProcessSales: ['pharmacist', 'assistant', 'cashier', 'technician', 'branch_manager'].includes(event.target.value),
                      canManagePatients: ['pharmacist', 'assistant', 'technician', 'branch_manager', 'billing', 'claims_officer', 'nurse', 'doctor', 'records_officer'].includes(event.target.value),
                      canManageAccounting: event.target.value === 'accounts_officer',
                      canManageEpharmacy: ['pharmacist', 'procurement', 'inventory_officer', 'branch_manager'].includes(event.target.value),
                      canViewActivityLog: event.target.value === 'branch_manager',
                      canAdjustStock: ['pharmacist', 'technician', 'procurement', 'inventory_officer', 'branch_manager'].includes(event.target.value),
                      canApprovePurchases: ['pharmacist', 'branch_manager'].includes(event.target.value),
                    })
                  }
                  disabled={creatingStaff}
                >
                  {ROLE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="settings-roles-group">
                <p className="settings-helper">Assigned roles</p>
                <div className="settings-role-options">
                  {ROLE_OPTIONS.map((option) => (
                    <label className="settings-checkbox-label" key={option.value}>
                      <input
                        type="checkbox"
                        checked={staffForm.assignedRoles.includes(option.value)}
                        onChange={(event) => setStaffForm({
                          ...staffForm,
                          assignedRoles: event.target.checked
                            ? [...new Set([...staffForm.assignedRoles, option.value])]
                            : staffForm.assignedRoles.filter((assignedRole) =>
                                assignedRole !== option.value || assignedRole === staffForm.role
                              ),
                        })}
                        disabled={creatingStaff || option.value === staffForm.role}
                      />
                      {option.label}
                    </label>
                  ))}
                </div>
                <p className="settings-helper">The primary role opens by default. Staff can switch only among roles assigned here.</p>
              </div>
              <div className="settings-privileges-group">
                <p className="settings-helper">Additional privileges</p>
                {STAFF_PRIVILEGE_OPTIONS.map(([field, label]) => (
                  <label className="settings-checkbox-label" key={field}>
                    <input
                      type="checkbox"
                      checked={staffForm.role === 'admin' || staffForm[field]}
                      onChange={(event) =>
                        setStaffForm({ ...staffForm, [field]: event.target.checked })
                      }
                      disabled={creatingStaff || staffForm.role === 'admin'}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <input
                type="password"
                minLength={MIN_PASSWORD_LENGTH}
                placeholder="Temporary password"
                name="staff-onboarding-temporary-password"
                autoComplete="new-password"
                value={staffForm.temporaryPassword}
                onChange={(event) =>
                  setStaffForm({
                    ...staffForm,
                    temporaryPassword: event.target.value,
                  })
                }
                disabled={creatingStaff}
              />
              {activeBranches.length > 1 ? (
                <select
                  value={staffForm.branchId}
                  onChange={(event) => setStaffForm({ ...staffForm, branchId: event.target.value })}
                  disabled={creatingStaff}
                  required
                >
                  <option value="">Select branch</option>
                  {activeBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}{b.code ? ` (${b.code})` : ''}
                    </option>
                  ))}
                </select>
              ) : singleActiveBranch ? (
                <p className="settings-helper">
                  Branch: {singleActiveBranch.name}{singleActiveBranch.code ? ` (${singleActiveBranch.code})` : ''}
                </p>
              ) : null}
              <p className="settings-helper">
                Share the temporary password securely, then ask the staff member to use the
                password reset link after first sign-in.
              </p>
              <button className="btn btn-primary" type="submit" disabled={creatingStaff}>
                {creatingStaff ? 'Creating Account...' : 'Create Staff Account'}
              </button>
            </form>
            </UpgradeGate>
          </div>
        )}

        <div className="settings-card settings-card--row settings-offline-pin-card sg-account" id="offline-access">
          <div className="card-icon">
            <KeyRound size={24} />
          </div>
          <h3>My Offline PIN</h3>
          <p>
            You can sign in during an internet outage with your normal email and password: this pharmacy's server
            remembers it each time you sign in online (only a scrambled one-way copy is kept, never the password itself).
            A separate offline PIN is optional; you can set one here as a second way in.
            It works from every authorized computer connected to this facility server.
          </p>
          <form className="offline-pin-enrollment" onSubmit={handleEnrollOfflinePin}>
            <label className="settings-field">
              <span>New offline PIN</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                minLength={6}
                maxLength={12}
                pattern="[0-9]{6,12}"
                value={offlinePin}
                onChange={(event) => setOfflinePin(event.target.value.replace(/\D/g, '').slice(0, 12))}
                placeholder="6 to 12 digits"
                required
              />
            </label>
            <label className="settings-field">
              <span>Confirm offline PIN</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                minLength={6}
                maxLength={12}
                pattern="[0-9]{6,12}"
                value={offlinePinConfirm}
                onChange={(event) => setOfflinePinConfirm(event.target.value.replace(/\D/g, '').slice(0, 12))}
                placeholder="Repeat offline PIN"
                required
              />
            </label>
            <button className="btn btn-primary" type="submit" disabled={offlinePinSaving}>
              {offlinePinSaving ? 'Enrolling...' : 'Enroll / replace offline PIN'}
            </button>
          </form>
          <small>An administrator must enable your offline access before enrollment.</small>
        </div>

        {isAdmin && (
          <div className="settings-card settings-card--full settings-user-management-card sg-staff">
            <div className="card-icon">
              <User size={24} />
            </div>
            <h3>User Management</h3>
            <div className="user-list">
              {users.map((row) => (
                <article key={row.id} className="user-row">
                  {(() => {
                    const offlineStaff = offlineAccessUsers.find((staff) => staff.id === row.id)
                    return (
                      <>
                  <div className="user-summary">
                    <div className="user-heading">
                      <strong>{row.full_name}</strong>
                      <span className={`user-status-badge ${row.is_active ? 'active' : 'inactive'}`}>
                        {row.is_active ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                    <p className="user-email">{row.email}</p>
                    <div className="user-meta">
                      <small>{getRoleLabel(row.role)}</small>
                      <span className={`user-status-badge ${row.branch_id ? 'active' : 'inactive'}`}>
                        Branch: {row.branches?.name || 'Not assigned'}
                      </span>
                    </div>
                    <p className="user-login-meta">
                      Last login: {formatStaffLastLogin(row.last_sign_in_at)}
                    </p>
                    <div className="user-meta">
                      <span className={`user-status-badge ${offlineStaff?.offlineAccessEnabled || offlineStaff?.offlinePasswordReady ? 'active' : 'inactive'}`}>
                        Offline Access: {offlineStaff?.offlineAccessEnabled || offlineStaff?.offlinePasswordReady ? 'On' : 'Off'}
                      </span>
                      {offlineStaff?.offlinePasswordReady && (
                        <span className="user-status-badge active">Password: Ready</span>
                      )}
                      {offlineStaff?.offlineAccessEnabled && (
                        <span className={`user-status-badge ${offlineStaff.offlinePinEnrolled ? 'active' : 'inactive'}`}>
                          PIN: {offlineStaff.offlinePinEnrolled ? 'Ready' : 'Not set'}
                        </span>
                      )}
                      {offlineStaff?.offlineLockedUntil && new Date(offlineStaff.offlineLockedUntil) > new Date() && (
                        <span className="user-status-badge inactive">Locked</span>
                      )}
                    </div>
                    <div className="user-role-list" aria-label="Assigned roles">
                      {(Array.isArray(row.assigned_roles) && row.assigned_roles.length
                        ? row.assigned_roles
                        : [row.role]
                      ).map((assignedRole) => (
                        <span key={assignedRole}>{getRoleLabel(assignedRole)}</span>
                      ))}
                    </div>
                    <div className="user-privilege-list" aria-label="Assigned privileges">
                      {STAFF_PRIVILEGE_OPTIONS.map(([, , column, badge]) =>
                        (row.role === 'admin' || row[column]) ? <span key={column}>{badge}</span> : null
                      )}
                      {row.role !== 'admin' &&
                        !STAFF_PRIVILEGE_OPTIONS.some(([, , column]) => row[column]) &&
                        <span className="muted">No extra privileges</span>}
                    </div>
                  </div>
                  <div className="user-actions">
                    <button
                      className="btn btn-outline user-edit-button"
                      onClick={() => setEditingStaff(toStaffEditForm(row))}
                      type="button"
                    >
                      <Pencil size={15} />
                      Edit
                    </button>
                    <button
                      className="btn btn-outline"
                      type="button"
                      disabled={!offlineStaff || Boolean(offlineAccessAction)}
                      onClick={() => handleOfflineAccessToggle(offlineStaff, !(offlineStaff.offlineAccessEnabled || offlineStaff.offlinePasswordReady))}
                    >
                      <Lock size={15} />
                      {offlineStaff?.offlineAccessEnabled || offlineStaff?.offlinePasswordReady ? 'Turn Offline Access Off' : 'Turn Offline Access On'}
                    </button>
                    {offlineStaff?.offlineAccessEnabled && offlineStaff?.offlinePinEnrolled && (
                      <button
                        className="btn btn-outline"
                        type="button"
                        disabled={Boolean(offlineAccessAction)}
                        onClick={() => handleOfflinePinReset(offlineStaff)}
                      >
                        <RefreshCcw size={15} />
                        Reset PIN
                      </button>
                    )}
                  </div>
                      </>
                    )
                  })()}
                </article>
              ))}
              {users.length === 0 && (
                <div className="user-list-empty">No staff accounts found for this facility.</div>
              )}
            </div>
            <div className="offline-audit-header">
              <h4>Offline sign-in with passwords: {offlinePasswordLogin ? 'On' : 'Off'}</h4>
              <button
                className="btn btn-outline"
                type="button"
                disabled={Boolean(offlineAccessAction)}
                onClick={() => handleOfflinePasswordLoginToggle(!offlinePasswordLogin)}
              >
                {offlinePasswordLogin ? 'Turn off' : 'Turn on'}
              </button>
            </div>
            <div className="offline-audit-header">
              <h4>Offline authentication audit</h4>
              <button className="btn btn-outline" type="button" onClick={() => loadOfflineAccess()} disabled={offlineAccessLoading}>
                <RefreshCcw size={15} />
                {offlineAccessLoading ? 'Refreshing...' : 'Refresh'}
              </button>
            </div>
            <div className="offline-audit-list">
              {offlineAudit.map((entry) => (
                <div key={entry.id} className="offline-audit-row">
                  <span className={`user-status-badge ${entry.success ? 'active' : 'inactive'}`}>
                    {entry.success ? 'Success' : 'Failed'}
                  </span>
                  <strong>{String(entry.event_type || '').replaceAll('.', ' ')}</strong>
                  <small>{formatAppDateTime(entry.created_at)}</small>
                  {entry.detail && <small>{entry.detail}</small>}
                </div>
              ))}
              {!offlineAudit.length && <p className="muted">No offline authentication events recorded.</p>}
            </div>
          </div>
        )}

        {isAdmin && editingStaff && (
          <div
            className="modal-overlay settings-staff-modal-overlay"
            onClick={(event) => event.target === event.currentTarget && !savingStaff && setEditingStaff(null)}
          >
            <div className="modal-content settings-staff-modal" role="dialog" aria-modal="true" aria-labelledby="edit-staff-title">
              <div className="modal-header">
                <div>
                  <h3 id="edit-staff-title">Edit Staff Account</h3>
                  <p>Update identity, access, branch, and login security.</p>
                </div>
                <button
                  type="button"
                  className="close-btn"
                  onClick={() => setEditingStaff(null)}
                  disabled={savingStaff}
                  aria-label="Close staff editor"
                >
                  <X size={20} />
                </button>
              </div>
              <form className="settings-staff-edit-form" onSubmit={handleSaveStaff}>
                <div className="settings-staff-edit-grid">
                  <label className="settings-field">
                    <span>Full name</span>
                    <input
                      value={editingStaff.fullName}
                      onChange={(event) => setEditingStaff({ ...editingStaff, fullName: event.target.value })}
                      required
                      disabled={savingStaff}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Email</span>
                    <input
                      type="email"
                      value={editingStaff.email}
                      onChange={(event) => setEditingStaff({ ...editingStaff, email: event.target.value })}
                      required
                      disabled={savingStaff}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Phone</span>
                    <input
                      value={editingStaff.phone}
                      onChange={(event) => setEditingStaff({ ...editingStaff, phone: event.target.value })}
                      disabled={savingStaff}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Role / title</span>
                    <select
                      value={editingStaff.role}
                      onChange={(event) => setEditingStaff({
                        ...editingStaff,
                        role: event.target.value,
                        assignedRoles: [...new Set([event.target.value, ...editingStaff.assignedRoles])],
                      })}
                      disabled={savingStaff || editingStaff.id === user?.id}
                    >
                      {ROLE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="settings-field">
                    <span>Branch</span>
                    <select
                      value={editingStaff.branchId}
                      onChange={(event) => setEditingStaff({ ...editingStaff, branchId: event.target.value })}
                      disabled={savingStaff}
                    >
                      <option value="">Not assigned</option>
                      {activeBranches.map((branchRow) => (
                        <option key={branchRow.id} value={branchRow.id}>
                          {branchRow.name}{branchRow.code ? ` (${branchRow.code})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="settings-field">
                    <span>Temporary / reset password</span>
                    <input
                      type="password"
                      minLength={MIN_PASSWORD_LENGTH}
                      value={editingStaff.temporaryPassword}
                      onChange={(event) => setEditingStaff({ ...editingStaff, temporaryPassword: event.target.value })}
                      placeholder="Leave blank to keep current password"
                      disabled={savingStaff}
                    />
                  </label>
                </div>

                <div className="settings-roles-group settings-edit-roles">
                  <div className="settings-privileges-heading">
                    <strong>Assigned roles</strong>
                    <span>The primary role is selected above and cannot be removed.</span>
                  </div>
                  <div className="settings-role-options">
                    {ROLE_OPTIONS.map((option) => (
                      <label className="settings-checkbox-label" key={option.value}>
                        <input
                          type="checkbox"
                          checked={editingStaff.assignedRoles.includes(option.value)}
                          onChange={(event) => setEditingStaff({
                            ...editingStaff,
                            assignedRoles: event.target.checked
                              ? [...new Set([...editingStaff.assignedRoles, option.value])]
                              : editingStaff.assignedRoles.filter((assignedRole) =>
                                  assignedRole !== option.value || assignedRole === editingStaff.role
                                ),
                          })}
                          disabled={
                            savingStaff ||
                            option.value === editingStaff.role ||
                            editingStaff.id === user?.id
                          }
                        />
                        {option.label}
                      </label>
                    ))}
                  </div>
                </div>

                <div className="settings-privileges-group settings-edit-privileges">
                  <div className="settings-privileges-heading">
                    <strong>Privileges</strong>
                    <span>Admin accounts retain full access.</span>
                  </div>
                  {STAFF_PRIVILEGE_OPTIONS.map(([field, label]) => (
                    <label className="settings-checkbox-label" key={field}>
                      <input
                        type="checkbox"
                        checked={editingStaff.role === 'admin' || editingStaff[field]}
                        onChange={(event) => setEditingStaff({ ...editingStaff, [field]: event.target.checked })}
                        disabled={savingStaff || editingStaff.role === 'admin'}
                      />
                      {label}
                    </label>
                  ))}
                </div>

                <label className="settings-status-toggle">
                  <input
                    type="checkbox"
                    checked={editingStaff.isActive}
                    onChange={(event) => setEditingStaff({ ...editingStaff, isActive: event.target.checked })}
                    disabled={savingStaff || editingStaff.id === user?.id}
                  />
                  <span>
                    <strong>Account active</strong>
                    <small>Disabled users cannot sign in.</small>
                  </span>
                </label>

                <div className="settings-staff-modal-actions">
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => setEditingStaff(null)}
                    disabled={savingStaff}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={savingStaff}>
                    {savingStaff ? 'Saving...' : 'Save Staff Changes'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        <div className="settings-card settings-card--row sg-account">
          <div className="card-icon">
            <Bell size={24} />
          </div>
          <h3>Notifications</h3>
          <p>
            Operational alerts are available from the top bar and use low stock, expiring stock,
            and pending claims data.
          </p>
        </div>

        <div className="settings-card settings-card--row sg-account">
          <div className="card-icon">
            <Lock size={24} />
          </div>
          <h3>Security</h3>
          <p>
            Role-based routing, RLS, and password reset are active for current production users.
          </p>
          <TwoStepSetup />
        </div>

        <div className="settings-card settings-card--row sg-account">
          <div className="card-icon">
            <Palette size={24} />
          </div>
          <h3>Appearance</h3>
          <p>
            Facility logo, document headers, footers, and theme colors can be managed from Facility Branding.
          </p>
        </div>
      </div>
        </div>
      </div>

      <div className="about-section">
        <h2>About HealthFlow</h2>
        <p className="about-version">{aboutVersionText}</p>
        {branchUpdateNotice?.available && !branchUpdateNotice?.inProgress && (
          <p className="about-summary">
            A newer version ({branchUpdateNotice.latestVersion}) is ready. <Link to="/updates">Open Updates</Link>
          </p>
        )}
        <p className="about-summary">
          HealthFlow brings pharmacy, inventory, claims, NHIS, tariffs, staff, branch sync, and facility operations
          together in one streamlined workspace.
        </p>
        <p className="copyright">Copyright 2026 HealthFlow. All rights reserved.</p>
      </div>
    </div>
  )
}

export default Settings
