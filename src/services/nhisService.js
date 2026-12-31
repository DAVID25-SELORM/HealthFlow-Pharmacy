import { nhisDuplicateMemberKey, isVoidedNhisClaim } from '../utils/nhisCccDuplicate'
import { getNhisMembershipDateProblem } from '../utils/nhisMembershipDates'
import { assertNhisDurationForSavedState } from '../../local-branch-server/src/nhisDurationValidation.js'
import { assertNhisCccForSavedState, assertNhisCccForProgress, getNhisCccTransitionIssue } from '../../local-branch-server/src/nhisCccValidation.js'
import { buildNhisEarlyRefillReleaseSummary, splitNhisEarlyRefillAlerts } from '../utils/nhisEarlyRefillExportPolicy'
import { supabase, ensureFreshSupabaseSessionBeforeWrite, withRowLevelSecurityRetry, withStorageUploadSession } from '../lib/supabase'
import { getExportSigningEvidence, recordCxfExport } from './claimitLifecycleService'
import { canonicalizeBundle } from '../claimit/fieldOrder'
import mayReference from '../claimit/may-reference-contract.json'
import { CLAIM_IT_PROFILE, CLAIM_IT_CLAIM_FIELD_ORDER, orderedRecord, decimalAmount, decimalUnits, sumAmounts, classifyClaimSignature } from '../claimit/compatibility'
import { createCoalescedCloudRead } from '../utils/coalesceCloudRead'
import { describeIncompleteClaimItConfiguration, getAccreditationDateIssues, getAccreditationEffectiveDateFromCredentialCode } from '../utils/nhiaAccreditationDates'
import { assertRequiredText, assertNonNegativeNumber, assertPositiveNumber, normalizeText, sanitizeSearchTerm } from '../utils/validation'
import { assertNoDuplicateNhisClaimInStore } from './nhisCccDuplicateService'
import {
  isGhanaCardNumber,
  normalizeNhiaMemberNumber,
  validateNhiaMemberNumberFormat,
} from '../utils/nhiaMemberNumber'
import {
  assessMedicinePharmacyLevel,
  getEffectivePharmacyLevel,
  normalizeMedicineAccessLevel,
  normalizePharmacyLevel,
} from '../utils/nhisPharmacyLevel'
import { getNhisDoseValueAndUnit } from '../utils/nhisDoseOptions'
// ✅ NHIA CONFIG PATCH START
import {
  getNhiaAccreditationDateGenerated,
  getNhiaAccreditationExpiryDate,
  normalizeNhiaFacilityTypeForOrganization,
  normalizeNhiaPharmacyFacilityLevel,
  normalizeNhiaProviderClassLevel,
} from '../utils/nhiaFacilityDefaults'
// ✅ NHIA CONFIG PATCH END
import { tryLogAuditEvent } from './auditService'
import {
  createBranchRecord,
  getNhiaSettings as getBranchNhiaSettings,
  listBranchRecords,
  saveNhiaSettings as saveBranchNhiaSettings,
  seedNhiaSettingsFromCloud as seedBranchNhiaSettingsFromCloud,
  shouldUseBranchServer,
  submitNhiaDirectPayload,
  updateBranchNhisClaimMedicines,
  updateBranchRecord,
} from './branchServerApi'
import { routeWrite } from './apiRouter'
import { getConnectivityState, refreshConnectivityState } from './connectivityService'
import { invokeTierAccess } from './tierAccessService'

const UNIQUE_PATIENT_INSURANCE_INDEXES = [
  'idx_patients_org_insurance_id_unique',
  'idx_patients_org_nhis_member_no_unique',
  'idx_patients_org_nhis_hin_unique',
]

const throwFriendlyNhisPatientError = (error) => {
  if (
    error?.code === '23505' &&
    UNIQUE_PATIENT_INSURANCE_INDEXES.some((indexName) =>
      String(error?.message || '').includes(indexName)
    )
  ) {
    throw new Error('This NHIS or insurance ID is already assigned to another patient.')
  }

  throw error
}

const asText = (value) => String(value ?? '').trim()
const asNumber = (value) => Number.parseFloat(value)

const AUDITED_NHIS_CLAIM_FIELDS = [
  'patient_id', 'member_no', 'card_type', 'hin', 'surname', 'other_names',
  'folder_no', 'gender', 'date_of_birth', 'patient_address', 'child_weight_kg',
  'ccc_no', 'diagnosis', 'diagnosis_details', 'service_date_from', 'service_date_to',
  'referring_facility', 'referral_code', 'physician_name', 'pre_auth_codes',
  'prescriber_id', 'prescriber_name_snapshot', 'prescriber_license_snapshot',
  'prescribing_facility_id', 'prescribing_facility_name_snapshot',
  'prescribing_facility_code_snapshot', 'prescription_date', 'prescription_reference',
  'prescription_file_path', 'prescription_file_name', 'prescription_document_type',
  'prescription_verified', 'notes', 'unserved_medicines_note', 'total_amount',
]

const comparableAuditValue = (value) => value === undefined ? null : value

export const buildNhisClaimCorrectionChanges = (before = {}, after = {}, beforeMedicines = [], afterMedicines = [], beforeServices = [], afterServices = []) => {
  const changes = AUDITED_NHIS_CLAIM_FIELDS.flatMap((field) => {
    const previousValue = comparableAuditValue(before[field])
    const newValue = comparableAuditValue(after[field])
    return JSON.stringify(previousValue) === JSON.stringify(newValue)
      ? []
      : [{ field, previousValue, newValue }]
  })
  const appendCollection = (field, previousValue, newValue) => {
    if (JSON.stringify(previousValue || []) !== JSON.stringify(newValue || [])) {
      changes.push({ field, previousValue: previousValue || [], newValue: newValue || [] })
    }
  }
  appendCollection('medicines', beforeMedicines, afterMedicines)
  appendCollection('services_tariffs', beforeServices, afterServices)
  return changes
}
const getClaimField = (claim, camelKey, snakeKey = camelKey) =>
  asText(claim?.[camelKey] ?? claim?.[snakeKey])
const hasSavedPrescriptionFileReference = (claimData = {}) =>
  Boolean(
    getClaimField(claimData, 'prescriptionFilePath', 'prescription_file_path') ||
      getClaimField(claimData, 'prescriptionFileUrl', 'prescription_file_url')
  )
const hasPrescriptionAttachment = (claimData = {}, options = {}) => {
  const hasSavedFile = hasSavedPrescriptionFileReference(claimData)
  if (hasSavedFile) return true

  return Boolean(
    getClaimField(claimData, 'claimitAttachmentBase64', 'claimit_attachment_base64') ||
      (
        options.allowPendingFile &&
        getClaimField(claimData, 'prescriptionFileName', 'prescription_file_name')
      )
  )
}
const hasVerifiedPrescriptionAttachment = (claimData = {}, options = {}) =>
  hasPrescriptionAttachment(claimData, options) &&
  getClaimField(claimData, 'prescriptionDocumentType', 'prescription_document_type').toLowerCase() ===
    'prescription' &&
  (claimData?.prescriptionVerified ?? claimData?.prescription_verified) === true &&
  Boolean(getClaimField(claimData, 'prescriptionVerifiedBy', 'prescription_verified_by')) &&
  Boolean(getClaimField(claimData, 'prescriptionVerifiedAt', 'prescription_verified_at'))
// The pharmacy's own choice (Settings > Claim export): a CXF export may leave the prescription
// files out and does not require them. It never applies to direct submission, which keeps its own rules.
const shouldExportWithoutPrescriptionAttachments = (options = {}) => {
  if (options.exportWithoutPrescriptionAttachments !== true) return false
  const format = normalizeClaimItExportFormat(options.format || options.exportFormat || options.export_format || 'cxf')
  return !(options.directSubmit && format !== 'cxf')
}
const VALID_ORGANIZATION_TYPES = ['pharmacy', 'hospital']
const MAX_DIAGNOSES_PER_CLAIM = 10
const NHIS_CC_CODE_DIGITS = 5
const NHIS_PRESCRIBING_LEVELS = ['A', 'M', 'B1', 'B2', 'C', 'D', 'SM']
// ✅ NHIA CONFIG PATCH START
const CLAIM_IT_PROVIDER_CLASS_LEVELS = ['B1', 'B2', 'C', 'D', 'M', 'SM']
// ✅ NHIA CONFIG PATCH END
const HOSPITAL_PROVIDER_CLASS_LEVELS = CLAIM_IT_PROVIDER_CLASS_LEVELS
const HOSPITAL_PROVIDER_CLASS_RANKS = HOSPITAL_PROVIDER_CLASS_LEVELS.reduce((levels, level, index) => ({
  ...levels,
  [level]: index + 1,
}), {})
const HOSPITAL_SERVICE_KIND_MINIMUM_LEVELS = {
  opd: 'B1',
  tariff: 'B1',
  zoom: 'B2',
  referral: 'B2',
  investigation: 'B2',
  inpatient: 'C',
  procedure: 'D',
}
const HOSPITAL_TARIFF_GROUP_MINIMUM_LEVELS = [
  { terms: ['tertiary', 'teaching', 'specialist'], level: 'SM' },
  { terms: ['secondary', 'regional'], level: 'M' },
  { terms: ['primary care hospital', 'private primary care hospital', 'chag primary care hospital'], level: 'D' },
  { terms: ['clinic', 'health center', 'health centre', 'maternity', 'dental', 'eye center', 'diagnostic center', 'chps'], level: 'C' },
]
const HOSPITAL_PROVIDER_CLASS_FIELD_KEYS = [
  'minimumProviderClassLevel',
  'minimum_provider_class_level',
  'requiredProviderClassLevel',
  'required_provider_class_level',
  'minProviderClassLevel',
  'min_provider_class_level',
  'providerClassLevel',
  'provider_class_level',
  'minimumProviderLevel',
  'minimum_provider_level',
  'requiredProviderLevel',
  'required_provider_level',
]
const HOSPITAL_PROVIDER_CLASS_LIST_FIELD_KEYS = [
  'allowedProviderClassLevels',
  'allowed_provider_class_levels',
  'providerClassLevels',
  'provider_class_levels',
  'allowedProviderLevels',
  'allowed_provider_levels',
]
const NHIS_PRESCRIPTION_BUCKET = 'nhis-prescriptions'
const MAX_PRESCRIPTION_ATTACHMENT_BYTES = 3 * 1024 * 1024
const MAX_CLAIMIT_ATTACHMENT_BYTES = MAX_PRESCRIPTION_ATTACHMENT_BYTES
const PRESCRIPTION_ATTACHMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png']
const PRESCRIPTION_ATTACHMENT_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png']
const CLAIMIT_ATTACHMENT_MIME_TYPE = 'application/pdf'
const CLAIMIT_ATTACHMENT_FILE_TYPE = 'pdf'
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const YEAR_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const OPTIONAL_CLAIM_SCHEMA_COLUMNS = [
  'patient_address',
  'child_weight_kg',
  'card_type',
  'diagnosis',
  'unserved_medicines_note',
  'diagnosis_details',
  'prescription_file_url',
  'prescription_file_path',
  'prescription_file_name',
  'prescription_file_type',
  'prescription_file_size',
  'claimit_attachment_file_name',
  'claimit_attachment_file_type',
  'claimit_attachment_mime_type',
  'claimit_attachment_base64',
  'prescription_document_type',
  'prescription_verified',
  'prescription_verified_by',
  'prescription_verified_at',
  'nhia_transaction_id',
  'nhia_eligibility_start_date',
  'nhia_eligibility_end_date',
  'nhia_attendance_date',
  'nhia_auth_id',
  'nhia_auth_type',
  'nhia_new_ccc_status',
  'nhia_otac',
  'nhia_attendance_verification_status',
  'nhia_attendance_verification_source',
  'nhia_member_status',
  'nhia_member_lookup_payload',
  'nhis_return_override_reason',
  'nhis_return_previous_claim_id',
  'serving_status',
  'serving_reviewed_by',
  'serving_reviewed_at',
  'prescriber_id',
  'prescribing_facility_id',
  'prescription_date',
  'prescription_reference',
  'prescriber_name_snapshot',
  'prescriber_license_snapshot',
  'prescribing_facility_name_snapshot',
  'prescribing_facility_code_snapshot',
  'prescription_entered_by',
  'prescription_entered_at',
  'prescription_updated_by',
  'prescription_updated_at',
  'prescription_entry_user_name',
  'prescription_update_user_name',
  'encounter_outcome',
  'no_medicine_reason',
  'no_lab_reason',
  'no_procedure_reason',
  'external_prescription_status',
]
const OPTIONAL_CLAIM_SCHEMA_FIELD_GROUPS = [
  ['patient_address', 'patientAddress'],
  ['child_weight_kg', 'childWeightKg'],
  ['card_type', 'cardType'],
  ['diagnosis_details', 'diagnosisDetails'],
  ['prescription_file_url', 'prescriptionFileUrl'],
  ['prescription_file_path', 'prescriptionFilePath'],
  ['prescription_file_name', 'prescriptionFileName'],
  ['prescription_file_type', 'prescriptionFileType'],
  ['prescription_file_size', 'prescriptionFileSize'],
  ['claimit_attachment_file_name', 'claimitAttachmentFileName'],
  ['claimit_attachment_file_type', 'claimitAttachmentFileType'],
  ['claimit_attachment_mime_type', 'claimitAttachmentMimeType'],
  ['claimit_attachment_base64', 'claimitAttachmentBase64'],
  ['prescription_document_type', 'prescriptionDocumentType'],
  ['prescription_verified', 'prescriptionVerified'],
  ['prescription_verified_by', 'prescriptionVerifiedBy'],
  ['prescription_verified_at', 'prescriptionVerifiedAt'],
  ['nhia_transaction_id', 'nhiaTransactionId'],
  ['nhia_eligibility_start_date', 'nhiaEligibilityStartDate'],
  ['nhia_eligibility_end_date', 'nhiaEligibilityEndDate'],
  ['nhia_attendance_date', 'nhiaAttendanceDate'],
  ['nhia_auth_id', 'authId'],
  ['nhia_auth_type', 'authType'],
  ['nhia_new_ccc_status', 'newCcc'],
  ['nhia_otac', 'otacCode'],
  ['nhia_attendance_verification_status', 'attendanceVerificationStatus'],
  ['nhia_attendance_verification_source', 'attendanceVerificationSource'],
  ['nhia_member_status', 'nhiaMemberStatus'],
  ['nhia_member_lookup_payload', 'nhiaMemberLookupPayload'],
  ['nhis_return_override_reason', 'nhisReturnOverrideReason'],
  ['nhis_return_previous_claim_id', 'nhisReturnPreviousClaimId'],
  ['serving_status', 'servingStatus'],
  ['serving_reviewed_by', 'servingReviewedBy'],
  ['serving_reviewed_at', 'servingReviewedAt'],
  ['prescriber_id', 'prescriberId'],
  ['prescribing_facility_id', 'prescribingFacilityId'],
  ['prescription_date', 'prescriptionDate'],
  ['prescription_reference', 'prescriptionReference'],
  ['prescriber_name_snapshot', 'prescriberNameSnapshot'],
  ['prescriber_license_snapshot', 'prescriberLicenseSnapshot'],
  ['prescribing_facility_name_snapshot', 'prescribingFacilityNameSnapshot'],
  ['prescribing_facility_code_snapshot', 'prescribingFacilityCodeSnapshot'],
  ['prescription_entered_by', 'prescriptionEnteredBy'],
  ['prescription_entered_at', 'prescriptionEnteredAt'],
  ['prescription_updated_by', 'prescriptionUpdatedBy'],
  ['prescription_updated_at', 'prescriptionUpdatedAt'],
  ['prescription_entry_user_name', 'prescriptionEntryUserName'],
  ['prescription_update_user_name', 'prescriptionUpdateUserName'],
  ['encounter_outcome', 'encounterOutcome'],
  ['no_medicine_reason', 'noMedicineReason'],
  ['no_lab_reason', 'noLabReason'],
  ['no_procedure_reason', 'noProcedureReason'],
  ['external_prescription_status', 'externalPrescriptionStatus'],
]
const OPTIONAL_CLAIM_SCHEMA_PAYLOAD_KEYS = [
  ...new Set([
    ...OPTIONAL_CLAIM_SCHEMA_COLUMNS,
    ...OPTIONAL_CLAIM_SCHEMA_FIELD_GROUPS.flat(),
  ]),
]
const PRESCRIPTION_ATTACHMENT_SCHEMA_KEYS = [
  'prescription_file_url',
  'prescription_file_path',
  'prescription_file_name',
  'prescription_file_type',
  'prescription_file_size',
  'claimit_attachment_file_name',
  'claimit_attachment_file_type',
  'claimit_attachment_mime_type',
  'claimit_attachment_base64',
]
const CLAIMIT_EXPORT_FORMATS = ['cxf', 'xml', 'json', 'csv']
const NHIA_TARIFF_VERSION = 'FEB 2023'
export const TEMPORARY_UNIVERSAL_NHIA_TARIFF_SOURCE =
  'Private Primary Care Hospital (Catering Exclusive) Tariff JAN 2023 (1).pdf'
export const TEMPORARY_UNIVERSAL_NHIA_TARIFF_GROUP = 'Private Primary Care Hospital'
export const TEMPORARY_UNIVERSAL_NHIA_TARIFF_CATERING = 'exclusive'
const CLAIM_IT_MEDICINE_PRICE_VERSION = CLAIM_IT_PROFILE.medicineVersion
const CLAIM_IT_SERVICE_TARIFF_VERSION = CLAIM_IT_PROFILE.serviceVersion
const CLAIM_IT_POLICY_VERSION = CLAIM_IT_PROFILE.policyVersion
const NHIA_API_SETTINGS_CACHE_PREFIX = 'healthflow.nhiaApiSettings.v3'
const CLAIMIT_BRIDGE_QUEUE_KEY = 'healthflow.claimitBridgeQueue.v1'
const CLAIMIT_CXF_API_BLOCK_MESSAGE =
  'Direct CLAIM-it CXF import is not allowed by the API. Please export the CXF file and import it manually into CLAIM-it.'
const CLAIMIT_BRIDGE_RETRY_INTERVAL_MS = 60 * 1000
const SUPABASE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const toNullableUuid = (value) => {
  const normalized = asText(value)
  return SUPABASE_UUID_PATTERN.test(normalized) ? normalized : null
}
const toNullableTimestamp = (value) => normalizeText(value) || null
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const DMY_DATE_PATTERN = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/
const NHIS_SERVICE_TIME_ZONE = 'Africa/Accra'
const DEFAULT_NHIS_CLAIM_LIST_LIMIT = 500
const NHIS_EXPORT_FETCH_PAGE_SIZE = 500
const NHIS_EXPORT_RELATION_BATCH_SIZE = 200
const NHIS_ACTIVE_MEDICATION_RPC_BATCH_SIZE = 150
const NHIS_PRESCRIPTION_SIGNED_URL_BATCH_SIZE = 500
// Bounded so a large batch downloads real files in parallel without opening
// hundreds of simultaneous connections to storage.
const NHIS_ATTACHMENT_DOWNLOAD_CONCURRENCY = 6
// Bounded so multiple signed-URL chunks (each already under the provider's
// 1000-item limit) resolve concurrently instead of strictly one at a time.
const NHIS_SIGNED_URL_CHUNK_CONCURRENCY = 3

// Runs `mapper` over `items` with at most `limit` calls in flight at once.
// Order of `results` matches `items`; a mapper rejection does not cancel
// sibling work already in flight, so every item is always attempted.
const mapWithConcurrency = async (items, limit, mapper) => {
  const results = new Array(items.length)
  const errors = new Array(items.length)
  let nextIndex = 0
  const boundedLimit = Math.max(1, Math.min(limit, items.length || 1))
  const worker = async () => {
    for (;;) {
      const index = nextIndex
      nextIndex += 1
      if (index >= items.length) return
      try {
        results[index] = await mapper(items[index], index)
      } catch (error) {
        errors[index] = error
      }
    }
  }
  await Promise.all(Array.from({ length: boundedLimit }, worker))
  return { results, errors }
}

const toNhisCalendarDate = (value = new Date()) => {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''

  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: NHIS_SERVICE_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date)
    const part = (type) => parts.find((item) => item.type === type)?.value || ''
    return [part('year'), part('month'), part('day')].filter(Boolean).join('-')
  } catch {
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    ].join('-')
  }
}
const toValidIsoDate = (year, month, day) => {
  const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== Number(year) ||
    parsed.getUTCMonth() + 1 !== Number(month) ||
    parsed.getUTCDate() !== Number(day)
  ) {
    return ''
  }
  return [
    parsed.getUTCFullYear(),
    String(parsed.getUTCMonth() + 1).padStart(2, '0'),
    String(parsed.getUTCDate()).padStart(2, '0'),
  ].join('-')
}
const toNullableDate = (value) => {
  const raw = normalizeText(value)
  if (!raw) return null
  if (ISO_DATE_PATTERN.test(raw)) {
    const [year, month, day] = raw.split('-')
    return toValidIsoDate(year, month, day) || null
  }
  const dmy = raw.match(DMY_DATE_PATTERN)
  if (dmy) {
    const [, day, month, year] = dmy
    return toValidIsoDate(year, month, day) || null
  }
  if (raw.includes('/')) return null
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return null
  return toNhisCalendarDate(parsed) || null
}
const toNhisDateKey = (...values) => {
  for (const value of values) {
    const dateKey = toNullableDate(value)
    if (dateKey) return dateKey
  }
  return ''
}
const NHIA_INTEGRATION_MODE_ALIASES = {
  cxf_export: 'claimit_export',
  claimit_export: 'claimit_export',
  claimit_assisted: 'claimit_assisted',
  claimit_local_bridge: 'claimit_bridge',
  claimit_bridge: 'claimit_bridge',
  direct_nhia: 'direct_nhia_api',
  direct_nhia_api: 'direct_nhia_api',
  hybrid: 'hybrid',
}
const normalizeNhiaIntegrationMode = (value, fallback = 'claimit_export') => {
  const normalized = normalizeText(value).toLowerCase()
  return NHIA_INTEGRATION_MODE_ALIASES[normalized] || fallback
}
const CLAIMIT_BRIDGE_MODES = new Set(['claimit_bridge'])
const isClaimItBaseUrl = (value = '') => {
  const stored = normalizeText(value).toLowerCase()
  if (!stored) return false
  return stored.includes('localhost') ||
    stored.includes('127.0.0.1') ||
    stored.includes('/json-api') ||
    stored.includes('/xml-api') ||
    stored.includes('31719') ||
    (!stored.includes('nhia.gov.gh') && (stored.includes('.vercel.app') || stored.includes('.healthflow')))
}
const resolveNhiaApiBaseUrls = (raw = {}) => {
  const apiCandidate = normalizeText(raw.apiBaseUrl || raw.api_base_url).replace(/\/+$/, '')
  const explicitClaimItUrl = normalizeText(raw.claimitSubmitBaseUrl || raw.claimit_submit_base_url).replace(/\/+$/, '')
  const productionCandidate = normalizeText(raw.productionBaseUrl || raw.production_base_url).replace(/\/+$/, '')
  const storedClaimItUrl = explicitClaimItUrl || (isClaimItBaseUrl(productionCandidate) ? productionCandidate : '')
  const claimitSubmitBaseUrl = isClaimItBaseUrl(apiCandidate)
    ? storedClaimItUrl || apiCandidate
    : storedClaimItUrl || DEFAULT_CLAIMIT_SUBMIT_BASE_URL
  const apiBaseUrl = isClaimItBaseUrl(apiCandidate) ? DEFAULT_NHIA_API_BASE_URL : apiCandidate || DEFAULT_NHIA_API_BASE_URL

  return {
    apiBaseUrl,
    api_base_url: apiBaseUrl,
    claimitSubmitBaseUrl,
    claimit_submit_base_url: claimitSubmitBaseUrl,
    productionBaseUrl: claimitSubmitBaseUrl,
    production_base_url: claimitSubmitBaseUrl,
  }
}
const NHIA_API_SETTINGS_CACHE_FIELDS = [
  'id',
  'branchId',
  'branch_id',
  'mode',
  'organizationId',
  'organization_id',
  'providerId',
  'provider_id',
  'facilityCode',
  'facility_code',
  'providerNumber',
  'provider_number',
  'hpn',
  'HPN',
  'hpCode',
  'hp_code',
  'schemeName',
  'scheme_name',
  'facilityType',
  'facility_type',
  'pharmacyFacilityLevel',
  'pharmacy_facility_level',
  'providerTypeDescription',
  'provider_type_description',
  'providerClassLevel',
  'provider_class_level',
  'providerLevelCode',
  'provider_level_code',
  'credentialCode',
  'credential_code',
  'licenseNumber',
  'license_number',
  'accreditationExpiryDate',
  'accreditationExpiry',
  'nhiaAccreditationExpiry',
  'accreditation_expiry_date',
  'accreditationDateGenerated',
  'accreditationGeneratedDate',
  'accreditation_date_generated',
  'claimsOfficerName',
  'claims_officer_name',
  'admissionPaymentOption',
  'admission_payment_option',
  'claimitValidationEnabled',
  'claimit_validation_enabled',
  'exportWithoutPrescriptionAttachments',
  'export_without_prescription_attachments',
  'hideFacilityNameInRefillAlerts',
  'hide_facility_name_in_refill_alerts',
  'submitterId',
  'submitter_id',
  'nhiaApiMode',
  'nhia_api_mode',
  'integrationMode',
  'integration_mode',
  'connectionProfile',
  'connection_profile',
  'validationMode',
  'validation_mode',
  'claimControlMode',
  'claim_control_mode',
  'apiEnvironment',
  'api_environment',
  'apiBaseUrl',
  'api_base_url',
  'claimitSubmitBaseUrl',
  'claimit_submit_base_url',
  'sandboxBaseUrl',
  'sandbox_base_url',
  'productionBaseUrl',
  'production_base_url',
  'claimEndpointPath',
  'claim_endpoint_path',
  'claimSubmitEndpoint',
  'claim_submit_endpoint',
  'claimValidationEndpointPath',
  'claim_validation_endpoint_path',
  'ccEndpointPath',
  'cc_endpoint_path',
  'ccCodeEndpointPath',
  'cc_code_endpoint_path',
  'claimStatusEndpointPath',
  'claim_status_endpoint_path',
  'claimStatusEndpoint',
  'claim_status_endpoint',
  'memberLookupEndpointPath',
  'member_lookup_endpoint_path',
  'memberLookupEndpoint',
  'member_lookup_endpoint',
  'username',
  'hasPassword',
  'has_password',
  'directApiEnabled',
  'direct_api_enabled',
  'credentialMode',
  'credential_mode',
  'hasApiKey',
  'has_api_key',
  'hasApiSecret',
  'has_api_secret',
  'exportFormat',
  'export_format',
]

export const HOSPITAL_ENCOUNTER_OUTCOME_OPTIONS = [
  { value: '', label: 'Not recorded' },
  { value: 'treated_discharged', label: 'Treated and discharged' },
  { value: 'advice_only', label: 'Advice only' },
  { value: 'observation', label: 'Observation / review only' },
  { value: 'follow_up', label: 'Follow-up arranged' },
  { value: 'awaiting_lab_result', label: 'Awaiting laboratory result' },
  { value: 'lab_only', label: 'Laboratory only' },
  { value: 'procedure_only', label: 'Procedure only' },
  { value: 'external_prescription', label: 'External prescription issued' },
  { value: 'referred', label: 'Referred to another facility' },
  { value: 'admitted', label: 'Admitted' },
  { value: 'patient_declined', label: 'Patient declined treatment/service' },
  { value: 'no_treatment_indicated', label: 'No treatment clinically indicated' },
]

export const HOSPITAL_NO_MEDICINE_REASON_OPTIONS = [
  { value: '', label: 'Not recorded' },
  { value: 'not_clinically_indicated', label: 'Not clinically indicated' },
  { value: 'external_prescription_issued', label: 'External prescription issued' },
  { value: 'medicine_unavailable', label: 'Medicine unavailable' },
  { value: 'patient_declined', label: 'Patient declined' },
  { value: 'contraindication_or_allergy', label: 'Contraindication / allergy' },
  { value: 'awaiting_lab_result', label: 'Awaiting laboratory result' },
  { value: 'referred', label: 'Referred' },
  { value: 'admitted', label: 'Admitted' },
  { value: 'already_on_treatment', label: 'Already on treatment' },
  { value: 'advice_only', label: 'Advice only' },
  { value: 'other', label: 'Other documented reason' },
]

export const HOSPITAL_NO_LAB_REASON_OPTIONS = [
  { value: '', label: 'Not recorded' },
  { value: 'not_clinically_indicated', label: 'Not clinically indicated' },
  { value: 'recent_result_available', label: 'Recent result available' },
  { value: 'clinical_diagnosis_sufficient', label: 'Clinical diagnosis sufficient' },
  { value: 'patient_declined', label: 'Patient declined' },
  { value: 'test_unavailable', label: 'Test unavailable' },
  { value: 'referred', label: 'Referred' },
  { value: 'emergency_treatment_first', label: 'Emergency treatment given first' },
  { value: 'other', label: 'Other documented reason' },
]

export const HOSPITAL_NO_PROCEDURE_REASON_OPTIONS = [
  { value: '', label: 'Not recorded' },
  { value: 'not_clinically_indicated', label: 'Not clinically indicated' },
  { value: 'patient_declined', label: 'Patient declined' },
  { value: 'facility_unavailable', label: 'Facility unavailable' },
  { value: 'referred', label: 'Referred' },
  { value: 'scheduled_later', label: 'Scheduled later' },
  { value: 'other', label: 'Other documented reason' },
]

const NHIA_SECRET_MASK_VALUES = new Set(['\u2022'.repeat(8), '\u2022'.repeat(12)])
const NHIA_SECRET_FIELDS = new Set(['apiKey', 'apiSecret', 'username', 'password'])
const isNhiaSecretMask = (value) => NHIA_SECRET_MASK_VALUES.has(normalizeText(value))
const NHIA_API_CONFIG_TABLE = 'nhia_configuration'
const NHIA_CONFIG_TABLE = 'nhia_configuration'
const DEFAULT_NHIA_API_BASE_URL = 'https://elig.nhia.gov.gh:5000'
const DEFAULT_CLAIMIT_SUBMIT_BASE_URL = 'http://localhost:31719/json-api'
const DEFAULT_NHIA_MEMBER_LOOKUP_ENDPOINT = '/api/hmis/genCCC'
const DEFAULT_CLAIMIT_CLAIM_ENDPOINT = '/claims'
const NHIA_CONFIG_DEFAULTS = {
  id: '',
  branchId: '',
  mode: 'ONLINE_CLOUD',
  providerId: '',
  hpn: '',
  hpCode: '',
  credentialCode: '',
  accreditationExpiryDate: '',
  accreditationDateGenerated: '',
  claimsOfficerName: '',
  apiBaseUrl: DEFAULT_NHIA_API_BASE_URL,
  claimitSubmitBaseUrl: DEFAULT_CLAIMIT_SUBMIT_BASE_URL,
  submitterId: '',
  apiKeyEncrypted: '',
  apiSecretEncrypted: '',
  hasApiKey: false,
  hasApiSecret: false,
  username: '',
  passwordEncrypted: '',
  hasPassword: false,
  claimSubmitEndpoint: DEFAULT_CLAIMIT_CLAIM_ENDPOINT,
  claimStatusEndpoint: '',
  memberLookupEndpoint: DEFAULT_NHIA_MEMBER_LOOKUP_ENDPOINT,
  ccEndpointPath: '',
  validationMode: 'validate_before_submit',
  integrationMode: 'claimit_assisted',
  connectionProfile: 'local_server',
  claimControlMode: 'manual',
  credentialMode: 'claimit_token',
  directApiEnabled: false,
  updatedAt: '',
  updatedBy: '',
}

const logNhiaAccreditationExpiryDate = (action, value) => {
  if (import.meta.env.DEV) {
    console.info(`[NHIA export] ${action} accreditationExpiryDate`, value || '')
  }
}

const NHIS_CLAIM_MEDICINES_SELECT = `
      *,
      nhis_claim_medicines (
        id, nhis_drug_id, drug_code, description, unit,
        unit_price, dispensed_qty, dispensary_date,
        dose, frequency, duration, total_amount,
        medicine_access_level, required_pharmacy_level,
        prescribed_qty, served_qty, serving_status,
        reason_if_not_fully_served, entered_by_claims_officer,
        served_by_mca, entered_at, served_at
      )
    `

const NHIS_CLAIM_MEDICINES_SELECT_BASIC = `
      *,
      nhis_claim_medicines (
        id, nhis_drug_id, drug_code, description, unit,
        unit_price, dispensed_qty, dispensary_date,
        dose, frequency, duration, total_amount
      )
    `

const NHIS_CLAIM_LIST_BASE_SELECT = `
      id, claim_number, patient_id, member_no, card_type, hin,
      surname, other_names, folder_no, gender, date_of_birth,
      service_date_from, service_date_to, branch_id, total_amount,
      status, created_at, updated_at, ccc_no, ccc_attendance_request_id,
      prescription_file_url, prescription_file_path, prescription_file_name,
      prescription_document_type, prescription_verified,
      prescription_verified_by, prescription_verified_at,
      prescription_reference, prescriber_name_snapshot,
      prescribing_facility_name_snapshot, prescription_entered_by,
      prescription_entered_at, prescription_updated_by, prescription_updated_at,
      prescription_entry_user_name, prescription_update_user_name
    `

const NHIS_CLAIM_LIST_BASE_SELECT_LEGACY = `
      id, claim_number, patient_id, member_no, card_type, hin,
      surname, other_names, folder_no, gender, date_of_birth,
      service_date_from, service_date_to, branch_id, total_amount,
      status, created_at, updated_at, ccc_no,
      prescription_file_url, prescription_file_path, prescription_file_name,
      prescription_document_type, prescription_verified,
      prescription_verified_by, prescription_verified_at,
      prescription_reference, prescriber_name_snapshot,
      prescribing_facility_name_snapshot
    `

const NHIS_CLAIM_LIST_SELECT = `
      ${NHIS_CLAIM_LIST_BASE_SELECT},
      nhis_claim_medicines ( id )
    `

const NHIS_CLAIM_LIST_SELECT_LEGACY = `
      ${NHIS_CLAIM_LIST_BASE_SELECT_LEGACY},
      nhis_claim_medicines ( id )
    `

const NHIS_CLAIM_EXPORT_SELECT = `
      id, organization_id, branch_id, claim_number, patient_id, member_no,
      card_type, hin, surname, other_names, folder_no, gender, date_of_birth,
      patient_address, child_weight_kg, service_date_from, service_date_to,
      submission_month, status, created_at, updated_at, total_amount,
      ccc_no, diagnosis, diagnosis_details, referring_facility, referral_code,
      physician_name, pre_auth_codes, nhia_attendance_date, nhia_auth_id,
      nhia_auth_type, nhia_new_ccc_status, nhia_otac,
      nhia_attendance_verification_status, nhia_attendance_verification_source,
      prescription_file_url, prescription_file_path, prescription_file_name,
      prescription_file_type, prescription_file_size, prescription_document_type,
      prescription_verified, prescription_verified_by, prescription_verified_at,
      encounter_outcome, no_medicine_reason, no_lab_reason,
      no_procedure_reason, external_prescription_status,
      notes
    `

const NHIS_CLAIM_SERVICE_SELECT = `
      id, nhia_tariff_item_id, tariff_version, facility_group, catering_option,
      mdc, gdrg_code, description, age_band, unit_price, quantity,
      service_date, total_amount, source_file, source_page
    `

export const normalizeOrganizationType = (value) => {
  const normalized = asText(value).toLowerCase()
  return VALID_ORGANIZATION_TYPES.includes(normalized) ? normalized : 'pharmacy'
}

const normalizeRuleOrganizationType = (value) => {
  const normalized = asText(value).toLowerCase()
  return ['hospital', 'pharmacy', 'all'].includes(normalized) ? normalized : 'hospital'
}

export const normalizeNhisPrescribingLevel = (value) => {
  const normalized = asText(value).toUpperCase().replace(/[^A-Z0-9]/g, '')
  return NHIS_PRESCRIBING_LEVELS.includes(normalized) ? normalized : ''
}

// ✅ NHIA CONFIG PATCH START
const normalizeClaimItProviderClassLevel = (value, fallback = '') =>
  normalizeNhiaProviderClassLevel(value, fallback)

const normalizeClaimItPharmacyFacilityLevel = (value, fallback = '') =>
  normalizeNhiaPharmacyFacilityLevel(value, fallback)

const getClaimItCredentialCode = (payload = {}) =>
  normalizeText(payload.credentialCode || payload.credential_code || payload.facilityCode || payload.facility_code)

const getNhiaFacilityType = (payload = {}) => {
  const organizationType = normalizeOrganizationType(payload.organizationType || payload.organization_type)
  return normalizeNhiaFacilityTypeForOrganization(
    payload.facilityType || payload.facility_type || payload.providerTypeDescription,
    organizationType
  )
}

const isClaimItPharmacyType = (payload = {}) =>
  normalizeOrganizationType(payload.organizationType || payload.organization_type) === 'pharmacy' ||
  ['Pharmacy', 'Chemical Seller'].includes(getNhiaFacilityType(payload))

const resolveClaimItProviderClassLevel = (payload = {}) =>
  normalizeClaimItProviderClassLevel(
    payload.providerClassLevel || payload.provider_class_level,
    isClaimItPharmacyType(payload) ? 'C' : ''
  )

const resolveClaimItPharmacyFacilityLevel = (payload = {}) =>
  isClaimItPharmacyType(payload)
    ? normalizeClaimItPharmacyFacilityLevel(
        payload.pharmacyFacilityLevel || payload.pharmacy_facility_level || payload.pharmacyLevel || payload.pharmacy_level,
        'P1'
      )
    : ''

const resolveClaimItProviderLevelCode = (payload = {}, claimRow = {}) =>
  normalizeText(payload.providerLevelCode || payload.provider_level_code) ||
  [claimRow.ownershipTypeCode || 'PVT', claimRow.facilityTypeCode || getClaimItFacilityType(payload), claimRow.cateringStatusCode || 'CE']
    .filter(Boolean)
    .join('-')

/** @param {{organizationType?: string, organization_type?: string, facilityName?: string, facility_name?: string, facilityCode?: string, facility_code?: string, licenseNumber?: string, license_number?: string, facilityType?: string}} settings */
export const buildClaimItConfigPreview = (settings = {}, options = {}) => {
  const organizationType = normalizeOrganizationType(options.organizationType || settings.organizationType || settings.organization_type)
  const facilityType = getNhiaFacilityType({ ...settings, organizationType })
  const payload = {
    ...settings,
    organizationType,
    facilityType,
    providerClassLevel: resolveClaimItProviderClassLevel({ ...settings, organizationType, facilityType }),
    pharmacyFacilityLevel: resolveClaimItPharmacyFacilityLevel({ ...settings, organizationType, facilityType }),
  }
  const credentialCode = getClaimItCredentialCode(payload)
  const credentialParts = splitClaimItCredentialCode(credentialCode)
  const facilityTypeCode = getClaimItFacilityType(payload)
  const providerLevel = resolveClaimItProviderLevelCode(payload, {
    ownershipTypeCode: credentialParts.ownershipCode === '02' ? 'PVT' : 'PVT',
    facilityTypeCode,
    cateringStatusCode: credentialParts.cateringStatusCode === '2' ? 'CE' : 'CE',
  })

  return {
    facilityName: normalizeText(payload.facilityName || payload.facility_name),
    providerID: getClaimItProviderCode(payload),
    providerLevel,
    providerClassLevel: payload.providerClassLevel,
    pharmacyFacilityLevel: payload.pharmacyFacilityLevel,
    facilityType,
    facilityCode: normalizeText(payload.facilityCode || payload.facility_code),
    credentialCode,
    licenseNumber: normalizeText(payload.licenseNumber || payload.license_number),
    accreditationExpiryDate: getNhiaAccreditationExpiryDate(payload),
    accreditationDateGenerated: getNhiaAccreditationDateGenerated(payload),
  }
}
// ✅ NHIA CONFIG PATCH END

export const normalizeNhisCcCode = (value) => asText(value).replace(/\D/g, '')

export const normalizeNhisGender = (value) => {
  const gender = normalizeText(value).toLowerCase()
  if (gender === 'm' || gender === 'male') return 'male'
  if (gender === 'f' || gender === 'female') return 'female'
  if (gender === 'o' || gender === 'other') return 'other'
  return gender
}

const getNhisCcCodeIssue = (value) => {
  const digits = normalizeNhisCcCode(value)
  if (!digits) return 'CCC/CC code is required before serving this NHIS claim.'
  if (digits.length !== NHIS_CC_CODE_DIGITS) return `CCC/CC code must contain exactly ${NHIS_CC_CODE_DIGITS} digits.`
  return ''
}

const getNhisCcCodeExportIssue = (value) => {
  const digits = normalizeNhisCcCode(value)
  if (!digits) return 'CCC/CC code is required before export.'
  if (digits.length !== NHIS_CC_CODE_DIGITS) return `CCC/CC code must contain exactly ${NHIS_CC_CODE_DIGITS} digits before export.`
  return ''
}

const assertNhisCcCode = (value) => {
  const issue = getNhisCcCodeIssue(value)
  if (issue) throw new Error(issue)
  return normalizeNhisCcCode(value)
}

const shouldAllowPendingClaimControl = (options = {}) =>
  ['claimit_bridge', 'direct_api'].includes(normalizeText(options.claimControlMode || options.claim_control_mode))

const normalizeOptionalNhisCcCodeForMode = (value, options = {}) => {
  const digits = normalizeNhisCcCode(value)
  if (digits) return assertNhisCcCode(digits)
  if (shouldAllowPendingClaimControl(options)) return ''
  return assertNhisCcCode(value)
}

const normalizeNhiaNewCccStatus = (value) => {
  const normalized = normalizeText(value).toLowerCase()
  if (['yes', 'y', 'true', '1'].includes(normalized)) return 'yes'
  if (['no', 'n', 'false', '0'].includes(normalized)) return 'no'
  return ''
}

const getNhiaAttendancePayload = (claimData = {}) => ({
  ...(Object.hasOwn(claimData, 'attendanceRequestId') || Object.hasOwn(claimData, 'ccc_attendance_request_id') ? { ccc_attendance_request_id: claimData.attendanceRequestId || claimData.ccc_attendance_request_id || null } : {}),
  nhia_auth_id: normalizeText(claimData.authId ?? claimData.nhiaAuthId ?? claimData.nhia_auth_id) || null,
  nhia_auth_type: normalizeText(claimData.authType ?? claimData.nhiaAuthType ?? claimData.nhia_auth_type) || null,
  nhia_new_ccc_status: normalizeNhiaNewCccStatus(
    claimData.newCcc ?? claimData.nhiaNewCccStatus ?? claimData.nhia_new_ccc_status
  ) || null,
  nhia_otac: normalizeText(claimData.otacCode ?? claimData.nhiaOtac ?? claimData.nhia_otac) || null,
  nhia_attendance_verification_status: normalizeText(
    claimData.attendanceVerificationStatus ??
      claimData.nhiaAttendanceVerificationStatus ??
      claimData.nhia_attendance_verification_status
  ) || null,
  nhia_attendance_verification_source: normalizeText(
    claimData.attendanceVerificationSource ??
      claimData.nhiaAttendanceVerificationSource ??
      claimData.nhia_attendance_verification_source
  ) || null,
})

const getNhisPrescriptionSourcePayload = (claimData = {}) => ({
  prescriber_id: toNullableUuid(claimData.prescriberId ?? claimData.prescriber_id),
  prescribing_facility_id: toNullableUuid(claimData.prescribingFacilityId ?? claimData.prescribing_facility_id),
  prescription_date: toNullableDate(claimData.prescriptionDate ?? claimData.prescription_date),
  prescription_reference: normalizeText(claimData.prescriptionReference ?? claimData.prescription_reference) || null,
  prescriber_name_snapshot: normalizeText(claimData.prescriberNameSnapshot ?? claimData.prescriber_name_snapshot) || null,
  prescriber_license_snapshot: normalizeText(claimData.prescriberLicenseSnapshot ?? claimData.prescriber_license_snapshot) || null,
  prescribing_facility_name_snapshot: normalizeText(
    claimData.prescribingFacilityNameSnapshot ?? claimData.prescribing_facility_name_snapshot
  ) || null,
  prescribing_facility_code_snapshot: normalizeText(
    claimData.prescribingFacilityCodeSnapshot ?? claimData.prescribing_facility_code_snapshot
  ) || null,
  prescription_entered_by: toNullableUuid(claimData.prescriptionEnteredBy ?? claimData.prescription_entered_by),
  prescription_entered_at: toNullableTimestamp(claimData.prescriptionEnteredAt ?? claimData.prescription_entered_at),
  prescription_updated_by: toNullableUuid(claimData.prescriptionUpdatedBy ?? claimData.prescription_updated_by),
  prescription_updated_at: toNullableTimestamp(claimData.prescriptionUpdatedAt ?? claimData.prescription_updated_at),
  prescription_entry_user_name: normalizeText(
    claimData.prescriptionEntryUserName ?? claimData.prescription_entry_user_name
  ) || null,
  prescription_update_user_name: normalizeText(
    claimData.prescriptionUpdateUserName ?? claimData.prescription_update_user_name
  ) || null,
})

const normalizeMatchText = (value) => asText(value).toLowerCase().replace(/[^a-z0-9\s]/g, ' ')

const validateMemberNumberFormat = (value, options = {}) => {
  return validateNhiaMemberNumberFormat(value, options)
}

const splitDiagnoses = (value) =>
  asText(value)
    .split(/[;\n|]/)
    .map(asText)
    .filter(Boolean)

const normalizeDiagnosisDetails = (value) => {
  const raw = typeof value === 'string'
    ? (() => {
        try {
          return JSON.parse(value)
        } catch {
          return []
        }
      })()
    : value

  if (!Array.isArray(raw)) return []

  return raw
    .map((diagnosis) => ({
      code: asText(diagnosis?.code) || null,
      label: asText(diagnosis?.label ?? diagnosis?.diagnosis ?? diagnosis?.name),
      source: asText(diagnosis?.source ?? diagnosis?.diagnosis_source) || 'Custom',
      sourceVersion: asText(diagnosis?.sourceVersion ?? diagnosis?.source_version) || null,
      custom: Boolean(diagnosis?.custom),
    }))
    .filter((diagnosis) => diagnosis.label)
}

const getDiagnosisDetailsPayload = (claimData) => {
  const details = normalizeDiagnosisDetails(claimData?.diagnosisDetails ?? claimData?.diagnosis_details)
  return details.length ? details : []
}

const isMissingOptionalClaimColumn = (error) => {
  const message = String(error?.message || '').toLowerCase()
  return (
    error?.code === 'PGRST204' ||
    message.includes('schema cache') ||
    OPTIONAL_CLAIM_SCHEMA_PAYLOAD_KEYS.some((column) => message.includes(column.toLowerCase()))
  )
}

const getMissingOptionalClaimColumns = (error) => {
  const message = String(error?.message || '').toLowerCase()
  const matchingKeys = new Set()

  OPTIONAL_CLAIM_SCHEMA_FIELD_GROUPS.forEach((fieldGroup) => {
    if (fieldGroup.some((key) => message.includes(key.toLowerCase()))) {
      fieldGroup.forEach((key) => matchingKeys.add(key))
    }
  })

  OPTIONAL_CLAIM_SCHEMA_COLUMNS.forEach((column) => {
    if (message.includes(column.toLowerCase())) {
      matchingKeys.add(column)
    }
  })

  return [...matchingKeys]
}

const isMissingClaimServicesTable = (error) => {
  const message = String(error?.message || '').toLowerCase()
  return (
    ['42P01', 'PGRST200', 'PGRST205'].includes(error?.code) ||
    message.includes('nhis_claim_services') ||
    message.includes('relationship') ||
    message.includes('schema cache')
  )
}

const isMissingOptionalClaimMedicineColumn = (error) => {
  const message = String(error?.message || '').toLowerCase()
  return (
    error?.code === 'PGRST204' ||
    message.includes('schema cache') ||
    message.includes('medicine_access_level') ||
    message.includes('required_pharmacy_level') ||
    message.includes('prescribed_qty') ||
    message.includes('served_qty') ||
    message.includes('serving_status') ||
    message.includes('reason_if_not_fully_served') ||
    message.includes('entered_by_claims_officer') ||
    message.includes('served_by_mca') ||
    message.includes('entered_at') ||
    message.includes('served_at')
  )
}

const OPTIONAL_CLAIM_MEDICINE_SCHEMA_COLUMNS = [
  'medicine_access_level',
  'required_pharmacy_level',
  'prescribed_qty',
  'served_qty',
  'serving_status',
  'reason_if_not_fully_served',
  'entered_by_claims_officer',
  'served_by_mca',
  'entered_at',
  'served_at',
]

const stripClaimSchemaColumns = (payload, columns = OPTIONAL_CLAIM_SCHEMA_COLUMNS) => {
  const stripped = { ...payload }
  columns.forEach((column) => {
    delete stripped[column]
  })
  return stripped
}

const stripOptionalClaimSchemaColumns = (payload, error = null) => {
  const missingColumns = getMissingOptionalClaimColumns(error)
  return stripClaimSchemaColumns(
    payload,
    missingColumns.length ? missingColumns : OPTIONAL_CLAIM_SCHEMA_PAYLOAD_KEYS
  )
}

const stripUnavailableOptionalClaimSchemaColumns = (payload, existingRow) => {
  if (!existingRow || typeof existingRow !== 'object') return { ...payload }

  return stripClaimSchemaColumns(
    payload,
    OPTIONAL_CLAIM_SCHEMA_COLUMNS.filter((column) => !(column in existingRow))
  )
}

const hasPrescriptionAttachmentPayload = (payload = {}) =>
  PRESCRIPTION_ATTACHMENT_SCHEMA_KEYS.some((key) => {
    const value = payload[key]
    return value !== null && value !== undefined && value !== ''
  })

const wouldDiscardPrescriptionAttachment = (payload, fallbackPayload) =>
  hasPrescriptionAttachmentPayload(payload) &&
  PRESCRIPTION_ATTACHMENT_SCHEMA_KEYS.some((key) => (
    payload[key] !== null &&
    payload[key] !== undefined &&
    payload[key] !== '' &&
    !(key in fallbackPayload)
  ))

const buildMissingPrescriptionAttachmentSchemaError = () => {
  const error = new Error(
    'Prescription file upload completed, but the NHIS claim attachment database fields are missing. Run the latest HealthFlow Cloud migrations, then save the claim again.'
  )
  return Object.assign(error, { code: 'NHIS_ATTACHMENT_SCHEMA_MISSING' })
}

const MAX_OPTIONAL_CLAIM_SCHEMA_FALLBACK_ATTEMPTS = OPTIONAL_CLAIM_SCHEMA_COLUMNS.length + 1

const withOptionalClaimSchemaFallback = async (payload, write) => {
  let writePayload = { ...payload }
  const strippedColumns = new Set()

  for (let attempt = 0; attempt < MAX_OPTIONAL_CLAIM_SCHEMA_FALLBACK_ATTEMPTS; attempt += 1) {
    const result = await write(writePayload)
    if (!result.error || !isMissingOptionalClaimColumn(result.error)) {
      return result
    }

    const nextPayload = stripOptionalClaimSchemaColumns(writePayload, result.error)
    Object.keys(writePayload).forEach((key) => {
      if (!(key in nextPayload)) strippedColumns.add(key)
    })

    if (wouldDiscardPrescriptionAttachment(payload, nextPayload)) {
      return { data: null, error: buildMissingPrescriptionAttachmentSchemaError() }
    }

    if (Object.keys(nextPayload).length === Object.keys(writePayload).length) {
      const fallbackPayload = stripClaimSchemaColumns(writePayload, [...strippedColumns, ...OPTIONAL_CLAIM_SCHEMA_COLUMNS])
      if (wouldDiscardPrescriptionAttachment(payload, fallbackPayload)) {
        return { data: null, error: buildMissingPrescriptionAttachmentSchemaError() }
      }
      writePayload = fallbackPayload
    } else {
      writePayload = nextPayload
    }
  }

  return await write(writePayload)
}

const insertNhisClaimWithSchemaFallback = async (payload) => {
  // This form can stay open a long time (patient lookup, prescription upload, multiple medicines); refresh a
  // near-expired session before the write so it isn't sent as an unauthenticated request. See the helper for why.
  await ensureFreshSupabaseSessionBeforeWrite()
  return await withOptionalClaimSchemaFallback(payload, async (insertPayload) =>
    await withRowLevelSecurityRetry(() =>
      supabase
        .from('nhis_claims')
        .insert([insertPayload])
        .select()
        .single()
    )
  )
}

const updateNhisClaimWithSchemaFallback = async (id, payload, expectedUpdatedAt = '') => {
  await ensureFreshSupabaseSessionBeforeWrite()
  const result = await withOptionalClaimSchemaFallback(payload, async (updatePayload) =>
    await withRowLevelSecurityRetry(() => {
      let query = supabase
        .from('nhis_claims')
        .update(updatePayload)
        .eq('id', id)

      if (expectedUpdatedAt) query = query.eq('updated_at', expectedUpdatedAt)

      return expectedUpdatedAt
        ? query.select().maybeSingle()
        : query.select().single()
    })
  )

  if (expectedUpdatedAt && !result.error && !result.data) {
    const conflict = new Error(
      'This claim was changed by another staff member after you opened it. Reload the claim before saving so their work is not overwritten.'
    )
    return { data: null, error: Object.assign(conflict, { code: 'NHIS_CLAIM_CONFLICT' }) }
  }

  return result
}

const getNhisDuplicatePatientKey = (claim = {}) => {
  const member = nhisDuplicateMemberKey(claim)
  if (member) return `member:${member}`
  const patient = claim.patientId || claim.patient_id
  return patient ? `patient:${patient}` : ''
}

const getNhisDuplicateServiceDate = (claim = {}) =>
  normalizeText(
    claim.serviceDate ||
      claim.service_date ||
      claim.serviceDateFrom ||
      claim.service_date_from ||
      claim.dispensaryDate ||
      claim.dispensary_date
  )

const getNhisClaimDuplicateKey = (claim = {}) => {
  if (isVoidedNhisClaim(claim.status)) return ''
  const patientKey = getNhisDuplicatePatientKey(claim)
  const serviceDate = getNhisDuplicateServiceDate(claim)
  const ccc = normalizeNhisCcCode(claim.ccc_no || claim.cccNo)
  const facility = claim.organization_id || claim.organizationId || ''
  return patientKey && serviceDate && ccc ? `${facility}|${patientKey}|${serviceDate}|${ccc}` : ''
}

const getNhisDuplicateLabel = (claim = {}) =>
  normalizeText(claim.claim_number || claim.claimNumber) ||
  [claim.surname, claim.otherNames || claim.other_names].filter(Boolean).join(' ').trim() ||
  'Existing claim'

const getNhisDuplicateBlockMessage = (duplicate = {}) =>
  `Duplicate NHIS claim blocked: ${getNhisDuplicateLabel(duplicate)} has the same member/patient, CCC/CC code, and service date.`

const buildNhisDuplicateClaimGroups = (claims = []) => {
  const groupsByKey = new Map()
  for (const claim of claims) {
    const key = getNhisClaimDuplicateKey(claim)
    if (!key) continue
    const group = groupsByKey.get(key) || {
      key,
      member: normalizeText(claim.member_no || claim.memberNo || claim.hin),
      patientName: [claim.surname, claim.other_names || claim.otherNames].filter(Boolean).join(' ').trim(),
      serviceDate: getNhisDuplicateServiceDate(claim),
      totalAmount: Number(claim.total_amount ?? claim.totalAmount ?? 0),
      claims: [],
    }
    group.claims.push(claim)
    groupsByKey.set(key, group)
  }

  return Array.from(groupsByKey.values()).filter((group) => {
    if (group.claims.length <= 1) return false
    const sets = group.claims.map((claim) => new Set((claim.nhis_claim_medicines || claim.medicines || []).map((medicine) => normalizeText(medicine.drug_code || medicine.drugCode || medicine.code)).filter(Boolean)))
    // Different recorded medication sets are separate prescriptions, not
    // duplicate claims. Keep groups with missing medication data for review.
    if (sets.some((set) => set.size === 0)) return true
    return sets.every((set) => set.size === sets[0].size && [...set].every((code) => sets[0].has(code)))
  })
}

// A group an administrator or claims officer has reviewed and recorded as "not a
// duplicate" stops blocking export. The decision names the exact claims it
// covered, so a claim that joins the group later makes the stored set differ and
// the group blocks again. Reviews that cannot be loaded never unblock anything.
const sortedClaimIdKey = (ids = []) => [...new Set((ids || []).map((id) => normalizeText(id)).filter(Boolean))].sort().join(',')

export const partitionNhisDuplicateGroups = (groups = [], reviews = []) => {
  const activeReviews = new Map()
  for (const review of reviews || []) {
    if (!review || review.revoked_at) continue
    activeReviews.set(`${normalizeText(review.group_key)}#${sortedClaimIdKey(review.claim_ids)}`, review)
  }
  const blocking = []
  const reviewed = []
  for (const group of groups || []) {
    const review = activeReviews.get(`${group.key}#${sortedClaimIdKey((group.claims || []).map((claim) => claim.id))}`)
    if (review) reviewed.push({ ...group, review })
    else blocking.push(group)
  }
  return { blocking, reviewed }
}

const loadActiveNhisDuplicateReviews = async (organizationId = '') => {
  if (!organizationId || shouldUseBranchServer()) return []
  try {
    const { data, error } = await supabase
      .from('nhis_duplicate_reviews')
      .select('id, group_key, claim_ids, reason, reviewed_by, reviewed_at, revoked_at')
      .eq('organization_id', organizationId)
      .is('revoked_at', null)
    if (error) return []
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

// Active "not a duplicate" decisions for the facility, with the claim numbers
// they cover, so an administrator can see and withdraw them.
export const listActiveNhisDuplicateReviews = async (organizationId = '') => {
  const orgId = normalizeText(organizationId)
  if (!orgId) return []
  const { data, error } = await supabase
    .from('nhis_duplicate_reviews')
    .select('id, group_key, claim_ids, service_date, ccc_no, reason, reviewed_by, reviewed_at')
    .eq('organization_id', orgId)
    .is('revoked_at', null)
    .order('reviewed_at', { ascending: false })
  if (error) throw error
  const reviews = Array.isArray(data) ? data : []
  const claimIds = [...new Set(reviews.flatMap((review) => review.claim_ids || []))]
  const claimsById = new Map()
  if (claimIds.length) {
    const { data: claimRows, error: claimError } = await supabase
      .from('nhis_claims')
      .select('id, claim_number, surname, other_names, status')
      .in('id', claimIds)
    if (claimError) throw claimError
    for (const claim of claimRows || []) claimsById.set(claim.id, claim)
  }
  return reviews.map((review) => ({
    ...review,
    claims: (review.claim_ids || []).map((id) => {
      const claim = claimsById.get(id) || {}
      return {
        id,
        claim_number: normalizeText(claim.claim_number),
        patientName: [claim.surname, claim.other_names].filter(Boolean).join(' ').trim(),
        status: normalizeText(claim.status),
      }
    }),
  }))
}

export const reviewNhisDuplicateGroup = async ({ groupKey, claimIds, reason } = {}) => {
  const trimmedReason = normalizeText(reason)
  if (trimmedReason.length < 10) throw new Error('Enter a reason of at least 10 characters.')
  await ensureFreshSupabaseSessionBeforeWrite()
  const { data, error } = await supabase.rpc('review_nhis_duplicate_group', {
    p_group_key: normalizeText(groupKey),
    p_claim_ids: [...new Set((claimIds || []).map((id) => normalizeText(id)).filter(Boolean))],
    p_reason: trimmedReason,
  })
  if (error) throw error
  return data
}

export const revokeNhisDuplicateReview = async ({ reviewId, reason } = {}) => {
  const trimmedReason = normalizeText(reason)
  if (trimmedReason.length < 5) throw new Error('Enter a reason of at least 5 characters.')
  await ensureFreshSupabaseSessionBeforeWrite()
  const { error } = await supabase.rpc('revoke_nhis_duplicate_review', {
    p_review_id: normalizeText(reviewId),
    p_reason: trimmedReason,
  })
  if (error) throw error
}

export const isNhisDuplicateClaimsError = (error) =>
  error?.code === 'NHIS_DUPLICATE_CLAIMS' && Array.isArray(error.duplicateGroups)

export const isNhisCccDuplicateError = (error) => error?.code === 'NHIS_CCC_DUPLICATE'

export const isNhisReadinessClaimsError = (error) =>
  error?.code === 'NHIS_READINESS_CLAIMS' && Array.isArray(error.readinessIssues)

const createNhisDuplicateClaimsError = (duplicateGroups = [], extra = {}) => {
  const firstClaim = duplicateGroups[0]?.claims?.[0] || {}
  const summaries = duplicateGroups.map((group) => ({
    key: group.key,
    member: group.member,
    patientName: group.patientName,
    serviceDate: group.serviceDate,
    totalAmount: group.totalAmount,
    claims: group.claims.map((claim) => ({
      id: normalizeText(claim.id),
      claim_number: normalizeText(claim.claim_number || claim.claimNumber),
      surname: normalizeText(claim.surname),
      other_names: normalizeText(claim.other_names || claim.otherNames),
      member_no: normalizeText(claim.member_no || claim.memberNo),
      hin: normalizeText(claim.hin),
      folder_no: normalizeText(claim.folder_no || claim.folderNo),
      service_date_from: normalizeText(claim.service_date_from || claim.serviceDate),
      total_amount: Number(claim.total_amount ?? claim.totalAmount ?? 0),
      medicines: (claim.nhis_claim_medicines || claim.medicines || []).map((medicine) => ({
        drug_code: normalizeText(medicine.drug_code || medicine.drugCode || medicine.code),
        description: normalizeText(medicine.description || medicine.name),
      })).filter((medicine) => medicine.drug_code || medicine.description),
      status: normalizeText(claim.status),
      created_at: normalizeText(claim.created_at || claim.createdAt),
      updated_at: normalizeText(claim.updated_at || claim.updatedAt),
    })),
  }))
  return Object.assign(new Error(getNhisDuplicateBlockMessage(firstClaim)), {
    code: 'NHIS_DUPLICATE_CLAIMS', duplicateGroups: summaries,
    exportBlockingIssues: Array.isArray(extra.exportBlockingIssues) ? extra.exportBlockingIssues : [],
  })
}

const summarizeNhisReadinessClaim = (claim = {}, issues = []) => ({
  id: normalizeText(claim.id),
  claim_number: normalizeText(claim.claim_number || claim.claimNumber),
  surname: normalizeText(claim.surname),
  other_names: normalizeText(claim.other_names || claim.otherNames),
  patientName: [claim.surname, claim.other_names || claim.otherNames].filter(Boolean).join(' ').trim(),
  member_no: normalizeText(claim.member_no || claim.memberNo),
  hin: normalizeText(claim.hin),
  folder_no: normalizeText(claim.folder_no || claim.folderNo),
  service_date_from: normalizeText(claim.service_date_from || claim.serviceDate),
  total_amount: Number(claim.total_amount ?? claim.totalAmount ?? 0),
  status: normalizeText(claim.status),
  created_at: normalizeText(claim.created_at || claim.createdAt),
  updated_at: normalizeText(claim.updated_at || claim.updatedAt),
  issues: Array.isArray(issues) ? issues.filter(Boolean).map(String) : [],
})

const createNhisReadinessClaimsError = (incompleteClaims = []) => {
  const readinessIssues = incompleteClaims.map(({ claim, issues }) => summarizeNhisReadinessClaim(claim, issues))
  const first = readinessIssues[0]
  const error = new Error(
    `NHIA readiness checklist failed for ${readinessIssues.length} claim(s). ` +
    `${first?.claim_number || 'First claim'}: ${(first?.issues || []).slice(0, 3).join(' ')}`
  )
  return Object.assign(error, { code: 'NHIS_READINESS_CLAIMS', readinessIssues })
}

const _assertNoDuplicateNhisClaimsForTransfer = (claims = []) => {
  const duplicateGroups = buildNhisDuplicateClaimGroups(claims)
  if (duplicateGroups.length) {
    throw createNhisDuplicateClaimsError(duplicateGroups)
  }
}

// NHIS-007: "early refill review", "same medicine code" and "similar active ingredient" export blockers stay blocked unless an
// organization administrator explicitly enables the policy. A missing or
// unavailable policy is fail-closed. Duplicate exports are no longer governed by
// an organization policy: duplicate groups always require the per-group review.
export const getNhisEarlyRefillExportPolicy = async (organizationId) => {
  const orgId = normalizeText(organizationId)
  if (!orgId || !supabase) return { organization_id: orgId, allow_early_refill_exports: false }
  try {
    const { data, error } = await supabase.rpc('get_nhis_early_refill_export_policy', { p_org: orgId })
    if (error) throw error
    return data || { organization_id: orgId, allow_early_refill_exports: false }
  } catch (error) {
    console.warn('[NHIS] Early refill export policy unavailable; keeping early refill claims blocked.', error)
    return { organization_id: orgId, allow_early_refill_exports: false, unavailable: true }
  }
}

export const saveNhisEarlyRefillExportPolicy = async (organizationId, allowEarlyRefillExports) => {
  const orgId = normalizeText(organizationId)
  if (!orgId || !supabase) throw new Error('An organization is required to change early refill export policy.')
  const { data, error } = await supabase.rpc('save_nhis_early_refill_export_policy', {
    p_org: orgId,
    p_allow_early_refill_exports: Boolean(allowEarlyRefillExports),
  })
  if (error) throw error
  return data || { organization_id: orgId, allow_early_refill_exports: Boolean(allowEarlyRefillExports) }
}

const DIAGNOSIS_TREATMENT_RULES = [
  {
    label: 'Malaria',
    diagnosis: ['malaria', 'plasmodium', 'b50', 'b51', 'b52', 'b53', 'b54'],
    treatments: ['artem', 'lumefantrine', 'amodiaquine', 'artesunate', 'quinine', 'sulfadoxine', 'pyrimethamine', 'primaquine'],
  },
  {
    label: 'Hypertension',
    diagnosis: ['hypertension', 'blood pressure', 'hypertensive', 'i10', 'i11', 'i12', 'i13', 'i15'],
    treatments: ['amlodipine', 'nifedipine', 'lisinopril', 'losartan', 'bendro', 'bendroflumethiazide', 'atenolol', 'methyldopa', 'hydrochlorothiazide', 'bisoprolol', 'captopril', 'enalapril', 'valsartan'],
  },
  {
    label: 'Diabetes',
    diagnosis: ['diabetes', 'diabetic', 'e10', 'e11', 'e12', 'e13', 'e14'],
    treatments: ['metformin', 'insulin', 'glibenclamide', 'gliclazide', 'glimepiride', 'sitagliptin'],
  },
  {
    label: 'Asthma',
    diagnosis: ['asthma', 'wheeze', 'bronchospasm', 'j45', 'j46'],
    treatments: ['salbutamol', 'aminophylline', 'beclometasone', 'beclomethasone', 'prednisolone', 'hydrocortisone', 'ipratropium', 'budesonide'],
  },
  {
    label: 'Infection',
    diagnosis: ['infection', 'sepsis', 'pneumonia', 'tonsillitis', 'otitis', 'uti', 'urinary', 'cellulitis', 'abscess', 'wound', 'typhoid', 'bacterial'],
    treatments: ['amoxicillin', 'ampicillin', 'co amoxiclav', 'amoxiclav', 'cefuroxime', 'ceftriaxone', 'cefixime', 'cephalexin', 'ciprofloxacin', 'azithromycin', 'metronidazole', 'doxycycline', 'cloxacillin', 'flucloxacillin', 'gentamicin', 'erythromycin'],
  },
  {
    label: 'Pain or fever',
    diagnosis: ['pain', 'headache', 'fever', 'pyrexia', 'migraine', 'r50', 'r51'],
    treatments: ['paracetamol', 'acetaminophen', 'ibuprofen', 'diclofenac', 'aspirin', 'tramadol'],
  },
  {
    label: 'Diarrhoea',
    diagnosis: ['diarrhoea', 'diarrhea', 'gastroenteritis', 'dysentery', 'cholera', 'a09'],
    treatments: ['ors', 'oral rehydration', 'zinc', 'metronidazole', 'ciprofloxacin'],
  },
  {
    label: 'Gastritis or ulcer',
    diagnosis: ['ulcer', 'gastritis', 'gerd', 'dyspepsia', 'reflux', 'k21', 'k25', 'k26', 'k29', 'k30'],
    treatments: ['omeprazole', 'ranitidine', 'antacid', 'pantoprazole', 'lansoprazole', 'esomeprazole'],
  },
  {
    label: 'Anaemia',
    diagnosis: ['anaemia', 'anemia', 'd50', 'd51', 'd52', 'd53', 'd64'],
    treatments: ['ferrous', 'folic', 'iron'],
  },
  {
    label: 'Allergy',
    diagnosis: ['allergy', 'allergic', 'urticaria', 'pruritus', 'rash', 'l50', 't78'],
    treatments: ['chlorpheniramine', 'cetirizine', 'loratadine', 'promethazine', 'hydrocortisone', 'prednisolone'],
  },
  {
    label: 'Cough or cold',
    diagnosis: ['cough', 'cold', 'urti', 'upper respiratory', 'rhinitis', 'j00', 'j06'],
    treatments: ['chlorpheniramine', 'cetirizine', 'dextromethorphan', 'guaifenesin', 'salbutamol', 'paracetamol'],
  },
  {
    label: 'Eye infection',
    diagnosis: ['conjunctivitis', 'eye infection', 'keratitis', 'h10', 'h16'],
    treatments: ['chloramphenicol', 'tetracycline eye', 'ciprofloxacin eye', 'gentamicin eye', 'ofloxacin eye'],
  },
  {
    label: 'Helminthiasis',
    diagnosis: ['worm', 'helminth', 'helminthiasis', 'schistosomiasis', 'b65', 'b76', 'b77', 'b78', 'b79', 'b80', 'b82'],
    treatments: ['albendazole', 'mebendazole', 'praziquantel'],
  },
]

const SUPPORTIVE_TREATMENT_KEYWORDS = [
  'paracetamol', 'acetaminophen', 'ors', 'oral rehydration', 'zinc', 'multivitamin',
  'vitamin', 'normal saline', 'dextrose', 'water for injection', 'syringe', 'needle',
  'cotton wool', 'plaster', 'gloves',
]

const ALWAYS_REVIEW_TREATMENT_KEYWORDS = [
  'amoxicillin', 'ampicillin', 'augmentin', 'azithromycin', 'ceftriaxone', 'cefuroxime',
  'cefixime', 'cephalexin', 'ciprofloxacin', 'cloxacillin', 'co amoxiclav', 'doxycycline',
  'erythromycin', 'gentamicin', 'levofloxacin', 'metronidazole', 'tetracycline', 'tinidazole',
  'artem', 'lumefantrine', 'amodiaquine', 'artesunate', 'quinine',
  'metformin', 'insulin', 'glibenclamide', 'gliclazide',
  'amlodipine', 'nifedipine', 'lisinopril', 'losartan',
  'salbutamol', 'aminophylline',
]

const splitRuleTerms = (value) => {
  if (Array.isArray(value)) {
    return value.map(asText).filter(Boolean)
  }
  return asText(value)
    .split(/[;,|]/)
    .map(asText)
    .filter(Boolean)
}

const normalizeClinicalRule = (rule) => ({
  id: rule?.id || null,
  label: asText(rule?.label ?? rule?.diagnosis_label),
  diagnosis: splitRuleTerms(rule?.diagnosis ?? rule?.diagnosis_keywords),
  treatments: splitRuleTerms(rule?.treatments ?? rule?.allowed_drug_keywords),
  drugCodes: splitRuleTerms(rule?.drugCodes ?? rule?.allowed_drug_codes).map((code) => code.toUpperCase()),
  severity: asText(rule?.severity || 'block').toLowerCase() === 'warn' ? 'warn' : 'block',
  organizationType: normalizeRuleOrganizationType(rule?.organizationType ?? rule?.organization_type ?? 'hospital'),
  isActive: rule?.is_active !== false && rule?.isActive !== false,
})

const normalizeClinicalRules = (rules = []) =>
  (rules || [])
    .map(normalizeClinicalRule)
    .filter((rule) => rule.isActive && rule.label && rule.diagnosis.length && (rule.treatments.length || rule.drugCodes.length))

const getDefaultClinicalRules = () => DIAGNOSIS_TREATMENT_RULES.map((rule) => normalizeClinicalRule(rule))

const getEffectiveClinicalRules = (rules = DIAGNOSIS_TREATMENT_RULES) => {
  const defaultRules = getDefaultClinicalRules()
  const providedRules = normalizeClinicalRules(rules)
  const effectiveRules = new Map(
    defaultRules
      .filter((rule) => ['hospital', 'all'].includes(rule.organizationType))
      .map((rule) => [normalizeMatchText(rule.label), rule])
  )

  providedRules
    .filter((rule) => ['hospital', 'all'].includes(rule.organizationType))
    .forEach((rule) => {
      effectiveRules.set(normalizeMatchText(rule.label), rule)
    })

  return [...effectiveRules.values()]
}

const getDiagnosisMatchText = (claimData) => {
  const diagnosisDetails = normalizeDiagnosisDetails(claimData?.diagnosisDetails ?? claimData?.diagnosis_details)
  return normalizeMatchText([
    getClaimField(claimData, 'diagnosis'),
    ...diagnosisDetails.flatMap((diagnosis) => [diagnosis.label, diagnosis.code]),
  ].filter(Boolean).join(' '))
}

const getClaimDiagnosisLabels = (claimData = {}) => {
  const labels = [
    ...normalizeDiagnosisDetails(claimData?.diagnosisDetails ?? claimData?.diagnosis_details)
      .map((diagnosis) => diagnosis.label),
    ...splitDiagnoses(getClaimField(claimData, 'diagnosis')),
  ]
  const seen = new Set()
  return labels.filter((label) => {
    const key = normalizeMatchText(label)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const getRuleDiagnosisLabels = (claimData = {}, rule = {}) => {
  const diagnosisLabels = getClaimDiagnosisLabels(claimData)
  const matchingLabels = diagnosisLabels.filter((label) => {
    const normalizedLabel = normalizeMatchText(label)
    return rule.diagnosis.some((keyword) => normalizedLabel.includes(normalizeMatchText(keyword)))
  })

  return matchingLabels.length ? matchingLabels : diagnosisLabels
}

const formatDiagnosisList = (diagnoses = []) => {
  if (!diagnoses.length) return 'the recorded diagnosis'
  if (diagnoses.length === 1) return diagnoses[0]
  return `${diagnoses.slice(0, -1).join(', ')} and ${diagnoses[diagnoses.length - 1]}`
}

const getTreatmentCategoryLabel = (rule = {}) => {
  if (normalizeMatchText(rule.label) === 'pain or fever') return 'analgesic/antipyretic medicine'
  return `${rule.label} medicine/category`
}

const getOptionLabel = (options = [], value = '') =>
  options.find((option) => option.value === asText(value))?.label || asText(value)

const getHospitalEncounterOutcome = (claimData = {}) =>
  asText(claimData?.encounterOutcome ?? claimData?.encounter_outcome)

const getHospitalNoMedicineReason = (claimData = {}) =>
  asText(claimData?.noMedicineReason ?? claimData?.no_medicine_reason)

const getHospitalNoLabReason = (claimData = {}) =>
  asText(claimData?.noLabReason ?? claimData?.no_lab_reason)

const getHospitalNoProcedureReason = (claimData = {}) =>
  asText(claimData?.noProcedureReason ?? claimData?.no_procedure_reason)

const HOSPITAL_NO_INTERNAL_MEDICINE_OUTCOMES = new Set([
  'advice_only',
  'observation',
  'follow_up',
  'awaiting_lab_result',
  'lab_only',
  'procedure_only',
  'external_prescription',
  'referred',
  'admitted',
  'patient_declined',
  'no_treatment_indicated',
])

const HOSPITAL_NO_INTERNAL_LAB_OUTCOMES = new Set([
  'advice_only',
  'observation',
  'follow_up',
  'awaiting_lab_result',
  'external_prescription',
  'referred',
  'admitted',
  'patient_declined',
  'no_treatment_indicated',
])

const hasHospitalNoMedicineExplanation = (claimData = {}) =>
  Boolean(
    HOSPITAL_NO_INTERNAL_MEDICINE_OUTCOMES.has(getHospitalEncounterOutcome(claimData)) ||
      getHospitalNoMedicineReason(claimData) ||
      asText(claimData?.externalPrescriptionStatus ?? claimData?.external_prescription_status)
  )

const hasHospitalNoLabExplanation = (claimData = {}) =>
  Boolean(
    HOSPITAL_NO_INTERNAL_LAB_OUTCOMES.has(getHospitalEncounterOutcome(claimData)) ||
      getHospitalNoLabReason(claimData)
  )

const getHospitalNoMedicineExplanationMessage = (claimData = {}) => {
  const outcome = getHospitalEncounterOutcome(claimData)
  const noMedicineReason = getHospitalNoMedicineReason(claimData)
  const externalStatus = asText(claimData?.externalPrescriptionStatus ?? claimData?.external_prescription_status)
  const details = [
    outcome ? `outcome: ${getOptionLabel(HOSPITAL_ENCOUNTER_OUTCOME_OPTIONS, outcome)}` : '',
    noMedicineReason ? `reason: ${getOptionLabel(HOSPITAL_NO_MEDICINE_REASON_OPTIONS, noMedicineReason)}` : '',
    externalStatus ? `external prescription: ${externalStatus}` : '',
  ].filter(Boolean).join('; ')

  return details
    ? `No internal medicine was dispensed. This is documented by ${details}.`
    : 'No medicine was dispensed. Add an encounter outcome or no-medicine reason if treatment was deferred, referred, declined, unavailable, or not clinically indicated.'
}

const getHospitalNoLabExplanationMessage = (claimData = {}) => {
  const outcome = getHospitalEncounterOutcome(claimData)
  const noLabReason = getHospitalNoLabReason(claimData)
  const details = [
    outcome ? `outcome: ${getOptionLabel(HOSPITAL_ENCOUNTER_OUTCOME_OPTIONS, outcome)}` : '',
    noLabReason ? `reason: ${getOptionLabel(HOSPITAL_NO_LAB_REASON_OPTIONS, noLabReason)}` : '',
  ].filter(Boolean).join('; ')

  return details
    ? `No internal laboratory investigation was recorded. This is documented by ${details}.`
    : 'No laboratory investigation was recorded. Add an encounter outcome or no-lab reason if testing was deferred, declined, referred, unavailable, or not clinically indicated.'
}

const getHospitalNoProcedureExplanationMessage = (claimData = {}) => {
  const noProcedureReason = getHospitalNoProcedureReason(claimData)
  if (!noProcedureReason) return ''
  return `No internal procedure was recorded. This is documented by reason: ${getOptionLabel(HOSPITAL_NO_PROCEDURE_REASON_OPTIONS, noProcedureReason)}.`
}

const getDiagnosisTreatmentMismatchMessage = (claimData = {}, rule = {}) => {
  const isPainOrFeverRule = normalizeMatchText(rule.label) === 'pain or fever'
  const diagnoses = isPainOrFeverRule
    ? getClaimDiagnosisLabels(claimData)
    : getRuleDiagnosisLabels(claimData, rule)
  const diagnosisLabel = formatDiagnosisList(diagnoses)
  if (isPainOrFeverRule) {
    return `${diagnosisLabel} ${diagnoses.length === 1 ? 'is' : 'are'} associated with fever, but no analgesic/antipyretic medicine was found. Reason: add a pain/fever-relief medicine or document why none was required before saving corrections/submission.`
  }

  return `${diagnosisLabel}: no matching ${getTreatmentCategoryLabel(rule)} was found. Reason: correct the diagnosis or add a medicine/category that matches the recorded diagnosis before saving corrections/submission.`
}

const ruleMatchesTreatment = (rule, treatmentText, treatmentCodes = new Set()) => {
  const codeMatches = rule.drugCodes.length && rule.drugCodes.some((code) => treatmentCodes.has(code))
  const keywordMatches = rule.treatments.length && rule.treatments.some((keyword) => treatmentText.includes(normalizeMatchText(keyword)))
  return Boolean(codeMatches || keywordMatches)
}

const getMedicineMismatchReviewText = (medicine = {}) =>
  normalizeMatchText([
    medicine?.description,
    medicine?.genericName,
    medicine?.generic_name,
    medicine?.drugName,
    medicine?.drug_name,
    medicine?.drugCode,
    medicine?.drug_code,
  ].filter(Boolean).join(' '))

const isSupportiveTreatment = (medicineText) =>
  SUPPORTIVE_TREATMENT_KEYWORDS.some((keyword) => medicineText.includes(normalizeMatchText(keyword)))

const shouldStrictlyExplainTreatment = (medicineText) =>
  ALWAYS_REVIEW_TREATMENT_KEYWORDS.some((keyword) => medicineText.includes(normalizeMatchText(keyword)))

const getDiagnosisTreatmentMismatchBlockers = (claimData, medicines = [], rules = DIAGNOSIS_TREATMENT_RULES, options = {}) => {
  const diagnosis = getDiagnosisMatchText(claimData)
  if (!diagnosis) return []

  const normalizedRules = getEffectiveClinicalRules(rules)
  const matchedRules = normalizedRules.filter((rule) =>
    rule.diagnosis.some((keyword) => diagnosis.includes(keyword))
  )

  if (!matchedRules.length) {
    return (medicines || []).length && (options.finalSubmission || options.requireMedicineDirections)
      ? ['Diagnosis-treatment rule not found for the recorded diagnosis. Import or add a clinical rule before final submission to reduce rejection risk.']
      : []
  }

  const treatmentText = normalizeMatchText(
    (medicines || [])
      .map((medicine) => [
        medicine?.description,
        medicine?.genericName,
        medicine?.generic_name,
        medicine?.drugCode,
        medicine?.drug_code,
      ].filter(Boolean).join(' '))
      .join(' ')
  )
  const treatmentCodes = new Set(
    (medicines || [])
      .map((medicine) => asText(medicine?.drugCode ?? medicine?.drug_code).toUpperCase())
      .filter(Boolean)
  )

  const blockers = matchedRules
    .filter((rule) => {
      if (rule.severity !== 'block') return false
      return !ruleMatchesTreatment(rule, treatmentText, treatmentCodes)
    })
    .map((rule) => getDiagnosisTreatmentMismatchMessage(claimData, rule))

  ;(medicines || []).forEach((medicine, index) => {
    const medicineText = getMedicineMismatchReviewText(medicine)
    if (!medicineText || isSupportiveTreatment(medicineText)) return

    const medicineCode = asText(medicine?.drugCode ?? medicine?.drug_code).toUpperCase()
    const medicineCodes = new Set(medicineCode ? [medicineCode] : [])
    const explainedByClaimDiagnosis = matchedRules.some((rule) => ruleMatchesTreatment(rule, medicineText, medicineCodes))
    if (explainedByClaimDiagnosis) return

    const explainedByOtherRule = normalizedRules.find((rule) => ruleMatchesTreatment(rule, medicineText, medicineCodes))
    const label = `Medicine ${index + 1}`
    if (explainedByOtherRule) {
      blockers.push(`${label}: ${getMedicineDescription(medicine)} appears to be for ${explainedByOtherRule.label}, but that diagnosis is not recorded on this claim.`)
      return
    }

    if (shouldStrictlyExplainTreatment(medicineText)) {
      blockers.push(`${label}: ${getMedicineDescription(medicine)} is clinically significant but is not explained by the recorded diagnosis. Add the supporting diagnosis or remove the medicine.`)
    }
  })

  return blockers
}

const getProviderPrescribingLevel = (claimData = {}, options = {}) =>
  normalizeClaimItProviderClassLevel(
    options.providerClassLevel ??
      options.provider_class_level ??
      options.facilityLevel ??
      options.facility_level ??
      claimData?.providerClassLevel ??
      claimData?.provider_class_level ??
      claimData?.facilityLevel ??
      claimData?.facility_level
  )

const getFirstPresentField = (source = {}, keys = []) => {
  for (const key of keys) {
    const value = source?.[key]
    if (Array.isArray(value) ? value.length : asText(value)) return value
  }
  return ''
}

const parseHospitalProviderClassList = (value) => {
  if (Array.isArray(value)) {
    return value.map((level) => normalizeClaimItProviderClassLevel(level)).filter(Boolean)
  }

  const text = asText(value)
  if (!text) return []

  if (text.startsWith('[')) {
    try {
      return parseHospitalProviderClassList(JSON.parse(text))
    } catch {
      // Fall through to delimiter parsing for malformed copied values.
    }
  }

  return text
    .split(/[,\s;/|]+/)
    .map((level) => normalizeClaimItProviderClassLevel(level))
    .filter(Boolean)
}

const getHighestHospitalProviderClassLevel = (levels = []) =>
  levels
    .map((level) => normalizeClaimItProviderClassLevel(level))
    .filter(Boolean)
    .sort((left, right) => (HOSPITAL_PROVIDER_CLASS_RANKS[right] || 0) - (HOSPITAL_PROVIDER_CLASS_RANKS[left] || 0))[0] || ''

const canHospitalProviderAccessLevel = (providerLevel, requiredLevel) => {
  const provider = normalizeClaimItProviderClassLevel(providerLevel)
  const required = normalizeClaimItProviderClassLevel(requiredLevel)
  return Boolean(provider && required && (HOSPITAL_PROVIDER_CLASS_RANKS[provider] || 0) >= (HOSPITAL_PROVIDER_CLASS_RANKS[required] || 0))
}

const ANTIBIOTIC_KEYWORDS = [
  'amoxicillin', 'ampicillin', 'augmentin', 'azithromycin', 'ceftriaxone', 'cefuroxime',
  'cefixime', 'cephalexin', 'ciprofloxacin', 'cloxacillin', 'co amoxiclav', 'doxycycline',
  'erythromycin', 'gentamicin', 'levofloxacin', 'metronidazole', 'tetracycline', 'tinidazole',
]

const INFECTION_DIAGNOSIS_KEYWORDS = [
  'abscess', 'cellulitis', 'cholera', 'diarrhoea', 'diarrhea', 'dysentery', 'infection',
  'otitis', 'pneumonia', 'sepsis', 'sinusitis', 'tonsillitis', 'typhoid', 'uti', 'urinary',
]

const SUPPORTING_INVESTIGATION_RULES = [
  {
    label: 'Malaria',
    diagnosis: ['malaria'],
    investigations: ['malaria test', 'rdt', 'rapid diagnostic', 'blood film', 'mp test'],
    message: 'Malaria: supporting malaria test/RDT or blood film should be documented before final submission.',
  },
  {
    label: 'Typhoid fever',
    diagnosis: ['typhoid'],
    investigations: ['widal', 'blood culture', 'stool culture', 'cbc', 'full blood count'],
    message: 'Typhoid fever: supporting Widal, culture, or CBC should be documented before final submission.',
  },
  {
    label: 'Diabetes',
    diagnosis: ['diabetes', 'diabetic'],
    investigations: ['glucose', 'fbs', 'rbs', 'hba1c', 'urinalysis'],
    message: 'Diabetes: glucose/HbA1c or urinalysis monitoring should be documented where applicable.',
  },
]

const UNUSUAL_INVESTIGATION_RULES = [
  {
    diagnosisLabel: 'Malaria',
    diagnosis: ['malaria', 'plasmodium', 'b50', 'b51', 'b52', 'b53', 'b54'],
    investigation: ['typhoid', 'widal', 'enteric fever', 'salmonella'],
    associatedDiagnosis: ['typhoid', 'enteric fever', 'salmonella'],
    expectedInvestigations: ['Malaria RDT', 'Blood film / microscopy'],
    message:
      'Diagnosis-Lab Review: Typhoid/Widal testing is unusual for a malaria-only diagnosis. Add typhoid/enteric fever as an additional diagnosis or remove the lab if it was selected in error.',
  },
  {
    diagnosisLabel: 'Typhoid fever',
    diagnosis: ['typhoid', 'enteric fever', 'salmonella'],
    investigation: ['malaria test', 'malaria rdt', 'rdt', 'blood film', 'mp test'],
    associatedDiagnosis: ['malaria', 'plasmodium'],
    expectedInvestigations: ['Widal', 'Blood culture', 'CBC / full blood count'],
    message:
      'Diagnosis-Lab Review: Malaria testing is unusual for a typhoid-only diagnosis. Add malaria as an additional diagnosis or remove the lab if it was selected in error.',
  },
]

const GENDER_CONFLICT_RULES = [
  {
    gender: 'male',
    terms: ['antenatal', 'pregnancy', 'pregnant', 'labour', 'delivery', 'abortion', 'uterine', 'ovarian', 'cervix'],
    message: 'Critical: male patient has a pregnancy/obstetric or female reproductive diagnosis. Correct patient gender or diagnosis before submission.',
  },
  {
    gender: 'female',
    terms: ['prostate', 'prostatic', 'bph', 'testicular', 'testis', 'undescended testis'],
    message: 'Critical: female patient has a male reproductive diagnosis. Correct patient gender or diagnosis before submission.',
  },
]

const MAJOR_PROCEDURE_KEYWORDS = [
  'ct scan', 'mri', 'surgery', 'surgical', 'theatre', 'operation', 'laparotomy',
  'appendectomy', 'caesarean', 'cesarean', 'orthopaedic', 'orthopedic',
]

const SIMPLE_DIAGNOSIS_KEYWORDS = ['malaria', 'headache', 'urti', 'cold', 'gastroenteritis']
const PROCEDURE_DIAGNOSIS_KEYWORDS = ['appendicitis', 'fracture', 'trauma', 'obstetric', 'delivery', 'surgical', 'tumour', 'tumor']
const CHRONIC_DIAGNOSIS_KEYWORDS = ['hypertension', 'diabetes', 'diabetic', 'asthma', 'hiv', 'ckd', 'kidney']
const DIAGNOSIS_PROCEDURE_CONFLICT_RULES = [
  {
    diagnosis: ['malaria', 'plasmodium', 'b50', 'b51', 'b52', 'b53', 'b54'],
    procedure: ['caesarean', 'cesarean', 'c-section', 'delivery', 'labour', 'obstetric', 'prostate', 'prostatic', 'chemotherapy', 'radiotherapy'],
    allowedDiagnosis: ['pregnancy', 'pregnant', 'labour', 'delivery', 'obstetric', 'prostate', 'prostatic', 'cancer', 'malignant', 'neoplasm', 'tumour', 'tumor'],
    label: 'malaria diagnosis',
  },
  {
    diagnosis: ['pregnancy', 'pregnant', 'antenatal', 'labour', 'delivery', 'obstetric'],
    procedure: ['prostate', 'prostatic', 'testicular', 'testis'],
    allowedDiagnosis: ['prostate', 'prostatic', 'testicular', 'testis'],
    label: 'pregnancy/obstetric diagnosis',
  },
  {
    diagnosis: ['asthma', 'wheeze', 'bronchospasm', 'j45', 'j46'],
    procedure: ['chemotherapy', 'radiotherapy', 'oncology'],
    allowedDiagnosis: ['cancer', 'malignant', 'neoplasm', 'tumour', 'tumor', 'oncology'],
    label: 'asthma diagnosis',
  },
  {
    diagnosis: ['hypertension', 'blood pressure', 'hypertensive', 'i10', 'i11', 'i12', 'i13', 'i15'],
    procedure: ['insulin administration', 'diabetes clinic', 'diabetic'],
    allowedDiagnosis: ['diabetes', 'diabetic', 'e10', 'e11', 'e12', 'e13', 'e14'],
    label: 'hypertension diagnosis',
  },
]

const calculateAge = (dateOfBirth) => {
  if (!dateOfBirth) return null
  const dob = new Date(dateOfBirth)
  if (Number.isNaN(dob.getTime())) return null
  const today = new Date()
  let age = today.getFullYear() - dob.getFullYear()
  const monthDelta = today.getMonth() - dob.getMonth()
  if (monthDelta < 0 || (monthDelta === 0 && today.getDate() < dob.getDate())) age -= 1
  return age
}

const getTariffAgeBandIssue = (ageBand, patientAge, serviceLabel) => {
  const raw = asText(ageBand).toLowerCase().replace(/\s+/g, '')
  const normalized = normalizeMatchText(ageBand)
  if (!normalized) return null
  if (patientAge === null) {
    return `${serviceLabel}: patient date of birth is required to validate tariff age band ${ageBand}.`
  }
  if (/under|below|less/.test(normalized) && normalized.includes('12') && patientAge >= 12) {
    return `${serviceLabel}: tariff age band ${ageBand} is for patients under 12, but this patient is ${patientAge}.`
  }
  if ((raw.includes('<12') || raw.includes('under12') || raw.includes('below12') || normalized.includes('lt12')) && patientAge >= 12) {
    return `${serviceLabel}: tariff age band ${ageBand} is for patients under 12, but this patient is ${patientAge}.`
  }
  if ((raw.includes('>=12') || raw.includes('≥12') || normalized.includes('12yrsandabove') || normalized.includes('12yearsandabove')) && patientAge < 12) {
    return `${serviceLabel}: tariff age band ${ageBand} is for patients 12 and above, but this patient is ${patientAge}.`
  }
  return null
}

const normalizeTariffCatalogItem = (item = {}) => ({
  id: asText(item.id ?? item.nhiaTariffItemId ?? item.nhia_tariff_item_id),
  tariffVersion: asText(item.tariffVersion ?? item.tariff_version) || NHIA_TARIFF_VERSION,
  facilityGroup: asText(item.facilityGroup ?? item.facility_group),
  cateringOption: asText(item.cateringOption ?? item.catering_option),
  mdc: asText(item.mdc),
  gdrgCode: asText(item.gdrgCode ?? item.gdrg_code).toUpperCase(),
  description: asText(item.description),
  tariffAmount: asNumber(item.tariffAmount ?? item.tariff_amount ?? item.unitPrice ?? item.unit_price),
  ageBand: asText(item.ageBand ?? item.age_band),
  providerClassLevel: normalizeClaimItProviderClassLevel(item.providerClassLevel ?? item.provider_class_level),
  minimumProviderClassLevel: normalizeClaimItProviderClassLevel(
    getFirstPresentField(item, HOSPITAL_PROVIDER_CLASS_FIELD_KEYS)
  ),
  allowedProviderClassLevels: parseHospitalProviderClassList(
    getFirstPresentField(item, HOSPITAL_PROVIDER_CLASS_LIST_FIELD_KEYS)
  ),
  sourceFile: asText(item.sourceFile ?? item.source_file),
  sourcePage: item.sourcePage ?? item.source_page ?? null,
})

export const isTemporaryUniversalNhiaTariff = (item = {}) =>
  asText(item.sourceFile ?? item.source_file) === TEMPORARY_UNIVERSAL_NHIA_TARIFF_SOURCE

const getHospitalServiceKindFromText = (service = {}) => {
  const text = normalizeMatchText([
    service.gdrgCode,
    service.gdrg_code,
    service.mdc,
    service.description,
    service.facilityGroup,
    service.facility_group,
  ].filter(Boolean).join(' '))
  if (text.includes('inpatient') || text.includes('admission') || text.includes('ward') || text.includes('alos')) return 'inpatient'
  if (['investigation', 'laboratory', 'lab', 'x ray', 'xray', 'scan', 'ultrasound'].some((term) => text.includes(normalizeMatchText(term)))) return 'investigation'
  if (['procedure', 'surgery', 'operation', 'theatre', 'incision', 'excision'].some((term) => text.includes(normalizeMatchText(term)))) return 'procedure'
  if (text.includes('zoom')) return 'zoom'
  if (text.includes('referral') || text.includes('referred')) return 'referral'
  if (['opd', 'out patient', 'outpatient', 'consultation'].some((term) => text.includes(term))) return 'opd'
  return 'tariff'
}

const getHospitalTariffGroupMinimumLevelFromText = (service = {}) => {
  if (isTemporaryUniversalNhiaTariff(service)) return ''
  const text = normalizeMatchText(
    [
      service.facilityGroup,
      service.facility_group,
      service.tariffGroup,
      service.tariff_group,
      service.providerTypeDescription,
      service.provider_type_description,
    ].filter(Boolean).join(' ')
  )
  if (!text) return ''

  const match = HOSPITAL_TARIFF_GROUP_MINIMUM_LEVELS.find((rule) =>
    rule.terms.some((term) => text.includes(normalizeMatchText(term)))
  )
  return match?.level || ''
}

export const isNhiaTariffItemAllowedForProviderClass = (item = {}, providerClassLevel = '') => {
  const providerLevel = normalizeClaimItProviderClassLevel(providerClassLevel)
  if (!providerLevel) return true

  const normalizedItem = normalizeTariffCatalogItem(item)
  const allowedLevels = normalizedItem.allowedProviderClassLevels
  if (allowedLevels.length && !allowedLevels.includes(providerLevel)) return false

  const minimumLevel = getHighestHospitalProviderClassLevel([
    normalizedItem.minimumProviderClassLevel,
    getHospitalTariffGroupMinimumLevelFromText(item),
    HOSPITAL_SERVICE_KIND_MINIMUM_LEVELS[getHospitalServiceKindFromText(item)],
  ])

  return !minimumLevel || canHospitalProviderAccessLevel(providerLevel, minimumLevel)
}

export const getApplicableNhiaTariffItems = (
  items = [],
  { facilityGroup = '', cateringOption = '', providerClassLevel = '' } = {}
) => {
  const activeItems = (Array.isArray(items) ? items : [])
    .filter((item) => item?.is_active !== false)
    .filter((item) => isNhiaTariffItemAllowedForProviderClass(item, providerClassLevel))
  const exactItems = activeItems.filter((item) =>
    (!facilityGroup || asText(item.facility_group ?? item.facilityGroup) === facilityGroup) &&
    (!cateringOption || asText(item.catering_option ?? item.cateringOption) === cateringOption)
  )
  if (exactItems.length) return exactItems

  return activeItems.filter((item) =>
    asText(item.tariff_version ?? item.tariffVersion) === NHIA_TARIFF_VERSION &&
    asText(item.facility_group ?? item.facilityGroup) === TEMPORARY_UNIVERSAL_NHIA_TARIFF_GROUP &&
    asText(item.catering_option ?? item.cateringOption) === TEMPORARY_UNIVERSAL_NHIA_TARIFF_CATERING &&
    isTemporaryUniversalNhiaTariff(item)
  )
}

const getTariffCatalogKey = ({ tariffVersion = '', facilityGroup = '', cateringOption = '', gdrgCode = '' } = {}) =>
  [
    asText(tariffVersion || NHIA_TARIFF_VERSION).toLowerCase(),
    asText(facilityGroup).toLowerCase(),
    asText(cateringOption).toLowerCase(),
    asText(gdrgCode).toUpperCase(),
  ].join('|')

const getTariffCatalogLookup = (items = []) => {
  const byId = new Map()
  const byKey = new Map()
  ;(items || []).map(normalizeTariffCatalogItem).forEach((item) => {
    if (!item.gdrgCode) return
    if (item.id) byId.set(item.id, item)
    byKey.set(getTariffCatalogKey(item), item)
  })
  return { byId, byKey }
}

const getExpectedTariffForService = (service, lookup) => {
  if (!lookup) return null
  return lookup.byId.get(service.nhiaTariffItemId) ||
    lookup.byKey.get(getTariffCatalogKey(service)) ||
    null
}

const amountsDiffer = (a, b) => {
  const left = Number(a)
  const right = Number(b)
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false
  return Math.abs(left - right) >= 0.01
}

const getMedicineCode = (medicine = {}) => asText(medicine?.drugCode ?? medicine?.drug_code).toUpperCase()

const getMedicineDescription = (medicine = {}) =>
  asText(
    medicine?.description ??
      medicine?.genericName ??
      medicine?.generic_name ??
      medicine?.drugName ??
      medicine?.drug_name ??
      getMedicineCode(medicine)
  )

const getMedicineClinicalText = (medicine = {}) =>
  normalizeMatchText([
    medicine?.description,
    medicine?.genericName,
    medicine?.generic_name,
    medicine?.drugName,
    medicine?.drug_name,
    medicine?.dosageForm,
    medicine?.dosage_form,
    medicine?.drugCode,
    medicine?.drug_code,
  ].filter(Boolean).join(' '))

const includesAnyTerm = (text, terms = []) =>
  terms.some((term) => text.includes(normalizeMatchText(term)))

const getClaimItemText = (item = {}) =>
  normalizeMatchText(
    typeof item === 'string'
      ? item
      : [
          item?.name,
          item?.label,
          item?.description,
          item?.service,
          item?.serviceName,
          item?.service_name,
          item?.procedure,
          item?.procedureName,
          item?.procedure_name,
          item?.code,
        ].filter(Boolean).join(' ')
  )

const getClaimItems = (claimData = {}, options = {}, keys = []) =>
  keys.flatMap((key) => {
    const value = options[key] ?? claimData[key]
    if (!value) return []
    return Array.isArray(value) ? value : [value]
  })

const getNhiaTariffServices = (claimData = {}, options = {}) =>
  getClaimItems(claimData, options, [
    'nhiaTariffServices',
    'nhia_tariff_services',
    'nhisClaimServices',
    'nhis_claim_services',
    'claimServices',
  ])

const getTariffServiceCode = (service = {}) =>
  asText(service?.gdrgCode ?? service?.gdrg_code ?? service?.serviceCode ?? service?.service_code).toUpperCase()

const getTariffServiceDescription = (service = {}) =>
  asText(service?.description ?? service?.serviceDescription ?? service?.service_description ?? getTariffServiceCode(service))

const normalizeNhiaTariffServiceLine = (line = {}, claimData = {}) => {
  const unitPrice = asNumber(line.unitPrice ?? line.unit_price ?? line.tariffAmount ?? line.tariff_amount)
  const quantity = asNumber(line.quantity ?? line.qty ?? 1)
  const totalAmount = asNumber(line.totalAmount ?? line.total_amount)
  const safeQuantity = Number.isFinite(quantity) ? quantity : 1
  const safeUnitPrice = Number.isFinite(unitPrice) && unitPrice >= 0 ? unitPrice : 0
  const computedTotal = safeUnitPrice * Math.max(safeQuantity, 0)

  return {
    nhiaTariffItemId: asText(line.nhiaTariffItemId ?? line.nhia_tariff_item_id ?? line.id) || null,
    tariffVersion: asText(line.tariffVersion ?? line.tariff_version) || NHIA_TARIFF_VERSION,
    facilityGroup: asText(line.facilityGroup ?? line.facility_group) || null,
    cateringOption: asText(line.cateringOption ?? line.catering_option) || null,
    mdc: asText(line.mdc) || null,
    gdrgCode: getTariffServiceCode(line),
    description: getTariffServiceDescription(line),
    ageBand: asText(line.ageBand ?? line.age_band) || null,
    unitPrice: safeUnitPrice,
    quantity: safeQuantity,
    serviceDate: asText(line.serviceDate ?? line.service_date) || asText(claimData.serviceDate ?? claimData.service_date_from) || null,
    totalAmount: Number.isFinite(totalAmount) && totalAmount >= 0 ? totalAmount : computedTotal,
    providerClassLevel: normalizeClaimItProviderClassLevel(line.providerClassLevel ?? line.provider_class_level),
    minimumProviderClassLevel: normalizeClaimItProviderClassLevel(
      getFirstPresentField(line, HOSPITAL_PROVIDER_CLASS_FIELD_KEYS)
    ),
    allowedProviderClassLevels: parseHospitalProviderClassList(
      getFirstPresentField(line, HOSPITAL_PROVIDER_CLASS_LIST_FIELD_KEYS)
    ),
    sourceFile: asText(line.sourceFile ?? line.source_file) || null,
    sourcePage: line.sourcePage ?? line.source_page ?? null,
  }
}

const normalizeNhiaTariffServiceLines = (lines = [], claimData = {}) =>
  (lines || []).map((line) => normalizeNhiaTariffServiceLine(line, claimData))

const addUnique = (list, message) => {
  if (message && !list.includes(message)) list.push(message)
}

const parseDurationDays = (duration) => {
  const value = normalizeMatchText(duration)
  if (!value) return null
  const fractionMatch = value.match(/\b(\d+)\s*\/\s*7\b/)
  if (fractionMatch) return Number(fractionMatch[1])
  const numberMatch = value.match(/\b(\d+(?:\.\d+)?)\b/)
  if (!numberMatch) return null
  const amount = Number(numberMatch[1])
  if (!Number.isFinite(amount) || amount <= 0) return null
  if (value.includes('week')) return Math.round(amount * 7)
  if (value.includes('month')) return Math.round(amount * 30)
  return Math.round(amount)
}

const STRICT_NHIS_DURATION_PATTERN = /^([1-9]\d*) (day|days|week|weeks|month|months)$/

// New/changed medicine directions must be exact. The existing permissive
// parser remains exclusively for reviewing and repairing historical claims.
export const validateNhisMedicineDurationInput = (duration) => {
  const value = normalizeText(duration)
  const match = value.match(STRICT_NHIS_DURATION_PATTERN)
  if (!match) {
    return 'Invalid duration. Use “1 day”, “24 days”, “1 week”, “2 weeks”, “1 month”, or “2 months”.'
  }
  const amount = Number(match[1])
  const unit = match[2]
  if ((amount === 1 && !['day', 'week', 'month'].includes(unit)) ||
      (amount > 1 && !['days', 'weeks', 'months'].includes(unit))) {
    return 'Invalid duration. Singular and plural must match the number, for example “1 week” or “2 weeks”.'
  }
  return ''
}

// Export-only interpretation of historical NHIS durations. Clinical entry
// validation remains strict; normalization never writes back to the record.
const resolveNhisExportDurationDays = (duration) => {
  const value = typeof duration === 'number' ? String(duration) : normalizeText(duration)
  const match = value.trim().match(/^([0-9]+)(?:\s+(days?|weeks?|months?))?$/i)
  if (!match) return null
  const unit = (match[2] || 'days').toLowerCase()
  const days = Number(match[1]) * (unit.startsWith('week') ? 7 : unit.startsWith('month') ? 30 : 1)
  return Number.isSafeInteger(days) && days > 0 ? days : null
}

export const normalizeClaimItDurationForExport = (duration) => {
  const days = resolveNhisExportDurationDays(duration)
  if (!days) return { value: null, unit: null, desc: null }
  return {
    value: Number(days).toFixed(2),
    unit: 'DAYS',
    desc: `${days} Days`,
  }
}

export const normalizeNhisManualDurationCorrection = (duration) => {
  const value = normalizeText(duration).trim()
  const match = value.match(/^(\d+)\s*days?$/i)
  if (!match) return null

  const days = Number(match[1])
  if (!Number.isSafeInteger(days) || days <= 0) return null
  return `${days} day${days === 1 ? '' : 's'}`
}

export const analyzeNhisDurationForRepair = (duration) => {
  const originalValue = typeof duration === 'number' ? String(duration) : normalizeText(duration)
  const value = originalValue.toLowerCase().replace(/\s+/g, ' ').trim()
  if (!value) {
    return { status: 'manual', originalValue, proposedValue: '', reason: 'Duration is missing.' }
  }

  const days = resolveNhisExportDurationDays(duration)
  if (days !== null) {
    return { status: 'valid', originalValue, proposedValue: originalValue, days,
      exportNormalizedValue: `${days} day${days === 1 ? '' : 's'}`,
      reason: 'Duration is exportable in days. The clinical record remains unchanged.' }
  }
  return { status: 'manual', originalValue, proposedValue: '',
    reason: 'Missing or invalid duration: verify the original prescription. A positive whole number and recognized day, week or month unit are required; bare numbers mean days.' }
}

export const buildNhisDurationRepairReview = (claims = []) => {
  const rows = []
  ;(claims || []).forEach((claim) => {
    const medicines = claim.nhis_claim_medicines || claim.medicines || []
    medicines.forEach((medicine, medicineIndex) => {
      const analysis = analyzeNhisDurationForRepair(medicine.duration)
      rows.push({
        ...analysis,
        claimId: claim.id,
        claimNumber: claim.claim_number || claim.claimNumber || claim.id,
        medicineId: medicine.id,
        medicineIndex,
        medicineCode: medicine.drug_code || medicine.drugCode || '',
        medicineName: medicine.description || medicine.generic_name || medicine.drug_name || 'Medicine',
      })
    })
  })
  return {
    claimsScanned: (claims || []).length,
    valuesScanned: rows.length,
    alreadyValid: rows.filter((row) => row.status === 'valid').length,
    automaticallyCorrected: 0,
    exportNormalizations: rows.filter((row) => row.status === 'valid' && row.exportNormalizedValue !== row.originalValue).length,
    manualReview: rows.filter((row) => row.status === 'manual').length,
    rows,
    repairRows: rows.filter((row) => row.status !== 'valid'),
  }
}

export const applyNhisDurationRepairs = async (repairs = []) => {
  if (!Array.isArray(repairs) || !repairs.length) return []
  if (shouldUseBranchServer()) {
    throw new Error('Duration repair requires an online cloud connection so every correction can be recorded in the immutable audit trail.')
  }
  const payload = repairs.map((repair) => {
    const analyzed = analyzeNhisDurationForRepair(repair.newValue || repair.proposedValue)
    if (validateNhisMedicineDurationInput(repair.newValue || repair.proposedValue) || analyzed.status !== 'valid') {
      throw new Error('Every repaired duration must be a positive whole number followed by day or days.')
    }
    return {
      medicine_id: repair.medicineId,
      old_duration: repair.originalValue || null,
      new_duration: `${analyzed.days} day${analyzed.days === 1 ? '' : 's'}`,
      repair_type: repair.repairType || (repair.status === 'automatic' ? 'automatic' : 'manual'),
    }
  })
  const { data, error } = await supabase.rpc('repair_nhis_claim_medicine_durations', {
    p_repairs: payload,
  })
  if (error) throw error
  return Array.isArray(data) ? data : []
}

const parseFrequencyPerDay = (frequency) => {
  const value = normalizeMatchText(frequency)
  if (!value) return null
  if (/\b(qid|qds|four times)\b/.test(value)) return 4
  if (/\b(tds|tid|three times)\b/.test(value)) return 3
  if (/\b(bd|bid|twice|two times)\b/.test(value)) return 2
  if (/\b(od|daily|once|mane|morning|nocte|night)\b/.test(value)) return 1
  const hourlyMatch = value.match(/\b(\d+)\s*hour/)
  if (hourlyMatch) {
    const hours = Number(hourlyMatch[1])
    return hours > 0 ? Math.ceil(24 / hours) : null
  }
  const timesMatch = value.match(/\b(\d+)\s*(?:x|times)\b/)
  if (timesMatch) return Number(timesMatch[1])
  return null
}

const parseDoseUnits = (dose) => {
  const value = normalizeMatchText(dose)
  if (!value) return 1
  const match = value.match(/\b(\d+(?:\.\d+)?)\s*(tablet|tab|capsule|cap|ml|sachet|vial|ampoule|suppository|puff|drop)s?\b/)
  if (!match) return 1
  const amount = Number(match[1])
  return Number.isFinite(amount) && amount > 0 ? amount : 1
}

const getDuplicateMedicineIssues = (medicines = [], strict = false) => {
  const seenByCode = new Map()
  const seenByDescription = new Map()
  const blockers = []
  const warnings = []

  medicines.forEach((medicine, index) => {
    const label = `Medicine ${index + 1}`
    const code = getMedicineCode(medicine)
    const description = normalizeMatchText(getMedicineDescription(medicine))

    if (code) {
      if (seenByCode.has(code)) {
        addUnique(blockers, `High: duplicate medicine code ${code} appears on the claim. Merge the quantities or remove the repeated line.`)
      } else {
        seenByCode.set(code, label)
      }
      return
    }

    if (description) {
      if (seenByDescription.has(description)) {
        const message = `${label}: possible duplicate medicine "${getMedicineDescription(medicine)}"; confirm it is clinically intentional.`
        if (strict) addUnique(blockers, `High: ${message}`)
        else addUnique(warnings, message)
      } else {
        seenByDescription.set(description, label)
      }
    }
  })

  return { blockers, warnings }
}

const getGenderDiagnosisIssues = (claimData = {}) => {
  const gender = normalizeMatchText(getClaimField(claimData, 'gender'))
  const diagnosisText = getDiagnosisMatchText(claimData)
  if (!gender || !diagnosisText) return []

  return GENDER_CONFLICT_RULES
    .filter((rule) => gender.includes(rule.gender) && includesAnyTerm(diagnosisText, rule.terms))
    .map((rule) => rule.message)
}

const getAgeClinicalIssues = (patientAge, medicines = [], claimData = {}) => {
  const blockers = []
  const warnings = []
  if (patientAge === null) return { blockers, warnings }

  const diagnosisText = getDiagnosisMatchText(claimData)
  if (patientAge < 8) {
    medicines.forEach((medicine, index) => {
      const text = getMedicineClinicalText(medicine)
      if (includesAnyTerm(text, ['tetracycline', 'doxycycline'])) {
        blockers.push(`Medicine ${index + 1}: tetracycline/doxycycline is age-restricted for children under 8. Use an approved alternative or document specialist justification.`)
      }
    })
  }

  if (patientAge < 16) {
    medicines.forEach((medicine, index) => {
      const text = getMedicineClinicalText(medicine)
      if (includesAnyTerm(text, ['aspirin', 'acetylsalicylic'])) {
        warnings.push(`Medicine ${index + 1}: aspirin is usually restricted in children; confirm indication and documentation before submission.`)
      }
    })
  }

  if (patientAge < 12 && includesAnyTerm(diagnosisText, ['hypertension', 'diabetes', 'ckd'])) {
    warnings.push('Pediatric chronic diagnosis selected; confirm age, diagnosis, and specialist documentation before submission.')
  }

  return { blockers, warnings }
}

const getDrugDiagnosisIssues = (claimData = {}, medicines = [], strict = false) => {
  const blockers = []
  const warnings = []
  const diagnosisText = getDiagnosisMatchText(claimData)
  if (!diagnosisText || !medicines.length) return { blockers, warnings }

  const hasInfectionDiagnosis = includesAnyTerm(diagnosisText, INFECTION_DIAGNOSIS_KEYWORDS)
  const hasMalariaDiagnosis = diagnosisText.includes('malaria')

  medicines.forEach((medicine, index) => {
    const label = `Medicine ${index + 1}`
    const text = getMedicineClinicalText(medicine)
    const isAntibiotic = includesAnyTerm(text, ANTIBIOTIC_KEYWORDS)

    if (isAntibiotic && !hasInfectionDiagnosis) {
      const message = `${label}: antibiotic/antimicrobial medicine is not supported by the recorded diagnosis. Add the infection diagnosis/clinical notes or remove the medicine.`
      if (strict || hasMalariaDiagnosis) addUnique(blockers, `High: ${message}`)
      else addUnique(warnings, message)
    }

    if (hasMalariaDiagnosis && includesAnyTerm(text, ['ceftriaxone', 'ciprofloxacin', 'tinidazole', 'surgery', 'theatre'])) {
      addUnique(blockers, `High: ${label}: this item is unusual for malaria-only claims. Add a supporting diagnosis or remove it before submission.`)
    }
  })

  return { blockers, warnings }
}

// Oversupply early warning (warning only, never blocks). Counted oral units only: liquids, creams,
// inhalers and injections are dispensed by pack, so the dose estimate does not apply to them.
const NHIS_OVERSUPPLY_WARNING_RATIO = 1.25
const NHIS_OVERSUPPLY_WARNING_MIN_EXCESS = 3
const isCountedOralUnit = (medicine = {}) =>
  /\b(tablet|tab|capsule|cap)s?\b/.test(normalizeMatchText(medicine?.unit ?? medicine?.dosageForm ?? ''))

const getQuantityCostIssues = (claimData = {}, medicines = [], strict = false) => {
  const blockers = []
  const warnings = []
  const diagnosisText = getDiagnosisMatchText(claimData)
  const isChronic = includesAnyTerm(diagnosisText, CHRONIC_DIAGNOSIS_KEYWORDS)

  medicines.forEach((medicine, index) => {
    const label = `Medicine ${index + 1}`
    const quantity = asNumber(medicine?.dispensedQty ?? medicine?.dispensed_qty)
    const unitPrice = asNumber(medicine?.unitPrice ?? medicine?.unit_price)
    const total = Number.isFinite(quantity) && Number.isFinite(unitPrice) ? quantity * unitPrice : 0

    if (quantity > 180 && !isChronic) {
      addUnique(blockers, `High: ${label}: quantity ${quantity} is unusually high for an acute claim. Reduce quantity or add chronic/clinical justification.`)
    } else if (quantity > 90 && !isChronic) {
      addUnique(warnings, `${label}: quantity ${quantity} looks high for an acute claim; confirm duration and clinical justification.`)
    }

    const days = parseDurationDays(medicine?.duration)
    const perDay = parseFrequencyPerDay(medicine?.frequency)
    const doseUnits = parseDoseUnits(medicine?.dose)
    if (quantity > 0 && days && perDay) {
      const expected = Math.ceil(days * perDay * doseUnits)
      if (expected > 0 && quantity > expected * 3) {
        const message = `${label}: dispensed quantity ${quantity} is far above the dose/frequency/duration estimate (${expected}). Correct the quantity or directions.`
        if (strict) addUnique(blockers, `High: ${message}`)
        else addUnique(warnings, message)
      } else if (isCountedOralUnit(medicine) && expected > 0 &&
        quantity > expected * NHIS_OVERSUPPLY_WARNING_RATIO &&
        quantity - expected >= NHIS_OVERSUPPLY_WARNING_MIN_EXCESS) {
        // NHIA vetting cuts "oversupply" claims well below the 3x block above, so warn earlier.
        // Warning only: a pack that cannot be split may legitimately exceed the exact need.
        addUnique(warnings, `${label}: dispensed quantity ${quantity} is more than the dose, frequency and duration need (${expected}). NHIA vetting often reduces this as oversupply. Lower the quantity or correct the directions.`)
      }
    }

    if (total > 1500) {
      addUnique(warnings, `${label}: line total GHS ${total.toFixed(2)} is unusually high; confirm tariff, quantity, and authorization.`)
    }
  })

  return { blockers, warnings }
}

const getSupportingInvestigationIssues = (claimData = {}, options = {}, strict = false) => {
  if (!strict) return []
  const diagnosisText = getDiagnosisMatchText(claimData)
  const investigationText = getClaimItems(claimData, options, ['labs', 'labInvestigations', 'investigations', 'claimInvestigations'])
    .map(getClaimItemText)
    .join(' ')

  return SUPPORTING_INVESTIGATION_RULES
    .filter((rule) => includesAnyTerm(diagnosisText, rule.diagnosis))
    .filter((rule) => !investigationText || !includesAnyTerm(investigationText, rule.investigations))
    .map((rule) => rule.message)
}

const getInvestigationMismatchWarnings = (claimData = {}, options = {}, strict = false) => {
  if (!strict) return []
  const diagnosisText = getDiagnosisMatchText(claimData)
  if (!diagnosisText) return []

  const explicitInvestigations = getClaimItems(claimData, options, ['labs', 'labInvestigations', 'investigations', 'claimInvestigations'])
  const serviceInvestigations = getClaimItems(claimData, options, ['services', 'claimServices', 'nhiaTariffServices'])
  const investigations = [...explicitInvestigations, ...serviceInvestigations]
  if (!investigations.length) return []

  const warnings = []
  for (const investigation of investigations) {
    const investigationText = getClaimItemText(investigation)
    if (!investigationText) continue

    UNUSUAL_INVESTIGATION_RULES
      .filter((rule) => includesAnyTerm(diagnosisText, rule.diagnosis))
      .filter((rule) => includesAnyTerm(investigationText, rule.investigation))
      .filter((rule) => !includesAnyTerm(diagnosisText, rule.associatedDiagnosis))
      .forEach((rule) => {
        const serviceName = asText(
          typeof investigation === 'string'
            ? investigation
            : investigation.description || investigation.label || investigation.name || investigation.gdrgCode || investigation.gdrg_code
        ) || 'Selected investigation'
        addUnique(
          warnings,
          `${rule.message} Service: ${serviceName}. Expected for ${rule.diagnosisLabel}: ${rule.expectedInvestigations.join(', ')}.`
        )
      })
  }

  return warnings
}

const getProcedureMismatchIssues = (claimData = {}, options = {}, strict = false) => {
  const diagnosisText = getDiagnosisMatchText(claimData)
  const procedureText = getClaimItems(claimData, options, ['procedures', 'services', 'claimServices'])
    .map(getClaimItemText)
    .join(' ')
  if (!diagnosisText || !procedureText) return []
  const conflictMessages = DIAGNOSIS_PROCEDURE_CONFLICT_RULES
    .filter((rule) => includesAnyTerm(diagnosisText, rule.diagnosis))
    .filter((rule) => includesAnyTerm(procedureText, rule.procedure))
    .filter((rule) => !includesAnyTerm(diagnosisText, rule.allowedDiagnosis))
    .map((rule) =>
      `Diagnosis-Treatment Mismatch: selected treatment/procedure is not clinically compatible with the recorded ${rule.label}. Review the diagnosis or treatment before submitting this claim.`
    )

  if (conflictMessages.length) return [...new Set(conflictMessages)]
  if (!includesAnyTerm(procedureText, MAJOR_PROCEDURE_KEYWORDS)) return []
  if (!includesAnyTerm(diagnosisText, SIMPLE_DIAGNOSIS_KEYWORDS)) return []
  if (includesAnyTerm(diagnosisText, PROCEDURE_DIAGNOSIS_KEYWORDS)) return []

  const message = 'High: major procedure or imaging item is not supported by the recorded diagnosis. Add a supporting diagnosis/pre-authorization or remove the item.'
  return strict ? [message] : [`${message} Confirm before final submission.`]
}

const getChronicDiseaseWarnings = (claimData = {}, options = {}, strict = false) => {
  if (!strict) return []
  const diagnosisText = getDiagnosisMatchText(claimData)
  const clinicalText = getClaimItems(claimData, options, ['vitals', 'labs', 'labInvestigations', 'investigations', 'clinicalNotes'])
    .map(getClaimItemText)
    .join(' ')
  const warnings = []

  if (includesAnyTerm(diagnosisText, ['hypertension', 'blood pressure']) && !includesAnyTerm(clinicalText, ['bp', 'blood pressure'])) {
    warnings.push('Hypertension: BP reading/monitoring should be documented before final submission.')
  }
  if (includesAnyTerm(diagnosisText, ['diabetes', 'diabetic']) && !includesAnyTerm(clinicalText, ['glucose', 'fbs', 'rbs', 'hba1c'])) {
    warnings.push('Diabetes: glucose or HbA1c monitoring should be documented before final submission.')
  }
  if (includesAnyTerm(diagnosisText, ['asthma']) && !includesAnyTerm(clinicalText, ['spo2', 'oxygen saturation', 'peak flow', 'wheeze'])) {
    warnings.push('Asthma: respiratory findings such as SpO2/peak flow/wheeze should be documented before final submission.')
  }

  return warnings
}

const getClaimRisk = (blockers = [], warnings = []) => {
  const score = Math.min(100, blockers.length * 25 + warnings.length * 8)
  const level = score >= 75 ? 'critical' : score >= 50 ? 'high' : score >= 25 ? 'moderate' : score > 0 ? 'low' : 'clean'
  return { score, level }
}

const MCA_CLAIM_LEVEL_ISSUE_PATTERNS = [
  /^Patient /i,
  /^Folder number/i,
  /^Prescribing facility/i,
  /^Prescriber /i,
  /^Date of dispensing\/service/i,
  /^NHIS member number/i,
  /^Ghana Card/i,
  /^NHIA CCC/i,
  /^CCC/i,
  /^Diagnosis/i,
  /^Attach the scanned prescription/i,
  /^Set the NHIA/i,
  /^Pharmacy NHIS claims cannot include/i,
]
const MCA_MEDICINE_LEVEL_ISSUE_PATTERNS = [
  /^Add at least one medicine/i,
  /^Medicine \d+:/i,
  /^High: duplicate medicine/i,
  /^High: Medicine \d+:/i,
  /^High: .*medicine/i,
]
const MCA_CLAIMS_OFFICER_MEDICINE_COMPLETION_PATTERNS = [
  /^Medicine \d+: dose is (required|missing)/i,
  /^Medicine \d+: dosage schedule\/frequency is (required|missing)/i,
  /^Medicine \d+: duration is (required|missing)/i,
]

const isMcaMedicineReadinessIssue = (issue = '') => {
  const normalized = String(issue || '').trim()
  if (!normalized) return false
  if (MCA_CLAIM_LEVEL_ISSUE_PATTERNS.some((pattern) => pattern.test(normalized))) return false
  if (MCA_CLAIMS_OFFICER_MEDICINE_COMPLETION_PATTERNS.some((pattern) => pattern.test(normalized))) return false
  return MCA_MEDICINE_LEVEL_ISSUE_PATTERNS.some((pattern) => pattern.test(normalized))
}

const getMcaMedicineReadinessBlockers = (readiness = {}) =>
  (Array.isArray(readiness.blockers) ? readiness.blockers : []).filter(isMcaMedicineReadinessIssue)

// Explicit contracts reuse the established serving medicine checks. Export adds
// the full final-submission checks; neither contract mutates the clinical record.
export const assessNhisReadinessContracts = (claim, medicines = [], options = {}) => {
  const base = assessNhisClaimReadiness(claim, medicines, {
    ...options, finalSubmission: false, requireMedicineDirections: false,
    requirePrescriptionAttachment: false, requireVerifiedPrescription: false,
  })
  const servingBlockers = getMcaMedicineReadinessBlockers(base)
  const ccc = getNhisCccTransitionIssue(claim)
  if (ccc) servingBlockers.push(ccc)
  medicines.forEach((medicine, index) => {
    const issue = validateNhisMedicineDurationInput(medicine.duration)
    if (issue) servingBlockers.push(`Medicine ${index + 1}: ${issue}`)
  })
  const final = assessNhisClaimReadiness(claim, medicines, { ...options, finalSubmission: true })
  const unique = values => [...new Set(values)]
  return {
    serving: { blockers: unique(servingBlockers), warnings: unique(base.warnings) },
    export: { blockers: unique([...servingBlockers, ...final.blockers]), warnings: unique([...base.warnings, ...final.warnings]) },
  }
}

const normalizeMedicineServingStatus = (value, prescribedQty = 0, servedQty = 0) => {
  const status = normalizeText(value).toLowerCase()
  if (['not_available', 'not_served'].includes(status)) return status
  if (status === 'fully_served' && servedQty >= prescribedQty) return 'fully_served'
  if (status === 'partially_served' && servedQty > 0 && servedQty < prescribedQty) return 'partially_served'
  if (servedQty <= 0) return 'pending'
  return servedQty >= prescribedQty ? 'fully_served' : 'partially_served'
}

const getClaimServingStatus = (medicineRows = []) => {
  if (!medicineRows.length) return 'not_served'
  const statuses = medicineRows.map((row) => normalizeText(row.serving_status || 'pending'))
  if (statuses.every((status) => status === 'fully_served')) return 'fully_served'
  if (statuses.every((status) => ['not_available', 'not_served', 'pending'].includes(status))) return 'not_served'
  if (statuses.some((status) => ['fully_served', 'partially_served'].includes(status))) return 'partially_served'
  return 'pending'
}

const getMedicinePrescribedQty = (medicine = {}) => {
  const value = medicine.prescribedQty ?? medicine.prescribed_qty ?? medicine.quantity ?? medicine.requestedQty
  const fallback = medicine.dispensedQty ?? medicine.dispensed_qty ?? medicine.servedQty ?? medicine.served_qty ?? 0
  return assertNonNegativeNumber(value ?? fallback, 'Prescribed qty')
}

const getMedicineServedQty = (medicine = {}) => {
  const value = medicine.servedQty ?? medicine.served_qty ?? medicine.dispensedQty ?? medicine.dispensed_qty ?? 0
  return assertNonNegativeNumber(value, 'Served qty')
}

const getMedicineServingStatusValue = (medicine = {}) =>
  normalizeText(medicine.servingStatus ?? medicine.serving_status).toLowerCase()

const isUnservedMedicineAuditLine = (medicine = {}) =>
  ['not_available', 'not_served'].includes(getMedicineServingStatusValue(medicine))

const getMedicineReadinessServedQty = (medicine = {}) =>
  asNumber(medicine?.servedQty ?? medicine?.served_qty ?? medicine?.dispensedQty ?? medicine?.dispensed_qty)

const getMedicineReadinessPrescribedQty = (medicine = {}) =>
  asNumber(
    medicine?.prescribedQty ??
      medicine?.prescribed_qty ??
      medicine?.quantity ??
      medicine?.requestedQty ??
      medicine?.dispensedQty ??
      medicine?.dispensed_qty
  )

const toNhisClaimMedicineRows = (medicines = []) =>
  medicines.map((m) => {
    const prescribedQty = getMedicinePrescribedQty(m)
    const servedQty = getMedicineServedQty(m)
    const unitPrice = assertNonNegativeNumber(m.unitPrice, 'Unit price')
    const servingStatus = normalizeMedicineServingStatus(
      m.servingStatus ?? m.serving_status,
      prescribedQty,
      servedQty
    )
    // A claim medicine amount is always the authoritative catalog/unit price
    // multiplied by the quantity actually served. Never carry a client or
    // historical total forward after a medicine correction.
    const totalAmount = assertNonNegativeNumber(unitPrice * servedQty, 'Total amount')
    return {
      nhis_drug_id: toNullableUuid(m.nhisDrugId ?? m.nhis_drug_id),
      drug_code: normalizeText(m.drugCode) || null,
      description: assertRequiredText(m.description, 'Medicine description'),
      unit: normalizeText(m.unit) || 'unit',
      unit_price: unitPrice,
      dispensed_qty: servedQty,
      dispensary_date: m.dispensaryDate || null,
      dose: normalizeText(m.dose) || null,
      frequency: normalizeText(m.frequency) || null,
      duration: normalizeText(m.duration) || null,
      total_amount: totalAmount,
      // NHIS pharmacy level fields
      medicine_access_level: normalizeMedicineAccessLevel(m.medicineAccessLevel ?? m.medicine_access_level) || null,
      required_pharmacy_level: normalizePharmacyLevel(m.requiredPharmacyLevel ?? m.required_pharmacy_level) || null,
      prescribed_qty: prescribedQty,
      served_qty: servedQty,
      serving_status: servingStatus,
      reason_if_not_fully_served: normalizeText(m.reasonIfNotFullyServed ?? m.reason_if_not_fully_served) || null,
      entered_by_claims_officer: toNullableUuid(m.enteredByClaimsOfficer ?? m.entered_by_claims_officer),
      served_by_mca: toNullableUuid(m.servedByMca ?? m.served_by_mca),
      entered_at: toNullableTimestamp(m.enteredAt ?? m.entered_at),
      served_at: toNullableTimestamp(m.servedAt ?? m.served_at),
    }
  })

// ✅ NHIS CLAIM LOGIC SEPARATION PATCH START
const hasIcd10DiagnosisCode = (claimData = {}) => {
  const diagnosisDetails = normalizeDiagnosisDetails(claimData?.diagnosisDetails ?? claimData?.diagnosis_details)
  if (diagnosisDetails.some((diagnosis) => asText(diagnosis.code))) return true
  return /\b[A-TV-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?\b/i.test(asText(claimData?.diagnosis))
}

const getConfiguredTariffFacilityGroup = (options = {}) =>
  asText(
    options.tariffFacilityGroup ??
      options.tariff_facility_group ??
      options.nhiaTariffFacilityGroup ??
      options.nhia_tariff_facility_group
  )

const getConfiguredTariffCateringOption = (options = {}) =>
  asText(
    options.tariffCateringOption ??
      options.tariff_catering_option ??
      options.nhiaTariffCateringOption ??
      options.nhia_tariff_catering_option
  )

const getHospitalServiceKind = (service = {}) => {
  return getHospitalServiceKindFromText(service)
}

const getHospitalTariffSetIssue = (service, expectedFacilityGroup, expectedCateringOption, label) => {
  if (isTemporaryUniversalNhiaTariff(service)) return ''
  const serviceFacilityGroup = asText(service.facilityGroup ?? service.facility_group)
  const serviceCateringOption = asText(service.cateringOption ?? service.catering_option)
  if (expectedFacilityGroup && serviceFacilityGroup && serviceFacilityGroup !== expectedFacilityGroup) {
    return `${label}: tariff belongs to ${serviceFacilityGroup}, but Settings are configured for ${expectedFacilityGroup}. Select the correct hospital tariff set.`
  }
  if (expectedCateringOption && serviceCateringOption && serviceCateringOption !== expectedCateringOption) {
    return `${label}: tariff catering option is ${serviceCateringOption}, but Settings are configured for ${expectedCateringOption}. Select the correct tariff.`
  }
  return ''
}

const getHospitalTariffGroupMinimumLevel = (service = {}) => {
  return getHospitalTariffGroupMinimumLevelFromText(service)
}

const getHospitalProviderClassIssue = (service = {}, providerClassLevel = '', serviceKind = 'tariff', label = 'Service') => {
  const providerLevel = normalizeClaimItProviderClassLevel(providerClassLevel)
  if (!providerLevel) {
    return `${label}: NHIA hospital provider class/level is required before selecting G-DRG/tariff services.`
  }

  const allowedLevels = parseHospitalProviderClassList(
    getFirstPresentField(service, HOSPITAL_PROVIDER_CLASS_LIST_FIELD_KEYS)
  )
  if (allowedLevels.length && !allowedLevels.includes(providerLevel)) {
    return `${label}: G-DRG/tariff is limited to hospital provider class ${allowedLevels.join(', ')}, but Settings are ${providerLevel}. Select an allowed tariff or update Settings.`
  }

  const minimumLevel = getHighestHospitalProviderClassLevel([
    getFirstPresentField(service, HOSPITAL_PROVIDER_CLASS_FIELD_KEYS),
    getHospitalTariffGroupMinimumLevel(service),
    HOSPITAL_SERVICE_KIND_MINIMUM_LEVELS[serviceKind],
  ])

  if (minimumLevel && !canHospitalProviderAccessLevel(providerLevel, minimumLevel)) {
    return `${label}: ${getTariffServiceCode(service) || 'G-DRG/tariff'} requires hospital provider class ${minimumLevel} or higher, but Settings are ${providerLevel}. Select an allowed G-DRG/tariff for this facility.`
  }

  return ''
}
// ✅ NHIS CLAIM LOGIC SEPARATION PATCH END

export const assessNhisClaimReadiness = (claimData, medicines = [], options = {}) => {
  const blockers = []
  const warnings = []
  const information = []
  const tariffServices = normalizeNhiaTariffServiceLines(getNhiaTariffServices(claimData, options), claimData)
  const dateOfBirth = getClaimField(claimData, 'dateOfBirth', 'date_of_birth')
  const childWeight = getClaimField(claimData, 'childWeightKg', 'child_weight_kg')
  const organizationType = normalizeOrganizationType(
    claimData?.organizationType ?? claimData?.organization_type ?? claimData?.facilityType
  )
  const isHospital = organizationType === 'hospital'
  const diagnosis = getClaimField(claimData, 'diagnosis')
  const diagnoses = splitDiagnoses(diagnosis)
  const cccNo = claimData.cccNo ?? claimData.ccc_no ?? claimData.ccCode ?? claimData.cc_code
  const patientAge = calculateAge(dateOfBirth)
  const requireMedicineDirections = options.finalSubmission || options.requireMedicineDirections === true
  const skipPrescriptionFilesForExport =
    options.finalSubmission === true && shouldExportWithoutPrescriptionAttachments(options)
  const requirePrescriptionAttachment = skipPrescriptionFilesForExport
    ? false
    : options.finalSubmission
      ? (!isHospital || options.requirePrescriptionAttachment === true)
      : options.requirePrescriptionAttachment === true
  const requireVerifiedPrescription =
    !skipPrescriptionFilesForExport &&
    !isHospital &&
    (options.finalSubmission || options.requireVerifiedPrescription === true)
  const shouldCheckDiagnosisTreatmentMatch =
    isHospital &&
    (options.finalSubmission || options.enforceDiagnosisTreatmentMatch === true || requireMedicineDirections)
  const shouldCheckPrescribingLevel =
    options.finalSubmission || options.enforcePrescribingLevel === true || requireMedicineDirections
  const claimableMedicines = (medicines || []).filter(
    (medicine) => !isUnservedMedicineAuditLine(medicine) && getMedicineReadinessServedQty(medicine) > 0
  )
  const hasMedicineClaims = medicines?.length > 0
  const hasClaimableMedicineClaims = claimableMedicines.length > 0
  const shouldCheckHospitalProviderClass =
    isHospital &&
    (options.finalSubmission || options.enforceHospitalProviderLevel === true || tariffServices.length > 0)
  const shouldRunClinicalScrub =
    isHospital &&
    (options.finalSubmission || options.enforceClinicalScrub === true || requireMedicineDirections)
  const providerPrescribingLevel = getProviderPrescribingLevel(claimData, options)
  const hospitalProviderClassLevel = isHospital ? providerPrescribingLevel : ''
  const tariffCatalogLookup = getTariffCatalogLookup(
    options.currentNhiaTariffItems ?? options.nhiaTariffCatalog ?? options.tariffCatalog ?? []
  )
  // ✅ NHIS CLAIM LOGIC SEPARATION PATCH START
  const configuredTariffFacilityGroup = getConfiguredTariffFacilityGroup(options)
  const configuredTariffCateringOption = getConfiguredTariffCateringOption(options)
  // ✅ NHIS CLAIM LOGIC SEPARATION PATCH END
  // ✅ NHIS PHARMACY LEVEL PATCH START
  const facilityPharmacyLevel = getEffectivePharmacyLevel(
    options.pharmacyLevel,
    options.nhiaSettings,
    claimData
  )
  const medicineCatalog = options.nhisDrugCatalog ?? options.drugCatalog ?? []
  const medicineCatalogById = new Map(
    medicineCatalog
      .map((drug) => [asText(drug?.id), drug])
      .filter(([id]) => id)
  )
  const medicineCatalogByCode = new Map(
    medicineCatalog
      .map((drug) => [asText(drug?.code ?? drug?.drug_code ?? drug?.nhis_code).toUpperCase(), drug])
      .filter(([code]) => code)
  )
  // ✅ NHIS PHARMACY LEVEL PATCH END
  const memberNumber = getClaimField(claimData, 'memberNo', 'member_no')
  const hin = getClaimField(claimData, 'hin')
  const memberNumberIssue = validateMemberNumberFormat(memberNumber, options)

  if (memberNumberIssue) blockers.push(memberNumberIssue)
  if (options.finalSubmission && isGhanaCardNumber(memberNumber) && !/^\d+$/.test(String(hin || '').trim())) {
    blockers.push('Ghana Card-linked claims must have the numeric NHIS/HIN membership number in the HIN field before CXF export.')
  }
  if (shouldCheckHospitalProviderClass && !hospitalProviderClassLevel) {
    blockers.push('Set the NHIA hospital provider class/level in Settings before saving/submitting hospital claims.')
  }
  if (hasMedicineClaims && shouldCheckPrescribingLevel && !facilityPharmacyLevel) {
    blockers.push(
      isHospital
        ? 'Set the NHIS pharmacy/medicine level in Settings before saving/submitting medicine claims for the hospital pharmacy module.'
        : 'Set the NHIS pharmacy level in Settings before saving/submitting pharmacy medicine claims.'
    )
  }
  if (!getClaimField(claimData, 'surname')) blockers.push('Patient surname is required.')
  if (!getClaimField(claimData, 'otherNames', 'other_names')) warnings.push('Patient other names are missing on the claim.')
  if (!getClaimField(claimData, 'folderNo', 'folder_no')) blockers.push('Folder number is required.')
  if (isHospital && !getClaimField(claimData, 'patientAddress', 'patient_address')) warnings.push('Patient address is missing on the claim.')
  if (!dateOfBirth) warnings.push('Patient date of birth is missing on the claim.')
  if (isHospital && patientAge !== null && patientAge < 12 && !(asNumber(childWeight) > 0)) {
    warnings.push('Child weight is missing for a child patient.')
  }
  const cccNoIssue = options.requireCccCodeForExport === true
    ? getNhisCcCodeExportIssue(cccNo)
    : getNhisCcCodeIssue(cccNo)
  if (cccNoIssue) blockers.push(cccNoIssue)
  if (options.finalSubmission) {
    const membershipStart = getClaimField(claimData, 'nhiaEligibilityStartDate', 'nhia_eligibility_start_date')
    const membershipEnd = getClaimField(claimData, 'nhiaEligibilityEndDate', 'nhia_eligibility_end_date')
    const membershipProblem = getNhisMembershipDateProblem({
      startDate: membershipStart,
      endDate: membershipEnd,
      visitDate: getClaimField(claimData, 'serviceDate', 'service_date_from'),
    })
    if (membershipProblem) {
      blockers.push(
        `NHIS membership ${membershipProblem.problem} the visit date (${membershipProblem.visitLabel}). NHIA rejects this as an inactive member. Re-check the membership on the claim; if the member has renewed, the fresh dates clear this.`
      )
    } else if (!membershipStart && !membershipEnd && !getClaimField(claimData, 'nhiaMemberStatus', 'nhia_member_status')) {
      warnings.push('No NHIA membership check is saved on this claim, so nothing confirms the member was active on the visit date. NHIA may reject it as an inactive member.')
    }
  }
  if (!diagnosis && isHospital) {
    blockers.push('Diagnosis is required for hospital NHIS claims.')
  } else if (isHospital && diagnoses.length > MAX_DIAGNOSES_PER_CLAIM) {
    blockers.push(`Enter no more than ${MAX_DIAGNOSES_PER_CLAIM} diagnoses on one NHIS claim.`)
  }
  // ✅ NHIS CLAIM LOGIC SEPARATION PATCH START
  if (isHospital && diagnosis && !hasIcd10DiagnosisCode(claimData)) {
    warnings.push('Hospital NHIS claims should use an ICD-10 coded diagnosis before selecting G-DRG/tariff services.')
  }
  if (!isHospital && tariffServices.length) {
    blockers.push('Pharmacy NHIS claims cannot include hospital G-DRG/tariff service lines. Remove tariff services or switch to a hospital claim.')
  }
  // ✅ NHIS CLAIM LOGIC SEPARATION PATCH END
  if (!getClaimField(claimData, 'serviceDate', 'service_date_from')) blockers.push('Date of dispensing/service is required.')
  if (!getClaimField(claimData, 'referringFacility', 'referring_facility')) blockers.push('Prescribing facility is required.')
  if (!getClaimField(claimData, 'physicianName', 'physician_name')) {
    const prescriberIssue = 'Prescriber name or ID is missing from the prescription.'
    if (options.finalSubmission) {
      blockers.push(prescriberIssue)
    } else {
      warnings.push(prescriberIssue)
    }
  }
  if (
    requirePrescriptionAttachment &&
    !hasPrescriptionAttachment(claimData, {
      allowPendingFile: !options.finalSubmission && options.allowPendingPrescriptionAttachment !== false,
    })
  ) {
    blockers.push('Attach the scanned prescription PDF or JPEG before saving/submitting this NHIS claim.')
  } else if (
    requireVerifiedPrescription &&
    !hasVerifiedPrescriptionAttachment(claimData, {
      allowPendingFile: !options.finalSubmission && options.allowPendingPrescriptionAttachment !== false,
    })
  ) {
    blockers.push(
      'Classify the attachment as Prescription and confirm that Claims staff verified it before completing/submitting this pharmacy claim.'
    )
  }

  if (!medicines?.length && (!isHospital || !tariffServices.length)) {
    blockers.push(isHospital ? 'Add at least one medicine or NHIA tariff service to the claim.' : 'Add at least one medicine to the claim.')
  } else {
    if (
      (options.finalSubmission || normalizeText(claimData?.status).toLowerCase() === 'served') &&
      !hasClaimableMedicineClaims &&
      (!isHospital || !tariffServices.length)
    ) {
      blockers.push('At least one served medicine is required before marking the NHIS claim ready.')
    }

    medicines.forEach((medicine, index) => {
      const label = `Medicine ${index + 1}`
      const quantity = getMedicineReadinessServedQty(medicine)
      const prescribedQuantity = getMedicineReadinessPrescribedQty(medicine)
      const unitPrice = asNumber(medicine?.unitPrice ?? medicine?.unit_price)
      const servingStatus = getMedicineServingStatusValue(medicine)
      const isAuditOnlyUnservedLine = isUnservedMedicineAuditLine(medicine)
        // ✅ NHIS PHARMACY LEVEL PATCH START
        const catalogMedicine =
          medicineCatalogById.get(asText(medicine?.nhisDrugId ?? medicine?.nhis_drug_id)) ||
          medicineCatalogByCode.get(asText(medicine?.drugCode ?? medicine?.drug_code ?? medicine?.nhisCode ?? medicine?.nhis_code).toUpperCase()) ||
          {}
        const pharmacyLevelCheck = assessMedicinePharmacyLevel(
          { ...catalogMedicine, ...medicine },
          facilityPharmacyLevel
        )
        if (!pharmacyLevelCheck.allowed) {
          blockers.push(`${label}: ${pharmacyLevelCheck.message}`)
        } else if (pharmacyLevelCheck.message === 'Level not configured') {
          warnings.push(`${label}: Level not configured.`)
        }
        // ✅ NHIS PHARMACY LEVEL PATCH END

      if (!asText(medicine?.nhisDrugId ?? medicine?.nhis_drug_id) || !asText(medicine?.drugCode ?? medicine?.drug_code)) {
        blockers.push(`${label}: select a medicine from the NHIS catalog.`)
      } else if (!catalogMedicine?.id) {
        const code = asText(medicine?.drugCode ?? medicine?.drug_code).toUpperCase()
        const name = asText(medicine?.description) || `Medicine ${index + 1}`
        blockers.push(`${name} (${code}) is not available as an active NHIS catalogue item for this facility.`)
      }
      if (!asText(medicine?.description)) blockers.push(`${label}: generic medicine name/description is required.`)
      if (!asText(medicine?.unit)) blockers.push(`${label}: unit of pricing is required.`)
      if (!(prescribedQuantity > 0)) blockers.push(`${label}: prescribed quantity must be greater than zero.`)
      if (!isAuditOnlyUnservedLine && !(quantity > 0)) {
        const message = servingStatus === 'pending'
          ? `${label}: waiting for dispensary served quantity.`
          : `${label}: exact dispensed quantity must be greater than zero.`
        if (options.finalSubmission || normalizeText(claimData?.status).toLowerCase() === 'served') {
          blockers.push(message)
        } else {
          warnings.push(message)
        }
      }
      if (isAuditOnlyUnservedLine && !asText(medicine?.reasonIfNotFullyServed ?? medicine?.reason_if_not_fully_served)) {
        blockers.push(`${label}: reason is required when a medicine is not available or not served.`)
      }
      if (!(unitPrice >= 0)) blockers.push(`${label}: NHIS unit price is required.`)

      const addDirectionIssue = (message) => {
        if (requireMedicineDirections) {
          blockers.push(`${label}: ${message} is required.`)
        } else {
          warnings.push(`${label}: ${message} is missing; claims officer must complete it before corrections/export.`)
        }
      }

      if (!isAuditOnlyUnservedLine) {
        if (!asText(medicine?.dose)) addDirectionIssue('dose')
        if (!asText(medicine?.frequency)) addDirectionIssue('dosage schedule/frequency')
        if (!asText(medicine?.duration)) addDirectionIssue('duration')
        else if (!parseDurationDays(medicine.duration)) {
          blockers.push(`${label}: duration must contain a valid number of days.`)
        }
      }
    })
  }

  if (isHospital && tariffServices.length) {
    tariffServices.forEach((service, index) => {
      const label = `Service ${index + 1}`
      const expectedTariff = getExpectedTariffForService(service, tariffCatalogLookup)
      const serviceAllowedProviderLevels = Array.isArray(service.allowedProviderClassLevels)
        ? service.allowedProviderClassLevels
        : parseHospitalProviderClassList(service.allowedProviderClassLevels ?? service.allowed_provider_class_levels)
      const serviceForProviderRules = expectedTariff
        ? {
            ...expectedTariff,
            ...service,
            providerClassLevel: service.providerClassLevel || service.provider_class_level || expectedTariff.providerClassLevel,
            minimumProviderClassLevel:
              service.minimumProviderClassLevel ||
              service.minimum_provider_class_level ||
              expectedTariff.minimumProviderClassLevel,
            allowedProviderClassLevels: serviceAllowedProviderLevels.length
              ? serviceAllowedProviderLevels
              : expectedTariff.allowedProviderClassLevels,
          }
        : service
      const ageBand = expectedTariff?.ageBand || service.ageBand
      const expectedUnitPrice = expectedTariff?.tariffAmount
      // ✅ NHIS CLAIM LOGIC SEPARATION PATCH START
      const tariffSetIssue = getHospitalTariffSetIssue(service, configuredTariffFacilityGroup, configuredTariffCateringOption, label)
      if (tariffSetIssue) blockers.push(tariffSetIssue)
      const serviceKind = getHospitalServiceKind(serviceForProviderRules)
      const providerClassIssue = getHospitalProviderClassIssue(serviceForProviderRules, hospitalProviderClassLevel, serviceKind, label)
      if (providerClassIssue) blockers.push(providerClassIssue)
      if (serviceKind === 'referral' && !getClaimField(claimData, 'referralCode', 'referral_code')) {
        warnings.push(`${label}: referral tariff selected; add the referral code/CCC before export.`)
      }
      if (serviceKind === 'zoom' && !asText(service.sourceFile ?? service.source_file)) {
        warnings.push(`${label}: ZOOM tariff selected; confirm source tariff/documentation before export.`)
      }
      if (['investigation', 'procedure'].includes(serviceKind) && !service.description) {
        blockers.push(`${label}: ${serviceKind} tariff description is required.`)
      }
      // ✅ NHIS CLAIM LOGIC SEPARATION PATCH END
      if (!service.nhiaTariffItemId) blockers.push(`${label}: select an item from the FEB 2023 NHIA tariff catalog.`)
      if (!service.gdrgCode) blockers.push(`${label}: G-DRG/tariff code is required.`)
      if (!service.description) blockers.push(`${label}: service description is required.`)
      if (!(service.quantity > 0)) blockers.push(`${label}: quantity must be greater than zero.`)
      if (!(service.unitPrice >= 0)) blockers.push(`${label}: official tariff amount is required.`)
      if (!(service.totalAmount >= 0)) blockers.push(`${label}: service line total is required.`)
      if (ageBand) {
        const ageIssue = getTariffAgeBandIssue(ageBand, patientAge, label)
        if (ageIssue) blockers.push(ageIssue)
      }
      if (expectedTariff) {
        const expectedTotal = Number(expectedUnitPrice || 0) * Number(service.quantity || 0)
        if (amountsDiffer(service.unitPrice, expectedUnitPrice)) {
          blockers.push(`${label}: tariff price is outdated. Current official amount is GHS ${Number(expectedUnitPrice || 0).toFixed(2)}.`)
        }
        if (amountsDiffer(service.totalAmount, expectedTotal)) {
          blockers.push(`${label}: service total is outdated. Current official total is GHS ${expectedTotal.toFixed(2)}.`)
        }
      }
      if (!service.serviceDate) warnings.push(`${label}: service date is missing; claim service date will be used for export.`)
    })
  }

  if (isHospital) {
    const hasProcedureService = tariffServices.some((service) => getHospitalServiceKind(service) === 'procedure')
    const noProcedureMessage = !hasProcedureService ? getHospitalNoProcedureExplanationMessage(claimData) : ''
    if (noProcedureMessage) addUnique(information, noProcedureMessage)
  }

  if (shouldCheckDiagnosisTreatmentMatch && !hasClaimableMedicineClaims) {
    const shouldExplainNoMedicine = tariffServices.length > 0 || getDiagnosisMatchText(claimData)
    if (shouldExplainNoMedicine) {
      const message = getHospitalNoMedicineExplanationMessage(claimData)
      if (hasHospitalNoMedicineExplanation(claimData)) {
        addUnique(information, message)
      } else if (tariffServices.length > 0) {
        warnings.push(message)
      }
    }
  } else if (shouldCheckDiagnosisTreatmentMatch) {
    blockers.push(...getDiagnosisTreatmentMismatchBlockers(claimData, claimableMedicines, options.clinicalRules || DIAGNOSIS_TREATMENT_RULES, options))
  }

  if (shouldRunClinicalScrub) {
    const duplicateIssues = getDuplicateMedicineIssues(claimableMedicines, true)
    const ageIssues = getAgeClinicalIssues(patientAge, claimableMedicines, claimData)
    const drugDiagnosisIssues = getDrugDiagnosisIssues(claimData, claimableMedicines, true)
    const quantityCostIssues = getQuantityCostIssues(claimData, claimableMedicines, true)
    const supportingInvestigationIssues = getSupportingInvestigationIssues(
      claimData,
      { ...options, claimServices: tariffServices },
      true
    )

    blockers.push(
      ...getGenderDiagnosisIssues(claimData),
      ...duplicateIssues.blockers,
      ...ageIssues.blockers,
      ...drugDiagnosisIssues.blockers,
      ...quantityCostIssues.blockers,
      ...getProcedureMismatchIssues(claimData, { ...options, claimServices: tariffServices }, true)
    )
    warnings.push(
      ...duplicateIssues.warnings,
      ...ageIssues.warnings,
      ...drugDiagnosisIssues.warnings,
      ...quantityCostIssues.warnings,
      ...getInvestigationMismatchWarnings(claimData, { ...options, claimServices: tariffServices }, true),
      ...getChronicDiseaseWarnings(claimData, options, true)
    )
    if (supportingInvestigationIssues.length && isHospital && hasHospitalNoLabExplanation(claimData)) {
      addUnique(information, getHospitalNoLabExplanationMessage(claimData))
    } else {
      warnings.push(...supportingInvestigationIssues)
    }
  }

  const risk = getClaimRisk(blockers, warnings)

  return {
    blockers,
    warnings,
    information,
    issues: [...blockers, ...warnings],
    riskScore: risk.score,
    riskLevel: risk.level,
  }
}

export const validateNhisClaimReadiness = (claimData, medicines = []) =>
  assessNhisClaimReadiness(claimData, medicines, { finalSubmission: true }).blockers

export const getAllNhisClinicalRules = async () => {
  if (shouldUseBranchServer()) {
    return DIAGNOSIS_TREATMENT_RULES.map((rule) => normalizeClinicalRule(rule))
  }

  const { data, error } = await supabase
    .from('nhis_clinical_rules')
    .select('*')
    .eq('is_active', true)
    .in('organization_type', ['hospital', 'all'])
    .order('diagnosis_label')

  if (error) {
    if (['42P01', 'PGRST205'].includes(error.code)) {
      return DIAGNOSIS_TREATMENT_RULES.map((rule) => normalizeClinicalRule(rule))
    }
    throw error
  }

  const rules = normalizeClinicalRules(data || [])
  return rules.length ? rules : DIAGNOSIS_TREATMENT_RULES.map((rule) => normalizeClinicalRule(rule))
}

export const upsertNhisClinicalRules = async (rules, actorId = null) => {
  if (!rules?.length) throw new Error('No clinical rules to import.')
  if (shouldUseBranchServer()) {
    throw new Error('Clinical rule import requires HealthFlow Cloud access.')
  }

  const rows = normalizeClinicalRules(rules).map((rule) => ({
    diagnosis_label: rule.label,
    diagnosis_keywords: rule.diagnosis,
    allowed_drug_codes: rule.drugCodes,
    allowed_drug_keywords: rule.treatments,
    severity: rule.severity,
    organization_type: rule.organizationType,
    is_active: true,
    created_by: actorId,
  }))

  if (!rows.length) throw new Error('No valid clinical rules found to import.')

  const { error } = await supabase
    .from('nhis_clinical_rules')
    .upsert(rows, { onConflict: 'organization_id,diagnosis_label', ignoreDuplicates: false })

  if (error) throw error
  return rows.length
}

const getNhiaApiSettingsCacheKey = (organizationId = '') =>
  `${NHIA_API_SETTINGS_CACHE_PREFIX}:${normalizeText(organizationId) || 'current'}`

const canUseNhiaApiSettingsCache = () => {
  try {
    return typeof window !== 'undefined' && Boolean(window.localStorage)
  } catch {
    return false
  }
}

const pickCacheableNhiaApiSettings = (settings = {}, organizationId = '') => {
  const cacheable = {}
  for (const field of NHIA_API_SETTINGS_CACHE_FIELDS) {
    if (settings[field] !== undefined) {
      cacheable[field] = settings[field]
    }
  }

  const resolvedOrganizationId = normalizeText(
    organizationId || cacheable.organizationId || cacheable.organization_id
  )
  if (resolvedOrganizationId) {
    cacheable.organizationId = resolvedOrganizationId
    cacheable.organization_id = resolvedOrganizationId
  }

  const accreditationExpiryDate = getNhiaAccreditationExpiryDate(settings, cacheable)
  if (accreditationExpiryDate) {
    cacheable.accreditationExpiryDate = accreditationExpiryDate
  }

  return cacheable
}

const writeCachedNhiaApiSettings = (settings = {}, organizationId = '') => {
  if (!canUseNhiaApiSettingsCache()) return
  const cacheable = pickCacheableNhiaApiSettings(settings, organizationId)
  if (!Object.keys(cacheable).length) return

  try {
    window.localStorage.setItem(
      getNhiaApiSettingsCacheKey(cacheable.organizationId || organizationId),
      JSON.stringify({ settings: cacheable, cachedAt: new Date().toISOString() })
    )
  } catch {
    // Browser storage is only a convenience fallback.
  }
}

const readCachedNhiaApiSettings = (organizationId = '') => {
  if (!canUseNhiaApiSettingsCache()) return null

  const cacheKeys = [
    NHIA_API_SETTINGS_CACHE_PREFIX,
    getNhiaApiSettingsCacheKey(organizationId),
    getNhiaApiSettingsCacheKey(),
  ].filter((key, index, keys) => key && keys.indexOf(key) === index)

  for (const cacheKey of cacheKeys) {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(cacheKey) || 'null')
      if (parsed?.settings && typeof parsed.settings === 'object') return parsed.settings
    } catch {
      try {
        window.localStorage.removeItem(cacheKey)
      } catch {
        // Ignore storage cleanup failures.
      }
    }
  }

  return null
}

const clearCachedNhiaApiSettings = (organizationId = '') => {
  if (!canUseNhiaApiSettingsCache()) return

  try {
    const explicitKeys = new Set([
      NHIA_API_SETTINGS_CACHE_PREFIX,
      getNhiaApiSettingsCacheKey(organizationId),
      getNhiaApiSettingsCacheKey(),
    ])
    const prefixedKeys = []
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index)
      if (key && key.startsWith(NHIA_API_SETTINGS_CACHE_PREFIX)) {
        prefixedKeys.push(key)
      }
    }
    for (const key of new Set([...explicitKeys, ...prefixedKeys])) {
      window.localStorage.removeItem(key)
    }
  } catch {
    // Browser storage is only a convenience fallback.
  }
}

const getNhiaConfigMode = async () => {
  await refreshConnectivityState().catch(() => null)
  if (shouldUseBranchServer()) {
    const state = getConnectivityState()
    return state?.internetAvailable === false ? 'OFFLINE_LOCAL' : 'ONLINE_LOCAL_SYNC'
  }

  return 'ONLINE_CLOUD'
}

const readOfflineNhiaConfig = (organizationId = '') => readCachedNhiaApiSettings(organizationId)

const normalizeNhiaConfig = (settings = null, {
  mode = '',
  source = 'default',
  organizationId = '',
  branchId = '',
} = {}) => {
  const raw = settings && typeof settings === 'object' ? settings : {}
  const credentials = raw.credentials && typeof raw.credentials === 'object' ? raw.credentials : {}
  const providerId = normalizeText(raw.providerId || raw.provider_id || raw.providerNumber || raw.provider_number)
  const claimSubmitEndpoint = normalizeText(
    raw.claimSubmitEndpoint || raw.claim_submit_endpoint || raw.claimEndpointPath || raw.claim_endpoint_path
  ) || NHIA_CONFIG_DEFAULTS.claimSubmitEndpoint
  const claimStatusEndpoint = normalizeText(
    raw.claimStatusEndpoint || raw.claim_status_endpoint || raw.claimStatusEndpointPath || raw.claim_status_endpoint_path
  )
  const memberLookupEndpoint = normalizeText(
    raw.memberLookupEndpoint || raw.member_lookup_endpoint || raw.memberLookupEndpointPath || raw.member_lookup_endpoint_path
  ) || NHIA_CONFIG_DEFAULTS.memberLookupEndpoint
  const ccEndpointPath = normalizeText(raw.ccEndpointPath || raw.cc_endpoint_path || raw.ccCodeEndpointPath || raw.cc_code_endpoint_path)
  const facilityCode = normalizeText(raw.facilityCode || raw.facility_code)
  const hpn = normalizeText(raw.hpn || raw.HPN || raw.providerNumber || raw.provider_number || raw.providerId || raw.provider_id)
  const hpCode = normalizeText(raw.hpCode || raw.hp_code || raw.HPCode || raw.facilityCode || raw.facility_code)
  const credentialCode = normalizeText(raw.credentialCode || raw.credential_code)
  const schemeName = normalizeText(raw.schemeName || raw.scheme_name) || 'National Health Insurance'
  const facilityType = normalizeText(raw.facilityType || raw.facility_type)
  const pharmacyFacilityLevel = normalizeText(raw.pharmacyFacilityLevel || raw.pharmacy_facility_level)
  const providerLevelCode = normalizeText(raw.providerLevelCode || raw.provider_level_code)
  const licenseNumber = normalizeText(raw.licenseNumber || raw.license_number)
  const providerTypeDescription = normalizeText(raw.providerTypeDescription || raw.provider_type_description)
  const providerClassLevel = normalizeText(raw.providerClassLevel || raw.provider_class_level)
  const resolvedBaseUrls = resolveNhiaApiBaseUrls(raw)
  const hasApiKey = hasNhiaSavedCredential(raw, 'hasApiKey', 'has_api_key') || Boolean(normalizeText(credentials.apiKey))
  const hasApiSecret = hasNhiaSavedCredential(raw, 'hasApiSecret', 'has_api_secret') || Boolean(normalizeText(credentials.apiSecret))
  const username = normalizeText(raw.username || credentials.username)
  const hasPassword = Boolean(raw.hasPassword || raw.has_password || normalizeText(credentials.password))
  const credentialDecodeFailed = Boolean(raw.credentialDecodeFailed || raw.credential_decode_failed || raw.requiresCredentialReentry || raw.requires_credential_reentry)
  const credentialWarning = normalizeText(raw.credentialWarning || raw.credential_warning) ||
    (credentialDecodeFailed
      ? 'Unable to decrypt saved NHIA credentials. Re-enter the NHIA API key and secret, then save again.'
      : '')
  const resolvedMode = mode || normalizeText(raw.mode) || 'ONLINE_CLOUD'
  const normalized = {
    ...NHIA_CONFIG_DEFAULTS,
    ...raw,
    id: normalizeText(raw.id),
    organizationId: normalizeText(raw.organizationId || raw.organization_id || organizationId),
    organization_id: normalizeText(raw.organization_id || raw.organizationId || organizationId),
    branchId: normalizeText(raw.branchId || raw.branch_id || branchId),
    branch_id: normalizeText(raw.branch_id || raw.branchId || branchId),
    mode: resolvedMode,
    source,
    configSource: source,
    providerId,
    provider_id: providerId,
    providerNumber: providerId,
    provider_number: providerId,
    facilityCode,
    facility_code: facilityCode,
    hpn,
    hpCode,
    hp_code: hpCode,
    schemeName,
    scheme_name: schemeName,
    facilityType,
    facility_type: facilityType,
    pharmacyFacilityLevel,
    pharmacy_facility_level: pharmacyFacilityLevel,
    providerLevelCode,
    provider_level_code: providerLevelCode,
    credentialCode,
    credential_code: credentialCode,
    licenseNumber,
    license_number: licenseNumber,
    accreditationExpiryDate: getNhiaAccreditationExpiryDate(raw),
    accreditation_expiry_date: getNhiaAccreditationExpiryDate(raw),
    accreditationDateGenerated: getNhiaAccreditationDateGenerated(raw),
    accreditation_date_generated: getNhiaAccreditationDateGenerated(raw),
    claimsOfficerName: normalizeText(raw.claimsOfficerName || raw.claims_officer_name),
    claims_officer_name: normalizeText(raw.claims_officer_name || raw.claimsOfficerName),
    providerTypeDescription,
    provider_type_description: providerTypeDescription,
    providerClassLevel,
    provider_class_level: providerClassLevel,
    apiBaseUrl: resolvedBaseUrls.apiBaseUrl,
    api_base_url: resolvedBaseUrls.api_base_url,
    claimitSubmitBaseUrl: resolvedBaseUrls.claimitSubmitBaseUrl,
    claimit_submit_base_url: resolvedBaseUrls.claimit_submit_base_url,
    productionBaseUrl: resolvedBaseUrls.productionBaseUrl,
    production_base_url: resolvedBaseUrls.production_base_url,
    submitterId: normalizeText(raw.submitterId || raw.submitter_id),
    submitter_id: normalizeText(raw.submitter_id || raw.submitterId),
    apiKeyEncrypted: '',
    api_key_encrypted: '',
    apiSecretEncrypted: '',
    api_secret_encrypted: '',
    hasApiKey,
    has_api_key: hasApiKey,
    hasApiSecret,
    has_api_secret: hasApiSecret,
    username,
    passwordEncrypted: '',
    password_encrypted: '',
    hasPassword,
    has_password: hasPassword,
    credentialDecodeFailed,
    credential_decode_failed: credentialDecodeFailed,
    requiresCredentialReentry: credentialDecodeFailed,
    requires_credential_reentry: credentialDecodeFailed,
    credentialWarning,
    credential_warning: credentialWarning,
    claimEndpointPath: claimSubmitEndpoint,
    claim_endpoint_path: claimSubmitEndpoint,
    claimSubmitEndpoint,
    claim_submit_endpoint: claimSubmitEndpoint,
    claimStatusEndpointPath: claimStatusEndpoint,
    claim_status_endpoint_path: claimStatusEndpoint,
    claimStatusEndpoint,
    claim_status_endpoint: claimStatusEndpoint,
    memberLookupEndpointPath: memberLookupEndpoint,
    member_lookup_endpoint_path: memberLookupEndpoint,
    memberLookupEndpoint,
    member_lookup_endpoint: memberLookupEndpoint,
    ccEndpointPath,
    cc_endpoint_path: ccEndpointPath,
    ccCodeEndpointPath: normalizeText(raw.ccCodeEndpointPath || raw.cc_code_endpoint_path || ccEndpointPath),
    cc_code_endpoint_path: normalizeText(raw.cc_code_endpoint_path || raw.ccCodeEndpointPath || ccEndpointPath),
    validationMode: normalizeText(raw.validationMode || raw.validation_mode) || NHIA_CONFIG_DEFAULTS.validationMode,
    validation_mode: normalizeText(raw.validation_mode || raw.validationMode) || NHIA_CONFIG_DEFAULTS.validationMode,
    integrationMode: normalizeNhiaIntegrationMode(
      raw.integrationMode || raw.integration_mode || raw.nhiaApiMode || raw.nhia_api_mode,
      NHIA_CONFIG_DEFAULTS.integrationMode
    ),
    integration_mode: normalizeNhiaIntegrationMode(
      raw.integration_mode || raw.integrationMode || raw.nhiaApiMode || raw.nhia_api_mode,
      NHIA_CONFIG_DEFAULTS.integrationMode
    ),
    connectionProfile: normalizeText(raw.connectionProfile || raw.connection_profile) || NHIA_CONFIG_DEFAULTS.connectionProfile,
    connection_profile: normalizeText(raw.connection_profile || raw.connectionProfile) || NHIA_CONFIG_DEFAULTS.connectionProfile,
    claimControlMode: normalizeText(raw.claimControlMode || raw.claim_control_mode) || 'manual',
    claim_control_mode: normalizeText(raw.claim_control_mode || raw.claimControlMode) || 'manual',
    directApiEnabled: raw.directApiEnabled ?? raw.direct_api_enabled ?? NHIA_CONFIG_DEFAULTS.directApiEnabled,
    direct_api_enabled: raw.direct_api_enabled ?? raw.directApiEnabled ?? NHIA_CONFIG_DEFAULTS.directApiEnabled,
    credentialMode: normalizeText(raw.credentialMode || raw.credential_mode) || NHIA_CONFIG_DEFAULTS.credentialMode,
    credential_mode: normalizeText(raw.credential_mode || raw.credentialMode) || NHIA_CONFIG_DEFAULTS.credentialMode,
    updatedAt: normalizeText(raw.updatedAt || raw.updated_at),
    updated_at: normalizeText(raw.updated_at || raw.updatedAt),
    updatedBy: normalizeText(raw.updatedBy || raw.updated_by),
    updated_by: normalizeText(raw.updated_by || raw.updatedBy),
    credentials: {},
    credentialSummary: {
      ...(raw.credentialSummary || {}),
      apiKey: hasApiKey,
      apiSecret: hasApiSecret,
      password: hasPassword,
      username: Boolean(username || raw.credentialSummary?.username),
    },
  }

  return normalized
}

const logNhiaConfigEvent = (event, details = {}) => {
  if (!import.meta.env.DEV) return
  const payload = {
    organizationId: details.organizationId || details.organization_id || '',
    branchId: details.branchId || details.branch_id || '',
    table: details.table || NHIA_API_CONFIG_TABLE,
    source: details.source || details.configSource || '',
    mode: details.mode || '',
    saveTarget: details.saveTarget || details.target || '',
    endpoint: details.endpoint || '',
    saveSuccess: details.saveSuccess ?? null,
    saveFailed: details.saveFailed ?? null,
    configSource: details.configSource || details.source || '',
    hasApiKey: Boolean(details.hasApiKey),
    hasApiSecret: Boolean(details.hasApiSecret),
    apiBaseUrl: details.apiBaseUrl || details.api_base_url || '',
    memberLookupEndpointPath: details.memberLookupEndpointPath || details.member_lookup_endpoint_path || '',
    credentialMode: details.credentialMode || details.credential_mode || '',
  }
  console.info(`[NHIA CONFIG] ${event}`, payload)
}

/** @param {Record<string, string>} credentials
 * @returns {Record<string, string>}
 */
const buildNhiaCredentialsPayload = (credentials = {}) => {
  /** @type {Record<string, string>} */
  const payload = {}

  for (const [field, value] of Object.entries(credentials || {})) {
    if (NHIA_SECRET_FIELDS.has(field) && (!normalizeText(value) || isNhiaSecretMask(value))) continue
    if (value !== undefined && value !== null && value !== '') payload[field] = value
  }

  return payload
}

/**
 * @typedef {object} NhiaApiSettings
 * @property {Record<string, string>} [credentials]
 * @property {{apiKey?: boolean, apiSecret?: boolean}} [credentialSummary]
 * @property {string} [mode]
 * @property {boolean} [hasApiKey]
 * @property {boolean} [has_api_key]
 * @property {boolean} [hasApiSecret]
 * @property {boolean} [has_api_secret]
 * @property {string} [apiBaseUrl]
 * @property {string} [memberLookupEndpointPath]
 * @property {string} [credentialMode]
 * @property {string} [organizationId]
 * @property {string} [organization_id]
 * @property {string} [branchId]
 * @property {string} [branch_id]
 */
/** @param {NhiaApiSettings} settings */
const sanitizeNhiaApiSettingsPayload = (settings = {}) => {
  const sanitized = { ...(settings || {}) }
  Object.assign(sanitized, resolveNhiaApiBaseUrls(sanitized))
  const credentials = buildNhiaCredentialsPayload(sanitized.credentials)
  if (Object.keys(credentials).length) {
    sanitized.credentials = credentials
  } else {
    delete sanitized.credentials
  }
  return sanitized
}

const hasUsableNhiaSecret = (value) => {
  const normalized = normalizeText(value)
  return Boolean(normalized)
}

export const validateNhiaConfigForMode = (settings = {}) => {
  const credentials = settings.credentials && typeof settings.credentials === 'object' ? settings.credentials : {}
  const integrationMode = normalizeNhiaIntegrationMode(settings.integrationMode || settings.integration_mode || settings.nhiaApiMode || settings.nhia_api_mode)
  const hasApiKey = Boolean(settings.hasApiKey || settings.has_api_key || settings.credentialSummary?.apiKey || hasUsableNhiaSecret(credentials.apiKey))
  const hasApiSecret = Boolean(settings.hasApiSecret || settings.has_api_secret || settings.credentialSummary?.apiSecret || hasUsableNhiaSecret(credentials.apiSecret))
  const hasUsername = Boolean(normalizeText(settings.username || credentials.username))
  const hasPassword = Boolean(settings.hasPassword || settings.has_password || settings.credentialSummary?.password || hasUsableNhiaSecret(credentials.password))
  const providerId = normalizeText(settings.providerId || settings.provider_id || settings.providerNumber || settings.provider_number)
  const claimSubmitEndpoint = normalizeText(settings.claimSubmitEndpoint || settings.claim_submit_endpoint || settings.claimEndpointPath || settings.claim_endpoint_path)
  const claimStatusEndpoint = normalizeText(settings.claimStatusEndpoint || settings.claim_status_endpoint || settings.claimStatusEndpointPath || settings.claim_status_endpoint_path)
  const memberLookupEndpoint = normalizeText(settings.memberLookupEndpoint || settings.member_lookup_endpoint || settings.memberLookupEndpointPath || settings.member_lookup_endpoint_path)
  const resolvedBaseUrls = resolveNhiaApiBaseUrls(settings)
  const apiBaseUrl = resolvedBaseUrls.apiBaseUrl || normalizeText(settings.sandboxBaseUrl || settings.sandbox_base_url)
  const claimitSubmitBaseUrl = resolvedBaseUrls.claimitSubmitBaseUrl
  const missing = [
    !providerId && 'providerId',
    !normalizeText(settings.credentialCode || settings.credential_code) && 'credentialCode',
    !getNhiaAccreditationExpiryDate(settings) && 'accreditationExpiryDate',
    !normalizeText(settings.claimsOfficerName || settings.claims_officer_name) && 'claimsOfficerName',
  ].filter(Boolean)

  if (integrationMode === 'claimit_assisted') {
    if (!apiBaseUrl) missing.push('apiBaseUrl')
    if (!hasApiKey) missing.push('NHIA CCC apiKey')
    if (!hasApiSecret) missing.push('NHIA CCC apiSecret')
    if (!memberLookupEndpoint) missing.push('memberLookupEndpoint')
  }

  if (integrationMode === 'claimit_bridge') {
    if (!apiBaseUrl) missing.push('apiBaseUrl')
    if (!claimitSubmitBaseUrl) missing.push('claimitSubmitBaseUrl')
    if (!hasApiKey) missing.push('NHIA CCC apiKey')
    if (!hasApiSecret) missing.push('NHIA CCC apiSecret')
    if (!hasUsername) missing.push('ClaimIt username')
    if (!hasPassword) missing.push('ClaimIt password')
    if (!claimSubmitEndpoint) missing.push('claimSubmitEndpoint')
    if (!memberLookupEndpoint) missing.push('memberLookupEndpoint')
  }

  if (integrationMode === 'direct_nhia_api' || integrationMode === 'hybrid') {
    if (!apiBaseUrl) missing.push('apiBaseUrl')
    if (!normalizeText(settings.submitterId || settings.submitter_id)) missing.push('submitterId')
    if (!hasApiKey) missing.push('apiKey')
    if (!hasApiSecret) missing.push('apiSecret')
    if (!claimSubmitEndpoint) missing.push('claimSubmitEndpoint')
    if (!claimStatusEndpoint) missing.push('claimStatusEndpoint')
    if (!memberLookupEndpoint) missing.push('memberLookupEndpoint')
  }

  return {
    valid: missing.length === 0,
    missing,
    integrationMode,
  }
}

const getNhiaCredentialKeys = (settings = {}) =>
  Object.keys(settings.credentials && typeof settings.credentials === 'object' ? settings.credentials : {}).sort()

const getNhiaPayloadKeys = (settings = {}) =>
  Object.keys(settings || {})
    .filter((key) => key !== 'credentials')
    .sort()

const hasOwnNhiaCredentialValue = (settings = {}, camelKey, snakeKey) =>
  Object.prototype.hasOwnProperty.call(settings || {}, camelKey) ||
  Object.prototype.hasOwnProperty.call(settings || {}, snakeKey)

const hasNhiaSavedCredential = (settings = {}, camelKey, snakeKey) => {
  const encryptedCamelKey = camelKey === 'hasApiKey' ? 'apiKeyEncrypted' : 'apiSecretEncrypted'
  const encryptedSnakeKey = camelKey === 'hasApiKey' ? 'api_key_encrypted' : 'api_secret_encrypted'
  const hasEncryptedValue = Boolean(normalizeText(settings?.[encryptedCamelKey] || settings?.[encryptedSnakeKey]))

  if (hasOwnNhiaCredentialValue(settings, camelKey, snakeKey)) {
    return Boolean(settings?.[camelKey] || settings?.[snakeKey])
  }

  if (settings?.credentialSummary) {
    return Boolean(
      settings.credentialSummary?.[camelKey.replace(/^has/, '').replace(/^Api/, 'api')] ||
        settings.credentialSummary?.[camelKey === 'hasApiKey' ? 'apiKey' : 'apiSecret']
    )
  }

  return hasEncryptedValue
}

const summarizeNhiaApiSettingsForLog = (settings = null) => ({
  table: NHIA_API_CONFIG_TABLE,
  hasSettings: Boolean(settings),
  keys: getNhiaPayloadKeys(settings || {}),
  credentialKeys: getNhiaCredentialKeys(settings || {}),
  hasApiKey: hasNhiaSavedCredential(settings || {}, 'hasApiKey', 'has_api_key'),
  hasApiSecret: hasNhiaSavedCredential(settings || {}, 'hasApiSecret', 'has_api_secret'),
})

const summarizeNhiaApiErrorForLog = (error) => ({
  table: NHIA_API_CONFIG_TABLE,
  message: error?.message || String(error || 'Unknown HealthFlow Cloud error'),
  code: error?.code || error?.status || error?.statusCode || '',
  details: error?.details || '',
  missingFields: Array.isArray(error?.missingFields) ? error.missingFields : [],
})

const REDACTED_NHIA_LOG_VALUE = '[REDACTED]'

const shouldRedactNhiaLogField = (key = '') => {
  const normalized = normalizeText(key).toLowerCase().replace(/[^a-z0-9]/g, '')
  return (
    normalized === 'credentials' ||
    normalized.includes('apikey') ||
    normalized.includes('apisecret') ||
    normalized.includes('password') ||
    normalized.includes('token') ||
    normalized.includes('authorization') ||
    normalized.includes('encrypted') ||
    normalized.includes('secret')
  )
}

const redactNhiaLogPayload = (value) => {
  if (Array.isArray(value)) {
    return value.map((item) => redactNhiaLogPayload(item))
  }

  if (!value || typeof value !== 'object') {
    return value
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      shouldRedactNhiaLogField(key) ? REDACTED_NHIA_LOG_VALUE : redactNhiaLogPayload(entry),
    ])
  )
}

const stripUndefinedValues = (value) => {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedValues(item))
  }

  if (!value || typeof value !== 'object') {
    return value
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [key, stripUndefinedValues(entry)])
  )
}

const stringifyNhiaLogValue = (value) => {
  try {
    return JSON.stringify(value ?? null, null, 2)
  } catch {
    return String(value)
  }
}

const buildNhiaTierAccessSavePayload = ({
  organizationId = '',
  branchId = '',
  settings = {},
} = {}) => stripUndefinedValues({
  action: 'save_nhia_api_settings',
  requestType: 'save_nhia_api_settings',
  type: 'save_nhia_api_settings',
  organizationId,
  organization_id: organizationId,
  branchId: branchId || null,
  branch_id: branchId || null,
  featureKey: 'nhia_api_config',
  feature_key: 'nhia_api_config',
  payload: settings,
  data: settings,
  settings,
})

const canUseClaimItBridgeQueue = () =>
  typeof window !== 'undefined' && Boolean(window.localStorage)

const readClaimItBridgeQueue = () => {
  if (!canUseClaimItBridgeQueue()) return []
  try {
    const parsed = JSON.parse(window.localStorage.getItem(CLAIMIT_BRIDGE_QUEUE_KEY) || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

const writeClaimItBridgeQueue = (queue = []) => {
  if (!canUseClaimItBridgeQueue()) return
  try {
    window.localStorage.setItem(CLAIMIT_BRIDGE_QUEUE_KEY, JSON.stringify(queue))
  } catch {
    throw new Error(
      'CLAIM-it bridge submission could not be queued in this browser because the payload is too large. ' +
      'Start CLAIM-it and submit again, or submit through the local branch server.'
    )
  }
}

const isClaimItBridgeMode = (mode = '') => CLAIMIT_BRIDGE_MODES.has(normalizeNhiaIntegrationMode(mode, ''))

const isClaimItBridgeUnavailableError = (error) => {
  const message = normalizeText(error?.message || error).toLowerCase()
  return [
    'failed to fetch',
    'network',
    'unavailable',
    'refused',
    'timed out',
    'timeout',
    'unreachable',
    'connection',
    'connect',
    'dns',
    'error sending request',
    'http 502',
    'http 503',
    'http 504',
    'http 521',
    'http 522',
    'http 523',
    'http 524',
  ].some((term) => message.includes(term))
}

export const getClaimItBridgeQueueSummary = () => {
  const queue = readClaimItBridgeQueue()
  return {
    pending: queue.length,
    nextRetryAt: queue[0]?.nextRetryAt || null,
  }
}

export const flushClaimItBridgeQueue = async () => {
  const queue = readClaimItBridgeQueue()
  if (!queue.length) return { checked: 0, submitted: 0, failed: 0 }

  const now = Date.now()
  const remaining = []
  let submitted = 0
  let failed = 0

  for (const item of queue) {
    if (item.nextRetryAt && Date.parse(item.nextRetryAt) > now) {
      remaining.push(item)
      continue
    }

    try {
      if (item.request?.localBridge) {
        throw new Error('Legacy browser-to-CLAIM-it submissions are disabled. Submit through the local branch server.')
      }
      await submitHostedNhiaDirectPayload(item.request)
      await markNhisClaimsSubmittedByRoute(item.claims || [])
      submitted += item.claims?.length || 0
    } catch (error) {
      failed += 1
      remaining.push({
        ...item,
        attempts: (item.attempts || 0) + 1,
        lastError: normalizeText(error?.message || error),
        nextRetryAt: new Date(now + CLAIMIT_BRIDGE_RETRY_INTERVAL_MS * Math.min((item.attempts || 0) + 1, 10)).toISOString(),
      })
    }
  }

  writeClaimItBridgeQueue(remaining)
  return { checked: queue.length, submitted, failed }
}

let claimItBridgeQueueTimer = null

/** @param {{onSynced?: (result: Awaited<ReturnType<typeof flushClaimItBridgeQueue>>) => void}} options */
export const startClaimItBridgeQueueAutoSync = ({ onSynced } = {}) => {
  if (typeof window === 'undefined') return () => {}
  const run = async () => {
    const result = await flushClaimItBridgeQueue().catch(() => null)
    if (result?.submitted > 0) onSynced?.(result)
  }
  window.addEventListener('online', run)
  if (!claimItBridgeQueueTimer) {
    claimItBridgeQueueTimer = window.setInterval(run, CLAIMIT_BRIDGE_RETRY_INTERVAL_MS)
  }
  void run()
  return () => {
    window.removeEventListener('online', run)
  }
}

export const testClaimItConnection = async (settings = {}) => {
  return await invokeTierAccess({
    action: 'test_claimit_connection',
    settings: sanitizeNhiaApiSettingsPayload(settings),
  })
}

export const generateBrowserClaimItBridgeCcCode = async (settings = {}, claimContext = {}) => {
  void settings
  void claimContext
  throw new Error(
    'Browser-to-CLAIM-it requests are disabled. Generate CCC through the NHIA eligibility API or use the local branch server.'
  )
}

const hostedNhiaSettingsRequests = new Map()

const loadHostedNhiaApiSettingsFromCloud = async ({ organizationId = '', mode = '' } = {}) => {
  let hostedError = null
  let hostedSettings = null
  try {
    const response = await invokeTierAccess({
      action: 'get_nhia_api_settings',
      organizationId,
    })
    hostedSettings = response?.settings || null
  } catch (error) {
    hostedError = error
  }

  if (hostedSettings) {
    const nhiaConfig = normalizeNhiaConfig(hostedSettings, {
      mode,
      source: 'cloud_supabase',
      organizationId,
    })
    writeCachedNhiaApiSettings(nhiaConfig, organizationId)
    logNhiaAccreditationExpiryDate('loaded', nhiaConfig.accreditationExpiryDate)
    logNhiaConfigEvent('load', {
      organizationId,
      branchId: nhiaConfig.branchId,
      mode,
      configSource: nhiaConfig.configSource,
      endpoint: 'tier-access:get_nhia_api_settings',
      hasApiKey: nhiaConfig.hasApiKey,
      hasApiSecret: nhiaConfig.hasApiSecret,
      apiBaseUrl: nhiaConfig.apiBaseUrl,
      memberLookupEndpointPath: nhiaConfig.memberLookupEndpointPath,
      credentialMode: nhiaConfig.credentialMode,
    })
    return nhiaConfig
  }

  if (hostedError) throw hostedError
  return null
}

const loadHostedNhiaApiSettings = async ({ organizationId = '', mode = '', forceRefresh = false } = {}) => {
  const cachedSettings = forceRefresh ? null : readCachedNhiaApiSettings(organizationId)
  if (cachedSettings) {
    const nhiaConfig = normalizeNhiaConfig(cachedSettings, {
      mode,
      source: 'local_cache',
      organizationId,
    })
    logNhiaConfigEvent('load', {
      organizationId,
      branchId: nhiaConfig.branchId,
      mode,
      configSource: 'local_cache',
      endpoint: 'localStorage',
      hasApiKey: nhiaConfig.hasApiKey,
      hasApiSecret: nhiaConfig.hasApiSecret,
      apiBaseUrl: nhiaConfig.apiBaseUrl,
      memberLookupEndpointPath: nhiaConfig.memberLookupEndpointPath,
      credentialMode: nhiaConfig.credentialMode,
    })
    return nhiaConfig
  }

  const requestKey = `${organizationId || 'default'}|${mode || 'cloud'}`
  if (!forceRefresh && hostedNhiaSettingsRequests.has(requestKey)) {
    return hostedNhiaSettingsRequests.get(requestKey)
  }

  const request = loadHostedNhiaApiSettingsFromCloud({ organizationId, mode })
  if (!forceRefresh) {
    hostedNhiaSettingsRequests.set(requestKey, request.finally(() => {
      hostedNhiaSettingsRequests.delete(requestKey)
    }))
    return hostedNhiaSettingsRequests.get(requestKey)
  }

  return request
}

const NHIA_CLOUD_SEED_RETRY_MS = 5 * 60 * 1000
const nhiaCloudSeedAttempts = new Map()

// Reads the settings exactly as the offline server holds them. Normalised settings are not used for this check
// because they fill in standard NHIA addresses even when nothing was ever saved.
const isNhiaConfigUnconfigured = (config) =>
  !config ||
  (
    (normalizeText(config.claimControlMode || config.claim_control_mode) || 'manual') === 'manual' &&
    !normalizeText(config.apiBaseUrl || config.api_base_url) &&
    !normalizeText(config.memberLookupEndpointPath || config.member_lookup_endpoint_path) &&
    !normalizeText(config.claimitSubmitBaseUrl || config.claimit_submit_base_url || config.productionBaseUrl) &&
    !config.hasApiKey &&
    !config.hasApiSecret
  )

// An offline server starts on manual CC code entry. When an administrator opens NHIS while the internet is up and
// the server has no NHIA setup of its own, copy the cloud's non-secret settings over once. Best effort: any failure
// leaves the local settings exactly as they were.
const seedLocalNhiaSettingsFromCloud = async ({ organizationId, localSettings, mode }) => {
  if (mode !== 'ONLINE_LOCAL_SYNC' || !isNhiaConfigUnconfigured(localSettings)) return null
  const key = organizationId || 'default'
  const lastAttempt = nhiaCloudSeedAttempts.get(key) || 0
  if (Date.now() - lastAttempt < NHIA_CLOUD_SEED_RETRY_MS) return null
  nhiaCloudSeedAttempts.set(key, Date.now())
  try {
    const response = await invokeTierAccess({ action: 'get_nhia_api_settings', organizationId })
    const hosted = response?.settings
    if (!hosted) return null
    const cloudConfig = normalizeNhiaConfig(hosted, { mode, source: 'cloud_supabase', organizationId })
    if ((normalizeText(cloudConfig.claimControlMode) || 'manual') === 'manual') return null
    const result = await seedBranchNhiaSettingsFromCloud(cloudConfig)
    if (!result?.applied) return null
    return await getBranchNhiaSettings()
  } catch {
    return null
  }
}

export const getNhiaApiSettings = async (options = {}) => {
  const organizationId = normalizeText(options.organizationId || options.organization_id)
  const forceRefresh = Boolean(options.forceRefresh || options.force_refresh || options.bypassCache || options.bypass_cache)
  const mode = await getNhiaConfigMode()

  if (mode === 'ONLINE_LOCAL_SYNC' || mode === 'OFFLINE_LOCAL') {
    try {
      let localSettings = await getBranchNhiaSettings()
      const seededSettings = await seedLocalNhiaSettingsFromCloud({
        organizationId,
        localSettings,
        mode,
      })
      if (seededSettings) localSettings = seededSettings
      const nhiaConfig = normalizeNhiaConfig(localSettings, {
        mode,
        source: 'local_branch_server',
        organizationId,
      })
      writeCachedNhiaApiSettings(nhiaConfig, organizationId)
      logNhiaConfigEvent('load', {
        organizationId,
        branchId: nhiaConfig.branchId,
        mode,
        configSource: 'local_branch_server',
        endpoint: '/api/nhia-config',
        hasApiKey: nhiaConfig.hasApiKey,
        hasApiSecret: nhiaConfig.hasApiSecret,
        apiBaseUrl: nhiaConfig.apiBaseUrl,
        memberLookupEndpointPath: nhiaConfig.memberLookupEndpointPath,
        credentialMode: nhiaConfig.credentialMode,
      })
      return nhiaConfig
    } catch (error) {
      const cachedSettings = readOfflineNhiaConfig(organizationId)
      if (mode === 'OFFLINE_LOCAL' && cachedSettings) {
        const nhiaConfig = normalizeNhiaConfig(cachedSettings, {
          mode,
          source: 'local_cache',
          organizationId,
        })
        logNhiaConfigEvent('load', {
          organizationId,
          branchId: nhiaConfig.branchId,
          mode,
          configSource: 'local_cache',
          endpoint: 'localStorage',
          hasApiKey: nhiaConfig.hasApiKey,
          hasApiSecret: nhiaConfig.hasApiSecret,
          apiBaseUrl: nhiaConfig.apiBaseUrl,
          memberLookupEndpointPath: nhiaConfig.memberLookupEndpointPath,
          credentialMode: nhiaConfig.credentialMode,
        })
        return nhiaConfig
      }
      throw error
    }
  }

  const hostedSettings = await loadHostedNhiaApiSettings({ organizationId, mode, forceRefresh })
  if (hostedSettings) return hostedSettings

  return normalizeNhiaConfig(null, { mode, source: 'default_app_config', organizationId })
}

export const saveNhiaApiSettings = async (settings, options = {}) => {
  const organizationId = normalizeText(
    options.organizationId || options.organization_id || settings?.organizationId || settings?.organization_id
  )
  const branchId = normalizeText(
    options.branchId || options.branch_id || settings?.branchId || settings?.branch_id
  )
  const mode = await getNhiaConfigMode()
  const sanitizedSettings = sanitizeNhiaApiSettingsPayload(settings)
  sanitizedSettings.mode = mode
  const expectedHasApiKey = Boolean(
    sanitizedSettings.hasApiKey ||
      sanitizedSettings.has_api_key ||
      sanitizedSettings.credentialSummary?.apiKey ||
      sanitizedSettings.credentials?.apiKey
  )
  const expectedHasApiSecret = Boolean(
    sanitizedSettings.hasApiSecret ||
      sanitizedSettings.has_api_secret ||
      sanitizedSettings.credentialSummary?.apiSecret ||
      sanitizedSettings.credentials?.apiSecret
  )
  const validation = validateNhiaConfigForMode(sanitizedSettings)
  if (!validation.valid) {
    logNhiaConfigEvent('save failed', {
      organizationId,
      branchId,
      mode,
      saveTarget: mode === 'ONLINE_LOCAL_SYNC' || mode === 'OFFLINE_LOCAL' ? 'local_branch_server' : 'cloud_supabase',
      endpoint: 'validation',
      saveFailed: true,
      hasApiKey: expectedHasApiKey,
      hasApiSecret: expectedHasApiSecret,
      apiBaseUrl: sanitizedSettings.apiBaseUrl,
      memberLookupEndpointPath: sanitizedSettings.memberLookupEndpointPath,
      credentialMode: sanitizedSettings.credentialMode,
    })
    throw new Error(`NHIA configuration is incomplete for ${validation.integrationMode}: ${validation.missing.join(', ')}.`)
  }
  const saveTarget = mode === 'ONLINE_LOCAL_SYNC' || mode === 'OFFLINE_LOCAL' ? 'local_branch_server' : 'cloud_supabase'
  if (saveTarget === 'cloud_supabase' && !organizationId) {
    throw new Error('Cannot save cloud NHIA API settings: organizationId is missing.')
  }
  logNhiaConfigEvent('save started', {
    organizationId,
    branchId,
    mode,
    saveTarget,
    endpoint: saveTarget === 'local_branch_server' ? '/api/nhia-config' : 'tier-access:save_nhia_api_settings',
    hasApiKey: expectedHasApiKey,
    hasApiSecret: expectedHasApiSecret,
    apiBaseUrl: sanitizedSettings.apiBaseUrl,
    memberLookupEndpointPath: sanitizedSettings.memberLookupEndpointPath,
    credentialMode: sanitizedSettings.credentialMode,
  })
  if (import.meta.env.DEV) {
    console.info('[NHIA CONFIG] payload keys only', {
      organizationId,
      branchId,
      table: NHIA_CONFIG_TABLE,
      source: saveTarget,
      keys: getNhiaPayloadKeys(sanitizedSettings),
      credentialKeys: getNhiaCredentialKeys(sanitizedSettings),
      hasApiKey: expectedHasApiKey,
      hasApiSecret: expectedHasApiSecret,
      apiBaseUrl: sanitizedSettings.apiBaseUrl,
      memberLookupEndpointPath: sanitizedSettings.memberLookupEndpointPath,
      credentialMode: sanitizedSettings.credentialMode,
    })
  }

  if (saveTarget === 'local_branch_server') {
    try {
      const localSavePayload = stripUndefinedValues({
        ...sanitizedSettings,
        organizationId: organizationId || sanitizedSettings.organizationId,
        organization_id: organizationId || sanitizedSettings.organization_id,
        branchId: branchId || sanitizedSettings.branchId,
        branch_id: branchId || sanitizedSettings.branch_id,
      })
      await saveBranchNhiaSettings(localSavePayload)
      const savedSettings = await getBranchNhiaSettings()
      const nhiaConfig = normalizeNhiaConfig(savedSettings, {
        mode,
        source: 'local_branch_server',
        organizationId,
      })
      if (mode === 'ONLINE_LOCAL_SYNC') {
        nhiaConfig.syncWarning = 'Saved locally, cloud sync pending.'
        nhiaConfig.cloudSyncPending = true
      }
      writeCachedNhiaApiSettings(nhiaConfig, organizationId)
      logNhiaAccreditationExpiryDate('saved', nhiaConfig.accreditationExpiryDate)
      logNhiaConfigEvent('save completed', {
        organizationId,
        branchId: nhiaConfig.branchId,
        mode,
        saveTarget,
        endpoint: '/api/nhia-config',
        saveSuccess: true,
        configSource: 'local_branch_server',
        hasApiKey: nhiaConfig.hasApiKey,
        hasApiSecret: nhiaConfig.hasApiSecret,
        apiBaseUrl: nhiaConfig.apiBaseUrl,
        memberLookupEndpointPath: nhiaConfig.memberLookupEndpointPath,
        credentialMode: nhiaConfig.credentialMode,
      })
      return nhiaConfig
    } catch (error) {
      logNhiaConfigEvent('save failed', {
        organizationId,
        branchId,
        mode,
        saveTarget,
        endpoint: error?.endpoint || '/api/nhia-config',
        saveFailed: true,
        hasApiKey: expectedHasApiKey,
        hasApiSecret: expectedHasApiSecret,
        apiBaseUrl: sanitizedSettings.apiBaseUrl,
        memberLookupEndpointPath: sanitizedSettings.memberLookupEndpointPath,
        credentialMode: sanitizedSettings.credentialMode,
      })
      throw error
    }
  }

  try {
    clearCachedNhiaApiSettings(organizationId)
    const tierAccessPayload = buildNhiaTierAccessSavePayload({
      organizationId,
      branchId,
      settings: sanitizedSettings,
    })
    if (import.meta.env.DEV) {
      console.info('[NHIA CONFIG] tier-access save payload', redactNhiaLogPayload(tierAccessPayload))
    }
    const response = await invokeTierAccess(tierAccessPayload)
    const readBack = await invokeTierAccess({
      action: 'get_nhia_api_settings',
      organizationId,
      branchId: branchId || null,
    })
    const hostedSettings = {
      ...(response?.settings || {}),
      ...(readBack?.settings || {}),
    }
    if (import.meta.env.DEV) {
      console.info('[NHIA CONFIG] cloud response/error', {
        response: summarizeNhiaApiSettingsForLog(hostedSettings),
        error: null,
      })
    }

    if (!hostedSettings || !normalizeText(
      hostedSettings.facility_code ||
        hostedSettings.facilityCode ||
        hostedSettings.credential_code ||
        hostedSettings.credentialCode ||
        hostedSettings.provider_number ||
        hostedSettings.providerNumber
    )) {
      throw new Error('Unable to read the saved NHIA API settings response.')
    }

    const nhiaConfig = normalizeNhiaConfig(hostedSettings, {
      mode: 'ONLINE_CLOUD',
      source: 'cloud_supabase',
      organizationId,
    })
    if (expectedHasApiKey && nhiaConfig.hasApiKey !== true) {
      throw new Error('NHIA API key save could not be confirmed by backend read-back. Re-save the NHIA API credentials.')
    }
    if (expectedHasApiSecret && nhiaConfig.hasApiSecret !== true) {
      throw new Error('NHIA API secret save could not be confirmed by backend read-back. Re-save the NHIA API credentials.')
    }
    clearCachedNhiaApiSettings(organizationId)
    writeCachedNhiaApiSettings(nhiaConfig, organizationId)
    logNhiaAccreditationExpiryDate('saved', nhiaConfig.accreditationExpiryDate)
    logNhiaConfigEvent('save completed', {
      organizationId,
      branchId: nhiaConfig.branchId,
      mode: 'ONLINE_CLOUD',
      saveTarget: 'cloud_supabase',
      endpoint: 'tier-access:save_nhia_api_settings',
      saveSuccess: true,
      configSource: 'cloud_supabase',
      hasApiKey: nhiaConfig.hasApiKey,
      hasApiSecret: nhiaConfig.hasApiSecret,
      apiBaseUrl: nhiaConfig.apiBaseUrl,
      memberLookupEndpointPath: nhiaConfig.memberLookupEndpointPath,
      credentialMode: nhiaConfig.credentialMode,
    })
    if (import.meta.env.DEV) {
      console.info('[NHIA CONFIG] saved successfully', summarizeNhiaApiSettingsForLog(nhiaConfig))
    }
    return nhiaConfig
  } catch (error) {
    const summarizedError = summarizeNhiaApiErrorForLog(error)
    if (import.meta.env.DEV) {
      console.error('[NHIA CONFIG] cloud response/error', {
        response: null,
        error: summarizedError,
        body: stringifyNhiaLogValue(error?.body || null),
      })
      console.error('[NHIA CONFIG] cloud error body', stringifyNhiaLogValue(error?.body || summarizedError))
    }
    logNhiaConfigEvent('save failed', {
      organizationId,
      branchId,
      mode: 'ONLINE_CLOUD',
      saveTarget: 'cloud_supabase',
      endpoint: 'tier-access:save_nhia_api_settings',
      saveFailed: true,
      hasApiKey: expectedHasApiKey,
      hasApiSecret: expectedHasApiSecret,
      apiBaseUrl: sanitizedSettings.apiBaseUrl,
      memberLookupEndpointPath: sanitizedSettings.memberLookupEndpointPath,
      credentialMode: sanitizedSettings.credentialMode,
    })
    throw error
  }
}

export const removeNhiaApiCredentials = async (options = {}) => {
  const organizationId = normalizeText(options.organizationId || options.organization_id)
  const mode = await getNhiaConfigMode()

  if (mode === 'ONLINE_LOCAL_SYNC' || mode === 'OFFLINE_LOCAL') {
    clearCachedNhiaApiSettings(organizationId)
    const currentSettings = await getBranchNhiaSettings()
    await saveBranchNhiaSettings({
      ...(currentSettings || {}),
      credentials: {},
      hasApiKey: false,
      hasApiSecret: false,
      has_api_key: false,
      has_api_secret: false,
    })
    const savedSettings = await getBranchNhiaSettings()
    const nhiaConfig = normalizeNhiaConfig({
      ...(savedSettings || {}),
      hasApiKey: false,
      hasApiSecret: false,
      has_api_key: false,
      has_api_secret: false,
      apiKeyEncrypted: '',
      apiSecretEncrypted: '',
      api_key_encrypted: '',
      api_secret_encrypted: '',
    }, {
      mode,
      source: 'local_branch_server',
      organizationId,
    })
    clearCachedNhiaApiSettings(organizationId)
    writeCachedNhiaApiSettings(nhiaConfig, organizationId)
    return nhiaConfig
  }

  clearCachedNhiaApiSettings(organizationId)
  let responseSettings = null
  try {
    const response = await invokeTierAccess({
      action: 'remove_nhia_api_credentials',
      organizationId,
    })
    responseSettings = response?.settings || null
  } catch (error) {
    if (import.meta.env.DEV) {
      console.warn('[NHIA CONFIG] tier-access credential removal failed', summarizeNhiaApiErrorForLog(error))
    }
    throw error
  }

  const hostedSettings = {
    ...(responseSettings || {}),
    hasApiKey: false,
    has_api_key: false,
    hasApiSecret: false,
    has_api_secret: false,
    apiKeyEncrypted: '',
    api_key_encrypted: '',
    apiSecretEncrypted: '',
    api_secret_encrypted: '',
  }
  const nhiaConfig = normalizeNhiaConfig(hostedSettings, {
    mode: 'ONLINE_CLOUD',
    source: 'cloud_supabase',
    organizationId,
  })
  clearCachedNhiaApiSettings(organizationId)
  writeCachedNhiaApiSettings(nhiaConfig, organizationId)
  logNhiaConfigEvent('credentials removed', {
    organizationId,
    branchId: nhiaConfig.branchId,
    mode: 'ONLINE_CLOUD',
    saveTarget: 'cloud_supabase',
    endpoint: 'nhia_configuration',
    hasApiKey: false,
    hasApiSecret: false,
    apiBaseUrl: nhiaConfig.apiBaseUrl,
    memberLookupEndpointPath: nhiaConfig.memberLookupEndpointPath,
    credentialMode: nhiaConfig.credentialMode,
  })
  return nhiaConfig
}

export const generateHostedNhiaCcCode = async (claimContext = {}) => {
  const connectivityMode = getConnectivityState().mode
  if (
    shouldUseBranchServer() ||
    connectivityMode === 'ONLINE_LOCAL_SYNC' ||
    connectivityMode === 'OFFLINE_LOCAL'
  ) {
    throw new Error('Hosted NHIA CCC/CC code generation is blocked while local branch mode is active.')
  }

  const organizationId = normalizeText(claimContext.organizationId || claimContext.organization_id)
  if (!organizationId) {
    throw new Error('Cannot verify NHIA CCC through cloud: organizationId is missing.')
  }

  logNhiaConfigEvent('hosted CCC route', {
    organizationId,
    branchId: claimContext.branchId || claimContext.branch_id || '',
    mode: connectivityMode || 'ONLINE_CLOUD',
    source: 'cloud_supabase',
    endpoint: 'tier-access:generate_nhia_cc_code',
    apiBaseUrl: 'service-role:nhia_configuration',
    memberLookupEndpointPath: 'service-role:nhia_configuration',
    credentialMode: 'service-role:nhia_configuration',
  })

  return await invokeTierAccess({
    action: 'generate_nhia_cc_code',
    ...claimContext,
    organizationId,
  })
}

const submitHostedNhiaDirectPayload = async ({
  payload = null,
  payloadContent = '',
  contentType = 'application/json',
  claimIds = [],
  submissionAction = '',
  organizationId = '',
} = {}) => {
  return await invokeTierAccess({
    action: 'submit_nhia_claims_direct',
    organizationId: normalizeText(organizationId || payload?.organizationId || payload?.organization_id),
    payload,
    payloadContent,
    contentType,
    claimIds,
    submissionAction,
  })
}

const getNhisReadinessContext = async (claimData = {}, options = {}) => {
  let providerClassLevel = getProviderPrescribingLevel(claimData, options)
  if (!providerClassLevel) {
    const settings = options.nhiaSettings || options.settings || await getNhiaApiSettings().catch(() => null)
    // ✅ NHIA CONFIG PATCH START
    providerClassLevel = normalizeClaimItProviderClassLevel(
      settings?.providerClassLevel ?? settings?.provider_class_level,
      normalizeOrganizationType(claimData?.organizationType ?? claimData?.organization_type ?? options.organizationType) === 'pharmacy' ? 'C' : ''
    )
    // ✅ NHIA CONFIG PATCH END
  }

  const hasCatalogOption = Array.isArray(options.nhisDrugCatalog) || Array.isArray(options.drugCatalog)
  const nhisDrugCatalog = hasCatalogOption
    ? (options.nhisDrugCatalog ?? options.drugCatalog)
    : await getAllNhisDrugs().catch(() => [])

  return { providerClassLevel, nhisDrugCatalog }
}

export const validateNhisClaimFinalReadiness = async (claimData, medicines = [], options = {}) => {
  const organizationType = normalizeOrganizationType(
    claimData?.organizationType ?? claimData?.organization_type ?? options.organizationType
  )
  const clinicalRules = organizationType === 'hospital'
    ? await getAllNhisClinicalRules()
    : DIAGNOSIS_TREATMENT_RULES
  const { providerClassLevel, nhisDrugCatalog } = await getNhisReadinessContext(claimData, options)
  const tariffServices = options.nhiaTariffServices ?? claimData?.nhis_claim_services ?? []
  const currentNhiaTariffItems = await getMergedCurrentNhiaTariffItemsForServices(
    tariffServices,
    options.currentNhiaTariffItems ?? options.nhiaTariffCatalog
  )

  return assessNhisClaimReadiness(
    { ...claimData, organizationType, providerClassLevel },
    medicines,
    {
      finalSubmission: true,
      clinicalRules,
      providerClassLevel,
      // ✅ NHIS PHARMACY LEVEL PATCH START
      pharmacyLevel: options.pharmacyLevel,
      // ✅ NHIS PHARMACY LEVEL PATCH END
      nhisDrugCatalog,
      enforcePrescribingLevel: true,
      nhiaTariffServices: tariffServices,
      currentNhiaTariffItems,
      tariffFacilityGroup: options.tariffFacilityGroup || options.tariff_facility_group,
      tariffCateringOption: options.tariffCateringOption || options.tariff_catering_option,
    }
  ).blockers
}

// ─── NHIS Drug Catalog ────────────────────────────────────────────────────────

const normalizePrescriptionFileSize = (value) => {
  const size = Number(value)
  return Number.isFinite(size) && size >= 0 ? Math.round(size) : null
}

const stripDataUrlPrefix = (value = '') => String(value || '').replace(/^data:[^,]*,/i, '').trim()

const bytesToBase64 = (bytes = new Uint8Array()) => {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

const base64ToBytes = (value = '') => {
  const cleanBase64 = stripDataUrlPrefix(value).replace(/\s+/g, '')
  if (!cleanBase64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleanBase64) || cleanBase64.length % 4 === 1) {
    throw new Error('base64 is invalid')
  }

  try {
    const binary = atob(cleanBase64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    throw new Error('base64 is invalid')
  }
}

const bytesStartWithPdfHeader = (bytes = new Uint8Array()) =>
  bytes.length >= 5 &&
  bytes[0] === 0x25 &&
  bytes[1] === 0x50 &&
  bytes[2] === 0x44 &&
  bytes[3] === 0x46 &&
  bytes[4] === 0x2d

const bytesStartWithJpegHeader = (bytes = new Uint8Array()) =>
  bytes.length >= 3 &&
  bytes[0] === 0xff &&
  bytes[1] === 0xd8 &&
  bytes[2] === 0xff

const bytesStartWithPngHeader = (bytes = new Uint8Array()) =>
  bytes.length >= 8 &&
  bytes[0] === 0x89 &&
  bytes[1] === 0x50 &&
  bytes[2] === 0x4e &&
  bytes[3] === 0x47 &&
  bytes[4] === 0x0d &&
  bytes[5] === 0x0a &&
  bytes[6] === 0x1a &&
  bytes[7] === 0x0a

const normalizeClaimItAttachmentBase64 = (value = '') => stripDataUrlPrefix(value).replace(/\s+/g, '')

const getSafeClaimItPrescriptionFileName = (claimNumber = '') => {
  const safeClaimNumber = normalizeText(claimNumber)
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '') || 'claim'
  return `prescription_${safeClaimNumber}.pdf`
}

const validateClaimItAttachmentBase64 = (base64, fileName = 'prescription attachment') => {
  const bytes = base64ToBytes(base64)
  if (!bytes.length) {
    throw new Error(`Unable to include ${fileName} in CLAIM-it CXF export: attachment is empty.`)
  }
  if (bytes.length > MAX_CLAIMIT_ATTACHMENT_BYTES) {
    throw new Error(`Unable to include ${fileName} in CLAIM-it CXF export: attachment is larger than 3 MB.`)
  }
  if (!bytesStartWithPdfHeader(bytes)) {
    throw new Error(`Unable to include ${fileName} in CLAIM-it CXF export: attachment must be a valid PDF.`)
  }
  return bytes
}

const getClaimItAttachmentBinaryDiagnostic = ({
  base64 = '',
  bytes = new Uint8Array(),
  mimeType = CLAIMIT_ATTACHMENT_MIME_TYPE,
  fileType = CLAIMIT_ATTACHMENT_FILE_TYPE,
} = {}) => ({
  embeddedPdfHeaderDetected: bytesStartWithPdfHeader(bytes),
  attachmentBase64Length: normalizeClaimItAttachmentBase64(base64).length,
  attachmentDecodedStartsWithPdf: bytesStartWithPdfHeader(bytes),
  attachmentMimeType: mimeType,
  attachmentFileType: fileType,
})

const getPrescriptionAttachmentPayload = (claimData = {}) => {
  const attachmentBase64 = normalizeClaimItAttachmentBase64(
    claimData.claimitAttachmentBase64 ?? claimData.claimit_attachment_base64
  )
  const attachmentFileName = normalizeText(
    claimData.claimitAttachmentFileName ?? claimData.claimit_attachment_file_name
  ) || null

  if (attachmentBase64) {
    validateClaimItAttachmentBase64(attachmentBase64, attachmentFileName || 'prescription attachment')
  }

  return {
    prescription_file_url: normalizeText(claimData.prescriptionFileUrl ?? claimData.prescription_file_url) || null,
    prescription_file_path: normalizeText(claimData.prescriptionFilePath ?? claimData.prescription_file_path) || null,
    prescription_file_name: normalizeText(claimData.prescriptionFileName ?? claimData.prescription_file_name) || null,
    prescription_file_type: normalizeText(claimData.prescriptionFileType ?? claimData.prescription_file_type) || null,
    prescription_file_size: normalizePrescriptionFileSize(
      claimData.prescriptionFileSize ?? claimData.prescription_file_size
    ),
    claimit_attachment_file_name: attachmentFileName,
    claimit_attachment_file_type: normalizeText(
      claimData.claimitAttachmentFileType ?? claimData.claimit_attachment_file_type
    ) || null,
    claimit_attachment_mime_type: normalizeText(
      claimData.claimitAttachmentMimeType ?? claimData.claimit_attachment_mime_type
    ) || null,
    claimit_attachment_base64: attachmentBase64 || null,
    prescription_document_type: normalizeText(
      claimData.prescriptionDocumentType ?? claimData.prescription_document_type
    ).toLowerCase() || null,
    prescription_verified: Boolean(
      claimData.prescriptionVerified ?? claimData.prescription_verified
    ),
    prescription_verified_by: toNullableUuid(
      claimData.prescriptionVerifiedBy ?? claimData.prescription_verified_by
    ),
    prescription_verified_at: toNullableTimestamp(
      claimData.prescriptionVerifiedAt ?? claimData.prescription_verified_at
    ),
  }
}

const sanitizeStoragePathSegment = (value, fallback = 'unknown') =>
  String(value || fallback)
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || fallback

export const validateNhisPrescriptionPdfFile = (file) => {
  if (!file) return 'Select a scanned prescription PDF, JPEG, or PNG.'
  const fileName = String(file.name || '').toLowerCase()
  const isAllowedType =
    PRESCRIPTION_ATTACHMENT_TYPES.includes(file.type) ||
    PRESCRIPTION_ATTACHMENT_EXTENSIONS.some((extension) => fileName.endsWith(extension))
  if (!isAllowedType) return 'Only scanned prescription files in PDF, JPEG, or PNG format can be attached.'
  if (Number(file.size || 0) > MAX_PRESCRIPTION_ATTACHMENT_BYTES) {
    return 'Prescription attachment must be 3 MB or smaller.'
  }
  return ''
}

const getPrescriptionAttachmentContentType = (file = {}) => {
  const fileName = String(file.name || '').toLowerCase()
  if (file.type === 'image/jpeg' || fileName.endsWith('.jpg') || fileName.endsWith('.jpeg')) {
    return 'image/jpeg'
  }
  if (file.type === 'image/png' || fileName.endsWith('.png')) {
    return 'image/png'
  }
  return 'application/pdf'
}

const getImageDimensions = (dataUrl) =>
  new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve({
      width: image.naturalWidth || image.width || 1,
      height: image.naturalHeight || image.height || 1,
    })
    image.onerror = () => reject(new Error('Unable to read prescription image.'))
    image.src = dataUrl
  })

const fileToArrayBuffer = async (file) => {
  if (typeof file?.arrayBuffer === 'function') return await file.arrayBuffer()

  return await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error || new Error('Unable to read prescription attachment.'))
    reader.readAsArrayBuffer(file)
  })
}

const fileToBytes = async (file) => new Uint8Array(await fileToArrayBuffer(file))

const fileToDataUrl = async (file) =>
  await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('Unable to read prescription attachment.'))
    reader.readAsDataURL(file)
  })

const fileToBase64 = async (file) => {
  return bytesToBase64(await fileToBytes(file))
}

const imageDataUrlToPdfBase64 = async (dataUrl, contentType) => {
  const { jsPDF } = await import('jspdf')
  const dimensions = await getImageDimensions(dataUrl)
  const orientation = dimensions.width > dimensions.height ? 'landscape' : 'portrait'
  const doc = new jsPDF({ orientation, unit: 'pt', format: 'a4', compress: true })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const margin = 24
  const maxWidth = pageWidth - margin * 2
  const maxHeight = pageHeight - margin * 2
  const scale = Math.min(maxWidth / dimensions.width, maxHeight / dimensions.height)
  const width = Math.max(1, dimensions.width * scale)
  const height = Math.max(1, dimensions.height * scale)
  const x = (pageWidth - width) / 2
  const y = (pageHeight - height) / 2
  doc.addImage(dataUrl, contentType === 'image/png' ? 'PNG' : 'JPEG', x, y, width, height)
  return normalizeClaimItAttachmentBase64(doc.output('datauristring'))
}

const createClaimItAttachmentFields = async (file, options = {}) => {
  const contentType = getPrescriptionAttachmentContentType(file)
  const fileName = getSafeClaimItPrescriptionFileName(options.claimNumber || options.claim_number || options.claimId)
  const base64 = contentType === CLAIMIT_ATTACHMENT_MIME_TYPE
    ? await fileToBase64(file)
    : await imageDataUrlToPdfBase64(await fileToDataUrl(file), contentType)

  validateClaimItAttachmentBase64(base64, fileName)

  return {
    claimitAttachmentFileName: fileName,
    claimitAttachmentFileType: CLAIMIT_ATTACHMENT_FILE_TYPE,
    claimitAttachmentMimeType: CLAIMIT_ATTACHMENT_MIME_TYPE,
    claimitAttachmentBase64: base64,
  }
}

/**
 * @template {{claimit_attachment_base64?: string, claimit_attachment_file_name?: string, claimit_attachment_file_type?: string, claimit_attachment_mime_type?: string}} T
 * @param {T} payload
 * @param {string} claimNumber
 * @returns {T}
 */
const withClaimItAttachmentFileName = (payload, claimNumber = '') => {
  if (!normalizeText(payload.claimit_attachment_base64)) return payload
  return {
    ...payload,
    claimit_attachment_file_name: getSafeClaimItPrescriptionFileName(claimNumber),
    claimit_attachment_file_type: CLAIMIT_ATTACHMENT_FILE_TYPE,
    claimit_attachment_mime_type: CLAIMIT_ATTACHMENT_MIME_TYPE,
  }
}

export const uploadNhisPrescriptionPdf = async (file, options = {}) => {
  const validationError = validateNhisPrescriptionPdfFile(file)
  if (validationError) throw new Error(validationError)
  const contentType = getPrescriptionAttachmentContentType(file)
  const claimItAttachment = await createClaimItAttachmentFields(file, options)
  if (shouldUseBranchServer()) {
    const dataUrl = await fileToDataUrl(file)

    if (!dataUrl) {
      throw new Error('Unable to read prescription attachment.')
    }

    return {
      prescriptionFilePath: '',
      prescriptionFileName: file.name || 'prescription',
      prescriptionFileType: contentType,
      prescriptionFileSize: file.size || 0,
      prescriptionFileUrl: dataUrl,
      ...claimItAttachment,
    }
  }
  if (!supabase?.storage) {
    throw new Error('HealthFlow Cloud storage is not configured for prescription attachments.')
  }

  const organizationId = sanitizeStoragePathSegment(options.organizationId, 'unknown-org')
  const month = sanitizeStoragePathSegment(
    options.yearMonth || new Date().toISOString().slice(0, 7),
    'unknown-month'
  )
  const randomId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : String(Date.now())
  const claimId = sanitizeStoragePathSegment(options.claimId || randomId, 'claim')
  const fileName = sanitizeStoragePathSegment(file.name || 'prescription', 'prescription')
  const path = `${organizationId}/${month}/${claimId}/${Date.now()}-${fileName}`

  // The SDK sends File/Blob uploads as multipart data, where the part's MIME
  // type comes from the Blob itself, not the contentType upload option.
  // Scanners can supply an empty type or application/octet-stream for a PDF.
  const uploadBody = file instanceof Blob && file.type !== contentType
    ? file.slice(0, file.size, contentType)
    : file
  const { data, error } = await withStorageUploadSession(() => supabase.storage
    .from(NHIS_PRESCRIPTION_BUCKET)
    .upload(path, uploadBody, {
      contentType,
      cacheControl: '3600',
      upsert: true,
    }))

  if (error) {
    const message = String(error.message || '').toLowerCase()
    if (error.code === 'NoSuchBucket' || /bucket.*not found|bucket.*does not exist/.test(message)) {
      throw new Error('Prescription storage bucket is missing. Apply the NHIS prescription attachment storage migration.')
    }
    throw error
  }

  return {
    prescriptionFilePath: data?.path || path,
    prescriptionFileName: file.name || 'prescription',
    prescriptionFileType: contentType,
    prescriptionFileSize: file.size || 0,
    prescriptionFileUrl: '',
    ...claimItAttachment,
  }
}

export const getNhisPrescriptionSignedUrl = async (path, expiresInSeconds = 5 * 60) => {
  const cleanPath = normalizeText(path)
  if (!cleanPath) throw new Error('Prescription file path is missing.')
  if (!supabase?.storage) throw new Error('HealthFlow Cloud storage is not configured.')

  const { data, error } = await supabase.storage
    .from(NHIS_PRESCRIPTION_BUCKET)
    .createSignedUrl(cleanPath, expiresInSeconds)

  if (error) throw error
  return data?.signedUrl || ''
}

export const getAllNhiaTariffItems = async (filters = {}) => {
  if (shouldUseBranchServer()) {
    const rows = await listBranchRecords('nhia/tariffs', {
      tariff_version: filters.tariffVersion || NHIA_TARIFF_VERSION,
      facility_group: filters.facilityGroup || '',
      catering_option: filters.cateringOption || '',
      mdc: filters.mdc || '',
      is_active: true,
      limit: filters.limit || 5000,
    })
    if (
      !rows.length &&
      !filters._skipUniversalFallback &&
      (filters.facilityGroup || filters.cateringOption)
    ) {
      return await getAllNhiaTariffItems({
        ...filters,
        facilityGroup: TEMPORARY_UNIVERSAL_NHIA_TARIFF_GROUP,
        cateringOption: TEMPORARY_UNIVERSAL_NHIA_TARIFF_CATERING,
        _skipUniversalFallback: true,
      })
    }
    return rows
  }

  let query = supabase
    .from('nhia_tariff_items')
    .select(`
      id, tariff_version, facility_group, catering_option, mdc, gdrg_code,
      description, age_band, tariff_amount, currency, source_file, source_page
    `)
    .eq('is_active', true)
    .eq('tariff_version', filters.tariffVersion || NHIA_TARIFF_VERSION)
    .order('facility_group')
    .order('catering_option')
    .order('mdc')
    .order('gdrg_code')
    .limit(filters.limit || 5000)

  if (filters.facilityGroup) query = query.eq('facility_group', filters.facilityGroup)
  if (filters.cateringOption) query = query.eq('catering_option', filters.cateringOption)
  if (filters.mdc) query = query.eq('mdc', filters.mdc)

  const term = sanitizeSearchTerm(filters.searchTerm || filters.search || '')
  if (term) {
    query = query.or(`gdrg_code.ilike.%${term}%,description.ilike.%${term}%,mdc.ilike.%${term}%`)
  }

  const { data, error } = await query
  if (error) {
    if (['42P01', 'PGRST205'].includes(error.code)) return []
    throw error
  }
  const rows = data || []
  if (
    !rows.length &&
    !filters._skipUniversalFallback &&
    (filters.facilityGroup || filters.cateringOption)
  ) {
    return await getAllNhiaTariffItems({
      ...filters,
      facilityGroup: TEMPORARY_UNIVERSAL_NHIA_TARIFF_GROUP,
      cateringOption: TEMPORARY_UNIVERSAL_NHIA_TARIFF_CATERING,
      _skipUniversalFallback: true,
    })
  }
  return rows
}

export const updateNhiaTariffItem = async (id, tariffData = {}) => {
  const description = assertRequiredText(tariffData.description, 'G-DRG description')
  const tariffAmount = assertNonNegativeNumber(tariffData.tariffAmount ?? tariffData.tariff_amount, 'Tariff amount')

  if (shouldUseBranchServer()) {
    throw new Error('Editing G-DRG tariffs requires online HealthFlow Cloud access.')
  }

  const { data, error } = await supabase
    .from('nhia_tariff_items')
    .update({
      facility_group: normalizeText(tariffData.facilityGroup ?? tariffData.facility_group) || null,
      catering_option: normalizeText(tariffData.cateringOption ?? tariffData.catering_option) || null,
      mdc: normalizeText(tariffData.mdc) || null,
      description,
      age_band: normalizeText(tariffData.ageBand ?? tariffData.age_band) || null,
      tariff_amount: tariffAmount,
      currency: normalizeText(tariffData.currency) || 'GHS',
      source_file: normalizeText(tariffData.sourceFile ?? tariffData.source_file) || null,
      source_page: tariffData.sourcePage || tariffData.source_page ? Number(tariffData.sourcePage ?? tariffData.source_page) : null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select()
    .single()

  if (error) throw error
  return data
}

const getCurrentNhiaTariffItemsForServices = async (serviceLines = []) => {
  if (shouldUseBranchServer()) return []
  const ids = Array.from(new Set(
    normalizeNhiaTariffServiceLines(serviceLines)
      .map((service) => service.nhiaTariffItemId)
      .filter(Boolean)
  ))
  if (!ids.length) return []

  const { data, error } = await supabase
    .from('nhia_tariff_items')
    .select(`
      id, tariff_version, facility_group, catering_option, mdc, gdrg_code,
      description, age_band, tariff_amount, currency, source_file, source_page
    `)
    .in('id', ids)
    .eq('is_active', true)

  if (error) {
    if (['42P01', 'PGRST205'].includes(error.code)) return []
    throw error
  }
  return data || []
}

const getMergedCurrentNhiaTariffItemsForServices = async (serviceLines = [], providedItems = null) => {
  const provided = Array.isArray(providedItems) ? providedItems : []
  const fetched = await getCurrentNhiaTariffItemsForServices(serviceLines).catch(() => [])
  const byId = new Map()
  ;[...provided, ...fetched].forEach((item) => {
    const normalized = normalizeTariffCatalogItem(item)
    if (normalized.id) byId.set(normalized.id, item)
  })
  return byId.size ? Array.from(byId.values()) : [...provided, ...fetched]
}

const fetchNhisDrugsFromSupabase = async (searchTerm = '') => {
  let query = supabase
    .from('nhis_drugs')
    .select('*')
    .eq('is_active', true)

  const term = sanitizeSearchTerm(searchTerm)
  if (term) {
    query = query.or(
      `code.ilike.%${term}%,description.ilike.%${term}%,generic_name.ilike.%${term}%`
    )
  }

  query = query.order('description')

  const { data, error } = await query
  if (error) throw error
  return data || []
}

export const getAllNhisDrugs = async (searchTerm = '') => {
  if (shouldUseBranchServer()) {
    const localDrugs = await listBranchRecords('nhis/drugs', { searchTerm })
    if (localDrugs.length || getConnectivityState().internetAvailable === false) {
      return localDrugs
    }

    try {
      return await fetchNhisDrugsFromSupabase(searchTerm)
    } catch {
      return localDrugs
    }
  }

  return await fetchNhisDrugsFromSupabase(searchTerm)
}

export const getNhisDrugByCode = async (code) => {
  const normalizedCode = code.trim().toUpperCase()
  if (shouldUseBranchServer()) {
    const drugs = await listBranchRecords('nhis/drugs', { searchTerm: code, limit: 1 })
    const localMatch = drugs.find((drug) => String(drug.code || '').toUpperCase() === normalizedCode) || null
    if (localMatch || getConnectivityState().internetAvailable === false) {
      return localMatch
    }

    try {
      return (await fetchNhisDrugsFromSupabase(code))
        .find((drug) => String(drug.code || '').toUpperCase() === normalizedCode) || null
    } catch {
      return localMatch
    }
  }

  const { data, error } = await supabase
    .from('nhis_drugs')
    .select('*')
    .eq('code', normalizedCode)
    .eq('is_active', true)
    .maybeSingle()

  if (error) throw error
  return data
}

export const createNhisDrug = async (drugData) => {
  const code        = assertRequiredText(drugData.code,        'Drug code').toUpperCase()
  const description = assertRequiredText(drugData.description, 'Description')

  if (shouldUseBranchServer()) {
    return await createBranchRecord('nhis/drugs', {
      code,
      description,
      generic_name: normalizeText(drugData.genericName) || null,
      strength: normalizeText(drugData.strength) || null,
      dosage_form: normalizeText(drugData.dosageForm) || null,
      category: normalizeText(drugData.category) || null,
      // ✅ NHIS PHARMACY LEVEL PATCH START
      medicine_access_level: normalizeMedicineAccessLevel(drugData.medicineAccessLevel) || null,
      required_pharmacy_level: normalizePharmacyLevel(drugData.requiredPharmacyLevel) || null,
      // ✅ NHIS PHARMACY LEVEL PATCH END
      unit: normalizeText(drugData.unit) || 'unit',
      unit_price: assertNonNegativeNumber(drugData.unitPrice, 'Unit price'),
      is_active: true,
    })
  }

  const { data, error } = await supabase
    .from('nhis_drugs')
    .insert([{
      code,
      description,
      generic_name: normalizeText(drugData.genericName)  || null,
      strength:     normalizeText(drugData.strength)     || null,
      dosage_form:  normalizeText(drugData.dosageForm)   || null,
      category:     normalizeText(drugData.category)     || null,
      // ✅ NHIS PHARMACY LEVEL PATCH START
      medicine_access_level: normalizeMedicineAccessLevel(drugData.medicineAccessLevel) || null,
      required_pharmacy_level: normalizePharmacyLevel(drugData.requiredPharmacyLevel) || null,
      // ✅ NHIS PHARMACY LEVEL PATCH END
      unit:         normalizeText(drugData.unit)         || 'unit',
      unit_price:   assertNonNegativeNumber(drugData.unitPrice, 'Unit price'),
    }])
    .select()
    .single()

  if (error) throw error
  return data
}

export const updateNhisDrug = async (id, drugData) => {
  if (shouldUseBranchServer()) {
    return await updateBranchRecord('nhis/drugs', id, {
      description: normalizeText(drugData.description),
      generic_name: normalizeText(drugData.genericName) || null,
      strength: normalizeText(drugData.strength) || null,
      dosage_form: normalizeText(drugData.dosageForm) || null,
      category: normalizeText(drugData.category) || null,
      // ✅ NHIS PHARMACY LEVEL PATCH START
      medicine_access_level: normalizeMedicineAccessLevel(drugData.medicineAccessLevel) || null,
      required_pharmacy_level: normalizePharmacyLevel(drugData.requiredPharmacyLevel) || null,
      // ✅ NHIS PHARMACY LEVEL PATCH END
      unit: normalizeText(drugData.unit) || 'unit',
      unit_price: assertNonNegativeNumber(drugData.unitPrice, 'Unit price'),
      updated_at: new Date().toISOString(),
    })
  }

  const { data, error } = await supabase
    .from('nhis_drugs')
    .update({
      description:  normalizeText(drugData.description),
      generic_name: normalizeText(drugData.genericName)  || null,
      strength:     normalizeText(drugData.strength)     || null,
      dosage_form:  normalizeText(drugData.dosageForm)   || null,
      category:     normalizeText(drugData.category)     || null,
      // ✅ NHIS PHARMACY LEVEL PATCH START
      medicine_access_level: normalizeMedicineAccessLevel(drugData.medicineAccessLevel) || null,
      required_pharmacy_level: normalizePharmacyLevel(drugData.requiredPharmacyLevel) || null,
      // ✅ NHIS PHARMACY LEVEL PATCH END
      unit:         normalizeText(drugData.unit)         || 'unit',
      unit_price:   assertNonNegativeNumber(drugData.unitPrice, 'Unit price'),
      updated_at:   new Date().toISOString(),
    })
    .eq('id', id)
    .select()
    .single()

  if (error) throw error
  return data
}

export const deleteNhisDrug = async (id) => {
  if (shouldUseBranchServer()) {
    await updateBranchRecord('nhis/drugs', id, {
      is_active: false,
      updated_at: new Date().toISOString(),
    })
    return
  }

  const { error } = await supabase
    .from('nhis_drugs')
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq('id', id)

  if (error) throw error
}

/**
 * Bulk upsert NHIS drugs from an import (CSV/Excel).
 * Existing drugs (matched by code) are updated; new ones are inserted.
 * @param {Array} drugs - validated drug rows
 * @returns {Promise<number>} Number of imported rows.
 */
export const upsertNhisDrugs = async (drugs, options = {}) => {
  if (!drugs?.length) throw new Error('No drugs to import.')

  const rows = drugs.map((d) => ({
    code:         String(d.code || '').trim().toUpperCase(),
    description:  String(d.description || '').trim(),
    generic_name: String(d.generic_name || d.genericName || '').trim() || null,
    strength:     String(d.strength     || '').trim() || null,
    dosage_form:  String(d.dosage_form  || d.dosageForm || '').trim() || null,
    category:     String(d.category     || '').trim() || null,
    unit:         String(d.unit         || 'unit').trim(),
    unit_price:   Number.parseFloat(d.unit_price ?? d.unitPrice ?? 0) || 0,
    is_active:    true,
    updated_at:   new Date().toISOString(),
  })).filter((r) => r.code && r.description)

  if (!rows.length) throw new Error('No valid rows found to import.')

  if (shouldUseBranchServer()) {
    for (const row of rows) {
      await createBranchRecord('nhis/drugs', row)
    }
    return rows.length
  }

  const { error } = await supabase
    .from('nhis_drugs')
    .upsert(rows, { onConflict: 'organization_id,code', ignoreDuplicates: false })

  if (error) throw error

  if (options.syncInventory !== false) {
    try {
      await invokeTierAccess({
        action: 'sync_nhis_drugs_to_inventory',
        drugs: rows,
      })
    } catch (inventoryError) {
      throw new Error(
        `NHIS catalog imported, but inventory sync failed: ${
          inventoryError.message || 'Please apply the NHIS inventory pricing patch and try again.'
        }`
      )
    }
  }

  await tryLogAuditEvent({
    eventType: 'nhis_drugs.imported',
    entityType: 'nhis_drugs',
    entityId: null,
    action: 'import',
    details: { count: rows.length },
  })

  return rows.length
}

export const provisionNhisCatalog = async () => {
  if (shouldUseBranchServer()) return { insertedCodes: [], source: 'offline_branch' }
  return await invokeTierAccess({ action: 'provision_nhis_catalog' })
}

const isMissingMedicationOverlapRpcError = (error = {}) => {
  const message = normalizeText(error.message || error.details || error.hint).toLowerCase()
  return (
    error.code === '42883' ||
    message.includes('check_nhis_active_medication_overlap') ||
    (message.includes('function') && message.includes('does not exist'))
  )
}

const ACTIVE_MEDICATION_OVERLAP_CACHE_MS = 30_000
const activeMedicationOverlapCache = new Map()
const activeMedicationOverlapRequests = new Map()

export const resetNhisActiveMedicationOverlapCacheForTests = () => {
  activeMedicationOverlapCache.clear()
  activeMedicationOverlapRequests.clear()
}

export const checkNhisActiveMedicationOverlap = async ({
  memberNo = '',
  hin = '',
  medicineCode = '',
  serviceDate = null,
  currentClaimId = null,
  currentOrganizationId = null,
  genericName = '',
  strength = '',
  dosageForm = '',
  requestedQuantity = null,
  dose = '',
  frequency = '',
  duration = '',
  allowCloudWhenBranch = false,
} = {}) => {
  if (shouldUseBranchServer() && !allowCloudWhenBranch) {
    return { available: false, alerts: [], reason: 'offline_branch' }
  }

  const normalizedMedicineCode = normalizeText(medicineCode).toUpperCase()
  const normalizedGenericName = normalizeText(genericName)
  if ((!normalizedMedicineCode && !normalizedGenericName) || (!normalizeText(memberNo) && !normalizeText(hin))) {
    return { available: true, alerts: [] }
  }
  const requestedQuantityText = requestedQuantity === null || requestedQuantity === undefined
    ? ''
    : String(requestedQuantity).trim()
  const requestedQuantityNumber = requestedQuantityText ? Number(requestedQuantityText) : null

  const params = {
    p_member_no: normalizeText(memberNo) || null,
    p_hin: normalizeText(hin) || null,
    p_medicine_code: normalizedMedicineCode,
    p_service_date: serviceDate || null,
    p_current_claim_id: currentClaimId || null,
    p_current_organization_id: currentOrganizationId || null,
    p_generic_name: normalizedGenericName || null,
    p_strength: normalizeText(strength) || null,
    p_dosage_form: normalizeText(dosageForm) || null,
    p_requested_quantity: Number.isFinite(requestedQuantityNumber) ? requestedQuantityNumber : null,
    p_dose: normalizeText(dose) || null,
    p_frequency: normalizeText(frequency) || null,
    p_duration: normalizeText(duration) || null,
  }
  const cacheKey = JSON.stringify(params)
  const cached = activeMedicationOverlapCache.get(cacheKey)
  if (cached && Date.now() - cached.cachedAt < ACTIVE_MEDICATION_OVERLAP_CACHE_MS) {
    return cached.result
  }
  const inFlight = activeMedicationOverlapRequests.get(cacheKey)
  if (inFlight) return await inFlight

  const request = (async () => {
    const { data, error } = await supabase.rpc('check_nhis_active_medication_overlap', params)
    if (error) {
      if (isMissingMedicationOverlapRpcError(error)) {
        return { available: false, alerts: [], reason: 'rpc_not_deployed' }
      }
      throw error
    }

    const result = { available: true, alerts: Array.isArray(data) ? data : [] }
    activeMedicationOverlapCache.set(cacheKey, { cachedAt: Date.now(), result })
    return result
  })()
  activeMedicationOverlapRequests.set(cacheKey, request)
  try {
    return await request
  } finally {
    if (activeMedicationOverlapRequests.get(cacheKey) === request) {
      activeMedicationOverlapRequests.delete(cacheKey)
    }
  }
}

// ─── NHIS Claims ─────────────────────────────────────────────────────────────

export const getNhisPatientActiveMedications = async ({
  memberNo = '',
  hin = '',
  serviceDate = null,
  currentClaimId = null,
  currentOrganizationId = null,
} = {}) => {
  if (shouldUseBranchServer()) {
    return { available: false, alerts: [], reason: 'offline_branch' }
  }

  if (!normalizeText(memberNo) && !normalizeText(hin)) {
    return { available: true, alerts: [] }
  }

  const { data, error } = await supabase.rpc('get_nhis_patient_active_medications', {
    p_member_no: normalizeText(memberNo) || null,
    p_hin: normalizeText(hin) || null,
    p_service_date: serviceDate || null,
    p_current_claim_id: currentClaimId || null,
    p_current_organization_id: currentOrganizationId || null,
  })

  if (error) {
    if (isMissingMedicationOverlapRpcError(error)) {
      return { available: false, alerts: [], reason: 'rpc_not_deployed' }
    }
    throw error
  }

  return {
    available: true,
    alerts: Array.isArray(data) ? data : [],
  }
}

const isMissingMedicationOverlapBatchRpcError = (error = {}) => {
  const message = normalizeText(error.message || error.details || error.hint).toLowerCase()
  return (
    error.code === '42883' ||
    message.includes('check_nhis_active_medication_overlap_batch') ||
    (message.includes('function') && message.includes('does not exist'))
  )
}

const formatNhisActiveMedicationExportBlocker = (alert = {}) => {
  const medicine = normalizeText(alert.medicine_description || alert.medicine_code) || 'This medicine'
  const matchText = {
    same_ingredient: 'similar active ingredient',
    possible_completion_supply: 'possible completion supply',
    partial_previous_supply: 'previous partial supply',
    early_refill_review: 'early refill review',
    exact_code: 'same medicine code',
  }[alert.match_type] || 'same medicine code'
  const remainingDays = Number(alert.remaining_days || 0)
  const remainingText = remainingDays > 0
    ? `${remainingDays} treatment day(s) may still remain`
    : 'active treatment coverage may overlap'
  const previousDate = normalizeText(alert.previous_dispensed_date || alert.previousDispensedDate)
  const coverageEndDate = normalizeText(alert.coverage_end_date || alert.coverageEndDate)
  const sourceLabel = normalizeText(alert.source_label || alert.sourceLabel)
  const quantitySupplied = alert.previous_quantity_supplied ?? alert.previousQuantitySupplied
  const previousDose = normalizeText(alert.previous_dose ?? alert.previousDose)
  const previousFrequency = normalizeText(alert.previous_frequency ?? alert.previousFrequency)
  const administrationsPerDay = Number(alert.calculated_administrations_per_day ?? alert.calculatedAdministrationsPerDay)
  const treatmentDays = Number(alert.calculated_treatment_days ?? alert.calculatedTreatmentDays)
  const detailText = [
    quantitySupplied !== null && quantitySupplied !== undefined && `${quantitySupplied}` !== ''
      ? `previous quantity ${quantitySupplied}`
      : '',
    previousDose ? `dose ${previousDose}` : '',
    previousFrequency ? `frequency ${previousFrequency}` : '',
    Number.isFinite(administrationsPerDay) && administrationsPerDay > 0
      ? `${administrationsPerDay} administration(s)/day`
      : '',
    Number.isFinite(treatmentDays) && treatmentDays > 0
      ? `${treatmentDays} calculated treatment day(s)`
      : '',
  ].filter(Boolean).join('; ')
  const riskScore = Number(alert.risk_score || 0)
  const riskText = riskScore > 0 ? ` Risk score ${riskScore}/100.` : ''
  const actionText = normalizeText(alert.recommended_action)
  return [
    `Export blocked: ${medicine} has ${matchText}; ${remainingText}. NHIA may reject or reduce payment for an early refill.`,
    previousDate ? `Previous dispensing date: ${previousDate}.` : '',
    detailText ? `Calculation: ${detailText}.` : '',
    coverageEndDate ? `Expected completion date: ${coverageEndDate}.` : '',
    sourceLabel ? `Source: ${sourceLabel}.` : '',
    riskText.trim(),
    actionText ? `Action: ${actionText}` : '',
  ].filter(Boolean).join(' ')
}

const buildNhisActiveMedicationBatchItems = (claims = [], options = {}) => {
  const currentOrganizationId = normalizeText(options.organizationId || options.organization_id)
  const items = []
  for (const claim of claims || []) {
    const medicines = claim.nhis_claim_medicines || claim.medicines || []
    const memberNo = normalizeText(claim.member_no || claim.memberNo)
    const hin = normalizeText(claim.hin)
    if (!memberNo && !hin) continue

    for (const medicine of medicines) {
      const medicineCode = normalizeText(medicine.drug_code || medicine.drugCode).toUpperCase()
      const genericName = normalizeText(medicine.generic_name || medicine.genericName)
      const servedQuantity = asNumber(medicine.served_qty ?? medicine.servedQty ?? medicine.dispensed_qty ?? medicine.dispensedQty)
      if (!(servedQuantity > 0)) continue
      if (!medicineCode && !genericName) continue

      items.push({
        claim_id: normalizeText(claim.id) || null,
        member_no: memberNo || null,
        hin: hin || null,
        medicine_code: medicineCode || null,
        service_date: normalizeText(medicine.dispensary_date || medicine.dispensaryDate || claim.service_date_from || claim.serviceDate) || null,
        current_organization_id: currentOrganizationId || normalizeText(claim.organization_id || claim.organizationId) || null,
        generic_name: genericName || null,
        strength: normalizeText(medicine.strength),
        dosage_form: normalizeText(medicine.dosage_form || medicine.dosageForm),
        requested_quantity: servedQuantity,
        dose: normalizeText(medicine.dose),
        frequency: normalizeText(medicine.frequency),
        duration: normalizeText(medicine.duration),
      })
    }
  }
  return items
}

const mergeNhisReadinessSummaries = (groups = []) => {
  const byClaim = new Map()
  for (const group of groups.flat()) {
    if (!group) continue
    const key = normalizeText(group.id || group.claim_number || group.claimNumber)
    if (!key) continue
    const existing = byClaim.get(key)
    if (!existing) {
      byClaim.set(key, {
        ...group,
        issues: Array.isArray(group.issues) ? [...new Set(group.issues)] : [],
      })
      continue
    }
    existing.issues = [...new Set([
      ...(existing.issues || []),
      ...(Array.isArray(group.issues) ? group.issues : []),
    ])]
  }
  return Array.from(byClaim.values())
}

const getNhisExportActiveMedicationBlockers = async (claims = [], options = {}) => {
  if (shouldUseBranchServer()) return []
  const items = buildNhisActiveMedicationBatchItems(claims, options)
  if (!items.length) return []

  try {
    const data = []
    for (const itemBatch of chunkArray(items, NHIS_ACTIVE_MEDICATION_RPC_BATCH_SIZE)) {
      const response = await supabase.rpc('check_nhis_active_medication_overlap_batch', {
        p_items: itemBatch,
      })
      const { data: batchData, error } = response || {}
      if (error) {
        if (isMissingMedicationOverlapBatchRpcError(error)) return []
        console.warn('[NHIS] Active medication batch scrub failed.', {
          code: error?.code || null,
          message: error?.message || 'Unknown error',
        })
        return []
      }
      if (Array.isArray(batchData)) data.push(...batchData)
    }

    const alertsByClaimId = new Map()
    data.forEach((alert) => {
      const claimId = normalizeText(alert.input_claim_id)
      if (!claimId) return
      const alerts = alertsByClaimId.get(claimId) || []
      alerts.push(alert)
      alertsByClaimId.set(claimId, alerts)
    })

    return claims
      .map((claim) => {
        const alerts = alertsByClaimId.get(normalizeText(claim.id)) || []
        if (!alerts.length) return null
        // NHIS-007: an administrator may release "early refill review", "same medicine
        // code" and "similar active ingredient" alerts only; completion and partial
        // supply alerts keep blocking the claim.
        const { blocking, released } = splitNhisEarlyRefillAlerts(alerts, {
          allow: options.allowEarlyRefillExports,
        })
        if (released.length && Array.isArray(options.releasedEarlyRefillAlerts)) {
          released.forEach((alert) => {
            options.releasedEarlyRefillAlerts.push({
              claimId: normalizeText(claim.id),
              claimNumber: normalizeText(claim.claim_number || claim.claimNumber),
              medicine: normalizeText(alert.medicine_description || alert.medicine_code),
            })
          })
        }
        if (!blocking.length) return null
        return summarizeNhisReadinessClaim(
          claim,
          blocking.map(formatNhisActiveMedicationExportBlocker)
        )
      })
      .filter(Boolean)
  } catch (error) {
    console.warn('[NHIS] Active medication batch scrub could not run.', {
      message: error?.message || 'Unknown error',
    })
    return []
  }
}

const chunkArray = (items = [], size = NHIS_EXPORT_RELATION_BATCH_SIZE) => {
  const chunks = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}

const hydrateClaimsWithServiceLines = async (claims = []) => {
  if (!claims.length || shouldUseBranchServer()) return claims
  const claimIds = claims.map((claim) => claim.id).filter(Boolean)
  if (!claimIds.length) return claims

  const data = []
  for (const claimIdBatch of chunkArray(claimIds)) {
    const { data: batchData, error } = await supabase
      .from('nhis_claim_services')
      .select(`claim_id, ${NHIS_CLAIM_SERVICE_SELECT}`)
      .in('claim_id', claimIdBatch)
      .order('created_at')

    if (error) {
      if (isMissingClaimServicesTable(error)) {
        return claims.map((claim) => ({ ...claim, nhis_claim_services: [] }))
      }
      throw error
    }

    data.push(...(batchData || []))
  }

  const linesByClaim = new Map()
  ;(data || []).forEach((line) => {
    const lines = linesByClaim.get(line.claim_id) || []
    lines.push(line)
    linesByClaim.set(line.claim_id, lines)
  })

  return claims.map((claim) => ({
    ...claim,
    nhis_claim_services: linesByClaim.get(claim.id) || [],
  }))
}

const hydrateClaimsWithMedicineLines = async (claims = []) => {
  if (!claims.length || shouldUseBranchServer()) return claims
  const claimIds = claims
    .filter((claim) => !Array.isArray(claim.nhis_claim_medicines) || (!claim.nhis_claim_medicines.length && Number(claim.total_amount || 0) > 0))
    .map((claim) => claim.id)
    .filter(Boolean)
  if (!claimIds.length) return claims

  const fullSelect = `
    id, claim_id, nhis_drug_id, drug_code, description, unit,
    unit_price, dispensed_qty, dispensary_date,
    dose, frequency, duration, total_amount,
    medicine_access_level, required_pharmacy_level,
    prescribed_qty, served_qty, serving_status,
    reason_if_not_fully_served, entered_by_claims_officer,
    served_by_mca, entered_at, served_at
  `
  const basicSelect = `
    id, claim_id, nhis_drug_id, drug_code, description, unit,
    unit_price, dispensed_qty, dispensary_date,
    dose, frequency, duration, total_amount
  `
  /** @template {string} T
   * @param {string[]} claimIdBatch
   * @param {T} select
   */
  const fetchMedicineBatch = async (claimIdBatch, select) =>
    await supabase
      .from('nhis_claim_medicines')
      .select(select)
      .in('claim_id', claimIdBatch)
      .order('created_at')

  const data = []
  for (const claimIdBatch of chunkArray(claimIds)) {
    const { data: batchData, error } = await fetchMedicineBatch(claimIdBatch, fullSelect)
    if (error && isMissingOptionalClaimMedicineColumn(error)) {
      const fallback = await fetchMedicineBatch(claimIdBatch, basicSelect)
      if (fallback.error) return claims
      data.push(...(fallback.data || []))
      continue
    }
    if (error) return claims
    data.push(...(batchData || []))
  }

  const linesByClaim = new Map()
  ;(data || []).forEach((line) => {
    const lines = linesByClaim.get(line.claim_id) || []
    lines.push(line)
    linesByClaim.set(line.claim_id, lines)
  })

  return claims.map((claim) => ({
    ...claim,
    nhis_claim_medicines: Array.isArray(claim.nhis_claim_medicines) && claim.nhis_claim_medicines.length
      ? claim.nhis_claim_medicines
      : (linesByClaim.get(claim.id) || claim.nhis_claim_medicines || []),
  }))
}

const resolveNhisUserNameMap = async (userIds = []) => {
  if (!userIds.length || shouldUseBranchServer()) return new Map()
  const uniqueIds = [...new Set(userIds.map(normalizeText).filter(Boolean))]
  if (!uniqueIds.length) return new Map()

  const users = []
  for (const userIdBatch of chunkArray(uniqueIds, 100)) {
    const { data, error } = await supabase
      .from('users')
      .select('id, full_name, email')
      .in('id', userIdBatch)

    if (error) return new Map()
    users.push(...(data || []))
  }

  return new Map(users.map((row) => [
    normalizeText(row.id),
    normalizeText(row.full_name || row.email || row.id),
  ]))
}

const hydrateClaimsWithServingActorNames = async (claims = []) => {
  if (!claims.length || shouldUseBranchServer()) return claims

  const userIds = []
  claims.forEach((claim) => {
    userIds.push(
      claim.direct_served_by,
      claim.prescription_entered_by,
      claim.prescription_updated_by
    )
    ;(claim.nhis_claim_medicines || []).forEach((medicine) => {
      userIds.push(medicine.entered_by_claims_officer, medicine.served_by_mca)
    })
  })

  const userNameMap = await resolveNhisUserNameMap(userIds)
  if (!userNameMap.size) return claims

  const getUserName = (userId) => userNameMap.get(normalizeText(userId)) || ''

  return claims.map((claim) => ({
    ...claim,
    direct_served_by_name: getUserName(claim.direct_served_by),
    prescription_entry_user_name:
      claim.prescription_entry_user_name || getUserName(claim.prescription_entered_by),
    prescription_update_user_name:
      claim.prescription_update_user_name || getUserName(claim.prescription_updated_by),
    nhis_claim_medicines: (claim.nhis_claim_medicines || []).map((medicine) => ({
      ...medicine,
      entered_by_claims_officer_name: getUserName(medicine.entered_by_claims_officer),
      served_by_mca_name:
        getUserName(medicine.served_by_mca) ||
        getUserName(claim.direct_served_by),
    })),
  }))
}

const hydrateNhisClaimsForUi = async (claims = []) =>
  await hydrateClaimsWithServingActorNames(
    await hydrateClaimsWithServiceLines(await hydrateClaimsWithMedicineLines(claims))
  )

const getNhisClaimPageOptions = (filters = {}) => {
  const pageSize = Math.min(Math.max(Number.parseInt(String(filters.pageSize || filters.limit || DEFAULT_NHIS_CLAIM_LIST_LIMIT), 10) || DEFAULT_NHIS_CLAIM_LIST_LIMIT, 1), 500)
  const page = Math.max(Number.parseInt(String(filters.page || 1), 10) || 1, 1)
  const from = (page - 1) * pageSize
  return {
    page,
    pageSize,
    from,
    to: from + pageSize - 1,
  }
}

const applyNhisClaimFilters = (query, filters = {}) => {
  if (filters.status && filters.status !== 'all') {
    query = Array.isArray(filters.status)
      ? query.in('status', filters.status)
      : query.eq('status', filters.status)
  }

  if (filters.openOnly) {
    query = query.in('status', ['pending_serving', 'serving_in_progress', 'returned_for_review', 'served', 'submitted'])
  }

  if (filters.month) {
    query = query.eq('submission_month', filters.month)
  }

  if (filters.fromDate) {
    query = query.gte('service_date_from', filters.fromDate)
  }

  if (filters.toDate) {
    query = query.lte('service_date_from', filters.toDate)
  }

  if (filters.searchTerm) {
    const term = sanitizeSearchTerm(filters.searchTerm)
    // A full name like "Ayim Emma" is split across two columns (surname,
    // other_names), so neither one alone contains the two-word term and a
    // single .or() across those columns would match nothing. PostgREST's
    // filter syntax can't concatenate columns, so each word is required to
    // match somewhere independently — for a single-word term this is
    // unchanged from before (one .or() group, same columns).
    const searchWords = [...new Set(term.toLowerCase().split(/\s+/).filter(Boolean))]
    searchWords.forEach((word) => {
      query = query.or(
        `surname.ilike.%${word}%,other_names.ilike.%${word}%,member_no.ilike.%${word}%,claim_number.ilike.%${word}%,hin.ilike.%${word}%,ccc_no.ilike.%${word}%,folder_no.ilike.%${word}%,prescription_reference.ilike.%${word}%,prescriber_name_snapshot.ilike.%${word}%,physician_name.ilike.%${word}%,prescribing_facility_name_snapshot.ilike.%${word}%,referring_facility.ilike.%${word}%`
      )
    })
  }

  return query
}

const fetchNhisClaimsFromSupabase = async (filters = {}, { ascending = false } = {}) => {
  const includeDetails = filters.includeDetails !== false
  const defaultSelect = includeDetails ? NHIS_CLAIM_MEDICINES_SELECT : NHIS_CLAIM_LIST_SELECT
  const buildQuery = (select = defaultSelect) => {
    const requestedLimit = Number(filters.limit || DEFAULT_NHIS_CLAIM_LIST_LIMIT)
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(Math.floor(requestedLimit), 100000)
      : DEFAULT_NHIS_CLAIM_LIST_LIMIT
    let query = supabase
      .from('nhis_claims')
      .select(select)
      .order('created_at', { ascending })
      .limit(limit)

    return applyNhisClaimFilters(query, filters)
  }

  let { data, error } = await buildQuery()
  if (includeDetails && error && isMissingOptionalClaimMedicineColumn(error)) {
    ;({ data, error } = await buildQuery(NHIS_CLAIM_MEDICINES_SELECT_BASIC))
  } else if (!includeDetails && error && isMissingOptionalClaimColumn(error)) {
    ;({ data, error } = await buildQuery(NHIS_CLAIM_LIST_SELECT_LEGACY))
  }
  if (error) throw error
  if (!includeDetails) {
    return (data || []).map((claim) => ({
      ...claim,
      _summaryOnly: true,
      nhis_claim_services: [],
    }))
  }
  return await hydrateNhisClaimsForUi(data || [])
}

const fetchNhisClaimsPageFromSupabase = async (filters = {}, { ascending = false } = {}) => {
  const includeDetails = filters.includeDetails !== false
  const defaultSelect = includeDetails ? NHIS_CLAIM_MEDICINES_SELECT : NHIS_CLAIM_LIST_SELECT
  const { page, pageSize, from, to } = getNhisClaimPageOptions(filters)
  const issueFilter = normalizeText(filters.issueFilter || filters.issue_filter)
  if (issueFilter && issueFilter !== 'all') {
    const issuePage = await fetchNhisIssueFilteredClaimsPageFromSupabase(filters, {
      ascending,
      issueFilter,
      from,
      to,
      page,
      pageSize,
    })
    const pageClaims = issuePage.claims || []
    const claims = includeDetails
      ? await hydrateNhisClaimsForUi(pageClaims)
      : pageClaims.map((claim) => ({
          ...claim,
          _summaryOnly: true,
          nhis_claim_services: [],
        }))

    return {
      claims,
      total: issuePage.total,
      page,
      pageSize,
    }
  }

  /** @type {{count?: 'exact'}} */
  const selectOptions = filters.includeTotal === false ? {} : { count: 'exact' }
  const buildQuery = (select = defaultSelect) =>
    applyNhisClaimFilters(
      supabase
        .from('nhis_claims')
        .select(select, selectOptions)
        .order('created_at', { ascending })
        .range(from, to),
      filters
    )

  let { data, error, count } = await buildQuery()
  if (includeDetails && error && isMissingOptionalClaimMedicineColumn(error)) {
    ;({ data, error, count } = await buildQuery(NHIS_CLAIM_MEDICINES_SELECT_BASIC))
  } else if (!includeDetails && error && isMissingOptionalClaimColumn(error)) {
    ;({ data, error, count } = await buildQuery(NHIS_CLAIM_LIST_SELECT_LEGACY))
  }
  if (error) throw error

  const claims = includeDetails
    ? await hydrateNhisClaimsForUi(data || [])
    : (data || []).map((claim) => ({
        ...claim,
        _summaryOnly: true,
        nhis_claim_services: [],
      }))

  return {
    claims,
    total: count == null ? null : Number(count || 0),
    page,
    pageSize,
  }
}

const normalizeNhisClaimsPageRpcRow = (row = {}, fallback = {}) => {
  const claims = Array.isArray(row.claims) ? row.claims : []
  return {
    claims: claims.map((claim) => ({
      ...claim,
      _summaryOnly: true,
      nhis_claim_services: Array.isArray(claim.nhis_claim_services) ? claim.nhis_claim_services : [],
      nhis_claim_medicines: Array.isArray(claim.nhis_claim_medicines) ? claim.nhis_claim_medicines : [],
    })),
    total: row.total == null ? null : Number(row.total || 0),
    page: fallback.page,
    pageSize: fallback.pageSize,
    stats: row.total == null ? null : normalizeNhisClaimStats(row),
  }
}

const fetchNhisClaimsPageViaRpc = async (filters = {}) => {
  if (filters.includeDetails !== false) return null
  if (normalizeText(filters.issueFilter || filters.issue_filter) && normalizeText(filters.issueFilter || filters.issue_filter) !== 'all') return null

  const { page, pageSize } = getNhisClaimPageOptions(filters)
  const term = sanitizeSearchTerm(filters.searchTerm || '')
  let request = supabase.rpc('get_nhis_claims_page', {
    p_page: page,
    p_page_size: pageSize,
    p_status: filters.status && filters.status !== 'all' ? filters.status : null,
    p_open_only: Boolean(filters.openOnly),
    p_from_date: filters.fromDate || null,
    p_to_date: filters.toDate || null,
    p_search_term: term || null,
    p_include_counts: filters.includeTotal !== false,
  })
  if (filters.signal && typeof request.abortSignal === 'function') request = request.abortSignal(filters.signal)
  const { data, error } = await request

  if (error) {
    if (!['PGRST202', '42883'].includes(error.code)) throw error
    console.warn('[NHIS] Claim page RPC failed; falling back to REST range query.', error)
    return null
  }

  const normalizedPage = normalizeNhisClaimsPageRpcRow(data?.[0] || {}, { page, pageSize })
  const claimIds = normalizedPage.claims.map((claim) => claim.id).filter(Boolean)
  if (!claimIds.length) return normalizedPage

  const { data: verificationRows, error: verificationError } = await supabase
    .from('nhis_claims')
    .select(`
      id, prescription_document_type, prescription_verified,
      prescription_verified_by, prescription_verified_at, ccc_no
    `)
    .in('id', claimIds)

  if (verificationError) {
    console.warn('[NHIS] Prescription verification metadata could not be loaded.', verificationError)
    return normalizedPage
  }

  const verificationByClaimId = new Map(
    (verificationRows || []).map((row) => [row.id, row])
  )
  return {
    ...normalizedPage,
    claims: normalizedPage.claims.map((claim) => ({
      ...claim,
      ...(verificationByClaimId.get(claim.id) || {}),
    })),
  }
}

const getNhisClaimMergeKey = (claim = {}, index = 0) =>
  normalizeText(claim.id || claim.claim_number || claim.claimNumber) || `claim-row-${index}`

const getNhisClaimSortTimestamp = (claim = {}) => {
  const value =
    claim.created_at ||
    claim.createdAt ||
    claim.updated_at ||
    claim.updatedAt ||
    claim.service_date_from ||
    claim.serviceDate ||
    ''
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : 0
}

const getNhisClaimUpdatedTimestamp = (claim = {}) => {
  const timestamp = Date.parse(claim.updated_at || claim.updatedAt || '')
  return Number.isFinite(timestamp) ? timestamp : null
}

const isStaleSyncedLocalNhisClaim = (localClaim = {}, cloudClaim = {}) => {
  if (normalizeText(localClaim.sync_status).toLowerCase() !== 'synced') return false
  const localTime = getNhisClaimUpdatedTimestamp(localClaim)
  const cloudTime = getNhisClaimUpdatedTimestamp(cloudClaim)
  return localTime !== null && cloudTime !== null && cloudTime > localTime
}

export const mergeNhisClaimRows = (cloudRows = [], localRows = [], { ascending = false } = {}) => {
  const merged = new Map()

  ;(cloudRows || []).forEach((claim, index) => {
    merged.set(getNhisClaimMergeKey(claim, index), claim)
  })
  ;(localRows || []).forEach((claim, index) => {
    const key = getNhisClaimMergeKey(claim, index)
    const cloudClaim = merged.get(key)
    // The branch copy wins, because it may hold a correction that has not synced yet.
    // The only exception: the branch copy is already marked as synced and the cloud copy
    // is strictly newer, so it is a stale copy and must not replace a newer correction.
    if (cloudClaim && isStaleSyncedLocalNhisClaim(claim, cloudClaim)) return
    merged.set(key, claim)
  })

  return Array.from(merged.values()).sort((left, right) => {
    const difference = getNhisClaimSortTimestamp(left) - getNhisClaimSortTimestamp(right)
    return ascending ? difference : -difference
  })
}

const nhisClaimMatchesListFilters = (claim = {}, filters = {}) => {
  const status = normalizeText(filters.status)
  if (
    status &&
    status !== 'all' &&
    ![claim.status, claim.claim_status, claim.sync_status]
      .map((value) => normalizeText(value))
      .includes(status)
  ) {
    return false
  }

  if (filters.month) {
    const claimMonth = normalizeText(
      claim.submission_month ||
      toNhisDateKey(claim.service_date_from, claim.serviceDate, claim.created_at).slice(0, 7)
    )
    if (claimMonth !== normalizeText(filters.month)) return false
  }

  const serviceDate = toNhisDateKey(claim.service_date_from, claim.serviceDate, claim.created_at)
  if (filters.fromDate && (!serviceDate || serviceDate < String(filters.fromDate))) return false
  if (filters.toDate && (!serviceDate || serviceDate > String(filters.toDate))) return false
  if (filters.id && claim.id !== filters.id) return false

  const searchTerm = normalizeText(filters.searchTerm || filters.search).toLowerCase()
  if (searchTerm) {
    const surname = normalizeText(claim.surname)
    const otherNames = normalizeText(claim.other_names)
    const fullName = [surname, otherNames].filter(Boolean).join(' ')
    const reverseFullName = [otherNames, surname].filter(Boolean).join(' ')
    const matchesSearch = [
      claim.patient_name,
      claim.claim_number,
      claim.member_no,
      claim.hin,
      claim.ccc_no,
      claim.folder_no,
      surname,
      otherNames,
      fullName,
      reverseFullName,
    ].some((value) => String(value || '').toLowerCase().includes(searchTerm))
    if (!matchesSearch) return false
  }

  return true
}

const filterNhisClaimRows = (claims = [], filters = {}) => {
  const filtered = (claims || []).filter((claim) => nhisClaimMatchesListFilters(claim, filters))
  const limit = Number(filters.limit)
  return Number.isFinite(limit) && limit > 0 ? filtered.slice(0, limit) : filtered
}

const toNhisClaimServiceRows = (claimId, serviceLines = [], claimData = {}) =>
  normalizeNhiaTariffServiceLines(serviceLines, claimData).map((service) => ({
    claim_id: claimId,
    nhia_tariff_item_id: service.nhiaTariffItemId,
    tariff_version: service.tariffVersion,
    facility_group: service.facilityGroup,
    catering_option: service.cateringOption,
    mdc: service.mdc,
    gdrg_code: service.gdrgCode,
    description: assertRequiredText(service.description, 'Service description'),
    age_band: service.ageBand,
    unit_price: assertNonNegativeNumber(service.unitPrice, 'Service tariff amount'),
    quantity: assertPositiveNumber(service.quantity, 'Service quantity'),
    service_date: service.serviceDate || null,
    total_amount: assertNonNegativeNumber(service.totalAmount, 'Service total amount'),
    source_file: service.sourceFile,
    source_page: service.sourcePage,
  }))

const insertNhisClaimServiceRows = async (serviceRows) => {
  if (!serviceRows.length) return
  const { error } = await supabase
    .from('nhis_claim_services')
    .insert(serviceRows)

  if (error) {
    if (isMissingClaimServicesTable(error)) {
      throw new Error('NHIA tariff service lines need the claim-services SQL patch. Run supabase/legacy/supabase-patch-nhia-claim-services.sql, then save this hospital claim again.')
    }
    throw error
  }
}

const stripOptionalClaimMedicineSchemaColumns = (medicineRows = []) =>
  medicineRows.map((row) => {
    const stripped = { ...row }
    OPTIONAL_CLAIM_MEDICINE_SCHEMA_COLUMNS.forEach((column) => {
      delete stripped[column]
    })
    return stripped
  })

const insertNhisClaimMedicineRows = async (medicineRows = []) => {
  if (!medicineRows.length) return

  let { error } = await supabase
    .from('nhis_claim_medicines')
    .insert(medicineRows)

  if (error && isMissingOptionalClaimMedicineColumn(error)) {
    ;({ error } = await supabase
      .from('nhis_claim_medicines')
      .insert(stripOptionalClaimMedicineSchemaColumns(medicineRows)))
  }

  if (error) throw error
}

// Replacing a claim's medicine and service lines is several separate database calls. If a later
// call fails, put back what was there before so the claim is never left without its medicines.
const readNhisClaimLines = async (claimId) => {
  const { data: medicines, error: medicinesError } = await supabase
    .from('nhis_claim_medicines')
    .select('*')
    .eq('claim_id', claimId)
  if (medicinesError) throw medicinesError

  const { data: services, error: servicesError } = await supabase
    .from('nhis_claim_services')
    .select('*')
    .eq('claim_id', claimId)
  if (servicesError && !isMissingClaimServicesTable(servicesError)) throw servicesError

  return { medicines: medicines || [], services: servicesError ? [] : (services || []) }
}

const replaceNhisClaimLines = async (claimId, medicineRows, serviceRows) => {
  const { error: deleteError } = await supabase
    .from('nhis_claim_medicines')
    .delete()
    .eq('claim_id', claimId)
  if (deleteError) throw deleteError

  await insertNhisClaimMedicineRows(medicineRows.map((row) => ({ ...row, claim_id: claimId })))

  const { error: deleteServicesError } = await supabase
    .from('nhis_claim_services')
    .delete()
    .eq('claim_id', claimId)
  if (deleteServicesError && !isMissingClaimServicesTable(deleteServicesError)) throw deleteServicesError

  await insertNhisClaimServiceRows(serviceRows)
}

// Returns true when the claim was put back exactly as it was before the failed save.
const restoreNhisClaimAfterFailedSave = async (claimId, previousLines, previousClaimFields) => {
  try {
    await replaceNhisClaimLines(claimId, previousLines.medicines, previousLines.services)
    const { error } = await supabase.from('nhis_claims').update(previousClaimFields).eq('id', claimId)
    if (error) throw error
    return true
  } catch (restoreError) {
    console.error('[NHIS] Could not put the claim back after a failed save.', restoreError)
    return false
  }
}

export const getAllNhisClaims = async (filters = {}) => {
  if (shouldUseBranchServer()) {
    if (getConnectivityState().internetAvailable === false) {
      return await listBranchRecords('nhis/claims', filters)
    }

    const [localResult, cloudResult] = await Promise.allSettled([
      listBranchRecords('nhis/claims', { limit: 100000 }),
      fetchNhisClaimsFromSupabase(filters),
    ])
    const localRows = localResult.status === 'fulfilled' ? (localResult.value || []) : []
    if (cloudResult.status === 'rejected') {
      console.warn('[SYNC] Cloud NHIS claims read failed; using local cache.', cloudResult.reason)
      return filterNhisClaimRows(localRows, filters)
    }
    return filterNhisClaimRows(mergeNhisClaimRows(cloudResult.value, localRows), filters)
  }

  return await fetchNhisClaimsFromSupabase(filters)
}

export const getNhisClaimsPage = async (filters = {}) => {
  if (shouldUseBranchServer()) {
    const localFilters = { ...filters }
    delete localFilters.signal
    if (getConnectivityState().internetAvailable === false) {
      const issueFilter = normalizeText(filters.issueFilter || filters.issue_filter)
      if (issueFilter && issueFilter !== 'all') {
        const { page, pageSize, from, to } = getNhisClaimPageOptions(filters)
        const rows = await listBranchRecords('nhis/claims', {
          ...localFilters,
          limit: 100000,
          offset: 0,
        })
        const matchingRows = filterNhisClaimRows(rows || [], filters)
          .filter((claim) => {
            const issueKeys = getNhisClaimIssueKeys(claim, filters)
            return issueFilter === 'any' ? issueKeys.size > 0 : issueKeys.has(issueFilter)
          })
        return {
          claims: matchingRows.slice(from, to + 1),
          total: matchingRows.length,
          page,
          pageSize,
        }
      }

      const rows = await listBranchRecords('nhis/claims', {
        ...localFilters,
        limit: 100000,
        offset: 0,
      })
      const { page, pageSize, from, to } = getNhisClaimPageOptions(filters)
      const matchingRows = filterNhisClaimRows(rows || [], filters)
      return {
        claims: matchingRows.slice(from, to + 1),
        total: matchingRows.length,
        page,
        pageSize,
      }
    }

    return await fetchNhisClaimsPageViaRpc(filters) || await fetchNhisClaimsPageFromSupabase(filters)
  }

  return await fetchNhisClaimsPageViaRpc(filters) || await fetchNhisClaimsPageFromSupabase(filters)
}

const getNhisClaimIssueKeys = (claim = {}, options = {}) => {
  const isHospital = normalizeOrganizationType(options.organizationType || options.organization_type) === 'hospital'
  const issueKeys = new Set()
  const status = normalizeText(claim.status).toLowerCase()

  if (!isHospital && NHIS_ATTACHMENT_REVIEW_STATUSES.includes(status)) {
    if (!hasSavedPrescriptionFileReference(claim)) {
      issueKeys.add('missing-attachment')
    } else if (getClaimField(claim, 'prescriptionDocumentType', 'prescription_document_type').toLowerCase() !== 'prescription') {
      issueKeys.add('attachment-type')
    } else if (NHIS_EXPORT_READINESS_STATUSES.includes(status) && !hasVerifiedPrescriptionAttachment(claim)) {
      issueKeys.add('unverified-prescription')
    }
  }

  if (['draft', 'pending_serving', 'serving_in_progress', 'returned_for_review'].includes(status)) {
    const medicines = Array.isArray(claim.nhis_claim_medicines) ? claim.nhis_claim_medicines : []
    const hasMedicineLines = medicines.length > 0 || claim._hasMedicineLines === true
    // A prescribed medicine line existing isn't the same as it being dispensed —
    // only treat intake as complete once at least one line has actually been
    // served. When medicine lines weren't loaded (summary-only fetch), we can't
    // verify dispensed status, so don't flag a false positive from that alone.
    const hasDispensedMedicine = medicines.length > 0
      ? medicines.some((medicine) => getMedicineReadinessServedQty(medicine) > 0)
      : true
    if (!hasMedicineLines || !hasDispensedMedicine || !hasSavedPrescriptionFileReference(claim)) {
      issueKeys.add('incomplete-intake')
    }
  }

  return issueKeys
}

const computeNhisClaimIssueCounts = (claims = [], options = {}) => {
  const counts = {
    all: 0,
    'missing-attachment': 0,
    'attachment-type': 0,
    'unverified-prescription': 0,
    'incomplete-intake': 0,
  }

  for (const claim of claims) {
    const issueKeys = getNhisClaimIssueKeys(claim, options)
    if (issueKeys.size > 0) counts.all += 1
    for (const key of issueKeys) {
      counts[key] = (counts[key] || 0) + 1
    }
  }

  return counts
}

const NHIS_EXPORT_READINESS_STATUSES = ['served', 'submitted', 'paid']
const NHIS_INTAKE_STATUSES = ['draft', 'pending_serving', 'serving_in_progress', 'returned_for_review']
const NHIS_OPEN_CLAIM_STATUSES = ['pending_serving', 'serving_in_progress', 'returned_for_review', 'served', 'submitted']
const NHIS_ATTACHMENT_REVIEW_STATUSES = ['draft', ...NHIS_OPEN_CLAIM_STATUSES]

const resolveNhisIssueStatuses = (filters = {}, issueStatuses = []) => {
  const allowedStatuses = new Set(issueStatuses)
  let statuses = issueStatuses

  if (filters.openOnly) {
    statuses = statuses.filter((status) => NHIS_OPEN_CLAIM_STATUSES.includes(status))
  }

  if (filters.status && filters.status !== 'all') {
    const selectedStatuses = Array.isArray(filters.status) ? filters.status : [filters.status]
    statuses = selectedStatuses.filter((status) => allowedStatuses.has(status))
  }

  return statuses
}

const applyNhisAttachmentPresentFilter = (query) =>
  query.or(
    [
      'prescription_file_url.not.is.null',
      'prescription_file_path.not.is.null',
      'claimit_attachment_base64.not.is.null',
    ].join(',')
  )

const applyNhisAttachmentMissingFilter = (query) =>
  query
    .is('prescription_file_url', null)
    .is('prescription_file_path', null)
    .is('claimit_attachment_base64', null)

const applyNhisIssueBaseFilters = (query, filters = {}, statuses = []) => {
  query = applyNhisClaimFilters(query, {
    ...filters,
    status: statuses.length ? statuses : filters.status,
    openOnly: false,
    issueFilter: undefined,
    issueCountMaxRows: undefined,
    maxRows: undefined,
  })
  return query
}

// A prescribed medicine line existing isn't the same as it being dispensed.
// PostgREST can't cleanly express "no related row satisfies X" as a pushdown
// filter through an embedded relation, so this fetches the (small, bounded —
// intake statuses are an in-progress working queue, not historical archive)
// candidate set and filters client-side using the same servedQty check the
// readiness engine already uses.
const fetchNhisIncompleteIntakeUndispensedClaims = async (filters = {}) => {
  const resolvedStatuses = resolveNhisIssueStatuses(filters, NHIS_INTAKE_STATUSES)
  if (NHIS_INTAKE_STATUSES.length > 0 && resolvedStatuses.length === 0) return []

  const baseQuery = supabase
    .from('nhis_claims')
    .select('id, nhis_claim_medicines!inner(served_qty, dispensed_qty)')

  const query = applyNhisAttachmentPresentFilter(applyNhisIssueBaseFilters(baseQuery, filters, resolvedStatuses))
  const { data, error } = await query
  if (error) throw error

  return (data || []).filter((claim) =>
    !(claim.nhis_claim_medicines || []).some((medicine) => getMedicineReadinessServedQty(medicine) > 0)
  )
}

const countNhisIssueRowsForStatuses = async (
  filters = {},
  statuses = [],
  refine = (query) => query,
  select = 'id'
) => {
  const resolvedStatuses = resolveNhisIssueStatuses(filters, statuses)
  if (statuses.length > 0 && resolvedStatuses.length === 0) return 0

  const baseQuery = supabase
    .from('nhis_claims')
    .select(select, { count: 'exact', head: true })

  const query = refine(applyNhisIssueBaseFilters(baseQuery, filters, resolvedStatuses))
  const { count, error } = await query
  if (error) throw error
  return Number(count || 0)
}

const NHIS_INCOMPLETE_INTAKE_MISSING_ATTACHMENT = 'incomplete-intake:missing-attachment'
const NHIS_INCOMPLETE_INTAKE_NO_MEDICINE = 'incomplete-intake:no-medicine'
const NHIS_INCOMPLETE_INTAKE_UNDISPENSED = 'incomplete-intake:undispensed'

const getNhisIssueQuerySpecs = async (issueFilter = 'any', filters = {}) => {
  const isHospital = normalizeOrganizationType(filters.organizationType || filters.organization_type) === 'hospital'
  const exportSpecs = isHospital ? [] : [
    {
      key: 'missing-attachment',
      statuses: NHIS_ATTACHMENT_REVIEW_STATUSES,
      refine: applyNhisAttachmentMissingFilter,
    },
    {
      key: 'attachment-type',
      statuses: NHIS_EXPORT_READINESS_STATUSES,
      refine: (query) =>
        applyNhisAttachmentPresentFilter(query)
          .or('prescription_document_type.is.null,prescription_document_type.not.ilike.prescription'),
    },
    {
      key: 'unverified-prescription',
      statuses: NHIS_EXPORT_READINESS_STATUSES,
      refine: (query) =>
        applyNhisAttachmentPresentFilter(query)
          .ilike('prescription_document_type', 'prescription')
          .or('prescription_verified.is.null,prescription_verified.eq.false'),
    },
  ]
  const intakeSpecs = [
    {
      key: NHIS_INCOMPLETE_INTAKE_MISSING_ATTACHMENT,
      statuses: NHIS_INTAKE_STATUSES,
      refine: applyNhisAttachmentMissingFilter,
    },
    {
      key: NHIS_INCOMPLETE_INTAKE_NO_MEDICINE,
      statuses: NHIS_INTAKE_STATUSES,
      select: `${NHIS_CLAIM_LIST_BASE_SELECT}, nhis_claim_medicines!left(id)`,
      countSelect: 'id, nhis_claim_medicines!left(id)',
      refine: (query) =>
        applyNhisAttachmentPresentFilter(query)
          .is('nhis_claim_medicines.id', null),
    },
  ]

  if (issueFilter === 'missing-attachment') return exportSpecs.filter((spec) => spec.key === issueFilter)
  if (issueFilter === 'attachment-type') return exportSpecs.filter((spec) => spec.key === issueFilter)
  if (issueFilter === 'unverified-prescription') return exportSpecs.filter((spec) => spec.key === issueFilter)
  if (issueFilter === 'incomplete-intake' || issueFilter === 'any') {
    // "No medicine rows" (above) only catches claims that never got a
    // prescribed line. A claim can also have medicine lines that were
    // prescribed but never actually dispensed — PostgREST can't express "no
    // related row satisfies X" as a pushdown filter, so resolve the matching
    // claim IDs client-side (reusing the same servedQty check the readiness
    // engine and issue-count badges use) and filter on that exact ID list.
    const undispensedClaims = await fetchNhisIncompleteIntakeUndispensedClaims(filters)
    if (undispensedClaims.length) {
      const undispensedIds = undispensedClaims.map((claim) => claim.id)
      intakeSpecs.push({
        key: NHIS_INCOMPLETE_INTAKE_UNDISPENSED,
        statuses: NHIS_INTAKE_STATUSES,
        refine: (query) => applyNhisAttachmentPresentFilter(query).in('id', undispensedIds),
      })
    }
    if (issueFilter === 'incomplete-intake') return intakeSpecs
  }
  if (issueFilter === 'any') return [...exportSpecs, ...intakeSpecs]
  return []
}

const fetchNhisIssueSpecRowsFromSupabase = async (filters = {}, spec = {}, {
  ascending = false,
  from = 0,
  to = 99,
} = {}) => {
  const select = spec.select || NHIS_CLAIM_LIST_SELECT
  const buildQuery = (selectedColumns = select) => {
    const baseQuery = supabase
      .from('nhis_claims')
      .select(selectedColumns, { count: 'exact' })
      .order('created_at', { ascending })
      .range(from, to)

    return spec.refine(applyNhisIssueBaseFilters(baseQuery, filters, spec.statuses || []))
  }

  let { data, error, count } = await buildQuery()
  if (error && isMissingOptionalClaimColumn(error)) {
    const fallbackSelect = select.includes('nhis_claim_medicines!left')
      ? `${NHIS_CLAIM_LIST_BASE_SELECT_LEGACY}, nhis_claim_medicines!left(id)`
      : NHIS_CLAIM_LIST_SELECT_LEGACY
    ;({ data, error, count } = await buildQuery(fallbackSelect))
  }
  if (error) throw error

  return {
    claims: data || [],
    total: Number(count || 0),
  }
}

const fetchNhisIssueFilteredClaimsPageFromSupabase = async (filters = {}, {
  ascending = false,
  issueFilter = 'any',
  from = 0,
  to = 99,
  page = 1,
  pageSize = 100,
} = {}) => {
  const specs = await getNhisIssueQuerySpecs(issueFilter, filters)
  if (!specs.length) return { claims: [], total: 0, page, pageSize }

  if (specs.length === 1) {
    const result = await fetchNhisIssueSpecRowsFromSupabase(filters, specs[0], {
      ascending,
      from,
      to,
    })
    return { ...result, page, pageSize }
  }

  const counts = []
  for (const spec of specs) {
    counts.push(await countNhisIssueRowsForStatuses(
      filters,
      spec.statuses || [],
      spec.refine,
      spec.countSelect || 'id'
    ))
  }

  const total = counts.reduce((sum, count) => sum + Number(count || 0), 0)
  const claims = []
  let skipped = 0
  let remainingFrom = from
  const needed = to - from + 1

  for (let index = 0; index < specs.length && claims.length < needed; index += 1) {
    const specCount = counts[index] || 0
    if (remainingFrom >= specCount) {
      remainingFrom -= specCount
      skipped += specCount
      continue
    }

    const specFrom = remainingFrom
    const specTo = Math.min(specCount - 1, specFrom + needed - claims.length - 1)
    const result = await fetchNhisIssueSpecRowsFromSupabase(filters, specs[index], {
      ascending,
      from: specFrom,
      to: specTo,
    })
    claims.push(...result.claims)
    skipped += specCount
    remainingFrom = Math.max(from - skipped, 0)
  }

  return { claims, total, page, pageSize }
}

const getNhisClaimIssueCountsFromSupabase = async (filters = {}) => {
  const organizationType = filters.organizationType || filters.organization_type
  const isHospital = normalizeOrganizationType(organizationType) === 'hospital'
  const counts = {
    all: 0,
    'missing-attachment': 0,
    'attachment-type': 0,
    'unverified-prescription': 0,
    'incomplete-intake': 0,
  }

  if (!isHospital) {
    const [attached, prescriptionTyped, verifiedPrescription, missingAttachment] = await Promise.all([
      countNhisIssueRowsForStatuses(filters, NHIS_EXPORT_READINESS_STATUSES, applyNhisAttachmentPresentFilter),
      countNhisIssueRowsForStatuses(filters, NHIS_EXPORT_READINESS_STATUSES, (query) =>
        applyNhisAttachmentPresentFilter(query).ilike('prescription_document_type', 'prescription')
      ),
      countNhisIssueRowsForStatuses(filters, NHIS_EXPORT_READINESS_STATUSES, (query) =>
        applyNhisAttachmentPresentFilter(query)
          .ilike('prescription_document_type', 'prescription')
          .eq('prescription_verified', true)
      ),
    countNhisIssueRowsForStatuses(filters, NHIS_ATTACHMENT_REVIEW_STATUSES, applyNhisAttachmentMissingFilter),
    ])

    counts['missing-attachment'] = missingAttachment
    counts['attachment-type'] = Math.max(attached - prescriptionTyped, 0)
    counts['unverified-prescription'] = Math.max(prescriptionTyped - verifiedPrescription, 0)
  }

  const [incompleteTotal, hasAttachmentAndMedicine, undispensedIntakeClaims] = await Promise.all([
    countNhisIssueRowsForStatuses(filters, NHIS_INTAKE_STATUSES),
    countNhisIssueRowsForStatuses(
      filters,
      NHIS_INTAKE_STATUSES,
      applyNhisAttachmentPresentFilter,
      'id, nhis_claim_medicines!inner(id)'
    ),
    fetchNhisIncompleteIntakeUndispensedClaims(filters),
  ])

  // "Complete" intake requires an attachment, at least one medicine line, AND
  // at least one of those lines actually dispensed — a prescribed-but-not-yet-
  // served line still means intake isn't finished.
  const completeIntake = Math.max(hasAttachmentAndMedicine - undispensedIntakeClaims.length, 0)
  counts['incomplete-intake'] = Math.max(incompleteTotal - completeIntake, 0)
  counts.all = Object.values(counts).reduce((sum, count) => sum + Number(count || 0), 0)

  return counts
}

const coalesceIssueCounts = createCoalescedCloudRead()
export const getNhisClaimIssueCounts = async (filters = {}) => {
  const options = {
    organizationType: filters.organizationType || filters.organization_type,
  }
  const requestedMaxRows = Number(filters.issueCountMaxRows || filters.maxRows || 100000)
  const maxRows = Number.isFinite(requestedMaxRows) && requestedMaxRows > 0
    ? Math.min(Math.floor(requestedMaxRows), 100000)
    : 100000

  if (shouldUseBranchServer()) {
    const rows = getConnectivityState().internetAvailable === false
      ? await listBranchRecords('nhis/claims', { ...filters, limit: maxRows })
      : await getAllNhisClaims({ ...filters, limit: maxRows, includeDetails: false })
    return computeNhisClaimIssueCounts(filterNhisClaimRows(rows || [], filters), options)
  }

  const key = JSON.stringify(Object.keys(filters).sort().map((name) => [name, filters[name]]))
  return coalesceIssueCounts(key, () => getNhisClaimIssueCountsFromSupabase(filters))
}

const computeNhisClaimStats = (rows = []) => ({
  total: rows.length,
  pending_serving: rows.filter((r) => r.status === 'pending_serving').length,
  returned_for_review: rows.filter((r) => r.status === 'returned_for_review').length,
  served: rows.filter((r) => r.status === 'served').length,
  submitted: rows.filter((r) => r.status === 'submitted').length,
  paid: rows.filter((r) => r.status === 'paid').length,
  rejected: rows.filter((r) => r.status === 'rejected').length,
  totalClaimValue: rows.reduce((s, r) => s + Number(r.total_amount || 0), 0),
  totalPaid: rows
    .filter((r) => r.status === 'paid')
    .reduce((s, r) => s + Number(r.total_amount || 0), 0),
})

const normalizeNhisClaimStats = (stats = {}) => ({
  total: Number(stats.total || 0),
  pending_serving: Number(stats.pending_serving || 0),
  returned_for_review: Number(stats.returned_for_review || 0),
  served: Number(stats.served || 0),
  submitted: Number(stats.submitted || 0),
  paid: Number(stats.paid || 0),
  rejected: Number(stats.rejected || 0),
  totalClaimValue: Number(stats.total_claim_value ?? stats.totalClaimValue ?? 0),
  totalPaid: Number(stats.total_paid ?? stats.totalPaid ?? 0),
})

export const getNhisClaimStats = async () => {
  if (shouldUseBranchServer()) {
    const rows = await listBranchRecords('nhis/claims', { limit: 100000 })
    return computeNhisClaimStats(rows)
  }

  const { data: statsData, error: statsError } = await supabase
    .rpc('get_nhis_claim_stats')

  if (!statsError && statsData?.[0]) {
    return normalizeNhisClaimStats(statsData[0])
  }

  const { data, error } = await supabase
    .from('nhis_claims')
    .select('status, total_amount')

  if (error) throw error
  return computeNhisClaimStats(data || [])
}

// Learned doses are convenience suggestions only. The RPC derives the
// organization from auth context; callers never send a tenant identifier.
export const getNhisLearnedDoseSuggestions = async ({ nhisDrugId = '', dosageForm = '', strength = '' } = {}) => {
  if (!nhisDrugId || !dosageForm || !strength || shouldUseBranchServer()) return []
  const { data, error } = await supabase.rpc('get_nhis_dose_suggestions', {
    p_nhis_drug_id: nhisDrugId,
    p_dosage_form: dosageForm,
    p_strength: strength,
  })
  if (error) throw error
  return (data || []).map((row) => ({
    doseValue: Number(row.dose_value),
    doseUnit: row.dose_unit,
    source: row.source,
    usageCount: Number(row.usage_count || 0),
  }))
}

export const recordNhisLearnedDoseSuggestions = async (observations = []) => {
  if (!Array.isArray(observations) || observations.length === 0 || shouldUseBranchServer()) return 0
  const { data, error } = await supabase.rpc('record_nhis_dose_suggestions', {
    p_observations: observations.map((observation) => ({
      idempotency_key: observation.idempotencyKey,
      nhis_drug_id: observation.nhisDrugId,
      dosage_form: observation.dosageForm,
      strength: observation.strength,
      dose_value: observation.doseValue,
      dose_unit: observation.doseUnit,
    })),
  })
  if (error) throw error
  return Number(data || 0)
}

/**
 * Creates an NHIS claim with medicines.
 * Also saves HIN/member_no back to the patient record if patient_id is provided.
 */
export const createNhisClaim = async (claimData, medicines, options = {}) => {
  assertNhisCccForSavedState({ ...claimData, status: claimData.status || 'served' })
  assertNhisDurationForSavedState({ ...claimData, status: claimData.status || 'served', nhis_claim_medicines: medicines })
  const allowIncompleteReview = Boolean(claimData?.allowIncompleteReview || claimData?.reviewOnly) || claimData.status === 'draft'
  const organizationType = normalizeOrganizationType(claimData?.organizationType ?? claimData?.organization_type)
  const tariffServices = normalizeNhiaTariffServiceLines(
    options.nhiaTariffServices ?? claimData?.nhiaTariffServices ?? claimData?.nhis_claim_services ?? [],
    claimData
  )
  const { providerClassLevel, nhisDrugCatalog } = await getNhisReadinessContext(claimData, options)
  const currentNhiaTariffItems = await getMergedCurrentNhiaTariffItemsForServices(
    tariffServices,
    options.currentNhiaTariffItems ?? options.nhiaTariffCatalog
  )
  const readiness = assessNhisClaimReadiness(
    { ...claimData, organizationType, providerClassLevel },
    medicines,
    {
      enforcePrescribingLevel: true,
      requirePrescriptionAttachment:
        options.requirePrescriptionAttachment === true ||
        (
          organizationType === 'pharmacy' &&
          (normalizeText(claimData?.status).toLowerCase() || 'served') === 'served'
        ),
      requireVerifiedPrescription:
        options.requireVerifiedPrescription === true ||
        (
          organizationType === 'pharmacy' &&
          (normalizeText(claimData?.status).toLowerCase() || 'served') === 'served'
        ),
      providerClassLevel,
      // ✅ NHIS PHARMACY LEVEL PATCH START
      pharmacyLevel: options.pharmacyLevel,
      // ✅ NHIS PHARMACY LEVEL PATCH END
      nhisDrugCatalog,
      nhiaTariffServices: tariffServices,
      currentNhiaTariffItems,
      tariffFacilityGroup: options.tariffFacilityGroup || options.tariff_facility_group,
      tariffCateringOption: options.tariffCateringOption || options.tariff_catering_option,
    }
  )
  if (readiness.blockers.length && !allowIncompleteReview) {
    throw new Error(`NHIS claim readiness check failed: ${readiness.blockers.slice(0, 5).join(' ')}`)
  }

  const isHospital = organizationType === 'hospital'
  assertRequiredText(claimData.surname, 'Surname')
  if (!allowIncompleteReview) {
    assertRequiredText(claimData.folderNo, 'Folder number')
    assertRequiredText(claimData.referringFacility, 'Prescribing facility')
  }
  const memberNo = normalizeNhiaMemberNumber(
    assertRequiredText(claimData.memberNo, 'NHIS member number or Ghana Card number')
  )
  const enteredCccNo = claimData.cccNo ?? claimData.ccc_no ?? claimData.ccCode ?? claimData.cc_code
  // Incomplete intake permits a genuinely pending CCC, but must never discard
  // a CCC that the user already entered before direct serving.
  const cccNo = allowIncompleteReview && !normalizeNhisCcCode(enteredCccNo)
    ? ''
    : normalizeOptionalNhisCcCodeForMode(enteredCccNo, options)
  const serviceDate = toNullableDate(claimData.serviceDate || claimData.serviceDateFrom) || toNhisCalendarDate()

  const medicineRows = toNhisClaimMedicineRows(medicines)
  const medicineTotal = medicineRows.reduce((s, m) => s + Number(m.total_amount || 0), 0)
  const serviceTotal = tariffServices.reduce((s, line) => s + Number(line.totalAmount || 0), 0)
  const totalAmount = medicineTotal + serviceTotal
  await assertNoDuplicateNhisClaimInStore({
    memberNo,
    hin: claimData.hin,
    surname: claimData.surname,
    otherNames: claimData.otherNames,
    serviceDate,
    totalAmount,
    cccNo,
    medicines: medicineRows,
    patientId: claimData.patientId,
    status: claimData.status,
    useBranchServer: options.useBranchServer,
    onCccDuplicateSignal: options.onCccDuplicateSignal,
  })
  const diagnosisDetails = getDiagnosisDetailsPayload(claimData)
  const organizationId = toNullableUuid(
    claimData.organizationId ?? claimData.organization_id ?? options.organizationId ?? options.organization_id
  )
  let claimPayload = {
    ...(organizationId ? { organization_id: organizationId } : {}),
    patient_id:         claimData.patientId         || null,
    member_no:          memberNo,
    card_type:          normalizeText(claimData.cardType ?? claimData.card_type) || null,
    hin:                normalizeText(claimData.hin)               || null,
    surname:            normalizeText(claimData.surname),
    other_names:        normalizeText(claimData.otherNames)        || null,
    folder_no:          normalizeText(claimData.folderNo)          || null,
    gender:             normalizeText(claimData.gender)            || null,
    date_of_birth:      toNullableDate(claimData.dateOfBirth),
    patient_address:    isHospital ? normalizeText(claimData.patientAddress) || null : null,
    child_weight_kg:    isHospital && claimData.childWeightKg
      ? assertNonNegativeNumber(claimData.childWeightKg, 'Child weight')
      : null,
    ccc_no:             cccNo,
    nhia_transaction_id: normalizeText(
      claimData.nhiaTransactionId ?? claimData.nhia_transaction_id ?? claimData.transactionId ?? claimData.transaction_id
    ) || null,
    nhia_eligibility_start_date: toNullableDate(claimData.nhiaEligibilityStartDate ?? claimData.nhia_eligibility_start_date),
    nhia_eligibility_end_date: toNullableDate(claimData.nhiaEligibilityEndDate ?? claimData.nhia_eligibility_end_date),
    // Preserve the provider's attendance date for NHIA/CXF audit output.
    nhia_attendance_date: ['otac_api', 'nhia_reconciled', 'nehfams_api'].includes(claimData.attendanceVerificationSource || claimData.nhia_attendance_verification_source)
      ? toNullableDate(claimData.nhiaAttendanceDate || claimData.nhia_attendance_date) || serviceDate
      : serviceDate,
    ...getNhiaAttendancePayload(claimData),
    nhia_member_status: normalizeText(claimData.nhiaMemberStatus ?? claimData.nhia_member_status) || null,
    nhia_member_lookup_payload: claimData.nhiaMemberLookupPayload ?? claimData.nhia_member_lookup_payload ?? null,
    nhis_return_override_reason: normalizeText(
      claimData.nhisReturnOverrideReason ?? claimData.nhis_return_override_reason
    ) || null,
    nhis_return_previous_claim_id: normalizeText(
      claimData.nhisReturnPreviousClaimId ?? claimData.nhis_return_previous_claim_id
    ) || null,
    diagnosis:          normalizeText(claimData.diagnosis)         || null,
    diagnosis_details:  diagnosisDetails,
    service_date_from:  serviceDate,
    service_date_to:    serviceDate,
    branch_id:          claimData.branchId                         || null,
    referring_facility: normalizeText(claimData.referringFacility) || null,
    referral_code:      normalizeText(claimData.referralCode)      || null,
    physician_name:     normalizeText(claimData.physicianName)     || null,
    pre_auth_codes:     normalizeText(claimData.preAuthCodes)      || null,
    ...getNhisPrescriptionSourcePayload(claimData),
    total_amount:       totalAmount,
    status:             normalizeText(claimData.status) || 'served',
    serving_status:     normalizeText(claimData.servingStatus ?? claimData.serving_status) || null,
    serving_reviewed_by: claimData.servingReviewedBy ?? claimData.serving_reviewed_by ?? null,
    serving_reviewed_at: toNullableTimestamp(claimData.servingReviewedAt ?? claimData.serving_reviewed_at),
    notes:              normalizeText(claimData.notes)             || null,
    unserved_medicines_note: normalizeText(
      claimData.unservedMedicinesNote ?? claimData.unserved_medicines_note
    ) || null,
    encounter_outcome: isHospital
      ? normalizeText(claimData.encounterOutcome ?? claimData.encounter_outcome) || null
      : null,
    no_medicine_reason: isHospital
      ? normalizeText(claimData.noMedicineReason ?? claimData.no_medicine_reason) || null
      : null,
    no_lab_reason: isHospital
      ? normalizeText(claimData.noLabReason ?? claimData.no_lab_reason) || null
      : null,
    no_procedure_reason: isHospital
      ? normalizeText(claimData.noProcedureReason ?? claimData.no_procedure_reason) || null
      : null,
    external_prescription_status: isHospital
      ? normalizeText(claimData.externalPrescriptionStatus ?? claimData.external_prescription_status) || null
      : null,
    ...getPrescriptionAttachmentPayload(claimData),
    created_by:         claimData.createdBy                        || null,
  }

  if (options.useBranchServer || shouldUseBranchServer()) {
    return await createBranchRecord('nhis/claims', {
      ...claimPayload,
      nhis_claim_medicines: medicineRows,
      nhis_claim_services: tariffServices.map((service) => ({
        nhia_tariff_item_id: service.nhiaTariffItemId,
        tariff_version: service.tariffVersion,
        facility_group: service.facilityGroup,
        catering_option: service.cateringOption,
        mdc: service.mdc,
        gdrg_code: service.gdrgCode,
        description: service.description,
        age_band: service.ageBand,
        unit_price: service.unitPrice,
        quantity: service.quantity,
        service_date: service.serviceDate,
        total_amount: service.totalAmount,
        source_file: service.sourceFile,
        source_page: service.sourcePage,
      })),
    })
  }

  const { data: claim, error: claimError } = await insertNhisClaimWithSchemaFallback(claimPayload)

  if (claimError) throw claimError

  const claimItNamedPayload = withClaimItAttachmentFileName(claimPayload, claim.claim_number)
  if (claimItNamedPayload.claimit_attachment_file_name !== claimPayload.claimit_attachment_file_name) {
    // The attachment bytes are already saved; rename only the metadata.
    const attachmentNamePatch = {
      claimit_attachment_file_name: claimItNamedPayload.claimit_attachment_file_name,
      claimit_attachment_file_type: claimItNamedPayload.claimit_attachment_file_type,
      claimit_attachment_mime_type: claimItNamedPayload.claimit_attachment_mime_type,
    }
    const { error: attachmentNameError } = await supabase
      .from('nhis_claims')
      .update(attachmentNamePatch)
      .eq('id', claim.id)
    if (attachmentNameError) throw attachmentNameError
    claimPayload = claimItNamedPayload
    Object.assign(claim, attachmentNamePatch)
  }

  await insertNhisClaimMedicineRows(medicineRows.map((row) => ({ ...row, claim_id: claim.id })))

  await insertNhisClaimServiceRows(toNhisClaimServiceRows(claim.id, tariffServices, claimData))

  // Save NHIS member info back to patient record for auto-fill on future visits
  if (claimData.patientId && (claimData.memberNo || claimData.hin)) {
    const { error: patientUpdateError } = await supabase
      .from('patients')
      .update({
        nhis_member_no:    memberNo || null,
        nhis_hin:          normalizeText(claimData.hin)      || null,
        insurance_provider: 'NHIS',
        insurance_id:      normalizeText(memberNo || claimData.hin) || null,
      })
      .eq('id', claimData.patientId)

    if (patientUpdateError) throwFriendlyNhisPatientError(patientUpdateError)
  }

  await tryLogAuditEvent({
    eventType: 'nhis_claim.created',
    entityType: 'nhis_claims',
    entityId: claim.id,
    action: 'create',
    details: {
      claim_number:  claim.claim_number,
      patient_name:  `${claimData.surname} ${claimData.otherNames || ''}`.trim(),
      medicine_count: medicines.length,
      service_count:  tariffServices.length,
      total_amount:   totalAmount,
    },
  })

  return claim
}

export const updateNhisClaim = async (id, claimData, medicines, options = {}) => {
  const privilegedCorrection = options.privilegedCorrection === true
  const correctionReason = normalizeText(options.correctionReason ?? claimData.correctionReason)
  if (privilegedCorrection && (options.useBranchServer || shouldUseBranchServer())) {
    throw new Error('Privileged claim corrections require an online cloud connection so the immutable audit history can be recorded safely.')
  }
  assertNhisDurationForSavedState({ ...claimData, status: options.medicinesOnly ? 'served' : claimData.status, nhis_claim_medicines: medicines })
  const organizationType = normalizeOrganizationType(claimData?.organizationType ?? claimData?.organization_type)
  const tariffServices = normalizeNhiaTariffServiceLines(
    options.nhiaTariffServices ?? claimData?.nhiaTariffServices ?? claimData?.nhis_claim_services ?? [],
    claimData
  )
  const { providerClassLevel, nhisDrugCatalog } = await getNhisReadinessContext(claimData, options)
  const currentNhiaTariffItems = await getMergedCurrentNhiaTariffItemsForServices(
    tariffServices,
    options.currentNhiaTariffItems ?? options.nhiaTariffCatalog
  )
  const clinicalRules = organizationType === 'hospital'
    ? await getAllNhisClinicalRules()
    : DIAGNOSIS_TREATMENT_RULES
  const readiness = assessNhisClaimReadiness(
    { ...claimData, organizationType, providerClassLevel },
    medicines,
    {
      requireMedicineDirections: true,
      enforceDiagnosisTreatmentMatch: organizationType === 'hospital',
      enforcePrescribingLevel: true,
      requirePrescriptionAttachment:
        options.requirePrescriptionAttachment === true ||
        (organizationType === 'pharmacy' && normalizeText(claimData?.status).toLowerCase() === 'served'),
      requireVerifiedPrescription:
        options.requireVerifiedPrescription === true ||
        (organizationType === 'pharmacy' && normalizeText(claimData?.status).toLowerCase() === 'served'),
      providerClassLevel,
      // ✅ NHIS PHARMACY LEVEL PATCH START
      pharmacyLevel: options.pharmacyLevel,
      // ✅ NHIS PHARMACY LEVEL PATCH END
      nhisDrugCatalog,
      clinicalRules,
      nhiaTariffServices: tariffServices,
      currentNhiaTariffItems,
      tariffFacilityGroup: options.tariffFacilityGroup || options.tariff_facility_group,
      tariffCateringOption: options.tariffCateringOption || options.tariff_catering_option,
    }
  )
  if (options.medicinesOnly === true) {
    assertNhisCccForProgress(claimData)
    const medicineBlockers = getMcaMedicineReadinessBlockers(readiness)
    if (medicineBlockers.length) {
      throw new Error(`Medicine save check failed: ${medicineBlockers.slice(0, 5).join(' ')}`)
    }

    const medicineRows = toNhisClaimMedicineRows(medicines)
    const totalAmount = medicineRows.reduce((sum, row) => sum + Number(row.total_amount || 0), 0) +
      tariffServices.reduce((sum, line) => sum + Number(line.totalAmount || 0), 0)
    const medicinesOnlyPayload = {
      nhis_claim_medicines: medicineRows,
      total_amount: totalAmount,
      status: 'returned_for_review',
      serving_status: getClaimServingStatus(medicineRows),
      updated_at: new Date().toISOString(),
      expected_updated_at: normalizeText(
        options.expectedUpdatedAt ??
        claimData.expectedUpdatedAt ??
        claimData.expected_updated_at
      ) || null,
    }

    if (options.useBranchServer || shouldUseBranchServer()) {
      return await updateBranchNhisClaimMedicines(id, medicinesOnlyPayload)
    }

    if (medicinesOnlyPayload.expected_updated_at) {
      const { data: currentClaim, error: currentClaimError } = await supabase
        .from('nhis_claims')
        .select('updated_at')
        .eq('id', id)
        .single()
      if (currentClaimError) throw currentClaimError
      if (
        normalizeText(currentClaim?.updated_at) &&
        normalizeText(currentClaim.updated_at) !== medicinesOnlyPayload.expected_updated_at
      ) {
        const conflict = new Error(
          'This claim was changed by another staff member after you opened it. Reload the claim before saving so their work is not overwritten.'
        )
        throw Object.assign(conflict, { code: 'NHIS_CLAIM_CONFLICT' })
      }
    }

    const { data, error } = await supabase.rpc('serve_nhis_claim_medicines', {
      p_claim_id: id,
      p_medicines: medicineRows,
      p_total_amount: totalAmount,
    })
    if (error) throw error
    return data
  }

  const allowIncompleteReview = Boolean(
    options.allowIncompleteReview ||
    claimData?.allowIncompleteReview ||
    claimData?.reviewOnly
  )
  if (readiness.blockers.length && !allowIncompleteReview) {
    throw new Error(`NHIS correction check failed: ${readiness.blockers.slice(0, 5).join(' ')}`)
  }

  const isHospital = organizationType === 'hospital'
  assertRequiredText(claimData.surname, 'Surname')
  assertRequiredText(claimData.folderNo, 'Folder number')
  assertRequiredText(claimData.referringFacility, 'Prescribing facility')
  const memberNo = normalizeNhiaMemberNumber(
    assertRequiredText(claimData.memberNo, 'NHIS member number or Ghana Card number')
  )
  assertNhisCccForSavedState(claimData)
  const cccNo = normalizeOptionalNhisCcCodeForMode(
    claimData.cccNo ?? claimData.ccc_no ?? claimData.ccCode ?? claimData.cc_code,
    options
  )
  const serviceDate = toNullableDate(claimData.serviceDate || claimData.serviceDateFrom) || toNhisCalendarDate()
  const medicineRows = toNhisClaimMedicineRows(medicines)
  const medicineTotal = medicineRows.reduce((s, m) => s + Number(m.total_amount || 0), 0)
  const serviceTotal = tariffServices.reduce((s, line) => s + Number(line.totalAmount || 0), 0)
  const totalAmount = medicineTotal + serviceTotal
  await assertNoDuplicateNhisClaimInStore({
    memberNo,
    hin: claimData.hin,
    surname: claimData.surname,
    otherNames: claimData.otherNames,
    serviceDate,
    totalAmount,
    cccNo,
    medicines: medicineRows,
    patientId: claimData.patientId,
    status: claimData.status,
    ignoreClaimId: id,
    useBranchServer: options.useBranchServer,
    onCccDuplicateSignal: options.onCccDuplicateSignal,
  })
  const diagnosisDetails = getDiagnosisDetailsPayload(claimData)
  let claimPayload = {
    patient_id: claimData.patientId || null,
    member_no: memberNo,
    card_type: normalizeText(claimData.cardType ?? claimData.card_type) || null,
    hin: normalizeText(claimData.hin) || null,
    surname: normalizeText(claimData.surname),
    other_names: normalizeText(claimData.otherNames) || null,
    folder_no: normalizeText(claimData.folderNo) || null,
    gender: normalizeText(claimData.gender) || null,
    date_of_birth: toNullableDate(claimData.dateOfBirth),
    patient_address: isHospital ? normalizeText(claimData.patientAddress) || null : null,
    child_weight_kg: isHospital && claimData.childWeightKg
      ? assertNonNegativeNumber(claimData.childWeightKg, 'Child weight')
      : null,
    ccc_no: cccNo,
    nhia_transaction_id: normalizeText(
      claimData.nhiaTransactionId ?? claimData.nhia_transaction_id ?? claimData.transactionId ?? claimData.transaction_id
    ) || null,
    nhia_eligibility_start_date: toNullableDate(claimData.nhiaEligibilityStartDate ?? claimData.nhia_eligibility_start_date),
    nhia_eligibility_end_date: toNullableDate(claimData.nhiaEligibilityEndDate ?? claimData.nhia_eligibility_end_date),
    // Preserve verified attendance when editing other claim details.
    nhia_attendance_date: ['otac_api', 'nhia_reconciled', 'nehfams_api'].includes(claimData.attendanceVerificationSource || claimData.nhia_attendance_verification_source)
      ? toNullableDate(claimData.nhiaAttendanceDate || claimData.nhia_attendance_date) || serviceDate
      : serviceDate,
    ...getNhiaAttendancePayload(claimData),
    nhia_member_status: normalizeText(claimData.nhiaMemberStatus ?? claimData.nhia_member_status) || null,
    nhia_member_lookup_payload: claimData.nhiaMemberLookupPayload ?? claimData.nhia_member_lookup_payload ?? null,
    diagnosis: normalizeText(claimData.diagnosis) || null,
    diagnosis_details: diagnosisDetails,
    service_date_from: serviceDate,
    service_date_to: serviceDate,
    branch_id: claimData.branchId || null,
    referring_facility: normalizeText(claimData.referringFacility) || null,
    referral_code: normalizeText(claimData.referralCode) || null,
    physician_name: normalizeText(claimData.physicianName) || null,
    pre_auth_codes: normalizeText(claimData.preAuthCodes) || null,
    ...getNhisPrescriptionSourcePayload(claimData),
    total_amount: totalAmount,
    ...(normalizeText(claimData.status) ? { status: normalizeText(claimData.status) } : {}),
    serving_status: normalizeText(claimData.servingStatus ?? claimData.serving_status) || null,
    serving_reviewed_by: claimData.servingReviewedBy ?? claimData.serving_reviewed_by ?? null,
    serving_reviewed_at: toNullableTimestamp(claimData.servingReviewedAt ?? claimData.serving_reviewed_at),
    notes: normalizeText(claimData.notes) || null,
    unserved_medicines_note: normalizeText(
      claimData.unservedMedicinesNote ?? claimData.unserved_medicines_note
    ) || null,
    encounter_outcome: isHospital
      ? normalizeText(claimData.encounterOutcome ?? claimData.encounter_outcome) || null
      : null,
    no_medicine_reason: isHospital
      ? normalizeText(claimData.noMedicineReason ?? claimData.no_medicine_reason) || null
      : null,
    no_lab_reason: isHospital
      ? normalizeText(claimData.noLabReason ?? claimData.no_lab_reason) || null
      : null,
    no_procedure_reason: isHospital
      ? normalizeText(claimData.noProcedureReason ?? claimData.no_procedure_reason) || null
      : null,
    external_prescription_status: isHospital
      ? normalizeText(claimData.externalPrescriptionStatus ?? claimData.external_prescription_status) || null
      : null,
    ...getPrescriptionAttachmentPayload(claimData),
    updated_at: new Date().toISOString(),
  }
  const expectedUpdatedAt = normalizeText(
    options.expectedUpdatedAt ??
    claimData.expectedUpdatedAt ??
    claimData.expected_updated_at
  )

  if (options.useBranchServer || shouldUseBranchServer()) {
    return await updateBranchRecord('nhis/claims', id, {
      ...claimPayload,
      expected_updated_at: expectedUpdatedAt || null,
      nhis_claim_medicines: medicineRows,
      nhis_claim_services: tariffServices.map((service) => ({
        nhia_tariff_item_id: service.nhiaTariffItemId,
        tariff_version: service.tariffVersion,
        facility_group: service.facilityGroup,
        catering_option: service.cateringOption,
        mdc: service.mdc,
        gdrg_code: service.gdrgCode,
        description: service.description,
        age_band: service.ageBand,
        unit_price: service.unitPrice,
        quantity: service.quantity,
        service_date: service.serviceDate,
        total_amount: service.totalAmount,
        source_file: service.sourceFile,
        source_page: service.sourcePage,
      })),
    })
  }

  const { data: existingClaim, error: existingError } = await supabase
    .from('nhis_claims')
    .select('*')
    .eq('id', id)
    .single()

  if (existingError) throw existingError

  claimPayload = withClaimItAttachmentFileName(claimPayload, existingClaim.claim_number)
  const schemaCompatiblePayload = stripUnavailableOptionalClaimSchemaColumns(claimPayload, existingClaim)
  if (wouldDiscardPrescriptionAttachment(claimPayload, schemaCompatiblePayload)) {
    throw buildMissingPrescriptionAttachmentSchemaError()
  }

  if (privilegedCorrection) {
    const serviceRows = toNhisClaimServiceRows(id, tariffServices, claimData)
    const { data: correctionResult, error: correctionError } = await supabase.rpc(
      'correct_nhis_claim_privileged',
      {
        p_claim_id: id,
        p_claim_patch: schemaCompatiblePayload,
        p_medicines: medicineRows,
        p_services: serviceRows,
        p_reason: correctionReason,
        p_expected_updated_at: expectedUpdatedAt || existingClaim.updated_at || null,
      }
    )
    if (correctionError) {
      if (['PT409', '40001'].includes(correctionError.code) || /modified by another user/i.test(correctionError.message || '')) {
        const conflict = new Error('This claim was modified by another user. Reload the latest version before saving.')
        throw Object.assign(conflict, { code: 'NHIS_CLAIM_CONFLICT' })
      }
      throw correctionError
    }
    return {
      ...(correctionResult?.claim || {}),
      nhis_claim_medicines: correctionResult?.medicines || medicineRows,
      nhis_claim_services: correctionResult?.services || serviceRows,
      correction_audit: correctionResult?.audit || [],
    }
  }

  // Remember what is saved now, so a failure part-way through cannot leave the claim without its medicines.
  const previousLines = await readNhisClaimLines(id)
  const previousClaimFields = Object.fromEntries(
    Object.keys(schemaCompatiblePayload)
      .filter((key) => Object.hasOwn(existingClaim, key))
      .map((key) => [key, existingClaim[key]])
  )

  const { data: claim, error: claimError } = await updateNhisClaimWithSchemaFallback(
    id,
    schemaCompatiblePayload,
    expectedUpdatedAt
  )

  if (claimError) throw claimError

  try {
    await replaceNhisClaimLines(id, medicineRows, toNhisClaimServiceRows(id, tariffServices, claimData))
  } catch (saveError) {
    const restored = await restoreNhisClaimAfterFailedSave(id, previousLines, previousClaimFields)
    const reason = normalizeText(saveError?.message) || 'A database error stopped the save.'
    const message = restored
      ? `${reason} The claim was left exactly as it was.`
      : `${reason} The claim could not be fully put back. Open the claim, check its medicines, and tell support before exporting.`
    throw Object.assign(new Error(message), { cause: saveError, code: saveError?.code })
  }

  if (claimData.patientId && (claimData.memberNo || claimData.hin)) {
    const { error: patientUpdateError } = await supabase
      .from('patients')
      .update({
        nhis_member_no: memberNo || null,
        nhis_hin: normalizeText(claimData.hin) || null,
        insurance_provider: 'NHIS',
        insurance_id: normalizeText(memberNo || claimData.hin) || null,
      })
      .eq('id', claimData.patientId)

    if (patientUpdateError) throwFriendlyNhisPatientError(patientUpdateError)
  }

  await tryLogAuditEvent({
    eventType: 'nhis_claim.corrected',
    entityType: 'nhis_claims',
    entityId: claim.id,
    action: 'update',
    details: {
      claim_number: claim.claim_number,
      patient_name: `${claimData.surname} ${claimData.otherNames || ''}`.trim(),
      medicine_count: medicines.length,
      service_count: tariffServices.length,
      total_amount: totalAmount,
    },
  })

  return claim
}

export const getNhisClaimCorrectionHistory = async (claimId) => {
  const { data, error } = await supabase
    .from('nhis_claim_corrections')
    .select('id, claim_id, actor_user_id, actor_role, field_name, previous_value, new_value, reason, created_at')
    .eq('claim_id', claimId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

export const updateNhisClaimStatus = async (id, status, rejectionReason = '') => {
  const validStatuses = ['served', 'submitted', 'paid', 'rejected']
  if (!validStatuses.includes(status)) throw new Error('Invalid claim status.')

  const updatePayload = {
    status,
    updated_at: new Date().toISOString(),
    ...(status === 'rejected' && rejectionReason
      ? { rejection_reason: rejectionReason }
      : {}),
  }

  const updateLocalStatus = async () =>
    await updateBranchRecord('nhis/claims', id, updatePayload)

  const updateCloudStatus = async () => {
    const { data, error } = status === 'paid'
      ? await supabase.rpc('mark_nhis_claim_paid', { p_claim_id: id })
      : await supabase.from('nhis_claims').update(updatePayload).eq('id', id).select().single()

    if (error) throw error

    await tryLogAuditEvent({
      eventType: 'nhis_claim.status_updated',
      entityType: 'nhis_claims',
      entityId: id,
      action: 'update_status',
      details: { status, rejection_reason: rejectionReason || null },
    })

    return data
  }

  // Settlement must never fall back to a status-only offline write.
  if (status === 'paid') return await updateCloudStatus()

  return await routeWrite({
    label: 'NHIS claim status',
    local: updateLocalStatus,
    cloud: updateCloudStatus,
  })
}

const markNhisClaimsSubmittedByRoute = async (claims) => {
  const servedClaims = claims.filter((claim) => claim.status === 'served')
  const servedClaimIds = servedClaims.map((claim) => claim.id).filter(Boolean)
  if (!servedClaimIds.length) return

  const submittedPayload = {
    status: 'submitted',
    updated_at: new Date().toISOString(),
  }

  const markLocalSubmitted = async () => {
    await Promise.all(
      servedClaims.map((claim) => updateBranchRecord('nhis/claims', claim.id, submittedPayload))
    )
  }

  const markCloudSubmitted = async () => {
    const { error } = await supabase
      .from('nhis_claims')
      .update(submittedPayload)
      .in('id', servedClaimIds)

    if (error) throw error
  }

  await routeWrite({
    label: 'NHIS submitted claim status',
    local: markLocalSubmitted,
    cloud: markCloudSubmitted,
  })
}

// ─── Batch Export ──────────────────────────────────────────────────────────────

/**
 * Normalizes monthly or custom-period export filters for NHIA submission.
 */
export const normalizeNhisExportPeriod = (options = {}) => {
  const requestedMode = normalizeText(options.mode || options.exportMode || '').toLowerCase()
  const mode = requestedMode === 'custom'
    ? 'custom'
    : ['partial', 'month-to-date', 'month_to_date', 'mtd'].includes(requestedMode)
      ? 'partial'
      : 'month'
  const generatedAt = options.generatedAt || new Date().toISOString()

  if (mode === 'custom') {
    const fromDate = normalizeText(options.fromDate || options.dateFrom || options.periodFrom)
    const toDate = normalizeText(options.toDate || options.dateTo || options.periodTo)

    if (!isValidIsoDate(fromDate) || !isValidIsoDate(toDate)) {
      throw new Error('Custom export period must include valid From and To dates.')
    }
    if (fromDate > toDate) {
      throw new Error('Custom export From date cannot be after To date.')
    }

    return {
      mode,
      yearMonth: '',
      fromDate,
      toDate,
      label: `${fromDate} to ${toDate}`,
      fileTag: `${fromDate.replace(/-/g, '')}-${toDate.replace(/-/g, '')}`,
    }
  }

  if (mode === 'partial') {
    const toDate = normalizeText(options.toDate || options.dateTo || options.periodTo || toNullableDate(generatedAt))
    if (!isValidIsoDate(toDate)) {
      throw new Error('Partial export period must include a valid Up To date.')
    }
    const yearMonth = toDate.slice(0, 7)
    const fromDate = `${yearMonth}-01`

    return {
      mode,
      yearMonth,
      fromDate,
      toDate,
      label: `${fromDate} to ${toDate}`,
      fileTag: `${fromDate.replace(/-/g, '')}-${toDate.replace(/-/g, '')}`,
    }
  }

  const yearMonth = normalizeText(options.yearMonth || options.month || generatedAt.slice(0, 7))
  if (!YEAR_MONTH_RE.test(yearMonth)) throw new Error('Month must be in YYYY-MM format.')

  return {
    mode,
    yearMonth,
    fromDate: `${yearMonth}-01`,
    toDate: getMonthEndDate(yearMonth),
    label: yearMonth,
    fileTag: yearMonth.replace(/-/g, ''),
  }
}

export const getNhisClaimsForPeriod = async (periodOptions = {}) => {
  const period = normalizeNhisExportPeriod(periodOptions)
  const organizationId = normalizeText(periodOptions.organizationId || periodOptions.organization_id)
  const statuses = Array.isArray(periodOptions.statuses)
    ? periodOptions.statuses.map((status) => normalizeText(status).toLowerCase()).filter(Boolean)
    : []
  let localRows = []

  if (shouldUseBranchServer()) {
    if (getConnectivityState().internetAvailable === false) {
      localRows = await listBranchRecords(
        'nhis/claims',
        period.mode === 'month'
          ? { month: period.yearMonth, limit: 100000 }
          : { fromDate: period.fromDate, toDate: period.toDate, limit: 100000 }
      )
      return period.mode === 'month'
        ? localRows
        : localRows.filter((claim) => nhisClaimMatchesExportPeriod(claim, period))
    }

    localRows = await listBranchRecords('nhis/claims', { limit: 100000 })
  }

  const fetchPeriodClaimsFromSupabase = async () => {
    const buildQuery = (from, to) => {
      let query = supabase
        .from('nhis_claims')
        .select(NHIS_CLAIM_EXPORT_SELECT)
        .order('created_at')

      if (organizationId) {
        query = query.eq('organization_id', organizationId)
      }

      const supportsRange = typeof query.range === 'function'
      query = supportsRange
        ? query.range(from, to)
        : (typeof query.limit === 'function' ? query.limit(NHIS_EXPORT_FETCH_PAGE_SIZE) : query)

      if (statuses.length) {
        query = typeof query.in === 'function'
          ? query.in('status', statuses)
          : query
      }

      if (period.mode === 'month') {
        query = query.eq('submission_month', period.yearMonth)
      } else {
        query = query
          .gte('submission_month', period.fromDate.slice(0, 7))
          .lte('submission_month', period.toDate.slice(0, 7))
      }

      return { query, supportsRange }
    }

    const rows = []
    for (let from = 0; ; from += NHIS_EXPORT_FETCH_PAGE_SIZE) {
      const to = from + NHIS_EXPORT_FETCH_PAGE_SIZE - 1
      const { query, supportsRange } = buildQuery(from, to)
      const { data, error } = await query
      if (error) throw error
      rows.push(...(data || []))
      if (!supportsRange || !data || data.length < NHIS_EXPORT_FETCH_PAGE_SIZE) break
    }

    const filteredRows = statuses.length
      ? rows.filter((claim) => statuses.includes(normalizeText(claim.status).toLowerCase()))
      : rows
    const claims = await hydrateNhisClaimsForUi(filteredRows)
    return period.mode === 'month'
      ? claims
      : claims.filter((claim) => nhisClaimMatchesExportPeriod(claim, period))
  }

  if (shouldUseBranchServer()) {
    try {
      const cloudRows = await fetchPeriodClaimsFromSupabase()
      const mergedRows = mergeNhisClaimRows(cloudRows, localRows, { ascending: true })
      return period.mode === 'month'
        ? mergedRows.filter((claim) => nhisClaimMatchesListFilters(claim, { month: period.yearMonth }))
        : mergedRows.filter((claim) => nhisClaimMatchesExportPeriod(claim, period))
    } catch (error) {
      console.warn('[SYNC] Cloud NHIS claims export read failed; using local cache.', error)
      return period.mode === 'month'
        ? localRows.filter((claim) => nhisClaimMatchesListFilters(claim, { month: period.yearMonth }))
        : localRows.filter((claim) => nhisClaimMatchesExportPeriod(claim, period))
    }
  }

  return await fetchPeriodClaimsFromSupabase()
}

/**
 * Returns all claims for a given month (YYYY-MM) ready for NHIA submission.
 */
export const getNhisClaimsForMonth = async (yearMonth) =>
  await getNhisClaimsForPeriod({ mode: 'month', yearMonth })

export const getNhisClaimForSubmission = async (id) => {
  if (!id) throw new Error('NHIS claim ID is required.')

  if (shouldUseBranchServer()) {
    const rows = await listBranchRecords('nhis/claims', { id, limit: 1 })
    const claim = rows?.[0]
    if (!claim) throw new Error('NHIS claim not found.')
    return claim
  }

  const loadClaim = async (select = NHIS_CLAIM_MEDICINES_SELECT) =>
    await supabase
      .from('nhis_claims')
      .select(select)
      .eq('id', id)
      .single()

  let { data, error } = await loadClaim()
  if (error && isMissingOptionalClaimMedicineColumn(error)) {
    ;({ data, error } = await loadClaim(NHIS_CLAIM_MEDICINES_SELECT_BASIC))
  }
  if (error) throw error
  return (await hydrateNhisClaimsForUi([data]))[0]
}

const normalizeClaimItExportFormat = (format = 'cxf') => {
  const normalized = normalizeText(format).toLowerCase()
  return CLAIMIT_EXPORT_FORMATS.includes(normalized) ? normalized : 'cxf'
}

const toClaimItDate = (value) => normalizeText(value).slice(0, 10)

const toClaimItDateTime = (value = new Date().toISOString()) => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return normalizeText(value).replace('T', ' ').slice(0, 19)
  const pad = (part) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

const toClaimItAmount = (value, decimals = 2) =>
  decimalAmount(value || 0, decimals)

const toClaimItGender = (value) => {
  const text = normalizeText(value).toLowerCase()
  if (text.startsWith('f')) return 'F'
  if (text.startsWith('m')) return 'M'
  return normalizeText(value).toUpperCase()
}

const getClaimItAge = (dateOfBirth, serviceDate) => {
  const dob = new Date(`${toClaimItDate(dateOfBirth)}T00:00:00Z`)
  const dosp = new Date(`${toClaimItDate(serviceDate)}T00:00:00Z`)
  if (Number.isNaN(dob.getTime()) || Number.isNaN(dosp.getTime())) return ''
  const years = (dosp.getTime() - dob.getTime()) / (365.25 * 24 * 60 * 60 * 1000)
  return Math.max(years, 0).toFixed(2)
}

const getClaimItAgeGroup = (dateOfBirth, serviceDate) => {
  const age = Number(getClaimItAge(dateOfBirth, serviceDate))
  if (!Number.isFinite(age)) return ''
  return age < 12 ? 'C' : 'A'
}

const claimItDigitsOnly = (value) => normalizeText(value).replace(/\D/g, '')

const splitClaimItCredentialCode = (credentialCode = '') => {
  const parts = normalizeText(credentialCode).split('-')
  return {
    agencyCode: parts[0] || '',
    regionCode: parts[1] || '',
    districtCode: parts[2] || '',
    ownershipCode: parts[3] || '',
    sequenceNumber: parts[4] || '',
    facilityTypeCode: parts[5] || '',
    prescriptionLevelCode: parts[6] || '',
    cateringStatusCode: parts[7] || '',
    effectiveDateCode: parts[8] || '',
  }
}

const getClaimItEffectiveDate = (credentialCode = '') => {
  const { effectiveDateCode } = splitClaimItCredentialCode(credentialCode)
  if (/^\d{6}$/.test(effectiveDateCode)) {
    return `20${effectiveDateCode.slice(4, 6)}-${effectiveDateCode.slice(2, 4)}-${effectiveDateCode.slice(0, 2)}`
  }
  return ''
}

const getClaimItProviderCode = (payload = {}) => {
  const providerNumber = normalizeText(payload.providerNumber)
  if (providerNumber) return providerNumber
  const credential = getClaimItCredentialCode(payload)
  const { agencyCode, regionCode, sequenceNumber } = splitClaimItCredentialCode(credential)
  return [agencyCode, regionCode, sequenceNumber].filter(Boolean).join('-')
}

const getClaimItPrescriptionLevel = (payload = {}) => {
  const credential = getClaimItCredentialCode(payload)
  const { prescriptionLevelCode } = splitClaimItCredentialCode(credential)
  // ✅ NHIA CONFIG PATCH START
  return prescriptionLevelCode || resolveClaimItPharmacyFacilityLevel(payload) || ''
  // ✅ NHIA CONFIG PATCH END
}

const getClaimItFacilityType = (payload = {}) => {
  // ✅ NHIA CONFIG PATCH START
  const facilityType = getNhiaFacilityType(payload).toLowerCase()
  const description = normalizeText(payload.providerTypeDescription || payload.facilityType).toLowerCase()
  if (facilityType.includes('chemical')) return 'CHS'
  if (facilityType.includes('maternity')) return 'MAT'
  if (facilityType.includes('clinic')) return 'CL'
  if (facilityType.includes('pharmacy') || description.includes('pharmacy')) return 'PHC'
  // ✅ NHIA CONFIG PATCH END
  if (description.includes('hospital')) return 'HOSP'
  if (description.includes('clinic')) return 'CL'
  return 'PHC'
}

const getClaimItClaimType = (payload = {}) =>
  normalizeOrganizationType(payload.organizationType) === 'hospital' ? 'INP' : 'NHIS'

const getClaimItServiceType = (payload = {}) =>
  normalizeOrganizationType(payload.organizationType) === 'hospital' ? 'INP' : 'PHC'

const CLAIM_IT_MONTH_TAGS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

const sanitizeClaimItFilenameText = (value, fallback) =>
  (normalizeText(value) || fallback)
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()

const getClaimItGuid = (seed = '', salt = '') => {
  const randomId = globalThis.crypto?.randomUUID?.() || String(Date.now())
  const source = `${seed || randomId}-${salt}`
  let output = ''
  for (let block = 0; output.length < 40; block += 1) {
    let hash = (2166136261 ^ block) >>> 0
    for (let index = 0; index < source.length; index += 1) {
      const code = source.charCodeAt(index) + block + index
      hash ^= code
      hash = Math.imul(hash, 16777619) >>> 0
    }
    output += hash.toString(16).padStart(8, '0')
  }
  return output.slice(0, 40)
}

const getClaimItFileMonthTag = (dateValue) => {
  const date = new Date(`${toClaimItDate(dateValue)}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return 'CLAIMS'
  return `${CLAIM_IT_MONTH_TAGS[date.getUTCMonth()]}${date.getUTCFullYear()}`
}

const buildClaimItCxfFileName = (payload) => {
  const providerId = getClaimItProviderCode(payload)
  const providerTag = normalizeText(providerId).replace(/[^a-z0-9]/gi, '') || 'PROVIDER'
  const facilityName = sanitizeClaimItFilenameText(
    payload.facilityName || payload.providerTypeDescription,
    'HEALTHFLOW FACILITY'
  )
  const exportId = getClaimItGuid(
    `${providerTag}-${payload.periodFrom}-${payload.periodTo}-${payload.claimCount}-${payload.totalAmount}`,
    'file'
  ).slice(0, 12).toUpperCase()

  return `${getClaimItFileMonthTag(payload.periodFrom)}__${exportId} [${providerTag}] (${facilityName})_${payload.periodFrom}-${payload.periodTo}.cxf`
}

const parseDirectionsNumber = (value, fallback = '1.00') => {
  const match = normalizeText(value).match(/(\d+(?:\.\d+)?)/)
  return Number(match?.[1] || fallback).toFixed(2)
}

const parseFrequencyValue = (value) => {
  const text = normalizeText(value).toLowerCase()
  if (/\b(qid|qds|four)\b/.test(text)) return '4.00'
  if (/\b(tid|tds|three)\b/.test(text)) return '3.00'
  if (/\b(bid|bd|twice|two)\b/.test(text)) return '2.00'
  if (/\b(od|daily|once|mane|morning|nocte|night)\b/.test(text)) return '1.00'
  return parseDirectionsNumber(text, '1.00')
}

const CLAIM_IT_DOCTRINE_MIGRATIONS = [
  'DoctrineMigrations\\Version20240629224941',
  'DoctrineMigrations\\Version20240125165114',
  'DoctrineMigrations\\Version20231109002747',
  'DoctrineMigrations\\Version20231023180333',
  'DoctrineMigrations\\Version20230607141151',
  'DoctrineMigrations\\Version20230417132348',
  'DoctrineMigrations\\Version20220627160453',
  'DoctrineMigrations\\Version20210723124850',
  'DoctrineMigrations\\Version20210410200656',
  'DoctrineMigrations\\Version20200423115101',
  'DoctrineMigrations\\Version20190813200553',
  'DoctrineMigrations\\Version20170814193015',
  'DoctrineMigrations\\Version20170709122733',
  'DoctrineMigrations\\Version20170617124727',
  'DoctrineMigrations\\Version20170611184415',
  'DoctrineMigrations\\Version20170430000428',
  'DoctrineMigrations\\Version20170122224753',
  'DoctrineMigrations\\Version20170101145643',
  'DoctrineMigrations\\Version20170101130118',
  'DoctrineMigrations\\Version20161218200856',
  'DoctrineMigrations\\Version20161120224705',
  'DoctrineMigrations\\Version20161106145044',
  'DoctrineMigrations\\Version20161007193233',
  'DoctrineMigrations\\Version20160917202912',
  'DoctrineMigrations\\Version20160916193613',
  'DoctrineMigrations\\Version20160916193612',
  'DoctrineMigrations\\Version20160901033143',
  'DoctrineMigrations\\Version20160901033142',
]

// The accepted June export had no cpuType; do not inject one to imitate May.
const CLAIM_IT_APP_VERSION = { ...CLAIM_IT_PROFILE.appVersion }

const getClaimItProviderLevelId = (claimRow = {}) =>
  [
    claimRow.ownershipTypeCode,
    claimRow.facilityTypeCode,
    claimRow.cateringStatusCode,
  ].filter(Boolean).join('-')

const _getClaimItDbStructLegacy = () => ({
  accreditations: {
    uid: 'varchar(50)',
    prescriptionLevelID: 'varchar(255)',
    facilityName: 'varchar(255)',
    dateGenerated: 'date',
    expiryDate: 'date',
    isTemporary: 'tinyint(1)',
    meta: 'mediumtext',
    effectiveDate: 'date',
    providerID: 'varchar(255)',
    ccd_agencyCode: 'varchar(255)',
    ccd_regionCode: 'varchar(255)',
    ccd_districtCode: 'varchar(255)',
    ccd_ownershipCode: 'varchar(255)',
    ccd_sequenceNumber: 'varchar(255)',
    ccd_facilityTypeCode: 'varchar(255)',
    ccd_prescriptionLevelCode: 'varchar(255)',
    ccd_cateringStatusCode: 'varchar(255)',
    ccd_effectiveDate: 'date',
    facilityTypeCode: 'varchar(255)',
    ownershipTypeCode: 'varchar(255)',
    cateringStatusCode: 'varchar(255)',
  },
  attachmentdata: {
    _data_id: 'int(11)',
    _attach_id: 'varchar(40)',
    data: 'longblob',
  },
  attachments: {
    attach_id: 'varchar(40)',
    _claim_id: 'varchar(60)',
    type: 'varchar(255)',
    fileType: 'varchar(255)',
    comments: 'varchar(255)',
  },
  attendanceentries: {
    _entry_id: 'int(11)',
    _claim_id: 'varchar(60)',
    claimType: 'varchar(255)',
    attdate: 'date',
    ccc: 'varchar(255)',
  },
  attendances: {
    attdate: 'date',
    ccc: 'varchar(255)',
    expiryDate: 'datetime',
    data: 'longtext',
    claimType: 'varchar(255)',
    memberNo: 'varchar(255)',
    cardSerialNo: 'varchar(255)',
    surname: 'varchar(255)',
    otherNames: 'varchar(255)',
    dateOfBirth: 'date',
    gender: 'varchar(255)',
    hospitalRecNo: 'varchar(255)',
    isDependant: 'tinyint(1)',
    generatedOn: 'datetime',
    generatedByname: 'varchar(255)',
    generatedByuserID: 'varchar(255)',
    generatedByrole: 'varchar(255)',
    addedOn: 'datetime',
    addedByname: 'varchar(255)',
    addedByuserID: 'varchar(255)',
    addedByrole: 'varchar(255)',
    modifiedOn: 'datetime',
    modifiedByname: 'varchar(255)',
    modifiedByuserID: 'varchar(255)',
    modifiedByrole: 'varchar(255)',
  },
  cateringstatuses: {
    description: 'varchar(255)',
    accredCode: 'varchar(4)',
    statusCode: 'varchar(32)',
  },
  claims: {
    guid: 'varchar(60)',
    isException: 'tinyint(1)',
    claimCheckCode: 'varchar(255)',
    preAuthorizationCodes: 'varchar(255)',
    physicianID: 'varchar(255)',
    specialtyAttended: 'varchar(6)',
    totalCost: 'decimal(10,2)',
    procCost: 'decimal(10,2)',
    diagCost: 'decimal(10,2)',
    inveCost: 'decimal(10,2)',
    medCost: 'decimal(10,2)',
    principalGDRG: 'varchar(255)',
    alternativeGDRG: 'varchar(255)',
    autoSummaryGDRG: 'varchar(255)',
    autoSummaryCost: 'decimal(10,2)',
    memberAge: 'decimal(10,2)',
    memberAgeGroup: 'varchar(1)',
    isImported: 'tinyint(1)',
    refID: 'varchar(255)',
    medVersion: 'varchar(255)',
    servVersion: 'varchar(255)',
    policyVersion: 'varchar(255)',
    isDirty: 'tinyint(1)',
    status: 'varchar(255)',
    submissionTime: 'datetime',
    extraData: 'longtext',
    addedOn: 'datetime',
    addedByname: 'varchar(255)',
    addedByuserID: 'varchar(255)',
    addedByrole: 'varchar(255)',
    modifiedOn: 'datetime',
    modifiedByname: 'varchar(255)',
    modifiedByuserID: 'varchar(255)',
    modifiedByrole: 'varchar(255)',
    signedOn: 'datetime',
    signedByname: 'varchar(255)',
    signedByuserID: 'varchar(255)',
    signedByrole: 'varchar(255)',
    memberNo: 'varchar(255)',
    cardSerialNo: 'varchar(255)',
    surname: 'varchar(255)',
    otherNames: 'varchar(255)',
    dateOfBirth: 'date',
    gender: 'varchar(255)',
    hospitalRecNo: 'varchar(255)',
    isDependant: 'tinyint(1)',
    prescriptionLevelID: 'varchar(255)',
    credentialCode: 'varchar(255)',
    accred_effectiveDate: 'date',
    accred_providerID: 'varchar(255)',
    accred_ccd_agencyCode: 'varchar(255)',
    accred_ccd_regionCode: 'varchar(255)',
    accred_ccd_districtCode: 'varchar(255)',
    accred_ccd_ownershipCode: 'varchar(255)',
    accred_ccd_sequenceNumber: 'varchar(255)',
    accred_ccd_facilityTypeCode: 'varchar(255)',
    accred_ccd_prescriptionLevelCode: 'varchar(255)',
    accred_ccd_cateringStatusCode: 'varchar(255)',
    accred_ccd_effectiveDate: 'date',
    facilityTypeCode: 'varchar(255)',
    ownershipTypeCode: 'varchar(255)',
    cateringStatusCode: 'varchar(255)',
    refclaimCheckCode: 'varchar(255)',
    reffacilityID: 'varchar(255)',
    reffacilityName: 'varchar(255)',
    minDOSP: 'date',
    maxDOSP: 'date',
    serviceProvisionDates: 'varchar(750)',
    specialtiesAttended: 'varchar(750)',
    durationOfSpell: 'int(11)',
    typeOfService: 'varchar(255)',
    isUnbundled: 'varchar(255)',
    includesPharmacy: 'varchar(255)',
    typeOfAttendance: 'varchar(255)',
    serviceOutcome: 'varchar(255)',
    claimType: 'varchar(255)',
  },
  comments: {
    _entry_id: 'int(11)',
    _claim_id: 'varchar(60)',
    comment: 'mediumtext',
    createdOn: 'datetime',
    createdByname: 'varchar(255)',
    createdByuserID: 'varchar(255)',
    createdByrole: 'varchar(255)',
  },
  contracts: {
    scheme: 'varchar(255)',
    facilityName: 'varchar(255)',
    dateGenerated: 'date',
    expiryDate: 'date',
    isTemporary: 'tinyint(1)',
    data: 'longtext',
    meta: 'mediumtext',
    effectiveDate: 'date',
    providerID: 'varchar(255)',
    contractCode: 'varchar(255)',
  },
  diseases: {
    _id: 'int(11)',
    icd10: 'varchar(255)',
    gender: 'varchar(255)',
    ageGroup: 'varchar(255)',
    sanitizedDescription: 'varchar(255)',
    description: 'varchar(255)',
  },
  doctrine_migration_versions: {
    version: 'varchar(1024)',
    executed_at: 'datetime',
    execution_time: 'int(11)',
  },
  facilitytypes: {
    description: 'varchar(255)',
    accredCode: 'varchar(4)',
    typeCode: 'varchar(32)',
  },
  gdrgs: {
    code: 'varchar(255)',
    description: 'varchar(255)',
    MDCCode: 'varchar(255)',
    GDRGNo: 'varchar(255)',
    split: 'varchar(255)',
    prefix: 'varchar(255)',
    suffix: 'varchar(255)',
  },
  gdrgs_icd10s: {
    code: 'varchar(255)',
    icd10: 'varchar(255)',
  },
  icd10s: {
    icd10: 'varchar(255)',
    description: 'varchar(255)',
  },
  mdcs: {
    code: 'varchar(255)',
    description: 'varchar(255)',
  },
  medicineclasses: {
    _entry_id: 'int(11)',
    _med_code: 'varchar(255)',
    major: 'varchar(255)',
    minor: 'varchar(255)',
  },
  medicineentries: {
    _entry_id: 'int(11)',
    _claim_id: 'varchar(60)',
    medicineCode: 'varchar(255)',
    serviceDate: 'date',
    cost: 'decimal(10,4)',
    qty: 'varchar(255)',
    dispensedQty: 'varchar(255)',
    dispensaryUnit: 'varchar(150)',
    extraDirections: 'varchar(255)',
    unparsed: 'varchar(255)',
    dose_value: 'decimal(10,2)',
    dose_unit: 'varchar(255)',
    frequency_value: 'decimal(10,2)',
    frequency_unit: 'varchar(255)',
    frequency_desc: 'varchar(255)',
    duration_value: 'decimal(10,2)',
    duration_unit: 'varchar(255)',
    duration_desc: 'varchar(255)',
  },
  medicineprices: {
    uid: 'varchar(255)',
    price: 'decimal(10,2)',
    pricingUnit: 'varchar(255)',
    maxDosage: 'decimal(10,0)',
    flags: 'varchar(750)',
    prescriptionUnits: 'varchar(750)',
    dispensaryUnits: 'varchar(750)',
    buildVersion: 'varchar(255)',
    effectiveDate: 'date',
    prescriptionLevelCode: 'varchar(255)',
    medicineCode: 'varchar(255)',
  },
  medicines: {
    code: 'varchar(255)',
    description: 'varchar(255)',
  },
  ownerships: {
    description: 'varchar(255)',
    accredCode: 'varchar(4)',
    ownershipCode: 'varchar(32)',
  },
  policies: {
    uid: 'varchar(40)',
    description: 'varchar(255)',
    buildVersion: 'varchar(255)',
    effectiveDate: 'date',
    type: 'varchar(32)',
  },
  policyrules: {
    _id: 'int(11)',
    _policy_id: 'varchar(40)',
    position: 'int(11)',
    name: 'varchar(255)',
    outcome: 'varchar(255)',
    version: 'varchar(255)',
    runAt: 'varchar(255)',
  },
  prescribersfordays: {
    _id: 'int(11)',
    day: 'date',
    name: 'varchar(250)',
    role: 'varchar(32)',
  },
  prescriptionlevels: {
    rank: 'decimal(6,1)',
    description: 'varchar(255)',
    levelCode: 'varchar(4)',
  },
  providerlevels: {
    uid: 'varchar(32)',
    description: 'varchar(255)',
    facilityTypeCode: 'varchar(255)',
    ownershipTypeCode: 'varchar(255)',
    cateringStatusCode: 'varchar(255)',
  },
  rules: {
    uid: 'varchar(120)',
    codeScript: 'longtext',
    scope: 'varchar(255)',
    description: 'longtext',
    category: 'varchar(255)',
    name: 'varchar(255)',
    outcome: 'varchar(255)',
    version: 'varchar(255)',
    runAt: 'varchar(255)',
  },
  serviceentries: {
    _entry_id: 'int(11)',
    _claim_id: 'varchar(60)',
    gdrgCode: 'varchar(255)',
    cost: 'decimal(10,4)',
    entryType: 'varchar(255)',
    serviceDate: 'date',
    icd10: 'varchar(255)',
    description: 'varchar(255)',
    suggestedICD10: 'varchar(255)',
  },
  servicetariffs: {
    uid: 'varchar(255)',
    cost: 'decimal(10,2)',
    flags: 'varchar(750)',
    buildVersion: 'varchar(255)',
    effectiveDate: 'date',
    facilityTypeCode: 'varchar(255)',
    ownershipTypeCode: 'varchar(255)',
    cateringStatusCode: 'varchar(255)',
    MDCCode: 'varchar(255)',
    GDRGNo: 'varchar(255)',
    split: 'varchar(255)',
    prefix: 'varchar(255)',
    suffix: 'varchar(255)',
  },
  summaryitems: {
    _entry_id: 'int(11)',
    _claim_id: 'varchar(60)',
    type: 'varchar(255)',
    ordinal: 'int(11)',
    description: 'varchar(255)',
    amount: 'decimal(10,4)',
  },
  systemupdates: {
    uid: 'varchar(32)',
    installDate: 'date',
    hash: 'varchar(32)',
    buildVersion: 'varchar(255)',
    updateType: 'varchar(255)',
    updateVersion: 'varchar(255)',
  },
  users: {
    username: 'varchar(32)',
    name: 'varchar(250)',
    role: 'varchar(32)',
    password: 'varchar(255)',
    status: 'varchar(1)',
    officesanitizedName: 'varchar(255)',
    officename: 'varchar(255)',
  },
  validation_results: {
    _id: 'int(11)',
    _validation_id: 'varchar(60)',
    ruleID: 'varchar(255)',
    info: 'varchar(255)',
    entryID: 'varchar(255)',
  },
  validation_zclaims: {
    _id: 'int(11)',
    _validation_id: 'varchar(60)',
    serializedClaim: 'longblob',
    isCompressed: 'tinyint(1)',
  },
  validations: {
    _id: 'varchar(60)',
    s_id: 'int(11)',
    claimID: 'varchar(255)',
    policyID: 'varchar(255)',
    runTime: 'datetime',
    outcome: 'varchar(255)',
    isSavedClaim: 'tinyint(1)',
    memberNo: 'varchar(255)',
    firstDOSP: 'date',
    lastDOSP: 'date',
    runOn: 'datetime',
    runByname: 'varchar(255)',
    runByuserID: 'varchar(255)',
    runByrole: 'varchar(255)',
  },
})

const getClaimItAccreditationRows = (payload, rows) => {
  const credentialCode = getClaimItCredentialCode(payload)
  if (!credentialCode) return []

  const claimRow = rows.claims[0] || {}
  const effectiveDate = getClaimItEffectiveDate(credentialCode)
  return [{
    accred_effectiveDate: effectiveDate,
    accred_providerID: getClaimItProviderCode(payload),
    facilityTypeCode: claimRow.facilityTypeCode || getClaimItFacilityType(payload),
    ownershipTypeCode: claimRow.ownershipTypeCode || 'PVT',
    cateringStatusCode: claimRow.cateringStatusCode || 'CE',
    prescriptionLevelID: claimRow.prescriptionLevelID || getClaimItPrescriptionLevel(payload),
    facilityName: normalizeText(payload.facilityName) || 'Facility',
    dateGenerated: getNhiaAccreditationDateGenerated(payload),
    expiryDate: getNhiaAccreditationExpiryDate(payload) || null,
    credentialCode,
  }]
}

export const getClaimItCredentialUsageRows = (credentialCode, claims = []) => {
  if (!credentialCode || !claims.length) return []
  const minimumDates = claims.map((claim) => claim.minDOSP).filter(Boolean).sort()
  const maximumDates = claims.map((claim) => claim.maxDOSP).filter(Boolean).sort()
  return [{
    credentialCode,
    minDOSP: minimumDates[0] || '',
    maxDOSP: maximumDates.at(-1) || '',
  }]
}

const CLAIM_IT_PARTIAL_EXPORT_TABLES = [
  'claims',
  'serviceentries',
  'medicineentries',
  'summaryitems',
  'attachmentdata',
  'attachments',
  'comments',
  'validations',
  'validation_results',
  'validation_zclaims',
  'prescribersfordays',
]

// Validation and prescriber-for-day sections stay populated: the relational/bridge payload and
// the previously imported HealthFlow exports carry them, and May's empty tables are not a reason to drop them.
const CLAIM_IT_REQUIRED_ROW_TABLES = new Set(['claims', 'validations', 'validation_zclaims'])

const uniqueClaimItRows = (rows, getKey) => {
  const seen = new Set()
  return rows.filter((row) => {
    const key = getKey(row)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const sumClaimItRows = (rows, claimId) =>
  rows
    .filter((row) => row._claim_id === claimId)
    .reduce((sum, row) => sum + Number(row.cost || row.amount || 0), 0)

// The genuine May artifact is the only verified structural reference. Build the
// schema section from its sanitized contract so unverified June-only columns do
// not leak into generated imports.
const getClaimItDbStruct = () => Object.fromEntries(
  Object.entries(mayReference.schema).map(([table, columns]) => [table, { ...columns }]),
)

const getClaimItPrescriberRows = (rows) =>
  uniqueClaimItRows(
    rows.claims
      .filter((claim) => normalizeText(claim.physicianID))
      .map((claim, index) => ({
        _id: String((index + 1) * 70000 + 1),
        day: claim.minDOSP,
        name: claim.physicianID,
        role: 'Prescriber',
      })),
    (row) => `${row.day}:${row.name}`
  )

const createClaimItDiagnostic = (level, code, message, details = {}) => ({
  level,
  code,
  message,
  details,
})

const validateClaimItRelationalBundleData = (data, { strict = true } = {}) => {
  const diagnostics = []
  const dbStruct = data._dbstruct || {}
  const claimIds = new Set((data.claims || []).map((claim) => claim.guid))
  const attachmentIds = new Set((data.attachments || []).map((attachment) => attachment.attach_id))
  const validationIds = new Set((data.validations || []).map((validation) => validation._id))
  const tableCounts = Object.fromEntries(Object.entries(data).map(([table, value]) => [table, Array.isArray(value) ? value.length : null]))

  CLAIM_IT_PARTIAL_EXPORT_TABLES.forEach((table) => {
    if (!Array.isArray(data[table])) {
      diagnostics.push(createClaimItDiagnostic('error', 'missing_table', `Missing CLAIM-it table: ${table}`, { table }))
    } else if (CLAIM_IT_REQUIRED_ROW_TABLES.has(table) && !data[table].length) {
      diagnostics.push(createClaimItDiagnostic('warning', 'empty_table', `CLAIM-it table has no rows: ${table}`, { table }))
    }
    if (!dbStruct[table]) {
      diagnostics.push(createClaimItDiagnostic('error', 'schema_mismatch', `Missing _dbstruct entry for ${table}`, { table }))
    }
  })

  if (!normalizeText(data._meta?.providerLevel)) {
    diagnostics.push(createClaimItDiagnostic('error', 'empty_provider_level', 'CLAIM-it providerLevel cannot be empty.'))
  }
  if (!normalizeText(data._meta?.providerID) || !normalizeText(data._meta?.credentialCode)) {
    diagnostics.push(createClaimItDiagnostic('error', 'invalid_facility_mapping', 'CLAIM-it providerID and credentialCode are required.'))
  }
  if (!Array.isArray(data._meta?.accreditations) || !data._meta.accreditations.length) {
    diagnostics.push(createClaimItDiagnostic('error', 'missing_accreditation', 'CLAIM-it accreditation metadata is required.'))
  }

  ;(data.claims || []).forEach((claim) => {
    const lineTotal = sumClaimItRows(data.medicineentries || [], claim.guid) + sumClaimItRows(data.serviceentries || [], claim.guid)
    const summaryTotal = sumClaimItRows(data.summaryitems || [], claim.guid)
    const claimTotal = Number(claim.totalCost || 0)
    if (Math.abs(claimTotal - lineTotal) > 0.01 || Math.abs(claimTotal - summaryTotal) > 0.01) {
      diagnostics.push(createClaimItDiagnostic('error', 'invalid_totals', 'Claim totals do not match line and summary totals.', {
        claimID: claim.guid,
        claimTotal,
        lineTotal,
        summaryTotal,
      }))
    }
  })

  ;['medicineentries', 'serviceentries', 'summaryitems', 'attachments'].forEach((table) => {
    ;(data[table] || []).forEach((row) => {
      if (!claimIds.has(row._claim_id)) {
        diagnostics.push(createClaimItDiagnostic('error', 'orphaned_claim_reference', `${table} references a missing claim.`, {
          table,
          id: row._entry_id || row.attach_id,
          claimID: row._claim_id,
        }))
      }
    })
  })

  ;(data.attachmentdata || []).forEach((row) => {
    const attachment = (data.attachments || []).find((item) => item.attach_id === row._attach_id)
    if (!attachmentIds.has(row._attach_id)) {
      diagnostics.push(createClaimItDiagnostic('error', 'orphaned_attachment_reference', 'attachmentdata references a missing attachment.', {
        dataID: row._data_id,
        attachmentID: row._attach_id,
      }))
    }
    if (!(row.data instanceof Uint8Array) || row.data.length === 0) {
      diagnostics.push(createClaimItDiagnostic('error', 'missing_attachment_data', 'attachmentdata.data is missing or empty.', {
        dataID: row._data_id,
        attachmentID: row._attach_id,
      }))
    }
    if (attachment && normalizeText(attachment.fileType).toLowerCase() !== CLAIMIT_ATTACHMENT_FILE_TYPE) {
      diagnostics.push(createClaimItDiagnostic('error', 'invalid_attachment_file_type', 'CLAIM-it attachment fileType must be pdf.', {
        dataID: row._data_id,
        attachmentID: row._attach_id,
        fileType: attachment.fileType,
        claimitAttachmentOutputType: CLAIMIT_ATTACHMENT_FILE_TYPE,
      }))
    }
    if (row.data instanceof Uint8Array && row.data.length) {
      const embeddedPdfDetected = bytesStartWithPdfHeader(row.data)
      const embeddedJpegDetected = bytesStartWithJpegHeader(row.data)
      const embeddedDeflateDetected = row.data[0] === 0x78
      if ((!embeddedPdfDetected && !embeddedDeflateDetected) || embeddedJpegDetected) {
        diagnostics.push(createClaimItDiagnostic('error', 'invalid_attachment_binary', 'CLAIM-it attachment content must be PDF binary, not the original image file.', {
          dataID: row._data_id,
          attachmentID: row._attach_id,
          claimitAttachmentOutputType: CLAIMIT_ATTACHMENT_FILE_TYPE,
          embeddedPdfDetected,
          embeddedJpegDetected,
          embeddedDeflateDetected,
        }))
      }
    }
  })

  ;(data.validations || []).forEach((row) => {
    if (!claimIds.has(row.claimID)) {
      diagnostics.push(createClaimItDiagnostic('error', 'orphaned_validation_claim', 'validation references a missing claim.', {
        validationID: row._id,
        claimID: row.claimID,
      }))
    }
  })

  ;['validation_results', 'validation_zclaims'].forEach((table) => {
    ;(data[table] || []).forEach((row) => {
      if (!validationIds.has(row._validation_id)) {
        diagnostics.push(createClaimItDiagnostic('error', 'orphaned_validation_reference', `${table} references a missing validation.`, {
          table,
          validationID: row._validation_id,
        }))
      }
      if (table === 'validation_zclaims' && !(row.serializedClaim instanceof Uint8Array) && !row.serializedClaim) {
        diagnostics.push(createClaimItDiagnostic('error', 'missing_serialized_claim', 'validation_zclaims.serializedClaim is missing.', {
          validationID: row._validation_id,
        }))
      }
    })
  })

  const errors = diagnostics.filter((diagnostic) => diagnostic.level === 'error')
  if (strict && errors.length) {
    const message = errors.slice(0, 5).map((diagnostic) => diagnostic.message).join('; ')
    throw new Error(`Strict CLAIM-it export validation failed: ${message}`)
  }
  return { diagnostics, tableCounts, ...getClaimItAttachmentExportDiagnostic(data, data._attachmentDiagnostics || []) }
}

const getClaimItAttachmentExportDiagnostic = (data = {}, attachmentDiagnostics = []) => {
  const attachmentDataRows = data.attachmentdata || []
  const attachmentRows = data.attachments || []
  const hasAttachments = attachmentDataRows.length > 0
  const allFileTypesPdf = attachmentRows.every((attachment) =>
    normalizeText(attachment.fileType).toLowerCase() === CLAIMIT_ATTACHMENT_FILE_TYPE
  )
  const embeddedPdfDetected = attachmentDiagnostics.length
    ? attachmentDiagnostics.every((diagnostic) => diagnostic.attachmentDecodedStartsWithPdf)
    : hasAttachments && attachmentDataRows.every((row) => row.data instanceof Uint8Array && bytesStartWithPdfHeader(row.data))
  const embeddedJpegDetected = attachmentDataRows.some((row) =>
    row.data instanceof Uint8Array && bytesStartWithJpegHeader(row.data)
  )
  const firstDiagnostic = attachmentDiagnostics[0] || {}

  return {
    claimitAttachmentOutputType: allFileTypesPdf ? CLAIMIT_ATTACHMENT_FILE_TYPE : 'invalid',
    embeddedPdfDetected,
    embeddedPdfHeaderDetected: Boolean(firstDiagnostic.embeddedPdfHeaderDetected || embeddedPdfDetected),
    embeddedJpegDetected,
    attachmentBase64Length: firstDiagnostic.attachmentBase64Length || 0,
    attachmentDecodedStartsWithPdf: Boolean(firstDiagnostic.attachmentDecodedStartsWithPdf || embeddedPdfDetected),
    attachmentMimeType: firstDiagnostic.attachmentMimeType || CLAIMIT_ATTACHMENT_MIME_TYPE,
    attachmentFileType: firstDiagnostic.attachmentFileType || CLAIMIT_ATTACHMENT_FILE_TYPE,
  }
}

const logClaimItExportDiagnostics = ({
  diagnostics,
  tableCounts,
  claimitAttachmentOutputType = CLAIMIT_ATTACHMENT_FILE_TYPE,
  embeddedPdfDetected = false,
  embeddedPdfHeaderDetected = false,
  embeddedJpegDetected = false,
  attachmentBase64Length = 0,
  attachmentDecodedStartsWithPdf = false,
  attachmentMimeType = CLAIMIT_ATTACHMENT_MIME_TYPE,
  attachmentFileType = CLAIMIT_ATTACHMENT_FILE_TYPE,
}) => {
  const errors = diagnostics.filter((diagnostic) => diagnostic.level === 'error')
  const warnings = diagnostics.filter((diagnostic) => diagnostic.level === 'warning')
  const payload = {
    tableCounts,
    claimitAttachmentOutputType,
    embeddedPdfDetected,
    embeddedPdfHeaderDetected,
    embeddedJpegDetected,
    attachmentBase64Length,
    attachmentDecodedStartsWithPdf,
    attachmentMimeType,
    attachmentFileType,
    errors: errors.map((diagnostic) => ({ code: diagnostic.code, message: diagnostic.message, details: diagnostic.details })),
    warnings: warnings.map((diagnostic) => ({ code: diagnostic.code, message: diagnostic.message, details: diagnostic.details })),
  }
  if (errors.length) {
    console.error('[CLAIM-it export diagnostics]', payload)
  } else if (warnings.length) {
    console.warn('[CLAIM-it export diagnostics]', payload)
  } else {
    console.info('[CLAIM-it export diagnostics]', payload)
  }
}
// ✅ FINAL CLAIMIT RELATIONAL FIX END
// ✅ CLAIMIT SAVE FIX END

const isValidIsoDate = (value) => {
  const text = normalizeText(value)
  if (!ISO_DATE_RE.test(text)) return false
  const date = new Date(`${text}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text
}

const getMonthEndDate = (yearMonth) => {
  const [year, month] = yearMonth.split('-').map(Number)
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
}

export const getNhisClaimExportDate = (claim = {}) =>
  toNhisDateKey(
    claim.service_date_from ||
    claim.serviceDate ||
    claim.service_date ||
    claim.created_at ||
    claim.createdAt
  )

export const nhisClaimMatchesExportPeriod = (claim = {}, period) => {
  const serviceDate = getNhisClaimExportDate(claim)
  return Boolean(serviceDate && serviceDate >= period.fromDate && serviceDate <= period.toDate)
}

const normalizeClaimMedicineForExport = (medicine = {}) => ({
  code: normalizeText(medicine.drug_code),
  description: normalizeText(medicine.description),
  unit: normalizeText(medicine.unit) || 'unit',
  unitPrice: Number(medicine.unit_price || 0),
  quantity: Number(medicine.dispensed_qty || 0),
  dispensaryDate: toClaimItDate(medicine.dispensary_date),
  dose: normalizeText(medicine.dose),
  frequency: normalizeText(medicine.frequency),
  duration: normalizeText(medicine.duration),
  totalAmount: Number(medicine.total_amount || 0),
  // ✅ NHIS PHARMACY LEVEL PATCH START
  medicineAccessLevel: normalizeMedicineAccessLevel(medicine.medicine_access_level),
  requiredPharmacyLevel: normalizePharmacyLevel(medicine.required_pharmacy_level),
  // ✅ NHIS PHARMACY LEVEL PATCH END
})

const normalizeClaimServiceForExport = (service = {}) => ({
  code: normalizeText(service.gdrg_code),
  description: normalizeText(service.description),
  tariffVersion: normalizeText(service.tariff_version) || NHIA_TARIFF_VERSION,
  facilityGroup: normalizeText(service.facility_group),
  cateringOption: normalizeText(service.catering_option),
  mdc: normalizeText(service.mdc),
  ageBand: normalizeText(service.age_band),
  unitPrice: Number(service.unit_price || 0),
  quantity: Number(service.quantity || 0),
  serviceDate: toClaimItDate(service.service_date),
  totalAmount: Number(service.total_amount || 0),
  sourceFile: normalizeText(service.source_file),
  sourcePage: service.source_page ?? '',
})

const normalizeClaimDiagnosesForExport = (claim = {}, organizationType = 'pharmacy') => {
  if (normalizeOrganizationType(claim.organization_type || organizationType) !== 'hospital') return []
  const details = normalizeDiagnosisDetails(claim.diagnosis_details)
  if (details.length) {
    return details.map((diagnosis) => ({
      code: diagnosis.code || '',
      label: diagnosis.label,
      source: diagnosis.source || '',
      sourceVersion: diagnosis.sourceVersion || '',
    }))
  }
  return splitDiagnoses(claim.diagnosis).map((label) => ({
    code: '',
    label,
    source: 'Custom',
    sourceVersion: '',
  }))
}

const CLAIM_IT_ALPHA_CARD_SERIAL_RE = /^[A-Za-z]{5}[A-Za-z0-9-]*$/
const NHIS_MEMBER_OR_HIN_RE = /^\d+$/

const isClaimItAlphaCardSerial = (value) =>
  CLAIM_IT_ALPHA_CARD_SERIAL_RE.test(normalizeText(value))

const resolveClaimItMemberIdentifiers = (claim = {}) => {
  const rawMemberNo = normalizeNhiaMemberNumber(claim.member_no || claim.memberNo)
  const rawHin = normalizeNhiaMemberNumber(claim.hin)
  const rawCardSerialNo = normalizeNhiaMemberNumber(claim.card_serial_no || claim.cardSerialNo)
  const memberNoIsGhanaCard = isGhanaCardNumber(rawMemberNo)
  const hinIsValid = NHIS_MEMBER_OR_HIN_RE.test(rawHin)
  const memberNoIsNumeric = /^\d+$/.test(rawMemberNo)
  const memberNo = memberNoIsGhanaCard && hinIsValid
    ? rawHin
    : rawMemberNo || (hinIsValid ? rawHin : '')

  let cardSerialNo = ''
  if (isClaimItAlphaCardSerial(rawCardSerialNo)) {
    cardSerialNo = rawCardSerialNo
  }

  return {
    memberNo,
    cardSerialNo,
    rawMemberNo,
    rawHin,
    rawCardSerialNo,
    memberNoIsGhanaCard,
    memberNoIsNumeric,
    hinIsValid,
  }
}

const getClaimItPrescriptionAttachmentForPayload = (claim = {}) => {
  const claimItBase64 = normalizeClaimItAttachmentBase64(claim.claimit_attachment_base64)
  const claimNumber = normalizeText(claim.claim_number)
  if (claimItBase64) {
    return {
      fileName: getSafeClaimItPrescriptionFileName(claimNumber),
      fileType: CLAIMIT_ATTACHMENT_FILE_TYPE,
      mimeType: CLAIMIT_ATTACHMENT_MIME_TYPE,
      sourceMimeType: CLAIMIT_ATTACHMENT_MIME_TYPE,
      fileSize: Math.ceil((claimItBase64.length * 3) / 4),
      base64: claimItBase64,
      storagePath: '',
      url: '',
    }
  }

  const prescriptionFilePath = normalizeText(claim.prescription_file_path)
  const prescriptionFileUrl = normalizeText(claim.prescription_file_url)
  if (!prescriptionFilePath && !prescriptionFileUrl) return null
  if (!prescriptionFileUrl) return null

  const originalFileType = normalizeText(claim.prescription_file_type)
  const originalFileName = normalizeText(claim.prescription_file_name)
  const inferredMimeType = originalFileType ||
    getAttachmentMimeTypeFromPath(originalFileName) ||
    getDataUrlMimeType(prescriptionFileUrl) ||
    getAttachmentMimeTypeFromPath(prescriptionFileUrl) ||
    getAttachmentMimeTypeFromPath(prescriptionFilePath)
  const isOriginalPdf = inferredMimeType.toLowerCase().includes('pdf')
  const sourceMimeType = isOriginalPdf
    ? CLAIMIT_ATTACHMENT_MIME_TYPE
    : inferredMimeType

  return {
    fileName: getSafeClaimItPrescriptionFileName(claimNumber),
    fileType: CLAIMIT_ATTACHMENT_FILE_TYPE,
    mimeType: CLAIMIT_ATTACHMENT_MIME_TYPE,
    sourceMimeType,
    fileSize: normalizePrescriptionFileSize(claim.prescription_file_size) || 0,
    base64: '',
    storagePath: prescriptionFilePath,
    url: prescriptionFileUrl,
  }
}

export const buildNhisClaimItExportPayload = (claims = [], options = {}) => {
  const invalidCccClaims = claims
    .map((claim) => ({
      claim,
      issue: getNhisCcCodeExportIssue(claim?.ccc_no ?? claim?.cccNo ?? claim?.cc_code ?? claim?.ccCode),
    }))
    .filter(({ issue }) => issue)

  if (invalidCccClaims.length) {
    const affectedClaims = invalidCccClaims
      .map(({ claim, issue }) => `${normalizeText(claim?.claim_number || claim?.claimNumber) || 'Unnumbered claim'}: ${issue}`)
      .join(' ')
    throw new Error(`Cannot export NHIS claim${invalidCccClaims.length === 1 ? '' : 's'} without a valid CCC/CC code. ${affectedClaims}`)
  }

  const generatedAt = options.generatedAt || new Date().toISOString()
  const exportPeriod = options.exportPeriod || normalizeNhisExportPeriod({
    ...options,
    generatedAt,
  })
  const organizationType = normalizeOrganizationType(options.organizationType)
  const batchNumber = normalizeText(options.batchNumber) || `HF-NHIS-${exportPeriod.fileTag}-${String(Date.now()).slice(-6)}`
  // ✅ NHIA CONFIG PATCH START
  const facilityType = getNhiaFacilityType({ ...options, organizationType })
  const providerClassLevel = resolveClaimItProviderClassLevel({ ...options, organizationType, facilityType })
  const pharmacyFacilityLevel = resolveClaimItPharmacyFacilityLevel({ ...options, organizationType, facilityType })
  const credentialCode = getClaimItCredentialCode(options)
  // ✅ NHIA CONFIG PATCH END

  const normalizedClaims = claims.map((claim) => {
    const claimOrganizationType = normalizeOrganizationType(claim.organization_type || organizationType)
    const medicines = (claim.nhis_claim_medicines || []).map(normalizeClaimMedicineForExport)
    const tariffServices = (claim.nhis_claim_services || []).map(normalizeClaimServiceForExport)
    const prescriptionAttachment = shouldExportWithoutPrescriptionAttachments(options)
      ? null
      : getClaimItPrescriptionAttachmentForPayload(claim)
    const memberIdentifiers = resolveClaimItMemberIdentifiers(claim)

    return {
      id: normalizeText(claim.id),
      claimNumber: normalizeText(claim.claim_number),
      status: normalizeText(claim.status),
      signedOn: claim.signed_on ?? null,
      signedByname: claim.signed_by_name ?? null,
      signedByuserID: claim.signed_by_user_id ?? null,
      signedByrole: claim.signed_by_role ?? null,
      organizationType: claimOrganizationType,
      ccCode: normalizeNhisCcCode(claim.ccc_no),
      patient: {
        id: normalizeText(claim.patient_id),
        memberNumber: memberIdentifiers.memberNo,
        cardSerialNo: memberIdentifiers.cardSerialNo,
        hin: normalizeText(claim.hin),
        surname: normalizeText(claim.surname),
        otherNames: normalizeText(claim.other_names),
        fullName: `${normalizeText(claim.surname)} ${normalizeText(claim.other_names)}`.trim(),
        folderNumber: normalizeText(claim.folder_no),
        gender: normalizeText(claim.gender),
        dateOfBirth: toClaimItDate(claim.date_of_birth),
        address: claimOrganizationType === 'hospital' ? normalizeText(claim.patient_address) : '',
        childWeightKg: claim.child_weight_kg === null || claim.child_weight_kg === undefined
          ? null
          : Number(claim.child_weight_kg),
      },
      diagnoses: normalizeClaimDiagnosesForExport(claim, claimOrganizationType),
      diagnosis: claimOrganizationType === 'hospital' ? normalizeText(claim.diagnosis) : '',
      service: {
        dateFrom: toClaimItDate(claim.service_date_from),
        dateTo: toClaimItDate(claim.service_date_to || claim.service_date_from),
        prescribingFacility: normalizeText(claim.referring_facility),
        referralCode: normalizeText(claim.referral_code),
        prescriberNameOrId: normalizeText(claim.physician_name),
        preAuthCodes: normalizeText(claim.pre_auth_codes),
      },
      attendanceVerification: [
        claim.nhia_attendance_date,
        claim.nhia_auth_id,
        claim.nhia_new_ccc_status,
        claim.nhia_otac,
        claim.nhia_attendance_verification_status,
      ].some((value) => normalizeText(value))
        ? {
            system: 'NeHFAMS',
            source: normalizeText(claim.nhia_attendance_verification_source) || 'nehfams_manual',
            status: normalizeText(claim.nhia_attendance_verification_status),
            attendanceDate: toClaimItDate(claim.nhia_attendance_date),
            authId: normalizeText(claim.nhia_auth_id),
            authType: normalizeText(claim.nhia_auth_type) || 'NHIS',
            newCcc: normalizeNhiaNewCccStatus(claim.nhia_new_ccc_status),
            otac: normalizeText(claim.nhia_otac),
            cardType: normalizeText(claim.card_type),
            hin: normalizeText(claim.hin),
            ccc: normalizeNhisCcCode(claim.ccc_no),
          }
        : null,
      medicines,
      tariffServices,
      prescriptionAttachment,
      notes: normalizeText(claim.notes),
      totalAmount: Number(claim.total_amount || 0),
    }
  })

  return {
    sourceSystem: 'HealthFlow',
    targetSystem: 'CLAIM-it HMS Toolkit',
    batchNumber,
    facilityName: normalizeText(options.facilityName),
    // ✅ NHIA CONFIG PATCH START
    facilityType,
    pharmacyFacilityLevel,
    providerLevelCode: normalizeText(options.providerLevelCode || options.provider_level_code),
    credentialCode,
    licenseNumber: normalizeText(options.licenseNumber || options.license_number),
    accreditationExpiryDate: getNhiaAccreditationExpiryDate(options),
    accreditationDateGenerated: getNhiaAccreditationDateGenerated(options),
    // ✅ NHIA CONFIG PATCH END
    facilityCode: normalizeText(options.facilityCode),
    providerNumber: normalizeText(options.providerNumber),
    schemeName: normalizeText(options.schemeName) || 'National Health Insurance',
    providerTypeDescription: normalizeText(options.providerTypeDescription || facilityType),
    providerClassLevel,
    claimsOfficerName: normalizeText(options.claimsOfficerName),
    admissionPaymentOption: normalizeText(options.admissionPaymentOption) || 'nhis_pays_admission',
    claimitValidationEnabled: options.claimitValidationEnabled !== false,
    claimsOfficerSignatureUrl: normalizeText(options.claimsOfficerSignatureUrl),
    submitterId: normalizeText(options.submitterId),
    exportActor: options.exportActor || null,
    submissionMonth: exportPeriod.yearMonth,
    exportMode: exportPeriod.mode,
    periodLabel: exportPeriod.label,
    periodFrom: exportPeriod.fromDate,
    periodTo: exportPeriod.toDate,
    organizationType,
    createdAt: generatedAt,
    medVersion: normalizeText(options.medVersion || options.nhiaMedicineTariffVersion) || CLAIM_IT_MEDICINE_PRICE_VERSION,
    serviceVersion: normalizeText(options.serviceVersion) || CLAIM_IT_SERVICE_TARIFF_VERSION,
    policyVersion: normalizeText(options.policyVersion) || CLAIM_IT_POLICY_VERSION,
    // ✅ FINAL CLAIMIT RELATIONAL FIX START
    strictClaimItExportMode: options.strictClaimItExportMode !== false,
    // ✅ FINAL CLAIMIT RELATIONAL FIX END
    claimCount: normalizedClaims.length,
    totalAmount: Number(sumAmounts(normalizedClaims.map((claim) => claim.totalAmount))),
    claims: normalizedClaims,
  }
}

const xmlEscape = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

const toClaimItXmlElementName = (value, fallback = 'item') => {
  const normalized = String(value || '').replace(/[^A-Za-z0-9_.-]/g, '_')
  if (!normalized) return fallback
  return /^[A-Za-z_]/.test(normalized) ? normalized : `_${normalized}`
}

export const deleteNhisClaim = async (id, options = {}) => {
  const role = normalizeText(options.role).toLowerCase()
  const canDeleteNhisClaims =
    ['admin', 'super_admin'].includes(role) || options.canDeleteNhisClaims === true
  if (!canDeleteNhisClaims) {
    throw new Error('You do not have permission to delete NHIS claims.')
  }

  const { data: claim, error } = await supabase.rpc('recycle_nhis_claim', {
    p_claim_id: id,
  })

  if (error) throw error

  return claim
}

export const serveNhisClaimDirect = async (id) => {
  const { data, error } = await supabase.rpc('serve_nhis_claim_direct', {
    p_claim_id: assertRequiredText(id, 'NHIS claim'),
  })
  if (error) throw error
  return data
}

const getClaimItXmlItemName = (name) => {
  const normalized = String(name || '').toLowerCase()
  const names = {
    claims: 'claim',
    claimreferences: 'claimReference',
    medicineentries: 'medicineentry',
    serviceentries: 'serviceentry',
    summaryitems: 'summaryitem',
    attachmentdata: 'attachment',
    attachments: 'attachment',
    comments: 'comment',
    validations: 'validation',
    validation_results: 'validation_result',
    validation_zclaims: 'validation_zclaim',
    prescribersfordays: 'prescriberforday',
  }
  return names[normalized] || 'item'
}

const buildClaimItXmlValue = (name, value, indent = '  ') => {
  const elementName = toClaimItXmlElementName(name)
  if (Array.isArray(value)) {
    return [
      `${indent}<${elementName}>`,
      ...value.map((item) => buildClaimItXmlValue(getClaimItXmlItemName(name), item, `${indent}  `)),
      `${indent}</${elementName}>`,
    ].join('\n')
  }
  if (value && typeof value === 'object') {
    return [
      `${indent}<${elementName}>`,
      ...Object.entries(value).map(([key, nestedValue]) =>
        buildClaimItXmlValue(key, nestedValue, `${indent}  `)
      ),
      `${indent}</${elementName}>`,
    ].join('\n')
  }
  if (value === null || value === undefined) {
    return `${indent}<${elementName} />`
  }
  return `${indent}<${elementName}>${xmlEscape(value)}</${elementName}>`
}

export const buildNhisClaimItDirectXml = (payload) => [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<Claims-Data>',
  ...Object.entries(payload || {}).map(([key, value]) => buildClaimItXmlValue(key, value)),
  '</Claims-Data>',
].join('\n')

export const buildNhisClaimItXml = (payload) => `<?xml version="1.0" encoding="UTF-8"?>
<NhiaClaimBatch>
  <SourceSystem>${xmlEscape(payload.sourceSystem)}</SourceSystem>
  <TargetSystem>${xmlEscape(payload.targetSystem)}</TargetSystem>
  <BatchNumber>${xmlEscape(payload.batchNumber)}</BatchNumber>
  <FacilityCode>${xmlEscape(payload.facilityCode)}</FacilityCode>
  <ProviderNumber>${xmlEscape(payload.providerNumber)}</ProviderNumber>
  <FacilityType>${xmlEscape(payload.facilityType)}</FacilityType>
  <PharmacyFacilityLevel>${xmlEscape(payload.pharmacyFacilityLevel)}</PharmacyFacilityLevel>
  <ProviderLevelCode>${xmlEscape(payload.providerLevelCode)}</ProviderLevelCode>
  <CredentialCode>${xmlEscape(payload.credentialCode)}</CredentialCode>
  <LicenseNumber>${xmlEscape(payload.licenseNumber)}</LicenseNumber>
  <AccreditationExpiryDate>${xmlEscape(payload.accreditationExpiryDate)}</AccreditationExpiryDate>
  <SchemeName>${xmlEscape(payload.schemeName)}</SchemeName>
  <ProviderTypeDescription>${xmlEscape(payload.providerTypeDescription)}</ProviderTypeDescription>
  <ProviderClassLevel>${xmlEscape(payload.providerClassLevel)}</ProviderClassLevel>
  <ClaimsOfficerName>${xmlEscape(payload.claimsOfficerName)}</ClaimsOfficerName>
  <AdmissionPaymentOption>${xmlEscape(payload.admissionPaymentOption)}</AdmissionPaymentOption>
  <ClaimitValidationEnabled>${xmlEscape(payload.claimitValidationEnabled)}</ClaimitValidationEnabled>
  <ClaimsOfficerSignatureUrl>${xmlEscape(payload.claimsOfficerSignatureUrl)}</ClaimsOfficerSignatureUrl>
  <SubmitterId>${xmlEscape(payload.submitterId)}</SubmitterId>
  <SubmissionMonth>${xmlEscape(payload.submissionMonth)}</SubmissionMonth>
  <ExportMode>${xmlEscape(payload.exportMode)}</ExportMode>
  <PeriodLabel>${xmlEscape(payload.periodLabel)}</PeriodLabel>
  <PeriodFrom>${xmlEscape(payload.periodFrom)}</PeriodFrom>
  <PeriodTo>${xmlEscape(payload.periodTo)}</PeriodTo>
  <OrganizationType>${xmlEscape(payload.organizationType)}</OrganizationType>
  <CreatedAt>${xmlEscape(payload.createdAt)}</CreatedAt>
  <ClaimCount>${xmlEscape(payload.claimCount)}</ClaimCount>
  <TotalAmount>${xmlEscape(payload.totalAmount.toFixed(2))}</TotalAmount>
  <Claims>
${payload.claims.map((claim) => `    <Claim>
      <ClaimNumber>${xmlEscape(claim.claimNumber)}</ClaimNumber>
      <Status>${xmlEscape(claim.status)}</Status>
      <OrganizationType>${xmlEscape(claim.organizationType)}</OrganizationType>
      <CcCode>${xmlEscape(claim.ccCode)}</CcCode>
      <Patient>
        <Id>${xmlEscape(claim.patient.id)}</Id>
        <MemberNumber>${xmlEscape(claim.patient.memberNumber)}</MemberNumber>
        <HIN>${xmlEscape(claim.patient.hin)}</HIN>
        <Surname>${xmlEscape(claim.patient.surname)}</Surname>
        <OtherNames>${xmlEscape(claim.patient.otherNames)}</OtherNames>
        <FullName>${xmlEscape(claim.patient.fullName)}</FullName>
        <FolderNumber>${xmlEscape(claim.patient.folderNumber)}</FolderNumber>
        <Gender>${xmlEscape(claim.patient.gender)}</Gender>
        <DateOfBirth>${xmlEscape(claim.patient.dateOfBirth)}</DateOfBirth>
        <Address>${xmlEscape(claim.patient.address)}</Address>
        <ChildWeightKg>${xmlEscape(claim.patient.childWeightKg ?? '')}</ChildWeightKg>
      </Patient>
      <Diagnosis>${xmlEscape(claim.diagnosis)}</Diagnosis>
      <Diagnoses>
${claim.diagnoses.map((diagnosis) => `        <DiagnosisItem>
          <Code>${xmlEscape(diagnosis.code)}</Code>
          <Label>${xmlEscape(diagnosis.label)}</Label>
          <Source>${xmlEscape(diagnosis.source)}</Source>
          <SourceVersion>${xmlEscape(diagnosis.sourceVersion)}</SourceVersion>
        </DiagnosisItem>`).join('\n')}
      </Diagnoses>
      <Service>
        <DateFrom>${xmlEscape(claim.service.dateFrom)}</DateFrom>
        <DateTo>${xmlEscape(claim.service.dateTo)}</DateTo>
        <PrescribingFacility>${xmlEscape(claim.service.prescribingFacility)}</PrescribingFacility>
        <ReferralCode>${xmlEscape(claim.service.referralCode)}</ReferralCode>
        <PrescriberNameOrId>${xmlEscape(claim.service.prescriberNameOrId)}</PrescriberNameOrId>
        <PreAuthCodes>${xmlEscape(claim.service.preAuthCodes)}</PreAuthCodes>
      </Service>
      <Medicines>
${claim.medicines.map((medicine) => `        <Medicine>
          <Code>${xmlEscape(medicine.code)}</Code>
          <Description>${xmlEscape(medicine.description)}</Description>
          <Unit>${xmlEscape(medicine.unit)}</Unit>
          <UnitPrice>${xmlEscape(medicine.unitPrice.toFixed(2))}</UnitPrice>
          <Quantity>${xmlEscape(medicine.quantity)}</Quantity>
          <DispensaryDate>${xmlEscape(medicine.dispensaryDate)}</DispensaryDate>
          <Dose>${xmlEscape(medicine.dose)}</Dose>
          <Frequency>${xmlEscape(medicine.frequency)}</Frequency>
          <Duration>${xmlEscape(medicine.duration)}</Duration>
          <TotalAmount>${xmlEscape(medicine.totalAmount.toFixed(2))}</TotalAmount>
        </Medicine>`).join('\n')}
      </Medicines>
      <TariffServices>
${claim.tariffServices.map((service) => `        <TariffService>
          <Code>${xmlEscape(service.code)}</Code>
          <Description>${xmlEscape(service.description)}</Description>
          <TariffVersion>${xmlEscape(service.tariffVersion)}</TariffVersion>
          <FacilityGroup>${xmlEscape(service.facilityGroup)}</FacilityGroup>
          <CateringOption>${xmlEscape(service.cateringOption)}</CateringOption>
          <Mdc>${xmlEscape(service.mdc)}</Mdc>
          <AgeBand>${xmlEscape(service.ageBand)}</AgeBand>
          <UnitPrice>${xmlEscape(service.unitPrice.toFixed(2))}</UnitPrice>
          <Quantity>${xmlEscape(service.quantity)}</Quantity>
          <ServiceDate>${xmlEscape(service.serviceDate)}</ServiceDate>
          <TotalAmount>${xmlEscape(service.totalAmount.toFixed(2))}</TotalAmount>
          <SourceFile>${xmlEscape(service.sourceFile)}</SourceFile>
          <SourcePage>${xmlEscape(service.sourcePage)}</SourcePage>
        </TariffService>`).join('\n')}
      </TariffServices>
      <PrescriptionAttachment>
        <FileName>${xmlEscape(claim.prescriptionAttachment?.fileName || '')}</FileName>
        <FileType>${xmlEscape(claim.prescriptionAttachment?.fileType || '')}</FileType>
        <FileSize>${xmlEscape(claim.prescriptionAttachment?.fileSize || '')}</FileSize>
        <StoragePath>${xmlEscape(claim.prescriptionAttachment?.storagePath || '')}</StoragePath>
        <Url>${xmlEscape(claim.prescriptionAttachment?.url || '')}</Url>
      </PrescriptionAttachment>
      <Notes>${xmlEscape(claim.notes)}</Notes>
      <TotalAmount>${xmlEscape(claim.totalAmount.toFixed(2))}</TotalAmount>
    </Claim>`).join('\n')}
  </Claims>
</NhiaClaimBatch>
`

const PHP_TEXT_ENCODER = new TextEncoder()

const encodePhpAscii = (value) => PHP_TEXT_ENCODER.encode(value)

const concatPhpBytes = (parts) => {
  const totalLength = parts.reduce((sum, part) => sum + part.length, 0)
  const output = new Uint8Array(totalLength)
  let offset = 0
  parts.forEach((part) => {
    output.set(part, offset)
    offset += part.length
  })
  return output
}

// Serializes into a flat list of byte chunks and joins them once at the end. The previous
// implementation concatenated at every nesting level, copying every attachment several times
// (bundle -> table -> row -> value), which multiplied peak browser memory. Output is byte-identical.
const PHP_WRITER_SCRATCH_BYTES = 1 << 20
const PHP_WRITER_INLINE_LIMIT = 1 << 16

const createPhpByteWriter = () => {
  const chunks = []
  let scratch = new Uint8Array(PHP_WRITER_SCRATCH_BYTES)
  let used = 0
  const flush = () => {
    if (!used) return
    chunks.push(scratch.subarray(0, used))
    scratch = new Uint8Array(PHP_WRITER_SCRATCH_BYTES)
    used = 0
  }
  const write = (bytes) => {
    if (bytes.length >= PHP_WRITER_INLINE_LIMIT) {
      flush()
      chunks.push(bytes) // large payloads (attachments) are referenced, not copied
      return
    }
    if (used + bytes.length > scratch.length) flush()
    scratch.set(bytes, used)
    used += bytes.length
  }
  return {
    write,
    writeAscii: (value) => write(encodePhpAscii(value)),
    finish: () => {
      flush()
      return concatPhpBytes(chunks)
    },
  }
}

const writePhpRawString = (writer, bytes) => {
  writer.writeAscii(`s:${bytes.length}:"`)
  writer.write(bytes)
  writer.writeAscii('";')
}

const writePhpKey = (writer, key) => {
  if (Number.isInteger(key)) writer.writeAscii(`i:${key};`)
  else writePhpRawString(writer, PHP_TEXT_ENCODER.encode(String(key)))
}

const writePhpValue = (writer, value) => {
  if (value === null || value === undefined) return writer.writeAscii('N;')
  if (value instanceof Uint8Array) return writePhpRawString(writer, value)
  if (typeof value === 'boolean') return writer.writeAscii(`b:${value ? 1 : 0};`)
  if (typeof value === 'number') {
    return writer.writeAscii(Number.isInteger(value) ? `i:${value};` : `d:${Number.isFinite(value) ? value : 0};`)
  }
  if (typeof value === 'string') return writePhpRawString(writer, PHP_TEXT_ENCODER.encode(value))
  if (Array.isArray(value)) {
    writer.writeAscii(`a:${value.length}:{`)
    value.forEach((item, index) => {
      writePhpKey(writer, index)
      writePhpValue(writer, item)
    })
    return writer.writeAscii('}')
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value)
    writer.writeAscii(`a:${entries.length}:{`)
    entries.forEach(([key, item]) => {
      writePhpKey(writer, key)
      writePhpValue(writer, item)
    })
    return writer.writeAscii('}')
  }
  return writePhpValue(writer, String(value))
}

const phpSerializeBytes = (value) => {
  const writer = createPhpByteWriter()
  writePhpValue(writer, value)
  return writer.finish()
}

const deflateClaimItPayload = async (serializedPayload) => {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('This browser cannot create CLAIM-it CXF files. Use a current Chrome or Edge browser, or export XML instead.')
  }

  const stream = new Response(serializedPayload).body.pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

const toClaimItNumericValue = (value) => {
  const number = Number(value || 0)
  return Number.isFinite(number) ? number : 0
}

const toClaimItIntegerValue = (value) => {
  const number = Number(value || 0)
  return Number.isFinite(number) ? Math.round(number) : 0
}

const toClaimItCompactNumberText = (value) => {
  const text = normalizeText(value)
  const number = Number(text)
  return Number.isFinite(number) ? String(number) : text
}

const parseClaimItJson = (value, fallback) => {
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

const toClaimItAttachmentFileType = (attachment = {}) => {
  const fileType = normalizeText(attachment.fileType).toLowerCase()
  const fileName = normalizeText(attachment.fileName).toLowerCase()
  if (fileType.includes('pdf') || fileName.endsWith('.pdf')) return 'pdf'
  return 'pdf'
}

const CLAIMIT_ATTACHMENT_FETCH_TIMEOUT_MS = 20000

const fetchClaimItAttachmentBytes = async (attachment = {}) => {
  const sourceUrl = normalizeText(attachment.url)
  if (!sourceUrl) {
    throw new Error('CLAIM-it CXF export cannot include a prescription attachment without a readable file URL.')
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timeoutId = controller
    ? setTimeout(() => controller.abort(), CLAIMIT_ATTACHMENT_FETCH_TIMEOUT_MS)
    : null

  try {
    const response = await fetch(sourceUrl, controller ? { signal: controller.signal } : undefined)
    if (!response.ok) {
      const error = Object.assign(new Error(`HTTP ${response.status}`), {
        isTransientClaimItAttachmentFailure: response.status >= 500,
      })
      // A 5xx is the storage provider's own transient failure. A 4xx (e.g. an
      // expired or malformed signed URL) will not resolve on retry.
      throw error
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!bytes.length) {
      throw new Error('downloaded file is empty')
    }
    return bytes
  } catch (error) {
    const fileName = normalizeText(attachment.fileName) || 'prescription attachment'
    const isTimeout = error?.name === 'AbortError'
    // A network-level failure — offline, DNS, connection reset, a QUIC
    // protocol error, or this function's own timeout — is transient: the
    // identical request often succeeds moments later. A validation failure
    // (empty file, unreadable format) is not transient: it fails the same
    // way on every retry, so retrying it would only waste time.
    const isTransient = isTimeout ||
      error?.isTransientClaimItAttachmentFailure === true ||
      error instanceof TypeError
    const wrapped = new Error(
      isTimeout
        ? `Unable to include ${fileName} in CLAIM-it CXF export: request timed out after ${CLAIMIT_ATTACHMENT_FETCH_TIMEOUT_MS / 1000}s.`
        : `Unable to include ${fileName} in CLAIM-it CXF export: ${error.message}`
    )
    throw Object.assign(wrapped, { isTransientClaimItAttachmentFailure: isTransient })
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

const bytesToDataUrl = (bytes, mimeType) => `data:${mimeType};base64,${bytesToBase64(bytes)}`

const getDataUrlMimeType = (value = '') => {
  const match = String(value || '').match(/^data:([^;,]+)/i)
  return normalizeText(match?.[1]).toLowerCase()
}

const getAttachmentMimeTypeFromPath = (value = '') => {
  const path = normalizeText(value).toLowerCase().split(/[?#]/)[0]
  if (path.endsWith('.png')) return 'image/png'
  if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg'
  if (path.endsWith('.pdf')) return CLAIMIT_ATTACHMENT_MIME_TYPE
  return ''
}

const getClaimItAttachmentMimeType = (attachment = {}) => {
  const sourceMimeType = normalizeText(attachment.sourceMimeType).toLowerCase() ||
    getDataUrlMimeType(attachment.url) ||
    getAttachmentMimeTypeFromPath(attachment.url) ||
    getAttachmentMimeTypeFromPath(attachment.storagePath)
  if (sourceMimeType.includes('png')) return 'image/png'
  if (sourceMimeType.includes('jpeg') || sourceMimeType.includes('jpg')) return 'image/jpeg'
  if (sourceMimeType.includes('pdf')) return CLAIMIT_ATTACHMENT_MIME_TYPE

  const fileType = normalizeText(attachment.fileType).toLowerCase()
  const mimeType = normalizeText(attachment.mimeType).toLowerCase()
  const fileName = normalizeText(attachment.fileName).toLowerCase()
  if (mimeType.includes('png') || fileType.includes('png') || fileName.endsWith('.png')) return 'image/png'
  if (mimeType.includes('jpeg') || mimeType.includes('jpg') || fileType.includes('jpeg') || fileType.includes('jpg') ||
      fileName.endsWith('.jpg') || fileName.endsWith('.jpeg')) {
    return 'image/jpeg'
  }
  return CLAIMIT_ATTACHMENT_MIME_TYPE
}

const prepareClaimItAttachmentPdfPayload = async (attachment = {}) => {
  const fileName = normalizeText(attachment.fileName) || 'prescription attachment'
  const base64 = normalizeClaimItAttachmentBase64(attachment.base64)
  if (base64) {
    const pdfBytes = validateClaimItAttachmentBase64(base64, fileName)
    return {
      pdfBytes,
      payloadBase64: bytesToBase64(pdfBytes),
      diagnostic: getClaimItAttachmentBinaryDiagnostic({
        base64,
        bytes: pdfBytes,
        mimeType: CLAIMIT_ATTACHMENT_MIME_TYPE,
        fileType: CLAIMIT_ATTACHMENT_FILE_TYPE,
      }),
    }
  }

  const sourceBytes = await fetchClaimItAttachmentBytes(attachment)
  let mimeType = getClaimItAttachmentMimeType(attachment)
  if (mimeType === CLAIMIT_ATTACHMENT_MIME_TYPE && !bytesStartWithPdfHeader(sourceBytes)) {
    if (bytesStartWithJpegHeader(sourceBytes)) mimeType = 'image/jpeg'
    if (bytesStartWithPngHeader(sourceBytes)) mimeType = 'image/png'
  }
  let pdfBytes
  if (mimeType === CLAIMIT_ATTACHMENT_MIME_TYPE) {
    if (sourceBytes.length > MAX_CLAIMIT_ATTACHMENT_BYTES) {
      throw new Error(`Unable to include ${fileName} in CLAIM-it CXF export: attachment is larger than 3 MB.`)
    }
    if (!bytesStartWithPdfHeader(sourceBytes)) {
      throw new Error(`Unable to include ${fileName} in CLAIM-it CXF export: attachment must be a valid PDF.`)
    }
    pdfBytes = sourceBytes
  } else {
    const pdfBase64 = await imageDataUrlToPdfBase64(bytesToDataUrl(sourceBytes, mimeType), mimeType)
    pdfBytes = validateClaimItAttachmentBase64(pdfBase64, fileName)
  }

  const payloadBase64 = bytesToBase64(pdfBytes)
  return {
    pdfBytes,
    payloadBase64,
    diagnostic: getClaimItAttachmentBinaryDiagnostic({
      base64: payloadBase64,
      bytes: pdfBytes,
      mimeType: CLAIMIT_ATTACHMENT_MIME_TYPE,
      fileType: CLAIMIT_ATTACHMENT_FILE_TYPE,
    }),
  }
}

const assertClaimItPrescriptionAttachmentForExport = (claim = {}) => {
  const claimNumber = normalizeText(claim.claimNumber) || 'Claim'
  const attachment = claim.prescriptionAttachment
  if (!attachment) {
    throw new Error(`${claimNumber}: CLAIM-it CXF export requires a prescription PDF attachment.`)
  }

  const fileType = normalizeText(attachment.fileType).toLowerCase()
  const mimeType = normalizeText(attachment.mimeType).toLowerCase()
  const base64 = normalizeClaimItAttachmentBase64(attachment.base64)
  const hasReadableSource = Boolean(base64 || normalizeText(attachment.url))
  if (!hasReadableSource) {
    throw new Error(`${claimNumber}: CLAIM-it CXF export requires a readable prescription attachment.`)
  }

  const isPdf = fileType === CLAIMIT_ATTACHMENT_FILE_TYPE ||
    mimeType === CLAIMIT_ATTACHMENT_MIME_TYPE ||
    normalizeText(attachment.fileName).toLowerCase().endsWith('.pdf')
  const isConvertibleImage = ['image/jpeg', 'image/png', 'jpg', 'jpeg', 'png'].includes(fileType) ||
    ['image/jpeg', 'image/png'].includes(mimeType)
  if (!isPdf && !isConvertibleImage) {
    throw new Error(`${claimNumber}: CLAIM-it CXF export prescription attachment must be PDF, JPEG, or PNG.`)
  }

  if (base64) {
    validateClaimItAttachmentBase64(base64, normalizeText(attachment.fileName) || 'prescription attachment')
  }
}

const getClaimItLineServiceDate = (lineDate, fallbackDate, minDate, maxDate) => {
  const normalizedLineDate = toClaimItDate(lineDate)
  if (
    isValidIsoDate(normalizedLineDate) &&
    (!isValidIsoDate(minDate) || normalizedLineDate >= minDate) &&
    (!isValidIsoDate(maxDate) || normalizedLineDate <= maxDate)
  ) {
    return normalizedLineDate
  }
  return fallbackDate
}

const buildClaimItSerializedClaim = ({
  claimRow,
  credentialParts,
  medicineEntries,
  serviceEntries,
  summaryItems,
  attachmentRows,
}) => ({
  claimID: { guid: claimRow.guid },
  isException: claimRow.isException === '1',
  claimCheckCode: claimRow.claimCheckCode,
  preAuthorizationCodes: claimRow.preAuthorizationCodes,
  physicianID: claimRow.physicianID,
  providerInfo: {
    accreditationID: {
      effectiveDate: claimRow.accred_effectiveDate,
      providerID: claimRow.accred_providerID,
      credentialCode: {
        agencyCode: credentialParts.agencyCode,
        regionCode: credentialParts.regionCode,
        districtCode: credentialParts.districtCode,
        ownershipCode: credentialParts.ownershipCode,
        sequenceNumber: credentialParts.sequenceNumber,
        facilityTypeCode: credentialParts.facilityTypeCode,
        prescriptionLevelCode: credentialParts.prescriptionLevelCode,
        cateringStatusCode: credentialParts.cateringStatusCode,
        effectiveDate: claimRow.accred_effectiveDate,
      },
    },
    providerLevelID: {
      facilityTypeCode: claimRow.facilityTypeCode,
      ownershipTypeCode: claimRow.ownershipTypeCode,
      cateringStatusCode: claimRow.cateringStatusCode,
    },
    prescriptionLevelID: claimRow.prescriptionLevelID,
    credentialCode: claimRow.credentialCode,
  },
  memberInfo: {
    memberNo: claimRow.memberNo,
    cardSerialNo: claimRow.cardSerialNo,
    surname: claimRow.surname,
    otherNames: claimRow.otherNames,
    dateOfBirth: claimRow.dateOfBirth,
    gender: claimRow.gender,
    hospitalRecNo: claimRow.hospitalRecNo,
    isDependant: claimRow.isDependant,
  },
  memberAgeGroup: claimRow.memberAgeGroup || null,
  serviceInfo: {
    typeOfService: {
      type: claimRow.typeOfService,
      isUnbundled: claimRow.isUnbundled,
      includesPharmacy: toClaimItIntegerValue(claimRow.includesPharmacy),
    },
    typeOfAttendance: { code: claimRow.typeOfAttendance },
    serviceOutcome: { code: claimRow.serviceOutcome },
    serviceProvisionDates: normalizeText(claimRow.serviceProvisionDates)
      ? claimRow.serviceProvisionDates.split(',').filter(Boolean)
      : [],
    specialtiesAttended: [],
    minDOSP: claimRow.minDOSP,
    maxDOSP: claimRow.maxDOSP,
    durationOfSpell: toClaimItIntegerValue(claimRow.durationOfSpell),
  },
  investigationEntries: [],
  procedureEntries: serviceEntries.map((entry) => ({
    gdrgCode: entry.gdrgCode,
    cost: toClaimItNumericValue(entry.cost),
    entryType: entry.entryType,
    serviceDate: entry.serviceDate,
    icd10: entry.icd10,
    description: entry.description,
    _entry_id: null,
    _claim_id: null,
  })),
  diagnosisEntries: [],
  xDiagnosisEntries: [],
  medicineEntries: medicineEntries.map((entry) => ({
    medicineCode: entry.medicineCode,
    dispensedQty: {
      qty: toClaimItNumericValue(entry.qty),
      dispensedQty: entry.dispensedQty,
      dispensaryUnit: parseClaimItJson(entry.dispensaryUnit, { unit: 'PRICE_UNIT', unitsInPrice: 1, ratio: 1 }),
    },
    serviceDate: entry.serviceDate,
    prescription: {
      dose: {
        value: toClaimItCompactNumberText(entry.dose_value),
        unit: entry.dose_unit,
      },
      frequency: {
        value: toClaimItCompactNumberText(entry.frequency_value),
        unit: entry.frequency_unit,
        desc: entry.frequency_desc,
      },
      duration: {
        value: toClaimItCompactNumberText(entry.duration_value),
        unit: entry.duration_unit,
        desc: entry.duration_desc,
      },
      extraDirections: entry.extraDirections,
      unparsed: entry.unparsed,
    },
    cost: toClaimItNumericValue(entry.cost),
    _entry_id: null,
    _claim_id: null,
  })),
  referralInfo: {
    claimCheckCode: claimRow.refclaimCheckCode,
    facilityID: claimRow.reffacilityID,
    facilityName: claimRow.reffacilityName,
  },
  summaryItems: summaryItems.map((item) => ({
    description: item.description,
    ordinal: toClaimItIntegerValue(item.ordinal),
    type: item.type,
    amount: toClaimItNumericValue(item.amount),
    _entry_id: null,
    _claim_id: null,
  })),
  specialtyAttended: claimRow.specialtyAttended,
  totalCost: toClaimItNumericValue(claimRow.totalCost),
  procCost: toClaimItNumericValue(claimRow.procCost),
  diagCost: toClaimItNumericValue(claimRow.diagCost),
  inveCost: toClaimItNumericValue(claimRow.inveCost),
  medCost: toClaimItNumericValue(claimRow.medCost),
  principalGDRG: claimRow.principalGDRG,
  alternativeGDRG: claimRow.alternativeGDRG,
  autoSummaryGDRG: claimRow.autoSummaryGDRG,
  autoSummaryCost: toClaimItNumericValue(claimRow.autoSummaryCost),
  memberAge: claimRow.memberAge,
  isImported: claimRow.isImported,
  refID: claimRow.refID,
  medVersion: null,
  servVersion: null,
  policyVersion: null,
  additionBlame: null,
  modifyBlame: null,
  signedBlame: null,
  isDirty: claimRow.isDirty === '1',
  status: claimRow.status,
  submissionTime: claimRow.submissionTime,
  attachments: attachmentRows.map((attachment) => ({
    type: attachment.type,
    fileType: attachment.fileType,
    data: [''],
    comments: attachment.comments,
    attach_id: null,
    _claim_id: null,
  })),
  newAttachments: attachmentRows.length ? [[]] : [],
  comments: [],
  extraData: claimRow.extraData,
  claimType: claimRow.claimType,
  attendanceEntries: [],
  _claim_id: null,
})

const compressClaimItSerializedClaim = async (serializedClaim) =>
  await deflateClaimItPayload(JSON.stringify(serializedClaim))

const SIGNER_KEYS = ['signedOn', 'signedByname', 'signedByuserID', 'signedByrole']

/**
 * A VALID claim in a genuine Claim-IT export always carries its signer. Use the claim's own
 * stored signature when it is complete; otherwise the authenticated exporting user and the
 * export time. Stored and fallback values are never mixed, and with neither available the
 * fields stay null (reported as a warning) — no signer is ever invented.
 */
const resolveClaimItSigner = (claim, exportActor, generatedAt) => {
  if (SIGNER_KEYS.every((key) => normalizeText(claim?.[key]))) {
    return { source: 'stored', signedOn: toClaimItDateTime(claim.signedOn), name: claim.signedByname, userId: claim.signedByuserID, role: claim.signedByrole }
  }
  if (normalizeText(exportActor?.name) && normalizeText(exportActor?.id) && normalizeText(exportActor?.role)) {
    return { source: 'export_user', signedOn: generatedAt, name: exportActor.name, userId: exportActor.id, role: exportActor.role }
  }
  return { source: 'none', signedOn: null, name: null, userId: null, role: null }
}

/**
 * The signed-in user performing the export, from their own authenticated session (never a
 * browser-supplied identity for a claim). Claim-IT's role vocabulary is not HealthFlow's, so
 * the role uses the same 'admin' value the accepted export envelope already carries.
 * @returns {Promise<{name: string, id: string, role: string} | null>}
 */
export const resolveClaimItExportActor = async () => {
  try {
    const { data } = (await supabase.auth?.getUser?.()) || {}
    const authUser = data?.user
    if (!authUser?.id) return null
    const { data: profile } = await supabase.from('users').select('full_name, email').eq('id', authUser.id).maybeSingle()
    const name = normalizeText(profile?.full_name || authUser.user_metadata?.full_name)
    const id = normalizeText(profile?.email || authUser.email)
    return name && id ? { name, id, role: 'admin' } : null
  } catch {
    return null
  }
}

/**
 * Non-blocking export audit conditions. LEGACY_UNSIGNED_CLAIM is reported, never
 * enforced: accepted June exports carried null signers, so Claim-IT does not
 * require them and legacy claims must remain exportable.
 * @param {{claims?: Array<Record<string, any>>, exportActor?: Record<string, any> | null}} payload
 * @returns {Array<{claimNumber: string, warnings: string[]}>}
 */
export const getClaimItExportWarnings = (payload) =>
  (payload?.claims || [])
    .map((claim) => {
      const warnings = classifyClaimSignature(claim).warnings
      const fromExporter = resolveClaimItSigner(claim, payload.exportActor, null).source === 'export_user'
      return { claimNumber: claim.claimNumber || claim.id || '', warnings: fromExporter ? ['SIGNER_ASSIGNED_FROM_EXPORT_USER'] : warnings }
    })
    .filter((entry) => entry.warnings.length)

/**
 * Accreditation date diagnostics for an export payload. Warnings only (a generated
 * date equal to expiry, in the future, ...): they never block export and never
 * change a stored value. Missing dates are already stopped by the export gate.
 * @param {Record<string, any>} payload
 * @returns {Array<{claimNumber: string, warnings: string[], messages: string[]}>}
 */
export const getClaimItAccreditationDiagnostics = (payload = {}) => {
  const issues = getAccreditationDateIssues({
    generated: getNhiaAccreditationDateGenerated(payload),
    expiry: getNhiaAccreditationExpiryDate(payload),
    effective: getAccreditationEffectiveDateFromCredentialCode(getClaimItCredentialCode(payload)),
  }).filter((issue) => issue.severity === 'warning')
  return issues.length
    ? [{ claimNumber: '', warnings: issues.map((issue) => issue.code), messages: issues.map((issue) => issue.diagnostic) }]
    : []
}

const buildClaimItRows = async (payload, runtimeOptions = {}) => {
  // Reject inconsistent totals before downloading attachments. Signing is NOT checked
  // here: accepted June exports carried null signers (see classifyClaimSignature).
  for (const claim of payload.claims) {
    const lineTotal = sumAmounts([...claim.medicines, ...claim.tariffServices].map((line) => line.totalAmount || 0))
    if (toClaimItAmount(claim.totalAmount) !== lineTotal) throw new Error(`${claim.claimNumber}: claim total does not reconcile with medicine and service lines.`)
  }
  const generatedAt = toClaimItDateTime(payload.createdAt)
  const signedByName = normalizeText(payload.claimsOfficerName) || 'HealthFlow'
  const signedByUsername = normalizeText(payload.submitterId) || signedByName
  const signedByRole = 'admin'
  const credentialCode = getClaimItCredentialCode(payload)
  const credentialParts = splitClaimItCredentialCode(credentialCode)
  const effectiveDate = getClaimItEffectiveDate(credentialCode)
  const providerId = getClaimItProviderCode(payload)
  const prescriptionLevelId = getClaimItPrescriptionLevel(payload)
  const facilityTypeCode = getClaimItFacilityType(payload)
  // ✅ NHIA CONFIG PATCH START
  const ownershipTypeCode = credentialParts.ownershipCode === '02' ? 'PVT' : 'PVT'
  const cateringStatusCode = credentialParts.cateringStatusCode === '2' ? 'CE' : 'CE'
  // ✅ NHIA CONFIG PATCH END
  const typeOfService = getClaimItServiceType(payload)
  const claimType = getClaimItClaimType(payload)
  const medVersion = normalizeText(payload.medVersion || payload.nhiaMedicineTariffVersion) || CLAIM_IT_MEDICINE_PRICE_VERSION
  const policyVersion = normalizeText(payload.policyVersion) || CLAIM_IT_POLICY_VERSION
  const serviceVersion = normalizeText(payload.serviceVersion) ||
    (payload.claims.some((claim) => claim.tariffServices.length) ? CLAIM_IT_SERVICE_TARIFF_VERSION : null)
  const claims = []
  const medicineentries = []
  const serviceentries = []
  const summaryitems = []
  const attachmentdata = []
  const attachments = []
  const validations = []
  const validationZclaims = []
  const validationClaimContexts = []
  const attachmentDiagnostics = []

  // Pre-fetch every unique prescription attachment with bounded concurrency
  // before the per-claim loop below, instead of downloading serially inside
  // it. Two+ claims sharing the same storage path (a documented, already-
  // supported case elsewhere in this file) are only fetched once. The loop
  // below, its row structure, and the per-attachment compression call are
  // unchanged — only the timing of the network fetch moves earlier.
  const timing = runtimeOptions.exportTiming
  const runId = runtimeOptions.exportRunId || ''
  const attachmentCacheByKey = new Map()
  const attachmentTasks = []
  const seenAttachmentKeys = new Set()
  payload.claims.forEach((claim, claimIndex) => {
    const attachment = claim.prescriptionAttachment
    if (!attachment) return
    const cacheKey = attachment.storagePath || attachment.url || `claim-index-${claimIndex}`
    if (seenAttachmentKeys.has(cacheKey)) return
    seenAttachmentKeys.add(cacheKey)
    attachmentTasks.push({ cacheKey, attachment, claimNumber: claim.claimNumber })
  })

  if (attachmentTasks.length) {
    const totalAttachments = attachmentTasks.length
    let completedAttachments = 0
    emitNhisExportProgress(runtimeOptions, 'Downloading prescription attachments', {
      current: 0,
      total: totalAttachments,
    })
    if (typeof console !== 'undefined') {
      console.info(`[NHIS CXF]${runId ? ` [${runId}]` : ''} Downloading ${totalAttachments} unique prescription attachment(s), concurrency ${NHIS_ATTACHMENT_DOWNLOAD_CONCURRENCY}`)
    }
    const attachmentStartedAt = getNhisExportNow()
    await mapWithConcurrency(attachmentTasks, NHIS_ATTACHMENT_DOWNLOAD_CONCURRENCY, async (task) => {
      const taskStartedAt = getNhisExportNow()
      try {
        let result
        try {
          result = await prepareClaimItAttachmentPdfPayload(task.attachment)
        } catch (firstError) {
          // A transient failure (network blip, connection reset, timeout)
          // gets exactly one retry after a short backoff — the identical
          // request very often succeeds the second time. A non-transient
          // failure (empty file, invalid PDF, expired URL) is never
          // retried: it would fail the same way again and only waste time.
          if (firstError?.isTransientClaimItAttachmentFailure !== true) throw firstError
          if (typeof console !== 'undefined') {
            console.warn(`[NHIS CXF]${runId ? ` [${runId}]` : ''} Transient failure for ${task.claimNumber}, retrying once: ${firstError?.message || firstError}`)
          }
          await new Promise((resolve) => setTimeout(resolve, 750))
          result = await prepareClaimItAttachmentPdfPayload(task.attachment)
        }
        // Keep only what the row builder needs: the compressed bytes and the diagnostic. The raw
        // PDF and its base64 copy (never read again) are released as soon as this task ends.
        attachmentCacheByKey.set(task.cacheKey, {
          result: {
            diagnostic: result.diagnostic,
            compressedData: await deflateClaimItPayload(result.pdfBytes),
          },
        })
        if (typeof console !== 'undefined') {
          console.info(`[NHIS CXF]${runId ? ` [${runId}]` : ''} Downloaded attachment for ${task.claimNumber} in ${Math.round(getNhisExportNow() - taskStartedAt)} ms`)
        }
      } catch (error) {
        // Recorded, not thrown here — mapWithConcurrency must not let one
        // failure cancel sibling downloads already in flight. The main loop
        // below throws a clear, claim-identifying error for this entry.
        attachmentCacheByKey.set(task.cacheKey, { error })
        if (typeof console !== 'undefined') {
          console.warn(`[NHIS CXF]${runId ? ` [${runId}]` : ''} Failed attachment for ${task.claimNumber}: ${error?.message || error}`)
        }
      } finally {
        completedAttachments += 1
        emitNhisExportProgress(runtimeOptions, 'Downloading prescription attachments', {
          current: completedAttachments,
          total: totalAttachments,
        })
      }
    })
    timing?.mark('downloading prescription attachments', {
      attachmentCount: totalAttachments,
      concurrency: NHIS_ATTACHMENT_DOWNLOAD_CONCURRENCY,
    })
    if (typeof console !== 'undefined') {
      console.info(`[NHIS CXF]${runId ? ` [${runId}]` : ''} Completed ${totalAttachments} attachment(s) in ${Math.round(getNhisExportNow() - attachmentStartedAt)} ms`)
    }
  }

  for (const [claimIndex, claim] of payload.claims.entries()) {
    if (claim.prescriptionAttachment) {
      assertClaimItPrescriptionAttachmentForExport(claim)
    }
    const claimGuid = getClaimItGuid(claim.claimNumber || claim.patient.memberNumber, claimIndex)
    const signer = resolveClaimItSigner(claim, payload.exportActor, generatedAt)
    const medicineTotal = sumAmounts(claim.medicines.map((medicine) => medicine.totalAmount ?? 0))
    const serviceTotal = sumAmounts(claim.tariffServices.map((service) => service.totalAmount ?? 0))
    const serviceDate = claim.service.dateFrom || claim.medicines[0]?.dispensaryDate || claim.tariffServices[0]?.serviceDate || payload.periodFrom
    const dateTo = claim.service.dateTo || serviceDate
    const claimMedicineEntries = []
    const claimServiceEntries = []
    const claimSummaryItems = []
    const claimAttachmentRows = []
    const claimRow = orderedRecord({
      guid: claimGuid,
      isException: '0',
      claimCheckCode: claimItDigitsOnly(claim.ccCode),
      preAuthorizationCodes: normalizeText(claim.service.preAuthCodes),
      physicianID: normalizeText(claim.service.prescriberNameOrId),
      specialtyAttended: null,
      totalCost: toClaimItAmount(claim.totalAmount),
      procCost: toClaimItAmount(serviceTotal),
      diagCost: '0.00',
      inveCost: '0.00',
      medCost: toClaimItAmount(medicineTotal),
      principalGDRG: claim.tariffServices[0]?.code || '',
      alternativeGDRG: '',
      autoSummaryGDRG: '',
      autoSummaryCost: '0.00',
      memberAge: getClaimItAge(claim.patient.dateOfBirth, serviceDate),
      memberAgeGroup: getClaimItAgeGroup(claim.patient.dateOfBirth, serviceDate),
      isImported: null,
      refID: null,
      medVersion,
      servVersion: claim.tariffServices.length ? serviceVersion : null,
      policyVersion,
      isDirty: '0',
      status: 'VALID',
      submissionTime: null,
      extraData: '""',
      addedOn: generatedAt,
      addedByname: signedByName,
      addedByuserID: signedByUsername,
      addedByrole: signedByRole,
      modifiedOn: generatedAt,
      modifiedByname: signedByName,
      modifiedByuserID: signedByUsername,
      modifiedByrole: signedByRole,
      // Accepted June behavior: null when a claim was never signed. Genuine stored
      // signing evidence is preserved when present; nothing is ever fabricated.
      signedOn: signer.signedOn,
      signedByname: signer.name,
      signedByuserID: signer.userId,
      signedByrole: signer.role,
      memberNo: normalizeText(claim.patient.memberNumber),
      cardSerialNo: normalizeText(claim.patient.cardSerialNo),
      surname: normalizeText(claim.patient.surname).toLowerCase(),
      otherNames: normalizeText(claim.patient.otherNames).toLowerCase(),
      dateOfBirth: claim.patient.dateOfBirth,
      gender: toClaimItGender(claim.patient.gender),
      hospitalRecNo: normalizeText(claim.patient.folderNumber),
      isDependant: null,
      prescriptionLevelID: prescriptionLevelId,
      credentialCode,
      accred_effectiveDate: effectiveDate,
      accred_providerID: providerId,
      accred_ccd_agencyCode: credentialParts.agencyCode,
      accred_ccd_regionCode: credentialParts.regionCode,
      accred_ccd_districtCode: credentialParts.districtCode,
      accred_ccd_ownershipCode: credentialParts.ownershipCode,
      accred_ccd_sequenceNumber: credentialParts.sequenceNumber,
      accred_ccd_facilityTypeCode: credentialParts.facilityTypeCode,
      accred_ccd_prescriptionLevelCode: credentialParts.prescriptionLevelCode,
      accred_ccd_cateringStatusCode: credentialParts.cateringStatusCode,
      accred_ccd_effectiveDate: effectiveDate,
      facilityTypeCode,
      ownershipTypeCode,
      cateringStatusCode,
      refclaimCheckCode: '',
      reffacilityID: normalizeText(claim.service.referralCode),
      reffacilityName: normalizeText(claim.service.prescribingFacility).toLowerCase(),
      minDOSP: serviceDate,
      maxDOSP: dateTo,
      serviceProvisionDates: serviceDate === dateTo ? serviceDate : `${serviceDate},${dateTo}`,
      specialtiesAttended: '',
      durationOfSpell: '1',
      typeOfService,
      isUnbundled: '',
      includesPharmacy: claim.medicines.length ? '1' : '0',
      typeOfAttendance: '',
      serviceOutcome: '',
      claimType,
    }, CLAIM_IT_CLAIM_FIELD_ORDER)
    claims.push(claimRow)

    claim.medicines.forEach((medicine, medicineIndex) => {
      const medicineServiceDate = getClaimItLineServiceDate(medicine.dispensaryDate, serviceDate, serviceDate, dateTo)
      const claimItDuration = normalizeClaimItDurationForExport(medicine.duration)
      const parsedDose = getNhisDoseValueAndUnit(medicine.dose)
      const medicineEntry = {
        _entry_id: String((claimIndex + 1) * 10000 + medicineIndex + 1),
        _claim_id: claimGuid,
        medicineCode: normalizeText(medicine.code),
        serviceDate: medicineServiceDate,
        cost: toClaimItAmount(medicine.totalAmount, 4),
        qty: String(medicine.quantity || ''),
        dispensedQty: String(medicine.quantity || ''),
        dispensaryUnit: JSON.stringify({ unit: 'PRICE_UNIT', unitsInPrice: 1, ratio: 1 }),
        extraDirections: null,
        unparsed: null,
        dose_value: parseDirectionsNumber(medicine.dose),
        // The catalogue unit describes the billed container (for example bag
        // or vial), whereas CXF dose_unit describes the prescribed amount.
        // Keep the legacy catalogue-unit fallback for historical free text.
        dose_unit: parsedDose?.unit || normalizeText(medicine.unit).toLowerCase() || 'unit',
        frequency_value: parseFrequencyValue(medicine.frequency),
        frequency_unit: 'DAILY',
        frequency_desc: normalizeText(medicine.frequency).toLowerCase(),
        duration_value: claimItDuration.value,
        duration_unit: claimItDuration.unit,
        duration_desc: claimItDuration.desc,
      }
      claimMedicineEntries.push(medicineEntry)
      medicineentries.push(medicineEntry)
    })

    claim.tariffServices.forEach((service, serviceIndex) => {
      const tariffServiceDate = getClaimItLineServiceDate(service.serviceDate, serviceDate, serviceDate, dateTo)
      const serviceEntry = {
        _entry_id: String((claimIndex + 1) * 20000 + serviceIndex + 1),
        _claim_id: claimGuid,
        gdrgCode: normalizeText(service.code),
        cost: toClaimItAmount(service.totalAmount, 4),
        entryType: 'service',
        serviceDate: tariffServiceDate,
        icd10: claim.diagnoses[0]?.code || '',
        description: normalizeText(service.description),
      }
      claimServiceEntries.push(serviceEntry)
      serviceentries.push(serviceEntry)
    })

    if (decimalUnits(medicineTotal, 4) > 0n) {
      const medicineSummary = {
        _entry_id: String((claimIndex + 1) * 30000 + 1),
        _claim_id: claimGuid,
        type: 'Medicines',
        ordinal: '1',
        description: '',
        amount: toClaimItAmount(medicineTotal, 4),
      }
      claimSummaryItems.push(medicineSummary)
      summaryitems.push(medicineSummary)
    }
    if (decimalUnits(serviceTotal, 4) > 0n) {
      const serviceSummary = {
        _entry_id: String((claimIndex + 1) * 30000 + 2),
        _claim_id: claimGuid,
        type: 'Services',
        ordinal: '2',
        description: '',
        amount: toClaimItAmount(serviceTotal, 4),
      }
      claimSummaryItems.push(serviceSummary)
      summaryitems.push(serviceSummary)
    }

    if (claim.prescriptionAttachment) {
      const attachmentId = getClaimItGuid(claimGuid, 'prescription-attachment')
      const attachment = claim.prescriptionAttachment
      const cacheKey = attachment.storagePath || attachment.url || `claim-index-${claimIndex}`
      const cached = attachmentCacheByKey.get(cacheKey)
      if (!cached) {
        throw new Error(`${claim.claimNumber}: prescription attachment could not be prepared for CLAIM-it CXF export.`)
      }
      if (cached.error) {
        throw cached.error
      }
      const attachmentPayload = cached.result
      attachmentDiagnostics.push({
        claimNumber: claim.claimNumber,
        attachmentID: attachmentId,
        ...attachmentPayload.diagnostic,
      })
      const attachmentRow = {
        attach_id: attachmentId,
        _claim_id: claimGuid,
        type: 'Prescription',
        fileType: toClaimItAttachmentFileType({
          ...claim.prescriptionAttachment,
          fileType: CLAIMIT_ATTACHMENT_FILE_TYPE,
        }),
        comments: null,
      }
      const attachmentDataRow = {
        _data_id: String((claimIndex + 1) * 50000 + 1),
        _attach_id: attachmentId,
        data: attachmentPayload.compressedData,
      }
      claimAttachmentRows.push(attachmentRow)
      attachments.push(attachmentRow)
      attachmentdata.push(attachmentDataRow)
    }

    const validationId = getClaimItGuid(claimGuid, 'validation')
    validations.push({
      _id: validationId,
      s_id: String((claimIndex + 1) * 40000 + 1),
      claimID: claimGuid,
      policyID: policyVersion.replace(/\.\d{6}$/, ''),
      runTime: generatedAt,
      outcome: null,
      isSavedClaim: '0',
      memberNo: normalizeText(claim.patient.memberNumber),
      firstDOSP: serviceDate,
      lastDOSP: dateTo,
      runOn: generatedAt,
      runByname: signedByName,
      runByuserID: signedByUsername,
      runByrole: signedByRole,
    })
    validationClaimContexts.push({
      zclaimId: String((claimIndex + 1) * 40000 + 1),
      validationId,
      claimRow,
      credentialParts,
      medicineEntries: claimMedicineEntries,
      serviceEntries: claimServiceEntries,
      summaryItems: claimSummaryItems,
      attachmentRows: claimAttachmentRows,
    })
  }

  for (const context of validationClaimContexts) {
    validationZclaims.push({
      _id: context.zclaimId,
      _validation_id: context.validationId,
      serializedClaim: await compressClaimItSerializedClaim(buildClaimItSerializedClaim({
        claimRow: context.claimRow,
        credentialParts: context.credentialParts,
        medicineEntries: context.medicineEntries,
        serviceEntries: context.serviceEntries,
        summaryItems: context.summaryItems,
        attachmentRows: context.attachmentRows,
      })),
      isCompressed: '1',
    })
  }

  return {
    claims,
    medicineentries,
    serviceentries,
    summaryitems,
    attachmentdata,
    attachments,
    validations,
    validationZclaims,
    attachmentDiagnostics,
  }
}

const buildClaimItMeta = (payload, rows) => {
  const credentialCode = getClaimItCredentialCode(payload)
  const providerId = getClaimItProviderCode(payload)
  const totalCost = Number(payload.totalAmount || 0)
  const typeOfService = getClaimItServiceType(payload)
  const facilityName = normalizeText(payload.facilityName) || 'Facility'
  const providerLevel = getClaimItProviderLevelId(rows.claims[0]) || 'PVT-PHC-CE'
  const accreditations = getClaimItAccreditationRows(payload, rows)
  const policies = [...new Set(rows.claims.map((claim) => claim.policyVersion).filter(Boolean))]
  const medVersions = [...new Set(rows.claims.map((claim) => claim.medVersion).filter(Boolean))]
  const servVersions = [...new Set(rows.claims.map((claim) => claim.servVersion).filter(Boolean))]

  return {
    dbVersions: CLAIM_IT_DOCTRINE_MIGRATIONS,
    claimYear: (payload.periodFrom || payload.createdAt || '').slice(0, 4),
    claimMonth: (payload.periodFrom || payload.createdAt || '').slice(5, 7),
    claimType: '',
    facilityName,
    providerLevel,
    providerID: providerId,
    credentialCode,
    policies: policies.length ? policies : [CLAIM_IT_POLICY_VERSION],
    medVersions: medVersions.length ? medVersions : [CLAIM_IT_MEDICINE_PRICE_VERSION],
    servVersions: servVersions.length ? servVersions : [null],
    appVersion: CLAIM_IT_APP_VERSION,
    accreditations,
    credUsage: getClaimItCredentialUsageRows(credentialCode, rows.claims),
    [typeOfService]: [{
      typeOfService,
      vol: String(rows.claims.length),
      cost: toClaimItAmount(totalCost),
    }],
    totalVol: rows.claims.length,
    totalCost,
    totalExceptions: '0',
  }
}

const buildNhisClaimItCxfBundle = async (payload, runtimeOptions = {}) => {
  const rows = await buildClaimItRows(payload, runtimeOptions)
  const generatedAt = toClaimItDateTime(payload.createdAt)
  const meta = buildClaimItMeta(payload, rows)
  const data = {
    claims: rows.claims,
    serviceentries: rows.serviceentries,
    medicineentries: rows.medicineentries,
    summaryitems: rows.summaryitems,
    attachmentdata: rows.attachmentdata,
    attachments: rows.attachments,
    comments: [],
    validations: rows.validations,
    validation_results: [],
    validation_zclaims: rows.validationZclaims,
    prescribersfordays: getClaimItPrescriberRows(rows),
    _meta: meta,
    _dbstruct: getClaimItDbStruct(),
  }
  Object.defineProperty(data, '_attachmentDiagnostics', {
    value: rows.attachmentDiagnostics,
    enumerable: false,
  })
  const diagnostics = validateClaimItRelationalBundleData(data, { strict: payload.strictClaimItExportMode !== false })
  logClaimItExportDiagnostics(diagnostics)

  return {
    lockID: `partial-export-${generatedAt}`,
    dateGenerated: generatedAt,
    signedByName: normalizeText(payload.claimsOfficerName) || 'Facility User',
    signedByUsername: normalizeText(payload.submitterId) || 'Facility User',
    signedByRole: 'admin',
    data,
    isBackup: true,
    isExport: true,
    isPartial: true,
    periodStart: payload.periodFrom,
    periodEnd: payload.periodTo,
  }
}

const buildNhisClaimItDirectJsonPayload = async (payload) => {
  const bundle = canonicalizeBundle(await buildNhisClaimItCxfBundle(payload))
  const baseClaimReferences = (payload.claims || []).map((claim, index) => ({
    index,
    claimId: normalizeText(claim.id),
    claimNumber: normalizeText(claim.claimNumber),
    memberNumber: normalizeText(claim.patient?.memberNumber),
  }))
  const claims = (bundle.data?.claims || []).map((claim, index) => ({
    ...claim,
    claimID: normalizeText(claim.claimID || claim.guid),
    claimId: baseClaimReferences[index]?.claimId || normalizeText(claim.claimId),
    localClaimId: baseClaimReferences[index]?.claimId || normalizeText(claim.localClaimId),
    claimNumber: baseClaimReferences[index]?.claimNumber || normalizeText(claim.claimNumber),
  }))
  const claimReferences = baseClaimReferences.map((claim, index) => ({
    ...claim,
    claimID: claims[index]?.claimID || '',
  }))
  const attachmentdata = (bundle.data?.attachmentdata || []).map((row) => ({
    ...row,
    data: row.data instanceof Uint8Array ? bytesToBase64(row.data) : row.data,
  }))
  const validationZclaims = (bundle.data?.validation_zclaims || []).map((row) => ({
    ...row,
    serializedClaim: row.serializedClaim instanceof Uint8Array
      ? bytesToBase64(row.serializedClaim)
      : row.serializedClaim,
  }))

  return {
    sourceSystem: payload.sourceSystem || 'HealthFlow',
    targetSystem: payload.targetSystem || 'CLAIM-it HMS Toolkit',
    payloadFormat: 'claimit_relational_json_v1',
    binaryEncoding: 'base64',
    batchNumber: payload.batchNumber,
    facilityCode: payload.facilityCode,
    providerNumber: payload.providerNumber,
    submissionMonth: payload.submissionMonth,
    exportMode: payload.exportMode,
    periodLabel: payload.periodLabel,
    periodFrom: payload.periodFrom,
    periodTo: payload.periodTo,
    claimCount: payload.claimCount,
    totalAmount: payload.totalAmount,
    claimReferences,
    // CLAIM-it /claims expects the claim array at the top level (Claims-Data = { claims: [...] }),
    // each carrying a claimID. The full relational bundle remains under `data` for the importer.
    claims,
    ...bundle,
    data: {
      ...bundle.data,
      claims,
      attachmentdata,
      validation_zclaims: validationZclaims,
    },
  }
}

export const buildNhisClaimItCxf = async (payload, runtimeOptions = {}) => {
  const timing = runtimeOptions.exportTiming
  const runId = runtimeOptions.exportRunId || ''
  const bundle = canonicalizeBundle(await buildNhisClaimItCxfBundle(payload, runtimeOptions))
  const serialized = phpSerializeBytes(bundle)
  timing?.mark('serializing CXF bundle', { bytes: serialized?.length || 0 })
  emitNhisExportProgress(runtimeOptions, 'Compressing CXF archive', {
    current: payload.claims?.length || 0,
    total: payload.claims?.length || 0,
  })
  const compressStartedAt = getNhisExportNow()
  const compressed = await deflateClaimItPayload(serialized)
  if (typeof console !== 'undefined') {
    console.info(`[NHIS CXF]${runId ? ` [${runId}]` : ''} Compressed final archive in ${Math.round(getNhisExportNow() - compressStartedAt)} ms`)
  }
  const output = new Uint8Array(compressed.length + 3)
  output.set([0x01, 0x02, 0x19], 0)
  output.set(compressed, 3)
  return output
}

const buildNhisMonthlyCsv = (claims, options = {}) => {
  const escapeCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const exportOrganizationType = normalizeOrganizationType(options.organizationType)

  const headerRow = [
    'Claim Number', 'Status', 'Surname', 'Other Names', 'Member No', 'HIN',
    'Folder No', 'Gender', 'Date of Birth', 'Address', 'Child Weight Kg', 'CCC No',
    'Diagnosis', 'Prescription File',
    'Date of Service',
    'Referring Facility', 'Referral Code',
    'Prescriber Name/ID', 'Pre-Auth Codes',
    'Drug Code', 'Description', 'Unit', 'Unit Price',
    'Dispensed Qty', 'Dispensary Date', 'Dose', 'Frequency', 'Duration', 'Line Total',
    'Service Code', 'Service Description', 'Tariff Version', 'Service Facility Group',
    'Service Catering', 'Service MDC', 'Service Qty', 'Service Date', 'Service Total',
    'Claim Total',
  ].map(escapeCell).join(',')

  const dataRows = []
  for (const claim of claims) {
    const meds = claim.nhis_claim_medicines || []
    const services = claim.nhis_claim_services || []
    const prescriptionFile = claim.prescription_file_name || claim.prescription_file_path || ''
    const claimOrganizationType = normalizeOrganizationType(claim.organization_type || exportOrganizationType)
    const patientAddress = claimOrganizationType === 'hospital' ? claim.patient_address || '' : ''
    if (!meds.length && !services.length) {
      dataRows.push([
        claim.claim_number, claim.status,
        claim.surname, claim.other_names || '',
        claim.member_no || '', claim.hin || '',
        claim.folder_no || '', claim.gender || '',
        claim.date_of_birth || '', patientAddress, claim.child_weight_kg || '', normalizeNhisCcCode(claim.ccc_no),
        claim.diagnosis || '', prescriptionFile,
        claim.service_date_from || '',
        claim.referring_facility || '', claim.referral_code || '',
        claim.physician_name || '', claim.pre_auth_codes || '',
        '', '', '', '', '', '', '', '', '', '',
        '', '', '', '', '', '', '', '', '',
        claim.total_amount,
      ].map(escapeCell).join(','))
    } else {
      for (const med of meds) {
        dataRows.push([
          claim.claim_number, claim.status,
          claim.surname, claim.other_names || '',
          claim.member_no || '', claim.hin || '',
          claim.folder_no || '', claim.gender || '',
          claim.date_of_birth || '', patientAddress, claim.child_weight_kg || '', normalizeNhisCcCode(claim.ccc_no),
          claim.diagnosis || '', prescriptionFile,
          claim.service_date_from || '',
          claim.referring_facility || '', claim.referral_code || '',
          claim.physician_name || '', claim.pre_auth_codes || '',
          med.drug_code || '', med.description,
          med.unit, med.unit_price,
          med.dispensed_qty, med.dispensary_date || '',
          med.dose || '', med.frequency || '', med.duration || '',
          med.total_amount,
          '', '', '', '', '', '', '', '', '',
          claim.total_amount,
        ].map(escapeCell).join(','))
      }
      for (const service of services) {
        dataRows.push([
          claim.claim_number, claim.status,
          claim.surname, claim.other_names || '',
          claim.member_no || '', claim.hin || '',
          claim.folder_no || '', claim.gender || '',
          claim.date_of_birth || '', patientAddress, claim.child_weight_kg || '', normalizeNhisCcCode(claim.ccc_no),
          claim.diagnosis || '', prescriptionFile,
          claim.service_date_from || '',
          claim.referring_facility || '', claim.referral_code || '',
          claim.physician_name || '', claim.pre_auth_codes || '',
          '', '', '', '', '', '', '', '', '', '',
          service.gdrg_code || '', service.description || '', service.tariff_version || '',
          service.facility_group || '', service.catering_option || '', service.mdc || '',
          service.quantity || '', service.service_date || '', service.total_amount || '',
          claim.total_amount,
        ].map(escapeCell).join(','))
      }
    }
  }

  return [headerRow, ...dataRows].join('\n')
}

export const assertClaimItCxfExportConfigured = (options = {}) => {
  // ✅ NHIA CONFIG PATCH START
  const missing = []
  const organizationType = normalizeOrganizationType(options.organizationType)
  const facilityType = getNhiaFacilityType({ ...options, organizationType })
  const isPharmacy = ['Pharmacy', 'Chemical Seller'].includes(facilityType) || organizationType === 'pharmacy'
  const isHospitalFacility = !isPharmacy
  const providerClassLevel = normalizeClaimItProviderClassLevel(options.providerClassLevel || options.provider_class_level)
  const pharmacyFacilityLevel = isPharmacy
    ? normalizeClaimItPharmacyFacilityLevel(
        options.pharmacyFacilityLevel || options.pharmacy_facility_level || options.pharmacyLevel || options.pharmacy_level
      )
    : ''

  if (!normalizeText(options.facilityName || options.facility_name)) missing.push('facilityName')
  if (!normalizeText(options.providerNumber || options.provider_number)) missing.push('providerNumber')
  if (!normalizeText(options.facilityCode || options.facility_code)) missing.push('facilityCode')
  if (!getClaimItCredentialCode(options)) missing.push('credentialCode')
  if (isHospitalFacility && !providerClassLevel) missing.push('providerClassLevel')
  if (isPharmacy && !pharmacyFacilityLevel) missing.push('pharmacyFacilityLevel')
  if (!resolveClaimItProviderLevelCode(options)) missing.push('providerLevelCode')
  const accreditationExpiryDate = getNhiaAccreditationExpiryDate(options)
  logNhiaAccreditationExpiryDate('export validation config', accreditationExpiryDate)
  if (!accreditationExpiryDate) missing.push('accreditationExpiryDate')
  if (!getNhiaAccreditationDateGenerated(options)) missing.push('accreditationDateGenerated')
  if (!normalizeText(options.claimsOfficerName || options.claims_officer_name)) missing.push('claimsOfficerName')
  if (isHospitalFacility && options._inferredProviderClassLevel) missing.push('providerClassLevel (confirm in Settings)')
  if (isPharmacy && options._inferredPharmacyFacilityLevel) missing.push('pharmacyFacilityLevel (confirm inferred P1 in Settings)')

  if (!missing.length) return
  // Human-readable for normal users; internal field names stay on `missingFields`.
  throw Object.assign(new Error(describeIncompleteClaimItConfiguration(missing)), {
    code: 'NHIA_CONFIG_INCOMPLETE',
    missingFields: missing,
  })
  // ✅ NHIA CONFIG PATCH END
}

const createNhisExportFile = async (claims, period, options = {}) => {
  const format = normalizeClaimItExportFormat(options.format)
  const timing = options.exportTiming
  if (format === 'csv') {
    emitNhisExportProgress(options, 'Generating CSV', { current: claims.length, total: claims.length })
    timing?.mark('building CSV export', { claimCount: claims.length })
    return {
      content: buildNhisMonthlyCsv(claims, options),
      contentType: 'text/csv;charset=utf-8;',
      fileName: `NHIS-Claims-${period.fileTag}.csv`,
    }
  }

  emitNhisExportProgress(options, 'Building CLAIM-it payload', { current: 0, total: claims.length })
  const payload = buildNhisClaimItExportPayload(claims, { ...options, exportPeriod: period })
  timing?.mark('building CLAIM-it payload', { claimCount: claims.length })
  if (format === 'cxf') assertClaimItCxfExportConfigured({ ...options, ...payload })
  if (format === 'cxf') {
    // Stored signing evidence is merged onto the claims when the server can provide
    // it; its absence never blocks export (accepted June behavior).
    const { claims: signedClaims, warnings: signingWarnings } = await getExportSigningEvidence(claims, { exportRef: options.exportRunId })
    if (signingWarnings.length || signedClaims.some((claim) => !claim.claimit_fingerprint)) {
      throw new Error('Export verification could not complete. No file was generated. Please try again when the database is available.')
    }
    const claimsForPayload = await hydrateNhisPrescriptionUrlsForTransfer(signedClaims, options)
    timing?.mark('loading prescription signed URLs', { claimCount: claimsForPayload.length })
    const exportActor = await resolveClaimItExportActor()
    const cxfPayload = buildNhisClaimItExportPayload(claimsForPayload, { ...options, exportActor, exportPeriod: period })
    // Progress for attachment downloads and compression is now emitted from
    // inside buildNhisClaimItCxf itself, at the point each stage actually
    // happens, instead of a single misleading "Compressing" label covering
    // the whole call.
    const content = await buildNhisClaimItCxf(cxfPayload, options)
    const exportWarnings = [...signingWarnings, ...getClaimItExportWarnings(cxfPayload), ...getClaimItAccreditationDiagnostics(cxfPayload)]
    if (exportWarnings.length) {
      if (typeof options.onExportWarnings === 'function') options.onExportWarnings(exportWarnings)
      else console.warn('[CLAIM-it export warnings]', exportWarnings)
    }
    // The file is complete at this point. Recording it can fail independently (and is retried per chunk); a
    // failure is surfaced to the caller with a handle that repairs only the record, never regenerating the file.
    const auditWarning = await recordCxfExport(signedClaims, content, options.reexportReason, { exportRef: options.exportRunId })
    if (auditWarning) {
      if (typeof options.onExportWarnings === 'function') options.onExportWarnings([auditWarning])
      else console.warn('[CLAIM-it export] File generated but the export record was not saved:', auditWarning.warnings)
    }
    timing?.mark('generating CXF archive', {
      claimCount: claimsForPayload.length,
      bytes: content?.length || content?.byteLength || 0,
    })
    return {
      content,
      contentType: 'application/octet-stream',
      fileName: buildClaimItCxfFileName(cxfPayload),
    }
  }

  const isClaimItXml = format === 'xml'
  emitNhisExportProgress(options, isClaimItXml ? 'Generating XML' : 'Generating JSON', {
    current: claims.length,
    total: claims.length,
  })
  return {
    content: isClaimItXml ? buildNhisClaimItXml(payload) : JSON.stringify(payload, null, 2),
    contentType: isClaimItXml ? 'application/xml;charset=utf-8;' : 'application/json;charset=utf-8;',
    fileName: `CLAIM-it-HMS-${period.fileTag}.${format}`,
  }
}

const downloadTextFile = ({ content, contentType, fileName }, options = {}) => {
  const blob = new Blob([content], { type: contentType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
  options.exportTiming?.mark('triggering browser download', {
    fileName,
    bytes: blob.size,
  })
  emitNhisExportProgress(options, 'Download ready', { fileName, bytes: blob.size })
}

const getNhisClaimsFinalSubmissionReadiness = async (claims, organizationType, options = {}) => {
  const clinicalRules = organizationType === 'hospital' ? await getAllNhisClinicalRules() : DIAGNOSIS_TREATMENT_RULES
  const { providerClassLevel, nhisDrugCatalog } = await getNhisReadinessContext({ organizationType }, options)
  const allTariffServices = claims.flatMap((claim) => claim.nhis_claim_services || [])
  const currentNhiaTariffItems = await getMergedCurrentNhiaTariffItemsForServices(
    allTariffServices,
    options.currentNhiaTariffItems ?? options.nhiaTariffCatalog
  )
  const readinessClaims = claims.map((claim) => {
    const readiness = assessNhisClaimReadiness(
        {
          ...claim,
          organizationType: claim.organization_type || organizationType,
          providerClassLevel,
        },
        claim.nhis_claim_medicines || [],
        {
          finalSubmission: true,
          // Pharmacy choice: CXF export without prescription files (see Settings > Claim export).
          exportWithoutPrescriptionAttachments: options.exportWithoutPrescriptionAttachments,
          format: options.format,
          directSubmit: options.directSubmit,
          // A CC/CCC may be pending while a claim is being drafted in a live
          // bridge flow, but no output or direct submission may include it.
          requireCccCodeForExport: true,
          clinicalRules,
          enforcePrescribingLevel: true,
          providerClassLevel,
          // ✅ NHIA CONFIG PATCH START
          claimitValidationEnabled: options.claimitValidationEnabled,
          providerClassValidationMode: options.claimitValidationEnabled === false ? 'warn' : 'block',
          // ✅ NHIA CONFIG PATCH END
          // ✅ NHIS PHARMACY LEVEL PATCH START
          pharmacyLevel: options.pharmacyLevel,
          // ✅ NHIS PHARMACY LEVEL PATCH END
          // ✅ NHIS CLAIM LOGIC SEPARATION PATCH START
          tariffFacilityGroup: options.tariffFacilityGroup || options.tariff_facility_group,
          tariffCateringOption: options.tariffCateringOption || options.tariff_catering_option,
          // ✅ NHIS CLAIM LOGIC SEPARATION PATCH END
          nhisDrugCatalog,
          nhiaTariffServices: claim.nhis_claim_services || [],
          currentNhiaTariffItems,
        }
      )
    return {
      claim,
      blockers: readiness.blockers || [],
      warnings: readiness.warnings || [],
    }
  })

  return {
    incompleteClaims: readinessClaims
      .filter((item) => item.blockers.length)
      .map(({ claim, blockers }) => ({ claim, issues: blockers })),
    warningClaims: readinessClaims
      .filter((item) => item.warnings.length)
      .map(({ claim, warnings }) => ({ claim, issues: warnings })),
  }
}

const assertNhisClaimsReadyForFinalSubmission = async (claims, organizationType, options = {}) => {
  const { incompleteClaims } = await getNhisClaimsFinalSubmissionReadiness(claims, organizationType, options)

  if (incompleteClaims.length) {
    throw createNhisReadinessClaimsError(incompleteClaims)
  }
}

export const getNhisExportScrubWarnings = async (options = {}) => {
  const readiness = await getNhisExportClaimsAndBlockers(options)
  const readinessWarnings = await getNhisExportScrubWarningsForClaims(readiness, options)
  return mergeNhisReadinessSummaries([readinessWarnings])
}

const getNhisExportScrubWarningsForClaims = async (readiness, options = {}) => {
  const { warningClaims } = await getNhisClaimsFinalSubmissionReadiness(
    readiness.claims,
    readiness.organizationType,
    {
      ...options,
      format: readiness.format,
      directSubmit: readiness.directSubmit,
      exportPeriod: readiness.period,
    }
  )
  return warningClaims.map(({ claim, issues }) => summarizeNhisReadinessClaim(claim, issues))
}

const getNhisMissingCxfAttachmentIssues = (claims = [], organizationType = '', options = {}) => {
  if (normalizeOrganizationType(organizationType) === 'hospital') return []
  if (shouldExportWithoutPrescriptionAttachments({ ...options, format: 'cxf', directSubmit: false })) return []

  const missingClaims = claims.filter((claim) => !hasSavedPrescriptionFileReference(claim))
  if (!missingClaims.length) return []

  return [{
    type: 'attachment',
    title: 'Missing prescription attachments',
    message: `${missingClaims.length} claim${missingClaims.length === 1 ? '' : 's'} missing prescription attachments required for CXF export.`,
    claims: missingClaims.slice(0, 8).map((claim) => ({
      id: normalizeText(claim.id),
      claim_number: normalizeText(claim.claim_number || claim.claimNumber),
      patientName: [claim.surname, claim.other_names || claim.otherNames].filter(Boolean).join(' ').trim(),
      issues: ['Attach the scanned prescription PDF or JPEG before exporting this NHIS claim.'],
    })),
    readinessIssues: missingClaims.map((claim) => summarizeNhisReadinessClaim(
      claim,
      ['Attach the scanned prescription PDF or JPEG before exporting this NHIS claim.']
    )),
    total: missingClaims.length,
  }]
}

const getNhisCxfMemberIdentifierIssues = (claims = []) => {
  const invalidClaims = claims.flatMap((claim) => {
    const identifiers = resolveClaimItMemberIdentifiers(claim)
    const issues = []
    if (
      identifiers.cardSerialNo &&
      identifiers.memberNo &&
      identifiers.cardSerialNo === identifiers.memberNo &&
      identifiers.memberNoIsNumeric
    ) {
      issues.push('Card Serial No. cannot repeat the numeric NHIS/HIN membership number.')
    }
    if (/^\d+$/.test(identifiers.cardSerialNo)) {
      issues.push('Card Serial No. cannot be a purely numeric NHIS/HIN membership number.')
    }
    if (
      identifiers.rawCardSerialNo &&
      !isClaimItAlphaCardSerial(identifiers.rawCardSerialNo)
    ) {
      issues.push('Card Serial No. must be blank or a CLAIM-it card serial beginning with five alphabetic characters.')
    }
    if (identifiers.memberNoIsGhanaCard && !identifiers.hinIsValid) {
      issues.push('Ghana Card-linked claims must also have the numeric NHIS/HIN membership number in the HIN field before CXF export.')
    }
    if (!issues.length) return []
    return [{
      id: normalizeText(claim.id),
      claim_number: normalizeText(claim.claim_number || claim.claimNumber),
      patientName: [claim.surname, claim.other_names || claim.otherNames].filter(Boolean).join(' ').trim(),
      memberNo: identifiers.memberNo,
      cardSerialNo: identifiers.cardSerialNo,
      issues,
    }]
  })

  if (!invalidClaims.length) return []

  return [{
    type: 'member_identifiers',
    title: 'Invalid member/card identifiers',
    message: `${invalidClaims.length} claim${invalidClaims.length === 1 ? '' : 's'} have member/card identifier values that CLAIM-it will reject.`,
    claims: invalidClaims.slice(0, 8),
    readinessIssues: invalidClaims.map((claim) => ({
      id: claim.id,
      claim_number: claim.claim_number,
      patientName: claim.patientName,
      issues: claim.issues,
    })),
    total: invalidClaims.length,
  }]
}

const collectNhisExportBlockingIssues = async (claims, organizationType, options = {}) => {
  const issues = []

  try {
    await assertNhisClaimsReadyForFinalSubmission(claims, organizationType, options)
  } catch (error) {
    issues.push({
      type: 'readiness',
      title: 'Incomplete claim details',
      message: error?.message || 'One or more claims failed the NHIA readiness checklist.',
      claims: isNhisReadinessClaimsError(error)
        ? error.readinessIssues.slice(0, 8).map((claim) => ({
            id: claim.id,
            claim_number: claim.claim_number,
            patientName: claim.patientName,
            issues: claim.issues,
          }))
        : [],
      total: isNhisReadinessClaimsError(error) ? error.readinessIssues.length : undefined,
      readinessIssues: isNhisReadinessClaimsError(error) ? error.readinessIssues : [],
    })
  }

  const format = normalizeClaimItExportFormat(options.format || options.exportFormat || options.export_format || 'cxf')
  const directSubmit = Boolean(options.directSubmit && format !== 'cxf')
  if (!directSubmit && format === 'cxf') {
    issues.push(...getNhisMissingCxfAttachmentIssues(claims, organizationType, options))
    issues.push(...getNhisCxfMemberIdentifierIssues(claims))

    try {
      const payload = buildNhisClaimItExportPayload(claims, options)
      assertClaimItCxfExportConfigured({ ...options, ...payload })
    } catch (error) {
      issues.push({
        type: 'configuration',
        title: 'Missing CXF configuration',
        message: error?.message || 'CLAIM-it CXF export configuration is incomplete.',
      })
    }
  }

  const activeMedicationIssues = await getNhisExportActiveMedicationBlockers(claims, options)
  if (activeMedicationIssues.length) {
    issues.push({
      type: 'active_medication',
      title: 'Active medication refill too early',
      message: `${activeMedicationIssues.length} claim${activeMedicationIssues.length === 1 ? '' : 's'} have active medication coverage still remaining. Correct the claim or wait until coverage ends before export.`,
      claims: activeMedicationIssues.slice(0, 8),
      total: activeMedicationIssues.length,
      readinessIssues: activeMedicationIssues,
    })
  }

  return issues
}

// Claims in the selected period that haven't reached served/submitted status yet
// never enter collectNhisExportBlockingIssues (it only ever sees export-eligible
// claims). Report them as their own blocking issue, reusing the same readiness
// checks already run for final submission, so a period is never silently missing
// claims from its export/scrub report just because they're still in progress.
const getNhisNotYetReadyClaimsIssue = async (notYetReadyClaims = [], organizationType, options = {}) => {
  if (!notYetReadyClaims.length) return null

  const { incompleteClaims } = await getNhisClaimsFinalSubmissionReadiness(notYetReadyClaims, organizationType, options)
  const extraBlockersByClaimId = new Map(
    incompleteClaims.map(({ claim, issues }) => [normalizeText(claim.id), issues])
  )

  const readinessIssues = notYetReadyClaims.map((claim) => {
    const statusLabel = normalizeText(claim.status) || 'draft'
    const extraBlockers = extraBlockersByClaimId.get(normalizeText(claim.id)) || []
    return summarizeNhisReadinessClaim(claim, [
      `Not yet ready for export (claim status: ${statusLabel}).`,
      ...extraBlockers,
    ])
  })

  return {
    type: 'not_yet_ready',
    title: 'Claims not yet served or submitted',
    message: `${notYetReadyClaims.length} claim${notYetReadyClaims.length === 1 ? '' : 's'} in this period are not yet served/submitted and are not included in the export.`,
    claims: readinessIssues.slice(0, 8),
    total: notYetReadyClaims.length,
    readinessIssues,
  }
}

const throwNhisExportBlockingIssues = (issues = []) => {
  const claimIssuesByKey = new Map()

  for (const issue of issues) {
    const readinessIssues = Array.isArray(issue.readinessIssues) && issue.readinessIssues.length
      ? issue.readinessIssues
      : Array.isArray(issue.claims)
        ? issue.claims.map((claim) => ({
            ...claim,
            issues: Array.isArray(claim.issues) && claim.issues.length ? claim.issues : [issue.message].filter(Boolean),
          }))
        : []

    for (const claim of readinessIssues) {
      const key = normalizeText(claim.id || claim.claim_number || claim.patientName)
      if (!key) continue
      const current = claimIssuesByKey.get(key)
      if (!current) {
        claimIssuesByKey.set(key, {
          claim,
          issues: Array.isArray(claim.issues) ? claim.issues : [],
        })
      } else {
        current.issues = Array.from(new Set([
          ...current.issues,
          ...(Array.isArray(claim.issues) ? claim.issues : []),
        ]))
      }
    }
  }

  const incompleteClaims = Array.from(claimIssuesByKey.values())
  if (incompleteClaims.length) {
    throw createNhisReadinessClaimsError(incompleteClaims)
  }

  const first = issues[0]
  throw new Error(first?.message || 'One or more export blockers must be fixed before exporting.')
}

const markNhisServedClaimsSubmitted = async (claims) => {
  await markNhisClaimsSubmittedByRoute(claims)
}

const getNhisExportNow = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()

const emitNhisExportProgress = (options = {}, stage, metadata = {}) => {
  if (typeof options.onProgress === 'function') {
    options.onProgress({ stage, ...metadata })
  }
}

const createNhisExportTiming = (options = {}) => {
  const timings = []
  const startedAt = getNhisExportNow()
  let previousAt = startedAt

  const mark = (stage, metadata = {}) => {
    const now = getNhisExportNow()
    const entry = {
      stage,
      durationMs: Math.round(now - previousAt),
      totalMs: Math.round(now - startedAt),
      ...metadata,
    }
    timings.push(entry)
    previousAt = now
    if (typeof options.onTiming === 'function') options.onTiming(entry, timings)
    if (options.debugNhisExportTimings && typeof console !== 'undefined') {
      console.info('[NHIS CXF export timing]', entry)
    }
    return entry
  }

  return { mark, timings, startedAt }
}

const getDirectSubmissionPeriodForClaim = (claim = {}) => {
  const serviceDate = getNhisClaimExportDate(claim) || toNhisCalendarDate()
  return normalizeNhisExportPeriod({ mode: 'custom', fromDate: serviceDate, toDate: serviceDate })
}

// Rejects empty/whitespace paths (normalizeText already reduces these to ''),
// the literal strings a bad serialization can leave behind, and path
// traversal sequences. Storage paths for this bucket are always
// "<claimId>/<fileName>"-shaped, so a bare ".." segment is never legitimate.
const isValidNhisPrescriptionStoragePath = (path) =>
  Boolean(path) && path !== 'null' && path !== 'undefined' && !path.includes('..')

const hydrateNhisPrescriptionUrlsForTransfer = async (claims = [], options = {}) => {
  if (shouldUseBranchServer()) return claims

  const claimsNeedingUrls = claims.filter((claim) =>
    normalizeText(claim.prescription_file_path) && !normalizeText(claim.prescription_file_url)
  )
  if (!claimsNeedingUrls.length) return claims

  emitNhisExportProgress(options, 'Processing attachments', {
    current: 0,
    total: claimsNeedingUrls.length,
  })

  const invalidPathClaims = claimsNeedingUrls.filter(
    (claim) => !isValidNhisPrescriptionStoragePath(normalizeText(claim.prescription_file_path))
  )
  const uniquePaths = Array.from(new Set(
    claimsNeedingUrls
      .map((claim) => normalizeText(claim.prescription_file_path))
      .filter(isValidNhisPrescriptionStoragePath)
  ))
  const signedUrlsByPath = new Map()
  const storage = supabase.storage.from('nhis-prescriptions')

  if (typeof storage.createSignedUrls === 'function') {
    const chunks = chunkArray(uniquePaths, NHIS_PRESCRIPTION_SIGNED_URL_BATCH_SIZE)
    const runId = options.exportRunId || ''
    const { errors } = await mapWithConcurrency(chunks, NHIS_SIGNED_URL_CHUNK_CONCURRENCY, async (chunk, chunkIndex) => {
      if (typeof console !== 'undefined') {
        console.info(`[NHIS CXF]${runId ? ` [${runId}]` : ''} Creating signed URLs chunk ${chunkIndex + 1}/${chunks.length}, ${chunk.length} paths`)
      }
      const chunkStartedAt = getNhisExportNow()
      const { data, error } = await storage.createSignedUrls(chunk, 60 * 60)
      if (error) throw error
      ;(data || []).forEach((item, index) => {
        const path = normalizeText(item?.path || chunk[index])
        const signedUrl = normalizeText(item?.signedUrl || (item && 'signedURL' in item ? item.signedURL : ''))
        if (path && signedUrl) signedUrlsByPath.set(path, signedUrl)
      })
      if (typeof console !== 'undefined') {
        console.info(`[NHIS CXF]${runId ? ` [${runId}]` : ''} Completed signed URLs chunk ${chunkIndex + 1}/${chunks.length} in ${Math.round(getNhisExportNow() - chunkStartedAt).toLocaleString()} ms`)
      }
    })
    const firstFailedIndex = errors.findIndex(Boolean)
    if (firstFailedIndex !== -1) {
      const error = errors[firstFailedIndex]
      throw new Error(
        `Unable to prepare prescription attachment links for export. ` +
        `Storage signing chunk ${firstFailedIndex + 1} of ${chunks.length} failed: ${error?.message || error}`
      )
    }
  } else {
    await Promise.all(uniquePaths.map(async (path) => {
      const signedUrl = await getNhisPrescriptionSignedUrl(path, 60 * 60)
      if (signedUrl) signedUrlsByPath.set(path, signedUrl)
    }))
  }

  emitNhisExportProgress(options, 'Processing attachments', {
    current: claimsNeedingUrls.length,
    total: claimsNeedingUrls.length,
  })

  // A path that never resolved to a signed URL — because the storage API
  // returned fewer items than requested, or the stored path itself was
  // invalid — must never be silently dropped. The claim would otherwise
  // reach the CXF payload with no prescription attached and no indication
  // why. Surface exactly which claims are affected instead.
  const unresolvedClaims = [
    ...invalidPathClaims,
    ...claimsNeedingUrls.filter((claim) => {
      const path = normalizeText(claim.prescription_file_path)
      return isValidNhisPrescriptionStoragePath(path) && !signedUrlsByPath.has(path)
    }),
  ]
  if (unresolvedClaims.length) {
    const claimList = unresolvedClaims
      .map((claim) => normalizeText(claim.claim_number || claim.claimNumber) || 'unnumbered claim')
      .join(', ')
    throw new Error(
      `Unable to prepare prescription attachment links for export. ` +
      `${unresolvedClaims.length} claim${unresolvedClaims.length === 1 ? '' : 's'} could not be resolved to a valid attachment: ${claimList}.`
    )
  }

  return claims.map((claim) => {
    const path = normalizeText(claim.prescription_file_path)
    if (!path || normalizeText(claim.prescription_file_url)) return claim
    const signedUrl = signedUrlsByPath.get(path)
    return signedUrl ? { ...claim, prescription_file_url: signedUrl } : claim
  })
}

const buildHostedDirectSubmissionPayload = async (payload, options = {}) => {
  const format = normalizeClaimItExportFormat(options.directPayloadFormat || options.exportFormat || 'json')
  if (format === 'xml') {
    return {
      payload,
      payloadContent: buildNhisClaimItXml(payload),
      contentType: 'application/xml;charset=utf-8',
    }
  }

  const directPayload = format === 'json'
    ? await buildNhisClaimItDirectJsonPayload(payload)
    : payload

  return {
    payload: directPayload,
    contentType: 'application/json',
  }
}

const submitNhisClaimsDirect = async (claims, period, options = {}) => {
  const directApiSource = options.directApiSource === 'branch' ? 'branch' : 'hosted'
  const integrationMode = normalizeNhiaIntegrationMode(options.integrationMode || options.integration_mode, '')
  const exportFormat = normalizeClaimItExportFormat(options.format || options.exportFormat || options.export_format || 'json')
  const directPayloadFormat = normalizeClaimItExportFormat(options.directPayloadFormat || options.direct_payload_format || exportFormat)
  if (exportFormat === 'cxf' || directPayloadFormat === 'cxf') {
    console.info('[NHIS submission route]', {
      route: 'blocked_cxf_api_import',
      integrationMode,
      exportFormat,
      directPayloadFormat,
      claimCount: claims.length,
    })
    throw new Error(CLAIMIT_CXF_API_BLOCK_MESSAGE)
  }
  const requiresBranchClaimIt = isClaimItBridgeMode(integrationMode)
  if (requiresBranchClaimIt || directApiSource === 'branch') {
    claims = (await getExportSigningEvidence(claims)).claims
  }
  const claimsForSubmission = directApiSource === 'hosted'
    ? await hydrateNhisPrescriptionUrlsForTransfer(claims, options)
    : claims
  const payload = buildNhisClaimItExportPayload(claimsForSubmission, {
    ...options,
    exportPeriod: period,
  })
  const submitDirectPayload = requiresBranchClaimIt || directApiSource === 'branch'
    ? submitNhiaDirectPayload
    : submitHostedNhiaDirectPayload
  let directPayload
  if (requiresBranchClaimIt || directApiSource === 'branch') {
    const relationalPayload = await buildNhisClaimItDirectJsonPayload(payload)
    directPayload = directPayloadFormat === 'xml'
      ? {
          payload: relationalPayload,
          payloadContent: buildNhisClaimItDirectXml(relationalPayload),
          contentType: 'application/xml;charset=utf-8',
        }
      : {
          payload: relationalPayload,
          contentType: 'application/json',
        }
  } else {
    directPayload = await buildHostedDirectSubmissionPayload(payload, options)
  }

  console.info('[NHIS submission route]', {
    route: requiresBranchClaimIt || directApiSource === 'branch'
      ? 'local_branch_direct_submit'
      : 'hosted_direct_submit',
    integrationMode,
    exportFormat,
    directPayloadFormat,
    claimCount: claims.length,
  })

  const request = {
    ...directPayload,
    claimIds: claims.map((claim) => claim.id).filter(Boolean),
    organizationId: normalizeText(options.organizationId || options.organization_id),
    ...(!requiresBranchClaimIt && directApiSource === 'hosted'
      ? { submissionAction: options.action || 'nhis.direct_submit' }
      : { action: options.action || 'nhis.direct_submit' }),
  }

  try {
    return await submitDirectPayload(request)
  } catch (error) {
    if (requiresBranchClaimIt && isClaimItBridgeUnavailableError(error)) {
      throw new Error(
        'The local branch server or CLAIM-it is not reachable. Start both services and submit again. ' +
        'The browser is not permitted to send claims directly to CLAIM-it.'
      )
    }
    throw error
  }
}

/**
 * Generates an XML/JSON CLAIM-it HMS Toolkit batch, or a review CSV, and triggers download.
 */
const getNhisExportClaimsAndBlockers = async (options = {}) => {
  emitNhisExportProgress(options, 'Loading claims')
  const timing = options.exportTiming
  const format = normalizeClaimItExportFormat(options.format || options.exportFormat || options.export_format || 'cxf')
  const directSubmit = Boolean(options.directSubmit && format !== 'cxf')
  const exportableStatuses = directSubmit ? ['served'] : ['served', 'submitted']
  // A single-claim export (options.explicitClaims) supplies its own claim list
  // and a period derived from that claim's own service date, bypassing the
  // period-based DB query below — every check after this point (partition,
  // duplicate groups, blocking issues, not-yet-ready) runs identically for
  // both batch and single-claim export, so no export rule differs between them.
  const hasExplicitClaims = Array.isArray(options.explicitClaims)
  const period = options.explicitPeriod || normalizeNhisExportPeriod(options)
  // Fetch every claim in the period regardless of status (no `statuses` filter) so
  // claims still in draft/pending_serving/returned_for_review are visible to the
  // same validation pass instead of being silently excluded before any check runs.
  const periodClaims = hasExplicitClaims
    ? options.explicitClaims
    : await getNhisClaimsForPeriod({
        ...period,
        organizationId: options.organizationId || options.organization_id,
      })
  timing?.mark('loading claims', { rowCount: periodClaims.length })
  if (!periodClaims.length) {
    const statusLabel = directSubmit ? 'served' : 'served or submitted'
    throw new Error(`No ${statusLabel} claims found for ${period.label}.`)
  }
  const claims = periodClaims.filter((claim) =>
    exportableStatuses.includes(normalizeText(claim.status).toLowerCase())
  )
  const notYetReadyClaims = periodClaims.filter((claim) =>
    !exportableStatuses.includes(normalizeText(claim.status).toLowerCase())
  )
  const organizationType = normalizeOrganizationType(options.organizationType)
  const earlyRefillExportPolicy = await getNhisEarlyRefillExportPolicy(
    options.organizationId || options.organization_id
  )
  const releasedEarlyRefillAlerts = []
  const blockerOptions = {
    ...options,
    format,
    directSubmit,
    exportPeriod: period,
    // NHIS-007: collected while blockers are evaluated, audited at export time.
    allowEarlyRefillExports: earlyRefillExportPolicy.allow_early_refill_exports === true,
    releasedEarlyRefillAlerts,
  }
  const allDuplicateGroups = buildNhisDuplicateClaimGroups(claims)
  const { blocking: duplicateGroups, reviewed: reviewedDuplicateGroups } = allDuplicateGroups.length
    ? partitionNhisDuplicateGroups(
        allDuplicateGroups,
        await loadActiveNhisDuplicateReviews(
          normalizeText(options.organizationId || options.organization_id || claims[0]?.organization_id)
        )
      )
    : { blocking: [], reviewed: [] }
  timing?.mark('checking duplicate groups', {
    duplicateGroupCount: duplicateGroups.length,
    reviewedDuplicateGroupCount: reviewedDuplicateGroups.length,
  })
  emitNhisExportProgress(options, 'Checking export blockers', { current: 0, total: claims.length })
  const exportBlockingIssues = claims.length
    ? await collectNhisExportBlockingIssues(claims, organizationType, blockerOptions)
    : []
  const notYetReadyIssue = await getNhisNotYetReadyClaimsIssue(notYetReadyClaims, organizationType, blockerOptions)
  if (notYetReadyIssue) exportBlockingIssues.push(notYetReadyIssue)
  timing?.mark('checking export blockers', { blockerCount: exportBlockingIssues.length })
  return {
    period,
    format,
    directSubmit,
    claims,
    notYetReadyClaims,
    organizationType,
    duplicateGroups,
    reviewedDuplicateGroups,
    // Duplicate groups are always blocked pending the per-group review.
    duplicateExportsAllowed: false,
    earlyRefillExportsAllowed: earlyRefillExportPolicy.allow_early_refill_exports === true,
    earlyRefillExportPolicy,
    releasedEarlyRefillClaims: buildNhisEarlyRefillReleaseSummary(releasedEarlyRefillAlerts),
    exportBlockingIssues,
  }
}

// Export a single claim through the exact same pipeline as batch export
// (readiness, blocking issues, duplicate-group check, CXF/CSV/XML generation)
// by handing getNhisExportClaimsAndBlockers an explicit one-claim list and a
// period derived from that claim's own service date — no export rule differs
// between this and a batch export; see getDirectSubmissionPeriodForClaim for
// the equivalent pattern already used for single-claim direct-API submission.
export const prepareNhisSingleClaimExport = async (claimId, options = {}) => {
  const claim = options.claim || await getNhisClaimForSubmission(claimId)
  const period = getDirectSubmissionPeriodForClaim(claim)
  return await prepareNhisClaimsExport({
    ...options,
    explicitClaims: [claim],
    explicitPeriod: period,
  })
}

export const prepareNhisClaimsExport = async (options = {}) => {
  const exportTiming = options.exportTiming || createNhisExportTiming(options)
  const preparedOptions = { ...options, exportTiming }
  const readiness = await getNhisExportClaimsAndBlockers(preparedOptions)
  const durationRepairReview = buildNhisDurationRepairReview(readiness.claims)
  if ((readiness.duplicateGroups.length && !readiness.duplicateExportsAllowed) || readiness.exportBlockingIssues.length) {
    exportTiming.mark('skipping warning checks due to blockers', {
      duplicateGroupCount: readiness.duplicateGroups.length,
      blockerCount: readiness.exportBlockingIssues.length,
    })
    return {
      ...readiness,
      durationRepairReview,
      warningClaims: [],
      exportTiming,
    }
  }
  emitNhisExportProgress(preparedOptions, 'Checking scrub warnings', {
    current: 0,
    total: readiness.claims.length,
  })
  const readinessWarnings = await getNhisExportScrubWarningsForClaims(readiness, preparedOptions)
  const warningClaims = mergeNhisReadinessSummaries([readinessWarnings])
  exportTiming.mark('checking scrub warnings', { warningCount: warningClaims.length })

  return {
    ...readiness,
    durationRepairReview,
    warningClaims,
    exportTiming,
  }
}

export const checkNhisExportReadiness = async (options = {}) => {
  const readiness = options.preparedReadiness || await getNhisExportClaimsAndBlockers(options)
  const durationRepairReview = readiness.durationRepairReview || buildNhisDurationRepairReview(readiness.claims)
  if (durationRepairReview.repairRows.length) {
    throw new Error(`${durationRepairReview.repairRows.length} medicine duration value(s) require repair before export.`)
  }
  if (readiness.duplicateGroups.length && !readiness.duplicateExportsAllowed) {
    throw createNhisDuplicateClaimsError(readiness.duplicateGroups, {
      exportBlockingIssues: readiness.exportBlockingIssues,
    })
  }
  if (readiness.exportBlockingIssues.length) {
    throwNhisExportBlockingIssues(readiness.exportBlockingIssues)
  }
  return {
    count: readiness.claims.length,
    period: readiness.period,
    format: readiness.format,
    directSubmit: readiness.directSubmit,
  }
}

export const exportNhisClaimsFile = async (options = {}) => {
  const {
    period,
    format,
    directSubmit,
    claims,
    organizationType,
    duplicateGroups,
    duplicateExportsAllowed = false,
    exportBlockingIssues,
    durationRepairReview,
    exportTiming,
  } = options.preparedReadiness || await prepareNhisClaimsExport(options)
  const fileTiming = exportTiming || createNhisExportTiming(options)
  const exportOptions = { ...options, exportTiming: fileTiming }

  if (options.directSubmit && format === 'cxf') {
    console.info('[NHIS submission route]', {
      route: 'manual_cxf_export_required',
      exportFormat: format,
      period: period.label,
    })
  }
  if (duplicateGroups.length && !duplicateExportsAllowed) {
    throw createNhisDuplicateClaimsError(duplicateGroups, { exportBlockingIssues })
  }
  if (exportBlockingIssues.length) {
    throwNhisExportBlockingIssues(exportBlockingIssues)
  }
  if ((durationRepairReview || buildNhisDurationRepairReview(claims)).repairRows.length) {
    throw new Error('Medicine duration repair and review must be completed before export.')
  }

  if (directSubmit) {
    const result = await submitNhisClaimsDirect(claims, period, {
      ...exportOptions,
      organizationType,
      action: 'nhis.direct_batch_submit',
    })
    if (result?.queued) return { queued: true, count: claims.length }
    await markNhisServedClaimsSubmitted(claims)
    return claims.length
  }

  console.info('[NHIS submission route]', {
    route: format === 'cxf' ? 'export_cxf_manual_claimit_import' : 'export_file',
    exportFormat: format,
    period: period.label,
    claimCount: claims.length,
  })
  const file = await createNhisExportFile(claims, period, { ...exportOptions, format, organizationType })
  downloadTextFile(file, exportOptions)

  return claims.length
}

export const submitNhisClaimDirect = async (id, options = {}) => {
  const claim = options.claim || await getNhisClaimForSubmission(id)
  const organizationType = normalizeOrganizationType(options.organizationType || claim.organization_type)
  await assertNoDuplicateNhisClaimInStore({
    memberNo: claim.member_no,
    hin: claim.hin,
    surname: claim.surname,
    otherNames: claim.other_names,
    serviceDate: claim.service_date_from,
    totalAmount: claim.total_amount,
    cccNo: claim.ccc_no,
    medicines: claim.nhis_claim_medicines,
    patientId: claim.patient_id,
    status: claim.status,
    onCccDuplicateSignal: options.onCccDuplicateSignal,
    ignoreClaimId: claim.id || id,
    useBranchServer: options.useBranchServer || options.directApiSource === 'branch',
  })
  await assertNhisClaimsReadyForFinalSubmission([claim], organizationType, options)
  const period = getDirectSubmissionPeriodForClaim(claim)
  const result = await submitNhisClaimsDirect([claim], period, {
    ...options,
    organizationType,
    action: 'nhis.direct_claim_submit',
  })
  if (result?.queued) return result
  await markNhisServedClaimsSubmitted([claim])
  return result
}

export const exportNhisMonthlyFile = async (yearMonth, options = {}) =>
  await exportNhisClaimsFile({ ...options, mode: 'month', yearMonth })

export const exportNhisMonthlyCSV = async (yearMonth, options = {}) =>
  await exportNhisMonthlyFile(yearMonth, { ...options, format: 'csv' })


/**
 * Latest telephone number saved on a previous claim for this member, so staff
 * do not retype it. Returns '' when none is found or the lookup is unavailable
 * (offline, or the column has not been added yet).
 */
export const getLatestNhisPatientPhone = async ({ memberNo } = {}) => {
  const member = normalizeNhiaMemberNumber(memberNo)
  if (!member || shouldUseBranchServer()) return ''
  try {
    const { data, error } = await supabase
      .from('nhis_claims')
      .select('patient_phone')
      .eq('member_no', member)
      .not('patient_phone', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
    if (error) return ''
    return normalizeText(data?.[0]?.patient_phone)
  } catch {
    return ''
  }
}

/**
 * Saves the telephone number entered on the serving form. This is a separate
 * step after the claim itself has been saved, so a problem here can never stop
 * a claim from being saved or served. The linked patient record, when there is
 * one, is updated too.
 */
export const saveNhisClaimPatientPhone = async (claimId, phone, { patientId = '' } = {}) => {
  const value = normalizeText(phone)
  if (!claimId || !value) return
  const { error } = await supabase
    .from('nhis_claims')
    .update({ patient_phone: value })
    .eq('id', claimId)
  if (error) throw error

  if (patientId) {
    const { error: patientError } = await supabase
      .from('patients')
      .update({ phone: value })
      .eq('id', patientId)
    if (patientError) throw patientError
  }

  await tryLogAuditEvent({
    eventType: 'nhis_claim.patient_phone_saved',
    entityType: 'nhis_claims',
    entityId: claimId,
    action: 'update',
    details: { patient_record_updated: Boolean(patientId) },
  })
}
