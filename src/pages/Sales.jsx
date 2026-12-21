import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Search, Trash2, Plus, Minus, ShoppingCart, Printer, Download, X, CheckCircle2, ArrowLeft, FileText } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { dispatchHealthflowDataChanged } from '../lib/appEvents'
import {
  createPosSale,
  getPosRecentSales,
  getPosSaleById,
  refundPosSale,
} from '../services/salesApi'
import { createClaim } from '../services/claimsService'
import {
  checkNhisActiveMedicationOverlap,
  createNhisClaim,
  generateHostedNhiaCcCode,
  getNhiaApiSettings,
  normalizeNhisCcCode,
} from '../services/nhisService'
import { cccIntegration } from '../services/cccIntegrationService'
import { getAllPatients } from '../services/patientService'
import { getPharmacySettings } from '../services/settingsService'
import { getBranches } from '../services/branchService'
import { getOnlinePaymentSettings, initiateOnlinePayment } from '../services/paymentService'
import {
  closeBranchPosSession,
  generateNhiaCcCode as generateBranchNhiaCcCode,
  getBranchCccPolicy,
  getBranchInventory,
  getBranchPosSession,
  getBranchPosBootstrap,
  getBranchServerConfig,
  getBranchServerHealth,
  getBranchSyncStatus,
  initiateBranchPayment,
  isBranchServerEnabled,
  openBranchPosSession,
  pullBranchInventory,
  pullBranchReferenceData,
  saveBranchServerConfig,
  searchBranchInventory,
  searchBranchPatients,
} from '../services/branchServerApi'
import { closeShift, getOpenShiftForUser, openShift } from '../services/shiftService'
import { printReceipt, downloadReceiptPDF, formatSaleForReceipt } from '../services/receiptService'
import { confirmAction } from '../utils/actionConfirmation'
import { mayRefundSales } from '../utils/refundPermission'
import { requestAppPrompt } from '../utils/appDialog'
import {
  createOfflineSaleNumber,
  getOfflineSalesSummary,
  queueOfflineSale,
  subscribeOfflineSalesQueue,
  syncOfflineSales,
} from '../services/offlineSalesQueue'
import {
  filterCachedPatients,
  filterCachedDrugs,
  loadOfflinePosSnapshot,
  saveOfflinePosSnapshot,
} from '../services/offlinePosCache'
import { clearUnsavedDraft, loadUnsavedDraft, saveUnsavedDraft } from '../services/unsavedDraftRecovery'
import { searchDrugs } from '../services/drugService'
import { tryLogAuditEvent } from '../services/auditService'
import { isSupabaseConfigured } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import { useTenant } from '../context/TenantContext'
import { useBranchScope } from '../hooks/useBranchScope'
import { useOnlineStatus } from '../hooks/useOnlineStatus'
import { hasRole } from '../utils/roles'
import {
  NHIS_POS_CCC_OVERRIDE_REASON_MAX_LENGTH,
  buildNhisPosCccOverrideNote,
  canOverrideNhisPosCcc,
  getNhisPosCccIssue,
} from '../utils/nhisPosCccRule'
import {
  buildNhisPosCccContext,
  canGenerateNhisCccAtPos,
  canUseNhisPosCccGeneration,
  getNhisPosCccRoute,
  getNhisPosCccUnavailableReason,
  interpretNhisPosCccResult,
  buildNhisPosAttendanceDetails,
  getNhisPosAttendanceClaimFields,
  buildNhisPosAttendanceMismatchNote,
} from '../utils/nhisPosCccGeneration'
import { getNhisMembershipDateWarning } from '../utils/nhisMembershipDates'
import { getInStockPosDrugs } from '../utils/posInventory'
import { formatExpiryDate, getExpiredSaleMessage, isExpiredMedicine } from '../utils/medicineExpiry'
import { isPriceMissing, NO_PRICE_SALE_MESSAGE } from '../utils/incompleteStock'
import {
  normalizeNhiaMemberNumber,
  validateNhiaMemberNumberFormat,
} from '../utils/nhiaMemberNumber'
import { TILL_REVIEW_CLAIM_STATE, toTillReviewSupplyState } from '../../local-branch-server/src/nhisTillReviewClaim.js'
import { describeInstructions, toNhisDirections } from '../../local-branch-server/src/medicineInstructions.js'
import MedicineInstructionsDialog from '../components/MedicineInstructions/MedicineInstructionsDialog'
import MedicineSlipPreview from '../components/MedicineInstructions/MedicineSlipPreview'
import { getFacilityName } from '../utils/facilityBranding'
import { formatAppDateTime } from '../utils/date'
// ✅ NHIS PHARMACY LEVEL PATCH START
import {
  assessMedicinePharmacyLevel,
  getEffectivePharmacyLevel,
} from '../utils/nhisPharmacyLevel'
// ✅ NHIS PHARMACY LEVEL PATCH END
import Receipt from '../components/Receipt/Receipt'
import DiagnosisSelector from '../components/DiagnosisSelector/DiagnosisSelector'
import { getEffectiveSellingPrice, getNhisCatalogPrice, hasNhisCatalogPrice } from '../utils/drugPricing'
import {
  NHIS_CATALOGUE_ONLY_LIST_NOTE,
  getNhisCatalogueOnlyNotListedMessage,
  isNhisCatalogueDrug,
  isNhisCatalogueOnlyPolicy,
  moveCartFromNhis,
  moveCartToNhis,
} from '../utils/nhisCatalogueOnlyTill'
import { calculatePrivateInsuranceSettlement, reconcilePrivateInsuranceInputs } from '../utils/privateInsuranceSettlement'
import {
  buildPrivateInsuranceClaimItems,
  calculatePrivateInsuranceCover,
  findInsurerConfig,
  getMonthBounds,
} from '../utils/privateInsurancePricing'
import { getInsurancePatientVisits, getInsuranceProviders } from '../services/insuranceService'
import {
  calculateNhisSplitSettlement,
  getNhisCashChange,
  getNhisSettlementImbalance,
  NHIS_LINE_COVERAGE,
} from '../utils/nhisSplitSettlement'
import { DEFAULT_FACILITY_NAME } from '../utils/facilityBranding'
import { useNhisEarlyRefillClearance } from '../hooks/useNhisEarlyRefillClearance'
import { NHIS_EARLY_REFILL_MESSAGES, canApproveNhisEarlyRefill } from '../utils/nhisEarlyRefillServing'
import './Sales.css'

const POS_DRUG_SEARCH_LIMIT = 30
const RECENT_SALES_LIMIT = 8
const POS_PATIENT_SEARCH_LIMIT = 8
const POS_BOOTSTRAP_PATIENT_LIMIT = 50
const POS_SEARCH_DEBOUNCE_MS = 180

const BRANCH_SYNC_LABELS = {
  patients: 'Patients',
  claims: 'Claims',
  nhis_drugs: 'NHIS Drugs',
  nhis_clinical_rules: 'NHIS Clinical Rules',
  nhis_claims: 'NHIS Claims',
  suppliers: 'Suppliers',
  purchases: 'Purchases',
  sales: 'Sales',
}

const formatPatientOption = (patient) =>
  [patient?.full_name, patient?.phone ? `(${patient.phone})` : null].filter(Boolean).join(' ')

const compactPatientLookup = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '')

const formatAmountInput = (value) => Number(value || 0).toFixed(2)

const isNhisPatient = (patient) =>
  String(patient?.insurance_provider || '').trim().toLowerCase() === 'nhis'

const normalizeOrganizationType = (value) => {
  const normalized = String(value || '').trim().toLowerCase()
  return normalized === 'hospital' ? 'hospital' : 'pharmacy'
}

const getNhiaMemberNumber = (patient) =>
  patient?.insurance_id || patient?.nhis_member_no || patient?.nhis_hin || ''

const validateNhiaMemberNumber = validateNhiaMemberNumberFormat

const getNhisCalendarDate = (value = new Date()) => {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Accra',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

const getNhisCoveredUnitPrice = (item) => {
  const retailPrice = Number.parseFloat(item?.price) || 0
  const nhisPrice = Number.parseFloat(item?.nhisPrice)
  return item?.nhisCode && Number.isFinite(nhisPrice) && nhisPrice > 0
    ? Math.min(nhisPrice, retailPrice)
    : 0
}

// The membership period NHIA returned with the CC code, checked against today's sale.
const getPosMembershipWarning = (attendance) => getNhisMembershipDateWarning({
  startDate: attendance?.eligibilityStartDate,
  endDate: attendance?.eligibilityEndDate,
  visitDate: getNhisCalendarDate(),
})

const splitPatientNameForNhis = (patient) => {
  const explicitSurname = String(patient?.surname || patient?.last_name || '').trim()
  const explicitOtherNames = String(patient?.other_names || patient?.first_name || '').trim()
  if (explicitSurname) {
    return { surname: explicitSurname, otherNames: explicitOtherNames }
  }

  const parts = String(patient?.full_name || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length <= 1) {
    return { surname: parts[0] || '', otherNames: '' }
  }

  return {
    surname: parts[parts.length - 1],
    otherNames: parts.slice(0, -1).join(' '),
  }
}

const mergePharmacySettingsWithOrganization = (settings, organization) => ({
  ...(settings || {}),
  pharmacy_name: settings?.pharmacy_name || organization?.name || DEFAULT_FACILITY_NAME,
  phone: settings?.phone || organization?.phone || null,
  email: settings?.email || organization?.email || null,
  website: settings?.website || organization?.website || null,
  address: settings?.address || organization?.address || null,
  city: settings?.city || organization?.city || null,
  region: settings?.region || organization?.region || null,
  logo_url: settings?.logo_url || organization?.logo_url || null,
  slogan: settings?.slogan || organization?.slogan || null,
  license_number: settings?.license_number || organization?.license_number || null,
  facility_type: settings?.facility_type || organization?.organization_type || null,
  report_footer: settings?.report_footer || null,
  // ✅ NHIS PHARMACY LEVEL PATCH START
  pharmacy_level: settings?.pharmacy_level || organization?.pharmacy_level || null,
  // ✅ NHIS PHARMACY LEVEL PATCH END
})

const mapBranchPosSession = (session, branch) => {
  if (!session?.id || !session?.branchId) {
    return null
  }

  return {
    id: session.id,
    branch_id: session.branchId,
    branches: branch || { id: session.branchId, name: 'Local branch' },
    opening_cash: session.openingCash,
    expected_cash: session.expectedCash,
    status: session.status,
    isLocalPosShift: true,
  }
}

const mergeById = (primary = [], secondary = []) => {
  const rows = new Map()
  ;[...secondary, ...primary].forEach((row) => {
    if (row?.id) {
      rows.set(row.id, row)
    }
  })
  return [...rows.values()]
}

const Sales = () => {
  const [searchParams, setSearchParams] = useSearchParams()
  const { user, displayName, role, assignedRoles, profile, organization } = useAuth()
  const { requestEarlyRefillClearance, earlyRefillDialog } = useNhisEarlyRefillClearance({
    canApprove: canApproveNhisEarlyRefill(role, assignedRoles),
    needsApproverMessage: NHIS_EARLY_REFILL_MESSAGES.needsApproverAtTill,
  })
  const { notify } = useNotification()
  const { canUseNhisTopups, nhisTopUpPolicy } = useTenant()
  // BRANCH-001: staff who belong to a branch see that branch's recent sales only.
  const branchScopeId = useBranchScope()
  const isOnline = useOnlineStatus()
  const [drugs, setDrugs] = useState([])
  const [drugSearchLoading, setDrugSearchLoading] = useState(false)
  const [drugSearchMessage, setDrugSearchMessage] = useState('')
  const [patients, setPatients] = useState([])
  const [patientSearchLoading, setPatientSearchLoading] = useState(false)
  const [cart, setCart] = useState([])
  const [searchTerm, setSearchTerm] = useState('')
  const [patientId, setPatientId] = useState('')
  const [patientSearchTerm, setPatientSearchTerm] = useState('')
  const [isPatientSearchOpen, setIsPatientSearchOpen] = useState(false)
  const [highlightedPatientIndex, setHighlightedPatientIndex] = useState(0)
  const [paymentMethod, setPaymentMethod] = useState('cash')
  // NHIS-009: lines that are not on the NHIS catalogue, kept aside for a cash sale while an NHIS
  // sale is open at a pharmacy that does not take top-ups.
  const [heldCashItems, setHeldCashItems] = useState([])
  const [paymentProvider, setPaymentProvider] = useState('hubtel')
  const [paymentPhone, setPaymentPhone] = useState('')
  const [paymentEmail, setPaymentEmail] = useState('')
  const [received, setReceived] = useState('')
  const [discountType, setDiscountType] = useState('amount')
  const [discountValue, setDiscountValue] = useState('')
  const [insuranceCoverage, setInsuranceCoverage] = useState('')
  // Which linked Private Insurance box the cashier is typing in ('cover' | 'topup' | ''): that box is never rewritten.
  const insuranceEditedFieldRef = useRef('')
  // The insurer whose prices and per-visit limit last set the cover; a different insurer starts from its own cover.
  const insuranceDefaultInsurerRef = useRef(null)
  const [insuranceProviders, setInsuranceProviders] = useState([])
  // The patient's visit days this month with the selected insurer, for insurers that allow a set number a month.
  const [insurerVisits, setInsurerVisits] = useState({ key: '', days: null, failed: false })
  const [patientTopUp, setPatientTopUp] = useState('')
  const [patientTopUpMethod, setPatientTopUpMethod] = useState('cash')
  const [nhiaDiagnosis, setNhiaDiagnosis] = useState('')
  const [nhiaDiagnosisDetails, setNhiaDiagnosisDetails] = useState([])
  // This is only copied into the separate NHIS review claim; it never
  // changes the completed POS sale or its accounting entries.
  const [nhiaCccNo, setNhiaCccNo] = useState('')
  // NHIS-006: a manager, admin or claims officer may complete an NHIS sale without a
  // code, but must give a reason, which is written into the review claim notes.
  const [nhiaCccOverrideReason, setNhiaCccOverrideReason] = useState('')
  // NHIS-008: explicit CC code generation at the till (claims staff only).
  const [nhiaCccPolicy, setNhiaCccPolicy] = useState(null)
  const [generatingNhiaCcc, setGeneratingNhiaCcc] = useState(false)
  // The attendance details NHIA returned with the code generated here. Copied into the
  // review claim only while the code in the box is still that generated code.
  const [nhiaAttendanceDetails, setNhiaAttendanceDetails] = useState(null)
  const nhiaCccRequestRef = useRef(0)
  const clearNhiaCccFields = useCallback(() => {
    // A reply that is still on its way must not fill another patient's sale.
    nhiaCccRequestRef.current += 1
    setGeneratingNhiaCcc(false)
    setNhiaCccNo('')
    setNhiaCccOverrideReason('')
    setNhiaAttendanceDetails(null)
  }, [])
  const posDraftRecoveryReadyRef = useRef(false)
  const [loading, setLoading] = useState(true)
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState('')
  const [lastSale, setLastSale] = useState(null)
  const [showReceipt, setShowReceipt] = useState(false)
  const [showSaleConfirmation, setShowSaleConfirmation] = useState(false)
  const [confirmingSale, setConfirmingSale] = useState(false)
  const [mobileCartOpen, setMobileCartOpen] = useState(false)
  const [pharmacyInfo, setPharmacyInfo] = useState(null)
  const [branches, setBranches] = useState([])
  const [activeShift, setActiveShift] = useState(null)
  const [shiftBranchId, setShiftBranchId] = useState('')
  const [openingCash, setOpeningCash] = useState('')
  const [countedCash, setCountedCash] = useState('')
  const [shiftNotes, setShiftNotes] = useState('')
  const [shiftBusy, setShiftBusy] = useState(false)
  const [recentSales, setRecentSales] = useState([])
  const [loadingRecentSales, setLoadingRecentSales] = useState(false)
  const [refundingSaleId, setRefundingSaleId] = useState(null)
  const [reprintingSaleId, setReprintingSaleId] = useState(null)
  // SALES-001: the cart line whose instructions are being entered, and the slip being previewed.
  const [instructionsItemId, setInstructionsItemId] = useState(null)
  const [slipPreview, setSlipPreview] = useState(null)
  const [offlineSalesSummary, setOfflineSalesSummary] = useState({
    pending: 0,
    syncing: 0,
    failed: 0,
    synced: 0,
    unsynced: 0,
    total: 0,
  })
  const [syncingOfflineSales, setSyncingOfflineSales] = useState(false)
  const [branchServerConfig, setBranchServerConfig] = useState(() => getBranchServerConfig())
  const [branchServerStatus, setBranchServerStatus] = useState({
    checked: false,
    online: false,
    message: 'Not checked',
    health: null,
  })
  const [nhiaSettings, setNhiaSettings] = useState(null)
  const [onlinePaymentSettings, setOnlinePaymentSettings] = useState(null)
  const [branchServerBusy, setBranchServerBusy] = useState(false)
  const [branchSyncStatus, setBranchSyncStatus] = useState(null)
  const canProcessRefund = mayRefundSales(role, profile?.can_refund)
  const isAdmin = String(role || '').toLowerCase() === 'admin'
  const canViewLocalPosTechnicalDetails = hasRole(role, ['admin', 'pharmacist', 'branch_manager', 'super_admin'])
  const organizationType = normalizeOrganizationType(organization?.organization_type)
  const isHospital = organizationType === 'hospital'
  const activeBranches = branches.filter((branch) => branch.is_active !== false)
  const fallbackBranch =
    activeBranches.find((branch) => branch.is_main) || activeBranches[0] || null
  const assignedBranch = profile?.branch_id
    ? activeBranches.find((branch) => branch.id === profile.branch_id) || profile?.branches || null
    : !isAdmin && activeBranches.length === 1
      ? activeBranches[0]
      : null
  const effectiveBranchId = profile?.branch_id || assignedBranch?.id || shiftBranchId
  const canChooseShiftBranch = isAdmin && !profile?.branch_id && activeBranches.length > 1
  const unsyncedOfflineSales = Number(offlineSalesSummary.unsynced || 0)
  const branchServerModeEnabled = isBranchServerEnabled()
  const localBranchServerAvailable = branchServerModeEnabled && branchServerStatus.online
  const onlineCloudPaymentsEnabled = Boolean(onlinePaymentSettings?.enabled)
  const preferredOnlinePaymentProvider =
    onlinePaymentSettings?.defaultProvider === 'paystack' ? 'paystack' : 'hubtel'
  const posAdminMode = isAdmin && searchParams.get('mode') === 'admin'
  const posLocked = !activeShift?.id
  // NHIS-009: a pharmacy that does not take top-ups sells only NHIS catalogue medicines under NHIS.
  const nhisCatalogueOnly = isNhisCatalogueOnlyPolicy({
    topUpPolicy: nhisTopUpPolicy,
    legacyTopUpsEnabled: canUseNhisTopups,
  })
  const nhisCatalogueOnlyActive = nhisCatalogueOnly && paymentMethod === 'nhia'
  const visiblePosDrugs = useMemo(() => {
    if (posLocked) return []
    const inStock = getInStockPosDrugs(drugs)
    return nhisCatalogueOnlyActive
      ? inStock.filter((drug) => isNhisCatalogueDrug(drug, getNhisCatalogPrice(drug)))
      : inStock
  }, [drugs, posLocked, nhisCatalogueOnlyActive])
  const selectedPatientForSale = useMemo(
    () => patients.find((patient) => patient.id === patientId) || null,
    [patients, patientId]
  )
  const filteredPatients = useMemo(() => {
    const term = patientSearchTerm.trim().toLowerCase()
    const compactTerm = compactPatientLookup(term)
    const matches = term
      ? patients.filter((patient) =>
          [
            patient.full_name,
            patient.phone,
            patient.email,
            patient.insurance_provider,
            patient.insurance_id,
            patient.nhis_member_no,
            patient.nhis_hin,
          ]
            .filter(Boolean)
            .some((value) => {
              const normalizedValue = String(value).toLowerCase()
              return normalizedValue.includes(term) ||
                (compactTerm && compactPatientLookup(value).includes(compactTerm))
            })
        )
      : patients

    return matches.slice(0, POS_PATIENT_SEARCH_LIMIT)
  }, [patientSearchTerm, patients])

  useEffect(() => {
    let cancelled = false

    const fallbackPharmacyInfo = mergePharmacySettingsWithOrganization(null, organization)
    const profileBranch = profile?.branches || null

    const applySnapshot = (snapshot = {}) => {
      const cachedBranches = snapshot.branches?.length
        ? snapshot.branches
        : profileBranch
          ? [profileBranch]
          : []
      const cachedBranchId =
        snapshot.shiftBranchId ||
        snapshot.activeShift?.branch_id ||
        profile?.branch_id ||
        profileBranch?.id ||
        ''
      const cachedShift = localBranchServerAvailable ? null : snapshot.activeShift || null

      setPatients(snapshot.patients || [])
      setPharmacyInfo(snapshot.pharmacyInfo || fallbackPharmacyInfo)
      setBranches(cachedBranches)
      setActiveShift(cachedShift)
      setShiftBranchId(cachedBranchId)
      setDrugs(snapshot.drugs || [])
      setRecentSales(snapshot.recentSales || [])
    }

    const loadData = async () => {
      let snapshot = null
      try {
        setLoading(true)
        setError('')

        snapshot = await loadOfflinePosSnapshot(user?.id)
        if (cancelled) return

        if (snapshot) {
          applySnapshot(snapshot)
          setLoading(false)
        } else if (localBranchServerAvailable) {
          applySnapshot({})
          setLoading(false)
        }

        if (localBranchServerAvailable) {
          try {
            const [bootstrap, branchPosSession] = await Promise.all([
              getBranchPosBootstrap({
                inventoryLimit: POS_DRUG_SEARCH_LIMIT,
                patientLimit: POS_BOOTSTRAP_PATIENT_LIMIT,
                recentLimit: RECENT_SALES_LIMIT,
              }),
              getBranchPosSession(),
            ])

            if (cancelled) {
              return
            }

            const branchId =
              profile?.branch_id ||
              snapshot?.shiftBranchId ||
              snapshot?.activeShift?.branch_id ||
              bootstrap.branchId ||
              profileBranch?.id ||
              ''
            const localBranch =
              profileBranch ||
              snapshot?.branches?.find((branch) => branch.id === branchId) ||
              (branchId ? { id: branchId, name: 'Local branch' } : null)
            const localShift = mapBranchPosSession(branchPosSession, localBranch)
            const nextBranches =
              snapshot?.branches?.length
                ? snapshot.branches
                : localBranch
                  ? [localBranch]
                  : []

            setPatients(bootstrap.patients || snapshot?.patients || [])
            setDrugs(bootstrap.inventory || snapshot?.drugs || [])
            setRecentSales(bootstrap.recentSales || snapshot?.recentSales || [])
            setBranches(nextBranches)
            setActiveShift(localShift)
            setShiftBranchId(branchId)
            setNhiaSettings(bootstrap.nhiaSettings || null)
            setBranchSyncStatus(bootstrap.sync || null)
            setError('')
            setLoading(false)
            void saveOfflinePosSnapshot(user?.id, {
              patients: bootstrap.patients || snapshot?.patients || [],
              drugs: bootstrap.inventory || snapshot?.drugs || [],
              recentSales: bootstrap.recentSales || snapshot?.recentSales || [],
              pharmacyInfo: snapshot?.pharmacyInfo || fallbackPharmacyInfo,
              branches: nextBranches,
              activeShift: localShift,
              shiftBranchId: branchId,
              organization,
              profile: {
                branch_id: profile?.branch_id || null,
                organization_id: profile?.organization_id || bootstrap.organizationId || null,
              },
              nhiaSettings: bootstrap.nhiaSettings || null,
            })

            getBranchInventory({ branchId, limit: 20000 })
              .then((fullInventory) =>
                saveOfflinePosSnapshot(user?.id, {
                  drugs: fullInventory || [],
                  drugsCacheMode: 'replace',
                  shiftBranchId: branchId,
                })
              )
              .catch((cacheError) => {
                console.warn('Unable to preload full local inventory cache:', cacheError)
              })
            return
          } catch (branchError) {
            console.info('Local POS bootstrap unavailable; falling back to hosted POS data.', branchError)
            if (!isSupabaseConfigured() && !snapshot && !cancelled) {
              setError(
                branchError.name === 'AbortError'
                  ? 'Local POS cache is not ready yet. Start the branch server or pull data from Admin mode.'
                  : branchError.message || 'Local branch server is unavailable.'
              )
              setLoading(false)
            }
            if (!isSupabaseConfigured()) {
              return
            }
          }
        }

        if (!isSupabaseConfigured()) {
          if (!snapshot) {
            setError('HealthFlow Cloud is not configured. Update .env to enable sales.')
            setLoading(false)
          }
          return
        }

        const [patientsData, pharmacySettings, branchesData, openShiftData] = await Promise.all([
          getAllPatients(),
          getPharmacySettings().catch(() => null),
          getBranches(),
          getOpenShiftForUser(user?.id),
        ])
        if (cancelled) return

        const mergedPharmacyInfo = mergePharmacySettingsWithOrganization(pharmacySettings, organization)
        const nextShiftBranchId =
          openShiftData?.branch_id ||
          profile?.branch_id ||
          branchesData.find((branch) => branch.is_active !== false && branch.is_main)?.id ||
          branchesData.find((branch) => branch.is_active !== false)?.id ||
          ''

        setPatients(patientsData)
        setPharmacyInfo(mergedPharmacyInfo)
        setBranches(branchesData)
        setActiveShift(openShiftData)
        setShiftBranchId(nextShiftBranchId)
        void saveOfflinePosSnapshot(user?.id, {
          patients: patientsData,
          pharmacyInfo: mergedPharmacyInfo,
          branches: branchesData,
          activeShift: openShiftData,
          shiftBranchId: nextShiftBranchId,
          organization,
          profile: {
            branch_id: profile?.branch_id || null,
            organization_id: profile?.organization_id || null,
          },
        })
        setLoading(false)

        getPosRecentSales(RECENT_SALES_LIMIT, { branchId: branchScopeId })
          .then((recent) => {
            if (!cancelled) {
              setRecentSales(recent || [])
            }
          })
          .catch((recentError) => {
            console.error('Failed to load recent sales:', recentError)
          })
      } catch (loadError) {
        console.error('Error loading POS data:', loadError)
        if (snapshot && !cancelled) {
          applySnapshot(snapshot)
          setError('')
          setLoading(false)
          return
        }
        setError(loadError.message || 'Unable to load POS data.')
        setLoading(false)
      }
    }

    loadData()

    return () => {
      cancelled = true
    }
  }, [
    branchScopeId,
    canProcessRefund,
    isOnline,
    localBranchServerAvailable,
    organization,
    profile?.branch_id,
    profile?.branches,
    profile?.organization_id,
    role,
    user?.id,
  ])

  useEffect(() => {
    setHighlightedPatientIndex(0)
  }, [patientSearchTerm])

  useEffect(() => {
    if (loading || posLocked) {
      return undefined
    }

    let cancelled = false
    const term = patientSearchTerm.trim()

    const searchPatientsLocally = async () => {
      try {
        if (localBranchServerAvailable) {
          setPatientSearchLoading(true)
          const localPatients = await searchBranchPatients({
            term,
            limit: term ? POS_PATIENT_SEARCH_LIMIT : POS_BOOTSTRAP_PATIENT_LIMIT,
          })

          if (cancelled) {
            return
          }

          setPatients((current) => mergeById(localPatients, current))
          void saveOfflinePosSnapshot(user?.id, {
            patients: term ? mergeById(localPatients, patients) : localPatients,
          })
          return
        }

        const snapshot = await loadOfflinePosSnapshot(user?.id)
        const cachedPatients = filterCachedPatients(
          snapshot?.patients?.length ? snapshot.patients : patients,
          term,
          term ? POS_PATIENT_SEARCH_LIMIT : POS_BOOTSTRAP_PATIENT_LIMIT
        )

        if (!cancelled && cachedPatients.length) {
          setPatients((current) => mergeById(cachedPatients, current))
        }
      } catch (patientSearchError) {
        console.warn('Local patient search failed:', patientSearchError)
      } finally {
        if (!cancelled) {
          setPatientSearchLoading(false)
        }
      }
    }

    const timeout = window.setTimeout(
      searchPatientsLocally,
      term ? POS_SEARCH_DEBOUNCE_MS : 0
    )

    return () => {
      cancelled = true
      window.clearTimeout(timeout)
    }
  }, [loading, localBranchServerAvailable, patientSearchTerm, user?.id])

  useEffect(() => {
    let cancelled = false
    getNhiaApiSettings({
      organizationId: profile?.organization_id || organization?.id || organization?.organization_id,
    })
      .then((settings) => {
        if (!cancelled) {
          setNhiaSettings(settings)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setNhiaSettings(null)
        }
      })

    return () => {
      cancelled = true
    }
  }, [organization?.id, organization?.organization_id, profile?.organization_id])

  useEffect(() => {
    if (loading) {
      return undefined
    }

    let cancelled = false
    const term = searchTerm.trim()

    const searchInventory = async () => {
      try {
        setDrugSearchLoading(true)
        setDrugSearchMessage('')

        if (localBranchServerAvailable) {
          try {
            const localResults = await searchBranchInventory({
              term,
              limit: POS_DRUG_SEARCH_LIMIT,
            })

            if (cancelled) {
              return
            }

            setDrugs(localResults)
            void saveOfflinePosSnapshot(user?.id, { drugs: localResults })
            setDrugSearchMessage(
              localResults.length
                ? 'Showing local branch inventory.'
                : 'No matching in-stock drugs found in the local branch server.'
            )
            return
          } catch (branchSearchError) {
            console.warn('Local branch inventory search failed:', branchSearchError)
            setDrugSearchMessage('Local branch inventory is unavailable. Showing cached stock.')
          }
        }

        if (isSupabaseConfigured()) {
          try {
            const hostedResults = await searchDrugs(term, {
              useTierAccess: true,
              inStockOnly: true,
              limit: POS_DRUG_SEARCH_LIMIT,
              branchId: effectiveBranchId || undefined,
            })

            if (cancelled) {
              return
            }

            setDrugs(hostedResults)
            void saveOfflinePosSnapshot(user?.id, { drugs: hostedResults })
            setDrugSearchMessage(
              hostedResults.length
                ? 'Showing live inventory.'
                : 'No matching in-stock drugs found.'
            )
            return
          } catch (hostedSearchError) {
            console.warn('Hosted inventory search failed:', hostedSearchError)
            setDrugSearchMessage('Live inventory is unavailable. Showing cached stock.')
          }
        }

        const snapshot = await loadOfflinePosSnapshot(user?.id)
        const cachedResults = filterCachedDrugs(
          snapshot?.drugs?.length ? snapshot.drugs : drugs,
          term,
          POS_DRUG_SEARCH_LIMIT
        )

        if (cancelled) {
          return
        }

        setDrugs(cachedResults)
        setDrugSearchMessage(
          cachedResults.length
            ? 'Showing cached local inventory.'
            : branchServerModeEnabled
              ? 'No cached in-stock drugs found. Pull inventory from Admin mode.'
              : 'No cached in-stock drugs found.'
        )
      } catch (searchError) {
        if (!cancelled) {
          console.error('Failed to search inventory:', searchError)
          setDrugs([])
          setDrugSearchMessage(searchError.message || 'Unable to search inventory.')
        }
      } finally {
        if (!cancelled) {
          setDrugSearchLoading(false)
        }
      }
    }

    const timeout = window.setTimeout(searchInventory, term ? POS_SEARCH_DEBOUNCE_MS : 0)

    return () => {
      cancelled = true
      window.clearTimeout(timeout)
    }
  }, [
    branchServerModeEnabled,
    effectiveBranchId,
    loading,
    localBranchServerAvailable,
    posLocked,
    searchTerm,
    user?.id,
  ])

  useEffect(() => {
    const routeSearch = searchParams.get('search') || ''
    setSearchTerm((current) => (current === routeSearch ? current : routeSearch))
  }, [searchParams])

  const syncSearchParam = (value) => {
    const params = new URLSearchParams(searchParams)
    const normalizedValue = value.trim()

    if (normalizedValue) {
      params.set('search', normalizedValue)
    } else {
      params.delete('search')
    }

    setSearchParams(params, { replace: true })
  }

  const handleSearchChange = (value) => {
    setSearchTerm(value)
    syncSearchParam(value)
  }

  const selectPatientForSale = (patient) => {
    // A CCC belongs to one member; never carry it forward when the patient changes.
    clearNhiaCccFields()
    if (!patient) {
      setPatientId('')
      setPatientSearchTerm('')
      setPaymentPhone('')
      setPaymentEmail('')
      setIsPatientSearchOpen(false)
      return
    }

    setPatientId(patient.id)
    setPatientSearchTerm(formatPatientOption(patient))
    setPaymentPhone((current) => current || patient.phone || '')
    setPaymentEmail((current) => current || patient.email || '')
    setIsPatientSearchOpen(false)
  }

  const handlePatientSearchChange = (value) => {
    setPatientSearchTerm(value)
    setPatientId('')
    setIsPatientSearchOpen(true)
  }

  const handlePatientSearchKeyDown = (event) => {
    if (event.key === 'Escape') {
      setIsPatientSearchOpen(false)
      return
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setIsPatientSearchOpen(true)
      setHighlightedPatientIndex((current) =>
        Math.min(current + 1, Math.max(filteredPatients.length - 1, 0))
      )
      return
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setHighlightedPatientIndex((current) => Math.max(current - 1, 0))
      return
    }

    if (event.key === 'Enter' && isPatientSearchOpen) {
      event.preventDefault()
      selectPatientForSale(filteredPatients[highlightedPatientIndex] || null)
    }
  }

  const cartCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  )

  const calculateSubtotal = () => {
    return cart.reduce((sum, item) => sum + item.price * item.quantity, 0)
  }

  const calculateSaleDiscount = () => {
    const subtotal = calculateSubtotal()
    const value = Number.parseFloat(discountValue) || 0
    if (value <= 0 || subtotal <= 0) {
      return 0
    }
    if (discountType === 'percent') {
      return Math.min(subtotal, (subtotal * value) / 100)
    }
    return Math.min(subtotal, value)
  }

  const calculateTotal = () => {
    return Math.max(0, calculateSubtotal() - calculateSaleDiscount())
  }

  const calculateNhisSettlement = () => calculateNhisSplitSettlement({
    items: cart,
    discount: calculateSaleDiscount(),
    topUpPolicy: nhisTopUpPolicy,
    legacyTopUpsEnabled: canUseNhisTopups,
  })

  const calculateChange = () => {
    const total = calculateTotal()
    const receivedAmount = Number.parseFloat(received) || 0
    return Math.max(0, receivedAmount - total)
  }

  const getReservedQty = (drugId) => {
    const row = cart.find((item) => item.id === drugId)
    return row?.quantity || 0
  }

  // ✅ NHIS PHARMACY LEVEL PATCH START
  const getFacilityPharmacyLevel = () =>
    getEffectivePharmacyLevel(pharmacyInfo, organization, nhiaSettings)

  const validateDrugForFacilityLevel = (drug) => {
    const facilityPharmacyLevel = getFacilityPharmacyLevel()
    const check = assessMedicinePharmacyLevel(drug, facilityPharmacyLevel)
    if (!check.allowed) {
      notify(check.message, 'warning')
      return false
    }
    if (facilityPharmacyLevel !== 'P1' && check.message === 'Level not configured') {
      notify('Level not configured', 'warning')
    }
    return true
  }
  // ✅ NHIS PHARMACY LEVEL PATCH END

  const addToCart = (drug) => {
    if (posLocked) {
      notify('Open a shift before selecting medicines.', 'warning')
      return
    }
    // SALES-002: expired medicines are never sold.
    if (isExpiredMedicine(drug)) {
      notify(getExpiredSaleMessage(drug), 'warning')
      return
    }
    // SALES-003: a medicine with no selling price (an incomplete import) is never sold.
    if (isPriceMissing(drug)) {
      notify(NO_PRICE_SALE_MESSAGE(drug.name), 'warning')
      return
    }
    // ✅ NHIS PHARMACY LEVEL PATCH START
    if (!validateDrugForFacilityLevel(drug)) {
      return
    }
    // ✅ NHIS PHARMACY LEVEL PATCH END

    // NHIS-009: under NHIS, a pharmacy without top-ups sells catalogue medicines only.
    if (nhisCatalogueOnlyActive && !isNhisCatalogueDrug(drug, getNhisCatalogPrice(drug))) {
      notify(getNhisCatalogueOnlyNotListedMessage(drug.name), 'warning')
      return
    }

    setCart((current) => {
      const existing = current.find((item) => item.id === drug.id)
      const maxQty = Number.parseFloat(drug.quantity) || 0

      if (existing) {
        if (existing.quantity >= maxQty) {
          return current
        }
        return current.map((item) =>
          item.id === drug.id ? { ...item, quantity: item.quantity + 1 } : item
        )
      }

      if (maxQty <= 0) {
        return current
      }

      const retailPrice = getEffectiveSellingPrice(drug)
      const nhisPrice = getNhisCatalogPrice(drug)

      return [
        ...current,
        {
          id: drug.id,
          drugId: drug.id,
          name: drug.name,
          // NHIS-009: at a pharmacy without top-ups an NHIS line is sold at the catalogue amount;
          // the normal selling price is kept so the line goes back to it outside NHIS.
          price: nhisCatalogueOnlyActive ? nhisPrice : retailPrice,
          retailPrice,
          nhisPrice: nhisPrice > 0 ? nhisPrice : null,
          nhisCode: nhisPrice > 0 ? drug.nhis_code || null : null,
          // Listed in the NHIS catalogue, whether or not a usable tariff is present. Lets the
          // settlement flag a listed medicine with a missing tariff instead of billing it privately.
          nhisListed: Boolean(drug.is_nhis_listed),
          genericName: drug.generic_name || null,
          unit: drug.unit || 'unit',
          expiryDate: drug.expiry_date || null,
          // ✅ NHIS PHARMACY LEVEL PATCH START
          medicineAccessLevel: drug.medicine_access_level || drug.medicineAccessLevel || null,
          requiredPharmacyLevel: drug.required_pharmacy_level || drug.requiredPharmacyLevel || null,
          // ✅ NHIS PHARMACY LEVEL PATCH END
          quantity: 1,
          available: maxQty,
        },
      ]
    })
  }

  const updateQuantity = (id, change) => {
    setCart((current) =>
      current
        .map((item) => {
          if (item.id !== id) {
            return item
          }
          const nextQty = item.quantity + change
          if (nextQty <= 0) {
            return null
          }
          if (nextQty > item.available) {
            return item
          }
          return { ...item, quantity: nextQty }
        })
        .filter(Boolean)
    )
  }

  const setItemQuantity = (id, rawValue, available) => {
    const value = parseInt(rawValue, 10)
    if (Number.isNaN(value) || value <= 0) {
      setCart((current) => current.filter((item) => item.id !== id))
      return
    }
    const clamped = Math.min(value, available)
    setCart((current) =>
      current.map((item) => (item.id === id ? { ...item, quantity: clamped } : item))
    )
  }

  const removeItem = (id) => {
    setCart((current) => current.filter((item) => item.id !== id))
  }

  const setItemInstructions = (id, instructions) => {
    setCart((current) => current.map((item) => (item.id === id ? { ...item, instructions } : item)))
    setInstructionsItemId(null)
  }

  const openSaleSlip = (sale) => setSlipPreview({
    slip: {
      patientName: sale.patient?.full_name || sale.patient?.name || '',
      date: formatAppDateTime(sale.saleDate, { hour12: true }),
      saleNumber: sale.saleNumber || '',
      servedBy: sale.soldBy || '',
      lines: (sale.items || []).map((item) => ({
        name: item.drug_name || item.name || item.drugName,
        instructions: item.instructions,
      })),
    },
  })

  const refreshDrugs = async () => {
    try {
      if (localBranchServerAvailable) {
        const latestLocalDrugs = await searchBranchInventory({
          term: searchTerm,
          limit: POS_DRUG_SEARCH_LIMIT,
        })
        setDrugs(latestLocalDrugs)
        void saveOfflinePosSnapshot(user?.id, { drugs: latestLocalDrugs })
        return
      }

      if (isSupabaseConfigured()) {
        const latestHostedDrugs = await searchDrugs(searchTerm, {
          useTierAccess: true,
          inStockOnly: true,
          limit: POS_DRUG_SEARCH_LIMIT,
          branchId: effectiveBranchId || undefined,
        })
        setDrugs(latestHostedDrugs)
        void saveOfflinePosSnapshot(user?.id, { drugs: latestHostedDrugs })
        return
      }

      const snapshot = await loadOfflinePosSnapshot(user?.id)
      setDrugs(filterCachedDrugs(snapshot?.drugs || drugs, searchTerm, POS_DRUG_SEARCH_LIMIT))
    } catch (refreshError) {
      console.error('Failed to refresh inventory:', refreshError)
    }
  }

  const reduceSoldDrugQuantities = (soldItems) => {
    const soldQuantityByDrugId = new Map(
      soldItems.map((item) => [item.drugId, item.quantity])
    )

    const applySoldQuantities = (drugList = []) =>
      drugList.map((drug) => {
        const soldQuantity = soldQuantityByDrugId.get(drug.id)
        if (!soldQuantity) {
          return drug
        }

        const currentQuantity = Number.parseFloat(drug.quantity ?? 0) || 0
        return {
          ...drug,
          quantity: Math.max(0, currentQuantity - soldQuantity),
        }
      })

    setDrugs((currentDrugs) => {
      const updatedDrugs = applySoldQuantities(currentDrugs)
      void loadOfflinePosSnapshot(user?.id)
        .then((snapshot) =>
          saveOfflinePosSnapshot(user?.id, {
            drugs: applySoldQuantities(snapshot?.drugs?.length ? snapshot.drugs : updatedDrugs),
          })
        )
        .catch((cacheError) => {
          console.warn('Unable to update offline inventory cache:', cacheError)
        })
      return updatedDrugs
    })
  }

  const refreshRecentSales = async () => {
    try {
      setLoadingRecentSales(true)
      const recent = await getPosRecentSales(RECENT_SALES_LIMIT, {
        useBranch: localBranchServerAvailable,
        branchId: branchScopeId,
      })
      setRecentSales(recent || [])
      void saveOfflinePosSnapshot(user?.id, { recentSales: recent || [] })
    } catch (refreshError) {
      console.error('Failed to refresh recent sales:', refreshError)
    } finally {
      setLoadingRecentSales(false)
    }
  }

  const refreshOfflineSalesSummary = useCallback(async () => {
    const summary = await getOfflineSalesSummary({ organizationId: profile?.organization_id, userId: user?.id })
    setOfflineSalesSummary(summary)
  }, [profile?.organization_id, user?.id])

  const syncPendingOfflineSales = useCallback(
    async ({ silent = false } = {}) => {
      if (!isOnline) {
        if (!silent) {
          notify('Offline sales will sync when the internet connection returns.', 'info')
        }
        return
      }

      try {
        setSyncingOfflineSales(true)
        const result = await syncOfflineSales({ organizationId: profile?.organization_id, userId: user?.id })
        await refreshOfflineSalesSummary()

        if (result.synced > 0) {
          if (!silent) {
            notify(`${result.synced} offline sale${result.synced === 1 ? '' : 's'} synced.`, 'success')
          }

          void Promise.all([refreshRecentSales(), refreshDrugs()]).finally(() => {
            dispatchHealthflowDataChanged()
          })
        }

        if (result.failed > 0 && !silent) {
          notify(
            `${result.failed} offline sale${result.failed === 1 ? '' : 's'} could not sync. Keep the shift open and try again.`,
            'warning'
          )
        }
      } catch (syncError) {
        console.error('Unable to sync offline sales:', syncError)
        if (!silent) {
          notify(syncError.message || 'Unable to sync offline sales.', 'error')
        }
      } finally {
        setSyncingOfflineSales(false)
      }
    },
    [effectiveBranchId, isOnline, notify, profile?.organization_id, refreshOfflineSalesSummary, searchTerm, user?.id]
  )

  const draftOrganizationId = organization?.id || profile?.organization_id || ''

  // A cart is only a local working copy. It never creates a sale, deducts
  // stock, or queues an offline transaction until the existing confirmation
  // flow completes successfully.
  useEffect(() => {
    if (loading || posDraftRecoveryReadyRef.current || !user?.id || !draftOrganizationId) return
    let cancelled = false
    const restore = async () => {
      const draft = await loadUnsavedDraft({
        userId: user.id,
        organizationId: draftOrganizationId,
        scope: 'pos-cart',
      })
      if (cancelled) return
      posDraftRecoveryReadyRef.current = true
      if (!draft?.cart?.length && !draft?.heldCashItems?.length) return
      const resume = await confirmAction({
        title: 'Resume unfinished sale?',
        details: [
          { label: 'Items', value: `${(draft.cart?.length || 0) + (draft.heldCashItems?.length || 0)}` },
          { label: 'Saved', value: draft.savedAt ? new Date(draft.savedAt).toLocaleString() : 'Earlier on this device' },
        ],
        warning: 'This is a local draft only. Review stock, prices, patient and payment details before completing the sale.',
        confirmText: 'Resume sale',
      })
      if (cancelled) return
      if (!resume) {
        clearUnsavedDraft({ userId: user.id, organizationId: draftOrganizationId, scope: 'pos-cart' })
        return
      }
      const validCart = (draft.cart || [])
        .filter((item) => item?.id && Number(item.quantity) > 0 && Number(item.price) >= 0)
        .map((item) => ({ ...item, quantity: Math.max(1, Math.floor(Number(item.quantity))) }))
      setCart(validCart)
      setHeldCashItems(Array.isArray(draft.heldCashItems)
        ? draft.heldCashItems.filter((item) => item?.id && Number(item.quantity) > 0)
        : [])
      setPatientId(draft.patientId || '')
      setPaymentMethod(draft.paymentMethod || 'cash')
      setPaymentProvider(draft.paymentProvider || 'hubtel')
      setPaymentPhone(draft.paymentPhone || '')
      setPaymentEmail(draft.paymentEmail || '')
      setReceived(draft.received || '')
      setDiscountType(draft.discountType || 'amount')
      setDiscountValue(draft.discountValue || '')
      setInsuranceCoverage(draft.insuranceCoverage || '')
      setPatientTopUp(draft.patientTopUp || '')
      setPatientTopUpMethod(draft.patientTopUpMethod || 'cash')
      setNhiaDiagnosis(draft.nhiaDiagnosis || '')
      setNhiaDiagnosisDetails(Array.isArray(draft.nhiaDiagnosisDetails) ? draft.nhiaDiagnosisDetails : [])
      setNhiaCccNo(draft.nhiaCccNo || '')
      notify('Your unfinished sale has been restored. Review it before completing.', 'info')
    }
    void restore()
    return () => { cancelled = true }
  }, [draftOrganizationId, loading, notify, user?.id])

  useEffect(() => {
    if (!posDraftRecoveryReadyRef.current || !user?.id || !draftOrganizationId || processing || showReceipt) return
    if (!cart.length && !heldCashItems.length) {
      clearUnsavedDraft({ userId: user.id, organizationId: draftOrganizationId, scope: 'pos-cart' })
      return
    }
    const timer = window.setTimeout(() => {
      void saveUnsavedDraft({
        userId: user.id,
        organizationId: draftOrganizationId,
        scope: 'pos-cart',
        payload: {
          savedAt: new Date().toISOString(), cart, heldCashItems, patientId, paymentMethod, paymentProvider,
          paymentPhone, paymentEmail, received, discountType, discountValue, insuranceCoverage,
          patientTopUp, patientTopUpMethod, nhiaDiagnosis, nhiaDiagnosisDetails, nhiaCccNo,
        },
      })
    }, 500)
    return () => window.clearTimeout(timer)
  }, [cart, heldCashItems, discountType, discountValue, draftOrganizationId, insuranceCoverage, nhiaCccNo, nhiaDiagnosis, nhiaDiagnosisDetails, patientId, patientTopUp, patientTopUpMethod, paymentEmail, paymentMethod, paymentPhone, paymentProvider, processing, received, showReceipt, user?.id])
  const selectedNhiaMemberNumber = getNhiaMemberNumber(selectedPatientForSale)

  // NHIS-008: the Generate button is for claims staff, who can also load the facility CC settings.
  const canGenerateNhiaCccHere = canGenerateNhisCccAtPos({ role, canManageClaims: profile?.can_manage_claims === true })
  // The same two routes as the NHIS claim form: the local branch server when this facility
  // runs one, otherwise the cloud. A facility whose branch server is offline has no route.
  const nhiaCccRoute = getNhisPosCccRoute({ branchServerModeEnabled, localBranchServerAvailable })
  const nhiaCccOrganizationId = profile?.organization_id || organization?.id || organization?.organization_id || ''
  useEffect(() => {
    if (paymentMethod !== 'nhia' || !canGenerateNhiaCccHere || nhiaCccRoute === 'unavailable'
      || (nhiaCccRoute === 'cloud' && !nhiaCccOrganizationId)) {
      setNhiaCccPolicy(null)
      return undefined
    }
    let active = true
    const load = () => (nhiaCccRoute === 'local_branch'
      ? getBranchCccPolicy()
      : cccIntegration('get_ccc_policy', { organizationId: nhiaCccOrganizationId }))
      .then((result) => { if (active) setNhiaCccPolicy(result?.policy || null) })
      .catch(() => { if (active) setNhiaCccPolicy(null) })
    void load()
    const interval = setInterval(load, 60000)
    return () => { active = false; clearInterval(interval) }
  }, [paymentMethod, nhiaCccRoute, nhiaCccOrganizationId, canGenerateNhiaCccHere])

  useEffect(() => {
    void refreshOfflineSalesSummary()
    return subscribeOfflineSalesQueue(() => {
      void refreshOfflineSalesSummary()
    })
  }, [refreshOfflineSalesSummary])

  useEffect(() => {
    if (isOnline && offlineSalesSummary.pending > 0 && !syncingOfflineSales) {
      void syncPendingOfflineSales({ silent: true })
    }
  }, [isOnline, offlineSalesSummary.pending, syncingOfflineSales, syncPendingOfflineSales])

  const refreshBranchServerStatus = useCallback(async () => {
    const config = getBranchServerConfig()
    setBranchServerConfig(config)

    if (!isBranchServerEnabled()) {
      setBranchServerStatus({
        checked: true,
        online: false,
        message: 'Not configured',
        health: null,
      })
      setBranchSyncStatus(null)
      return
    }

    try {
      const [health, syncStatus] = await Promise.all([
        getBranchServerHealth(),
        getBranchSyncStatus(),
      ])
      setBranchServerStatus({
        checked: true,
        online: true,
        message: 'Connected',
        health,
      })
      setBranchSyncStatus(syncStatus)
    } catch (statusError) {
      setBranchServerStatus({
        checked: true,
        online: false,
        message: statusError.message || 'Unavailable',
        health: null,
      })
      setBranchSyncStatus(null)
    }
  }, [])

  useEffect(() => {
    void refreshBranchServerStatus()
    const interval = window.setInterval(() => {
      void refreshBranchServerStatus()
    }, 30000)

    return () => window.clearInterval(interval)
  }, [refreshBranchServerStatus])

  useEffect(() => {
    let cancelled = false
    if (!isOnline) {
      setOnlinePaymentSettings(null)
      return () => {
        cancelled = true
      }
    }

    getOnlinePaymentSettings()
      .then((settings) => {
        if (!cancelled) {
          setOnlinePaymentSettings(settings)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOnlinePaymentSettings(null)
        }
      })

    return () => {
      cancelled = true
    }
  }, [isOnline])

  const configureBranchServer = async () => {
    if (!isAdmin) {
      notify('Only admins can configure the local branch server.', 'warning')
      return
    }

    const currentConfig = getBranchServerConfig()
    const url = await requestAppPrompt({
      title: 'Local branch server URL',
      label: 'Server URL',
      defaultValue: currentConfig.url || 'http://localhost:4780',
      placeholder: 'http://localhost:4780',
      confirmText: 'Continue',
    })
    if (url === null) {
      return
    }

    const token = await requestAppPrompt({
      title: 'Local branch server token',
      label: 'Branch token',
      defaultValue: currentConfig.token || '',
      placeholder: 'Paste the local branch token',
      confirmText: 'Save settings',
    })
    if (token === null) {
      return
    }

    const nextConfig = saveBranchServerConfig({
      enabled: true,
      url: url.trim() || 'http://localhost:4780',
      token: token.trim(),
    })
    setBranchServerConfig(nextConfig)
    await refreshBranchServerStatus()
    notify('Local branch server settings saved for this browser.', 'success')
  }

  const pullInventoryToBranchServer = async () => {
    if (!isAdmin) {
      notify('Only admins can pull inventory into the local branch server.', 'warning')
      return
    }

    try {
      setBranchServerBusy(true)
      const [result, referenceResult] = await Promise.all([
        pullBranchInventory(),
        pullBranchReferenceData(),
      ])
      const fullInventory = await getBranchInventory({
        branchId: effectiveBranchId || fallbackBranch?.id || '',
        limit: 20000,
      })
      await saveOfflinePosSnapshot(user?.id, {
        drugs: fullInventory || [],
        drugsCacheMode: 'replace',
        shiftBranchId: effectiveBranchId || fallbackBranch?.id || '',
      })
      await refreshBranchServerStatus()
      notify(
        `Updated local cache: ${result.imported || 0} inventory item${result.imported === 1 ? '' : 's'}, ${referenceResult.patients || 0} patient${referenceResult.patients === 1 ? '' : 's'}, and NHIA references.`,
        'success'
      )
    } catch (pullError) {
      notify(pullError.message || 'Unable to pull branch inventory.', 'error')
    } finally {
      setBranchServerBusy(false)
    }
  }

  const branchRecordSyncEntries = Object.entries(branchSyncStatus?.recordsByEntity || {})
  const branchEventSyncEntries = Object.entries(branchSyncStatus?.eventsByType || {})

  const setSalesMode = (mode) => {
    const params = new URLSearchParams(searchParams)
    if (mode === 'admin') {
      params.set('mode', 'admin')
    } else {
      params.delete('mode')
    }
    setSearchParams(params, { replace: true })
  }

  const handlePaymentMethodChange = (method) => {
    // NHIS-009: switching to NHIS keeps only the NHIS catalogue lines in the cart and sets the others
    // aside for a cash sale; leaving NHIS returns them and puts the lines back to their selling price.
    const enteringNhisOnly = nhisCatalogueOnly && method === 'nhia' && paymentMethod !== 'nhia'
    const leavingNhisOnly = nhisCatalogueOnly && method !== 'nhia' && paymentMethod === 'nhia'
    if (enteringNhisOnly) {
      const moved = moveCartToNhis(cart, heldCashItems)
      setCart(moved.cart)
      setHeldCashItems(moved.held)
      if (moved.keptNames.length) {
        notify(`Kept for a cash sale (not on the NHIS list): ${moved.keptNames.join(', ')}.`, 'info')
      }
    } else if (leavingNhisOnly) {
      const moved = moveCartFromNhis(cart, heldCashItems)
      setCart(moved.cart)
      setHeldCashItems([])
      if (moved.restoredNames.length) {
        notify(`Back in the cart for a cash sale: ${moved.restoredNames.join(', ')}.`, 'info')
      }
    }

    setPaymentMethod(method)
    if (method === 'momo') {
      setPaymentProvider(preferredOnlinePaymentProvider)
    } else if (method === 'card') {
      setPaymentProvider('paystack')
    }

    if (method !== 'cash') {
      setReceived('')
    }
    insuranceEditedFieldRef.current = ''

    if (method !== 'insurance' && method !== 'nhia') {
      setInsuranceCoverage('')
      setPatientTopUp('')
      setPatientTopUpMethod('cash')
      setNhiaDiagnosis('')
      setNhiaDiagnosisDetails([])
      clearNhiaCccFields()
      return
    }

    // NHIA Claim: the NHIS tariff decides the cover. Private Insurance: the normal selling bill is the basis and the
    // insurer's agreed cover is entered by the cashier (default: the insurer covers the whole bill). No NHIS tariff.
    // (When NHIS lines were just moved or repriced, the NHIA effect below recomputes the cover and the
    // patient's amount from the new cart.)
    const total = calculateTotal()
    const nhisSettlement = calculateNhisSettlement()
    const coveredAmount = method === 'nhia' ? nhisSettlement.nhisCoveredAmount : total
    setInsuranceCoverage(formatAmountInput(Math.min(coveredAmount, total)))
    setPatientTopUp(method === 'nhia' ? formatAmountInput(nhisSettlement.patientDueAmount) : '0.00')
    setPatientTopUpMethod('cash')
  }

  const handleInsuranceCoverageChange = (value) => {
    const { patientTopUp: nextTopUp } = calculatePrivateInsuranceSettlement({
      normalTotal: calculateTotal(),
      insuranceCover: Number.parseFloat(value) || 0,
    })
    insuranceEditedFieldRef.current = 'cover'
    setInsuranceCoverage(value)
    setPatientTopUp(formatAmountInput(nextTopUp))
  }

  const handlePatientTopUpChange = (value) => {
    const total = calculateTotal()
    const topUp = Math.min(Math.max(Number.parseFloat(value) || 0, 0), total)
    insuranceEditedFieldRef.current = 'topup'
    setPatientTopUp(value)
    setInsuranceCoverage(formatAmountInput(Math.max(total - topUp, 0)))
  }

  const buildInsuranceSaleNotes = ({
    saleNumber,
    total,
    coverage,
    topUp,
    topUpMethod,
    retailTotal = total,
    pricingAdjustment = 0,
    cashReceived = 0,
    cashChange = 0,
  }) =>
    [
      `Insurance sale ${saleNumber || ''}`.trim(),
      `Provider: ${selectedPatientForSale?.insurance_provider}`,
      `Insurance ID: ${selectedPatientForSale?.insurance_id}`,
      retailTotal !== total ? `Retail total: GHS ${retailTotal.toFixed(2)}` : null,
      `Insurance covered: GHS ${coverage.toFixed(2)}`,
      pricingAdjustment > 0 ? `NHIS pricing adjustment: GHS ${pricingAdjustment.toFixed(2)}` : null,
      `Patient top-up: GHS ${topUp.toFixed(2)}`,
      topUp > 0 ? `Top-up method: ${topUpMethod.toUpperCase()}` : null,
      // The sale's stored amount paid is unchanged; the cash handed over and the change given are recorded here.
      cashReceived > 0 ? `Cash received: GHS ${cashReceived.toFixed(2)}` : null,
      cashReceived > 0 ? `Change given: GHS ${cashChange.toFixed(2)}` : null,
    ]
      .filter(Boolean)
      .join('\n')

  const insuranceTodayKey = new Date().toISOString().slice(0, 10)
  // The insurer's setup for the selected patient, with the patient's visit days this month when the insurer limits them.
  const resolvePrivateInsurer = () => {
    const config = findInsurerConfig(insuranceProviders, selectedPatientForSale?.insurance_provider)
    if (!config?.max_visits_per_month) return config
    const key = `${selectedPatientForSale?.id}|${config.id}|${insuranceTodayKey.slice(0, 7)}`
    return insurerVisits.key === key && Array.isArray(insurerVisits.days)
      ? { ...config, visit_days: insurerVisits.days }
      : config
  }

  // Private Insurance claim lines carry the insurer's agreed unit price where the pharmacy has one (otherwise the
  // selling price), scaled to the cover agreed at the till (per-visit limit, discount or a cashier adjustment).
  const buildInsuranceClaimItems = (soldItems, coverage, total) => {
    const cover = calculatePrivateInsuranceCover({
      items: soldItems,
      billTotal: total,
      insurer: resolvePrivateInsurer(),
      today: insuranceTodayKey,
    })
    const priced = buildPrivateInsuranceClaimItems(cover, coverage)
    return priced.map((line, index) => ({
      ...soldItems.filter((item) => Number(item.quantity) > 0)[index],
      price: line.price,
    }))
  }

  const buildInsuranceClaimPayload = ({
    saleNumber,
    soldItems,
    total,
    coverage,
    topUp,
    topUpMethod,
    branchId,
    saleDate,
  }) => {
    if (paymentMethod !== 'insurance' || coverage <= 0) {
      return null
    }

    const claimItems = buildInsuranceClaimItems(soldItems, coverage, total)
    const insurerConfig = resolvePrivateInsurer()
    const pricedCover = calculatePrivateInsuranceCover({ items: soldItems, billTotal: total, insurer: insurerConfig, today: insuranceTodayKey })
    const insurerPricedLines = pricedCover.lines.filter((line) => line.usesInsurerPrice)
    return {
      patientId: selectedPatientForSale.id,
      patientName: selectedPatientForSale.full_name,
      insuranceProvider: selectedPatientForSale.insurance_provider,
      insuranceId: selectedPatientForSale.insurance_id,
      serviceDate: (saleDate || new Date().toISOString()).split('T')[0],
      notes: [
        saleNumber
          ? `Auto-created from POS sale ${saleNumber}.`
          : 'Auto-created from local branch POS sale.',
        insurerPricedLines.length
          ? `Insurer prices used for: ${insurerPricedLines.map((line) => `${line.name} (GHS ${line.insurerUnitPrice.toFixed(2)})`).join(', ')}.`
          : null,
        pricedCover.priceGapTotal > 0
          ? `Patient paid the GHS ${pricedCover.priceGapTotal.toFixed(2)} difference between selling and insurer prices.`
          : null,
        insurerConfig && pricedCover.limitApplied
          ? `Per-visit limit GHS ${pricedCover.perVisitLimit.toFixed(2)} applied; GHS ${pricedCover.amountOverLimit.toFixed(2)} moved to the patient.`
          : null,
        Math.abs(coverage - (insurerConfig ? pricedCover.insuranceCover : total)) > 0.01
          ? 'Claim item values were scaled to match the insurance cover agreed at the till.'
          : null,
        `Sale total: GHS ${total.toFixed(2)}`,
        `Insurance covered: GHS ${coverage.toFixed(2)}`,
        `Patient top-up: GHS ${topUp.toFixed(2)}`,
        topUp > 0 ? `Top-up method: ${topUpMethod.toUpperCase()}` : null,
      ]
        .filter(Boolean)
        .join('\n'),
      items: claimItems,
      submittedBy: user?.id || null,
      branchId,
    }
  }

  const buildNhiaReviewClaim = ({
    saleNumber,
    settlementLines,
    retailTotal,
    claimTotal,
    patientTopUpAmount,
    privateNonNhisAmount,
    policyAdjustmentAmount,
    branchId,
    saleDate,
  }) => {
    if (paymentMethod !== 'nhia') {
      return null
    }

    const soldAt = saleDate || new Date().toISOString()
    const serviceDate = getNhisCalendarDate(soldAt)
    const { surname, otherNames } = splitPatientNameForNhis(selectedPatientForSale)
    const nhisPosAttendanceContext = {
      currentCode: nhiaCccNo,
      patient: selectedPatientForSale,
      serviceDate,
    }
    const nhisPosAttendanceFields = getNhisPosAttendanceClaimFields(nhiaAttendanceDetails, nhisPosAttendanceContext)
    const nhisPosAttendanceNote = buildNhisPosAttendanceMismatchNote(nhiaAttendanceDetails, nhisPosAttendanceContext)
    const medicines = settlementLines
      .filter((item) => item.nhisCoveredAmount > 0)
      .map((item) => {
      const unitPrice = getNhisCoveredUnitPrice(item)
      return {
        nhisDrugId: null,
        drugCode: item.nhisCode || '',
        description: item.genericName || item.name,
        unit: item.unit || 'unit',
        unitPrice,
        // NHIS-010: the quantity sold is the quantity prescribed here; nothing is recorded as served yet.
        ...toTillReviewSupplyState(item.quantity, serviceDate),
        // SALES-001: what the seller entered for the patient. A part left out stays blank for the claims officer.
        ...toNhisDirections(item.instructions),
        // ✅ NHIS PHARMACY LEVEL PATCH START
        medicineAccessLevel: item.medicineAccessLevel || null,
        requiredPharmacyLevel: item.requiredPharmacyLevel || null,
        // ✅ NHIS PHARMACY LEVEL PATCH END
      }
      })

    return {
      claimData: {
        patientId: selectedPatientForSale.id,
        memberNo: normalizeNhiaMemberNumber(selectedNhiaMemberNumber),
        hin: selectedPatientForSale.nhis_hin || null,
        surname,
        otherNames,
        folderNo: selectedPatientForSale.folder_no || '',
        gender: selectedPatientForSale.gender || '',
        dateOfBirth: selectedPatientForSale.date_of_birth || '',
        patientAddress: selectedPatientForSale.address || '',
        cccNo: normalizeNhisCcCode(nhiaCccNo).slice(0, 5),
        // NHIS-008: attendance details from the NHIA reply for the code generated here.
        ...nhisPosAttendanceFields,
        diagnosis: isHospital ? nhiaDiagnosis.trim() : '',
        diagnosisDetails: isHospital ? nhiaDiagnosisDetails : [],
        serviceDate,
        referringFacility: '',
        referralCode: '',
        physicianName: '',
        preAuthCodes: '',
        organizationType,
        branchId,
        createdBy: user?.id || null,
        ...TILL_REVIEW_CLAIM_STATE,
        notes: [
          saleNumber
            ? `Auto-created from POS NHIA sale ${saleNumber}.`
            : 'Auto-created from POS NHIA sale.',
          'Pending claims officer review before CLAIM-it submission.',
          `The medicines were handed out at the till on ${serviceDate}, but this draft does not record that supply yet. Medication coverage checks will not see it until the claim is served.`,
          medicines.every((medicine) => medicine.dose && medicine.frequency && medicine.duration)
            ? 'The seller entered the dose, frequency and duration at the till. Check them against the prescription.'
            : 'Add the missing dose, frequency or duration. Check any entered at the till against the prescription.',
          'Then serve it online. The till sale already took this stock: a facility that also deducts stock when serving NHIS claims will deduct it again.',
          `Retail sale total: GHS ${retailTotal.toFixed(2)}`,
          `NHIS covered amount: GHS ${claimTotal.toFixed(2)}`,
          patientTopUpAmount > 0
            ? `Patient NHIS top-up: GHS ${patientTopUpAmount.toFixed(2)}`
            : null,
          privateNonNhisAmount > 0
            ? `Private/non-NHIS medicines: GHS ${privateNonNhisAmount.toFixed(2)}`
            : null,
          policyAdjustmentAmount > 0
            ? `NHIS policy adjustment (not charged to patient): GHS ${policyAdjustmentAmount.toFixed(2)}`
            : null,
          nhisPosAttendanceNote || null,
          buildNhisPosCccOverrideNote({
            cccNo: nhiaCccNo,
            role,
            overrideReason: nhiaCccOverrideReason,
            actorLabel: displayName || '',
          }) || null,
        ].filter(Boolean).join('\n'),
      },
      medicines,
    }
  }

  const createInsuranceClaimForSale = async (claimArgs) => {
    const claimPayload = buildInsuranceClaimPayload(claimArgs)
    return claimPayload ? await createClaim(claimPayload) : null
  }

  const assertNhiaPosMedicationCoverage = async (serviceDate, settlementLines) => {
    for (const item of settlementLines.filter((line) => line.nhisCoveredAmount > 0)) {
      const result = await checkNhisActiveMedicationOverlap({
        memberNo: selectedNhiaMemberNumber,
        hin: selectedPatientForSale?.nhis_hin || '',
        medicineCode: item.nhisCode || '',
        genericName: item.genericName || item.name || '',
        serviceDate,
        currentOrganizationId: organization?.id || profile?.organization_id || null,
        requestedQuantity: item.quantity,
        allowCloudWhenBranch: true,
      })
      if (!result?.available) {
        throw new Error('NHIS active-medication verification is unavailable. Do not complete this NHIA sale until the check can be performed.')
      }
      if (result.alerts?.length) {
        // NHIS-010: an early refill may already be allowed, or this person may be able to allow it now.
        const medicineName = item.genericName || item.name || item.nhisCode || 'a selected medicine'
        const earlyRefill = item.nhisCode
          ? await requestEarlyRefillClearance({
              alerts: result.alerts,
              supply: {
                memberNo: selectedNhiaMemberNumber,
                hin: selectedPatientForSale?.nhis_hin || '',
                medicineCode: item.nhisCode,
                medicineDescription: medicineName,
                dispensingDate: serviceDate,
                quantity: item.quantity,
                claimId: null,
              },
            })
          : { cleared: false, message: '' }
        if (!earlyRefill.cleared) {
          throw new Error(earlyRefill.message
            ? `This sale was not completed. ${medicineName}: ${earlyRefill.message}`
            : 'This patient has active coverage for a selected medicine. Review the NHIS claim before completing this sale.')
        }
      }
    }
  }

  // React supplies the click event as the first argument to an onClick handler.
  // Accept an explicit options object so a click event can never be mistaken for
  // confirmation and bypass the review screen.
  // NHIS-008: ask NHIA for a CC code. Runs only from the button below; nothing calls it
  // automatically. The branch server identifies the facility and branch itself and only lets
  // claims staff through. An attendance already confirmed for this member today is reused.
  const handleGenerateNhiaCcc = async () => {
    if (generatingNhiaCcc || processing) return

    const memberNumber = normalizeNhiaMemberNumber(selectedNhiaMemberNumber)
    if (!selectedPatientForSale || !memberNumber) {
      notify('Select the NHIS patient, with a member number or Ghana Card, before generating a CC code.', 'warning')
      return
    }
    const memberIssue = validateNhiaMemberNumber(memberNumber)
    if (memberIssue) {
      notify(memberIssue, 'warning')
      return
    }
    if (!canUseNhisPosCccGeneration(nhiaCccPolicy)) {
      notify(getNhisPosCccUnavailableReason(nhiaCccPolicy, { route: nhiaCccRoute }), 'info')
      return
    }

    nhiaCccRequestRef.current += 1
    const requestId = nhiaCccRequestRef.current
    const { surname, otherNames } = splitPatientNameForNhis(selectedPatientForSale)
    const context = buildNhisPosCccContext({
      memberNumber,
      hin: selectedPatientForSale.nhis_hin || '',
      patientName: `${surname} ${otherNames || ''}`,
      serviceDate: getNhisCalendarDate(new Date()),
      totalAmount: calculateTotal(),
      organizationType,
    })
    const audit = (action, details = {}) => tryLogAuditEvent({
      eventType: 'nhis_claim.ccc_generation',
      entityType: 'nhis_claims',
      entityId: null,
      action,
      details: {
        route: nhiaCccRoute,
        origin: 'pos',
        card_type: context.cardType,
        user_id: user?.id || '',
        role,
        ...details,
      },
    })

    try {
      setGeneratingNhiaCcc(true)
      notify('NHIA CCC verification started.', 'info')
      await audit('generate_ccc_started')
      // Same call as the NHIS claim form: the cloud function identifies the facility from the
      // signed-in user, requires claims staff, and keys the attendance by member and date.
      const result = nhiaCccRoute === 'local_branch'
        ? await generateBranchNhiaCcCode(context)
        : await generateHostedNhiaCcCode({
          ...context,
          organizationId: nhiaCccOrganizationId,
          branchId: profile?.branch_id || activeShift?.branch_id || null,
        })
      if (requestId !== nhiaCccRequestRef.current) {
        notify('The patient or sale changed during verification. Verify the CC code again for the current patient.', 'warning')
        return
      }

      const outcome = interpretNhisPosCccResult(result)
      if (outcome.status === 'error') throw new Error(outcome.message)
      if (outcome.status !== 'success') {
        notify(outcome.message, outcome.status === 'eligibility' ? 'warning' : 'info')
        return
      }

      setNhiaCccNo(outcome.code)
      setNhiaAttendanceDetails(buildNhisPosAttendanceDetails(result, { memberNumber }))
      await audit('generate_ccc_succeeded', { provider: result?.source || '' })
      notify(outcome.message, 'success')
      const membershipWarning = getPosMembershipWarning(buildNhisPosAttendanceDetails(result, { memberNumber }))
      if (membershipWarning) notify(membershipWarning, 'warning')
    } catch (error) {
      if (requestId !== nhiaCccRequestRef.current) return
      const message = error?.message || 'NHIA could not generate the CC code. Try again, or type the 5-digit code.'
      await audit('generate_ccc_failed', { message })
      notify(message, 'error')
    } finally {
      if (requestId === nhiaCccRequestRef.current) setGeneratingNhiaCcc(false)
    }
  }

  // NHIS-009: once the NHIS sale is finished, the lines that were kept aside for a cash sale come back
  // into the cart and the payment method returns to cash, ready for that separate sale.
  const returnHeldCashItemsAfterSale = () => {
    if (!heldCashItems.length) return
    const names = heldCashItems.map((item) => item.name)
    setCart(heldCashItems.map((item) => ({ ...item, price: Number(item.retailPrice ?? item.price) || 0 })))
    setHeldCashItems([])
    setPaymentMethod('cash')
    notify(`Back in the cart for a cash sale: ${names.join(', ')}.`, 'info')
  }

  const handleCompleteSale = async ({ confirmed = false } = {}) => {
    if (!cart.length) {
      return
    }

    if (!activeShift?.id) {
      notify('Open a shift before completing sales.', 'warning')
      return
    }

    // SALES-002: a restored or long-open cart can hold a medicine that has since expired.
    const expiredLine = cart
      .map((item) => ({
        name: item.name,
        expiry_date: drugs.find((drug) => drug.id === item.id)?.expiry_date || item.expiryDate,
      }))
      .find((line) => isExpiredMedicine(line))
    if (expiredLine) {
      notify(getExpiredSaleMessage(expiredLine), 'warning')
      return
    }

    const subtotal = calculateSubtotal()
    const saleDiscount = calculateSaleDiscount()
    const retailNetTotal = calculateTotal()
    const amountPaid = Number.parseFloat(received) || 0
    const saleIsNhiaClaim = paymentMethod === 'nhia'
    const saleUsesOnlineProvider = paymentMethod === 'momo' || paymentMethod === 'card'
    const nhisSettlement = calculateNhisSettlement()
    const nhiaCoveredAmount = saleIsNhiaClaim ? nhisSettlement.nhisCoveredAmount : retailNetTotal
    const nhiaPricingAdjustment = saleIsNhiaClaim ? nhisSettlement.policyAdjustmentAmount : 0
    const total = retailNetTotal
    const recordedSaleDiscount = saleDiscount
    const saleIsInsuranceLike = paymentMethod === 'insurance' || saleIsNhiaClaim
    const insuranceSplitAllowed = !saleIsNhiaClaim
    const insuranceCoveredAmount =
      saleIsNhiaClaim
        ? nhiaCoveredAmount
        : paymentMethod === 'insurance' && !insuranceSplitAllowed
        ? total
        : Number.parseFloat(insuranceCoverage) || 0
    const patientTopUpAmount =
      saleIsNhiaClaim || (paymentMethod === 'insurance' && !insuranceSplitAllowed)
        ? 0
        : Number.parseFloat(patientTopUp) || 0
    const nhisPatientTopUpAmount = saleIsNhiaClaim
      ? nhisSettlement.patientTopUpAmount
      : patientTopUpAmount
    const privateNonNhisAmount = saleIsNhiaClaim ? nhisSettlement.privateNonNhisAmount : 0
    const patientDueAmount = saleIsNhiaClaim
      ? nhisSettlement.patientDueAmount
      : patientTopUpAmount
    // Cash handed over for the patient's portion (NHIA Claim or Private Insurance), when the cashier entered it.
    const patientCashHandedOver =
      (paymentMethod === 'insurance' || saleIsNhiaClaim) && patientTopUpMethod === 'cash' && patientDueAmount > 0 && received !== ''
        ? Number.parseFloat(received) || 0
        : 0
    const patientCashChangeGiven = patientCashHandedOver > 0 ? getNhisCashChange(patientCashHandedOver, patientDueAmount) : 0

    if (paymentMethod === 'cash' && amountPaid < total) {
      notify('Received amount must be at least the total for cash payments.', 'warning')
      return
    }

    if (saleUsesOnlineProvider) {
      if (!isOnline) {
        notify('Mobile Money and Card payments require internet. Use Cash while offline.', 'warning')
        return
      }

      if (!localBranchServerAvailable && !onlineCloudPaymentsEnabled) {
        notify('Configure Online Payments in Settings or connect the local branch server before taking Mobile Money or Card payments.', 'warning')
        return
      }

      if (paymentProvider === 'hubtel' && !paymentPhone.trim()) {
        notify('Enter the customer mobile number for Hubtel payment.', 'warning')
        return
      }
    }

    if (saleIsInsuranceLike) {
      if (!selectedPatientForSale) {
        notify('Select a patient before completing an insurance/NHIA sale.', 'warning')
        return
      }

      const memberNumber = saleIsNhiaClaim ? selectedNhiaMemberNumber : selectedPatientForSale.insurance_id
      if (!selectedPatientForSale.insurance_provider || !memberNumber) {
        notify('The selected patient does not have insurance details on file.', 'warning')
        return
      }

      if (saleIsNhiaClaim) {
        if (!isNhisPatient(selectedPatientForSale)) {
          notify('NHIA claim sales require a patient whose insurance provider is NHIS.', 'warning')
          return
        }
        const memberNumberError = validateNhiaMemberNumber(selectedNhiaMemberNumber, nhiaSettings || {})
        if (memberNumberError) {
          notify(memberNumberError, 'warning')
          return
        }

        if (
          patientTopUpMethod === 'cash' &&
          nhisSettlement.patientDueAmount > 0 &&
          received !== '' &&
          (Number.parseFloat(received) || 0) < nhisSettlement.patientDueAmount
        ) {
          notify(`Cash received is less than the patient's due of GHS ${nhisSettlement.patientDueAmount.toFixed(2)}.`, 'warning')
          return
        }

        if (getNhisSettlementImbalance(nhisSettlement) !== 0) {
          notify('The NHIS covered, top-up and private amounts do not add up to the sale total. Review the cart and try again.', 'warning')
          return
        }

        if (nhisSettlement.unresolvedLines.length) {
          notify(
            `NHIS tariff is missing for: ${nhisSettlement.unresolvedLines.map((line) => line.name).join(', ')}. ` +
            'Fix the medicine in Inventory (NHIS price) or remove it before completing this NHIA claim sale.',
            'warning'
          )
          return
        }

        // NHIS-006: a valid 5-digit CCC/CC code is required; a manager, admin or claims
        // officer may complete the sale without one by giving a reason.
        const cccIssue = getNhisPosCccIssue({ cccNo: nhiaCccNo, role, overrideReason: nhiaCccOverrideReason })
        if (cccIssue) {
          notify(cccIssue, 'warning')
          document.getElementById('nhia-ccc-no')?.focus()
          return
        }

        if (isHospital && !nhiaDiagnosis.trim()) {
          notify('Enter the NHIA diagnosis before saving this claim sale.', 'warning')
          return
        }
      }

      if (insuranceCoveredAmount <= 0) {
        notify('Enter how much the insurance is covering.', 'warning')
        return
      }

      const accountedAmount = saleIsNhiaClaim
        ? insuranceCoveredAmount + patientDueAmount + nhiaPricingAdjustment
        : insuranceCoveredAmount + patientTopUpAmount
      if (Math.abs(accountedAmount - total) > 0.01) {
        notify('The settlement buckets must add up to the sale total.', 'warning')
        return
      }

      if (
        !saleIsNhiaClaim &&
        patientTopUpMethod === 'cash' &&
        patientTopUpAmount > 0 &&
        received !== '' &&
        (Number.parseFloat(received) || 0) < patientTopUpAmount
      ) {
        notify(`Cash received is less than the patient top-up of GHS ${patientTopUpAmount.toFixed(2)}.`, 'warning')
        return
      }

      if (saleIsNhiaClaim && !localBranchServerAvailable) {
        notify('NHIA claim sales must be saved through the local branch server.', 'warning')
        return
      }
    }

    // This is intentionally after validation and before every stock, payment,
    // accounting, claim, queue, or audit write below.
    if (!confirmed) {
      setMobileCartOpen(false)
      setShowSaleConfirmation(true)
      return
    }

    setShowSaleConfirmation(false)

    try {
      setProcessing(true)
      setError('')
      const saleTimestamp = new Date().toISOString()
      if (saleIsNhiaClaim) {
        await assertNhiaPosMedicationCoverage(getNhisCalendarDate(saleTimestamp), nhisSettlement.lines)
      }
      const soldItems = cart.map((item) => ({
        drugId: item.drugId,
        name: item.name,
        quantity: item.quantity,
        price: item.price,
        nhisCode: item.nhisCode || null,
        nhisPrice: item.nhisPrice || null,
        genericName: item.genericName || null,
        unit: item.unit || 'unit',
        // ✅ NHIS PHARMACY LEVEL PATCH START
        medicineAccessLevel: item.medicineAccessLevel || null,
        requiredPharmacyLevel: item.requiredPharmacyLevel || null,
        // ✅ NHIS PHARMACY LEVEL PATCH END
        instructions: item.instructions || null,
      }))

      const salePayload = {
        items: soldItems,
        patientId: patientId || null,
        paymentMethod,
        discount: recordedSaleDiscount,
        amountPaid: paymentMethod === 'cash' ? amountPaid : saleIsNhiaClaim ? patientDueAmount : total,
        change: paymentMethod === 'cash' ? calculateChange() : 0,
        notes:
          saleIsInsuranceLike
            ? buildInsuranceSaleNotes({
                total,
                coverage: insuranceCoveredAmount,
                topUp: patientDueAmount,
                topUpMethod: patientTopUpMethod,
                retailTotal: retailNetTotal,
                pricingAdjustment: nhiaPricingAdjustment,
                cashReceived: patientCashHandedOver,
                cashChange: patientCashChangeGiven,
              })
            : null,
        insuranceCoveredAmount:
          saleIsInsuranceLike ? insuranceCoveredAmount : null,
        insuranceTopUpAmount:
          saleIsInsuranceLike ? patientDueAmount : null,
        insuranceTopUpPaymentMethod:
          saleIsInsuranceLike && patientDueAmount > 0 ? patientTopUpMethod : null,
        nhisCoveredAmount: saleIsNhiaClaim ? nhiaCoveredAmount : null,
        nhisTopUpAmount: saleIsNhiaClaim ? nhisPatientTopUpAmount : null,
        privateNonNhisAmount: saleIsNhiaClaim ? privateNonNhisAmount : null,
        nhisPolicyAdjustmentAmount: saleIsNhiaClaim ? nhiaPricingAdjustment : null,
        nhisTopUpPolicy: saleIsNhiaClaim ? nhisSettlement.policy : null,
        patientPaymentMethod: saleIsNhiaClaim && patientDueAmount > 0 ? patientTopUpMethod : null,
        nhisSettlementLines: saleIsNhiaClaim ? nhisSettlement.lines : null,
        soldBy: user?.id || null,
        shiftId: activeShift.id,
        organizationId: profile?.organization_id,
        branchId: activeShift.branch_id,
        saleDate: saleTimestamp,
      }

      const buildReceiptData = (saleNumber) => ({
        saleNumber,
        saleDate: saleTimestamp,
        items: cart.map((item) => ({
          drug_name: item.name,
          quantity: item.quantity,
          unit_price: item.price,
          total_price: item.quantity * item.price,
          instructions: item.instructions || null,
        })),
        totalAmount: subtotal,
        discount: recordedSaleDiscount,
        netAmount: total,
        paymentMethod: paymentMethod,
        amountPaid: paymentMethod === 'cash' ? amountPaid : saleIsNhiaClaim ? patientDueAmount : total,
        change: paymentMethod === 'cash' ? calculateChange() : 0,
        patient: selectedPatientForSale,
        insuranceDetails:
          saleIsInsuranceLike
            ? {
                provider: selectedPatientForSale.insurance_provider,
                insuranceId: selectedPatientForSale.insurance_id,
                settlementType: saleIsNhiaClaim ? 'nhia' : 'private_insurance',
                coveredAmount: insuranceCoveredAmount,
                patientTopUp: nhisPatientTopUpAmount,
                privateNonNhisAmount,
                patientDueAmount,
                policyAdjustmentAmount: nhiaPricingAdjustment,
                patientTopUpMethod: patientDueAmount > 0 ? patientTopUpMethod : null,
                cashReceived: patientCashHandedOver,
                cashChange: patientCashChangeGiven,
              }
            : null,
        soldBy: displayName || user?.email,
      })

      if (saleUsesOnlineProvider) {
        let cloudPendingSale = null
        let paymentResult = null
        if (localBranchServerAvailable) {
          paymentResult = await initiateBranchPayment({
            provider: paymentProvider,
            paymentMethod,
            salePayload,
            customerPhone: paymentPhone,
            customerEmail: paymentEmail,
            returnUrl: window.location.href,
          })
        } else {
          cloudPendingSale = await createPosSale({
            ...salePayload,
            paymentStatus: 'pending_payment',
          })
          const pendingSaleId = cloudPendingSale?.sale?.id || ''
          const pendingSaleNumber = cloudPendingSale?.saleNumber || cloudPendingSale?.sale?.sale_number || ''
          paymentResult = await initiateOnlinePayment({
            provider: paymentProvider,
            paymentMethod,
            saleId: pendingSaleId,
            saleNumber: pendingSaleNumber,
            salePayload: {
              ...salePayload,
              saleId: pendingSaleId,
              saleNumber: pendingSaleNumber,
              amountPaid: total,
              netAmount: total,
            },
            customerPhone: paymentPhone,
            customerEmail: paymentEmail,
            returnUrl: window.location.href,
          })
        }

        if (paymentResult?.authorizationUrl) {
          window.open(paymentResult.authorizationUrl, '_blank', 'noopener,noreferrer')
        }

        const receiptData = buildReceiptData(
          paymentResult?.saleNumber ||
            paymentResult?.sale?.saleNumber ||
            cloudPendingSale?.saleNumber ||
            cloudPendingSale?.sale?.sale_number
        )
        setLastSale({
          ...receiptData,
          offline: localBranchServerAvailable,
          branchServer: localBranchServerAvailable,
          paymentStatus: 'pending_payment',
          paymentReference: paymentResult?.reference,
        })
        reduceSoldDrugQuantities(soldItems)
        setCart([])
        returnHeldCashItemsAfterSale()
        setSearchTerm('')
        syncSearchParam('')
        setReceived('')
        setDiscountType('amount')
        setDiscountValue('')
        setInsuranceCoverage('')
        setPatientTopUp('')
        setPatientTopUpMethod('cash')
        setNhiaDiagnosis('')
        setNhiaDiagnosisDetails([])
        clearNhiaCccFields()
        setPaymentPhone('')
        setPaymentEmail('')
        selectPatientForSale(null)
        notify(
          `Payment started. Reference ${paymentResult?.reference || ''}. The sale will sync after the provider confirms payment.`,
          'success',
          7000
        )
        if (localBranchServerAvailable) {
          void refreshBranchServerStatus()
        }
        return
      }

      if (localBranchServerAvailable) {
        try {
          const localClaimPayload =
            paymentMethod === 'insurance'
              ? buildInsuranceClaimPayload({
                  saleNumber: null,
                  soldItems,
                  total,
                  coverage: insuranceCoveredAmount,
                  topUp: patientTopUpAmount,
                  topUpMethod: patientTopUpMethod,
                  branchId: activeShift.branch_id,
                  saleDate: saleTimestamp,
                })
              : null
          const saleResult = await createPosSale({
            ...salePayload,
            claimPayload: localClaimPayload,
          }, { useBranch: true })
          let nhisReviewClaim = null
          let nhisReviewClaimError = null
          if (paymentMethod === 'nhia') {
            const reviewClaim = buildNhiaReviewClaim({
              saleNumber: saleResult.saleNumber,
              settlementLines: nhisSettlement.lines,
              retailTotal: retailNetTotal,
              claimTotal: insuranceCoveredAmount,
              patientTopUpAmount: nhisPatientTopUpAmount,
              privateNonNhisAmount,
              policyAdjustmentAmount: nhiaPricingAdjustment,
              branchId: activeShift.branch_id,
              saleDate: saleTimestamp,
            })
            try {
              if (reviewClaim) {
                nhisReviewClaim = await createNhisClaim(
                  reviewClaim.claimData,
                  reviewClaim.medicines,
                  {
                    useBranchServer: true,
                    // ✅ NHIS PHARMACY LEVEL PATCH START
                    pharmacyLevel: getFacilityPharmacyLevel(),
                    drugCatalog: nhisSettlement.lines.filter((line) => line.nhisCoveredAmount > 0),
                    // ✅ NHIS PHARMACY LEVEL PATCH END
                  }
                )
              }
            } catch (claimError) {
              console.warn('Local branch NHIA sale saved but NHIS review claim was not created:', claimError)
              nhisReviewClaimError = claimError
            }
          }
          const receiptData = buildReceiptData(saleResult.saleNumber)
          const nhisReviewClaimNumber = nhisReviewClaim?.claim_number || nhisReviewClaim?.claimNumber
          const claimMessage = nhisReviewClaimNumber
            ? ` NHIS claim ${nhisReviewClaimNumber} was saved as a draft. A claims officer must check the dose, frequency and duration, then serve it online.`
            : nhisReviewClaimError
              ? ` NHIS review claim was not created: ${nhisReviewClaimError.message || 'review it from NHIS when ready.'}`
              : saleResult.claimNumber
              ? ` Claim ${saleResult.claimNumber} was saved locally.`
              : ''

          setLastSale({ ...receiptData, offline: true, branchServer: true })
          reduceSoldDrugQuantities(soldItems)
          setCart([])
          returnHeldCashItemsAfterSale()
          setSearchTerm('')
          syncSearchParam('')
          setReceived('')
          setDiscountType('amount')
          setDiscountValue('')
          setInsuranceCoverage('')
          setPatientTopUp('')
          setPatientTopUpMethod('cash')
          setNhiaDiagnosis('')
          setNhiaDiagnosisDetails([])
          clearNhiaCccFields()
          selectPatientForSale(null)
          const syncMessage = isOnline
            ? ' Review records have been queued for sync.'
            : ' It will sync when internet returns.'
          // A warning stays on screen until it is closed, so a missing claim is not read as success.
          notify(
            `Sale saved to the local branch server.${claimMessage}${syncMessage}`,
            nhisReviewClaimError ? 'warning' : 'success'
          )
          setShowReceipt(true)
          return
        } catch (branchSaleError) {
          console.warn('Local branch sale failed:', branchSaleError)
          notify(
            branchSaleError.message || 'Local branch server is unavailable.',
            paymentMethod === 'nhia' || !isOnline ? 'error' : 'warning'
          )
          return
        }
      }

      if (!isOnline) {
        if (localBranchServerAvailable) {
          try {
            const localClaimPayload =
              paymentMethod === 'insurance'
                ? buildInsuranceClaimPayload({
                    saleNumber: null,
                    soldItems,
                    total,
                    coverage: insuranceCoveredAmount,
                    topUp: patientTopUpAmount,
                    topUpMethod: patientTopUpMethod,
                    branchId: activeShift.branch_id,
                    saleDate: saleTimestamp,
                  })
                : null
            const saleResult = await createPosSale({
              ...salePayload,
              claimPayload: localClaimPayload,
            }, { useBranch: true })
            const receiptData = buildReceiptData(saleResult.saleNumber)
            const claimMessage = saleResult.claimNumber
              ? ` Claim ${saleResult.claimNumber} was saved locally.`
              : ''

            setLastSale({ ...receiptData, offline: true, branchServer: true })
            reduceSoldDrugQuantities(soldItems)
            setCart([])
            returnHeldCashItemsAfterSale()
            setSearchTerm('')
            syncSearchParam('')
            setReceived('')
            setDiscountType('amount')
            setDiscountValue('')
            setInsuranceCoverage('')
            setPatientTopUp('')
            setPatientTopUpMethod('cash')
            setNhiaDiagnosis('')
            setNhiaDiagnosisDetails([])
            clearNhiaCccFields()
            selectPatientForSale(null)
            notify(
              `Sale saved to the local branch server.${claimMessage} It will sync to HealthFlow Cloud when internet returns.`,
              'success'
            )
            setShowReceipt(true)
            return
          } catch (branchSaleError) {
            console.warn('Local branch sale failed; falling back to browser queue:', branchSaleError)
            notify(
              branchSaleError.message ||
                'Local branch server is unavailable. Saving in this browser instead.',
              'warning'
            )
          }
        }

        const offlineSaleNumber = createOfflineSaleNumber()
        const receiptData = buildReceiptData(offlineSaleNumber)
        const claimPayload =
          paymentMethod === 'insurance'
            ? buildInsuranceClaimPayload({
                saleNumber: offlineSaleNumber,
                soldItems,
                total,
                coverage: insuranceCoveredAmount,
                topUp: patientTopUpAmount,
                topUpMethod: patientTopUpMethod,
                branchId: activeShift.branch_id,
                saleDate: saleTimestamp,
              })
            : null

        await queueOfflineSale({
          salePayload,
          claimPayload,
          receiptData,
          organizationId: profile?.organization_id,
          branchId: activeShift.branch_id,
          createdBy: user?.id || null,
        })

        setLastSale({ ...receiptData, offline: true })
        reduceSoldDrugQuantities(soldItems)
        setCart([])
        returnHeldCashItemsAfterSale()
        setSearchTerm('')
        syncSearchParam('')
        setReceived('')
        setDiscountType('amount')
        setDiscountValue('')
        setInsuranceCoverage('')
        setPatientTopUp('')
        setPatientTopUpMethod('cash')
        setNhiaDiagnosis('')
        setNhiaDiagnosisDetails([])
        clearNhiaCccFields()
        selectPatientForSale(null)
        await refreshOfflineSalesSummary()
        notify('Sale saved offline. Keep this shift open until it syncs when internet returns.', 'success')
        setShowReceipt(true)
        return
      }

      const saleResult = await createPosSale(salePayload)
      const receiptData = buildReceiptData(saleResult.saleNumber)
      setLastSale(receiptData)

      let claimMessage = ''
      if (paymentMethod === 'insurance') {
        try {
          const claimResult = await createInsuranceClaimForSale({
            saleNumber: saleResult.saleNumber,
            soldItems,
            total,
            coverage: insuranceCoveredAmount,
            topUp: patientTopUpAmount,
            topUpMethod: patientTopUpMethod,
            branchId: activeShift.branch_id,
            saleDate: saleTimestamp,
          })
          if (claimResult?.claimNumber) {
            claimMessage = ` Claim ${claimResult.claimNumber} was submitted.`
          }
        } catch (claimError) {
          console.warn('Sale completed but insurance claim was not created:', claimError)
          claimMessage = ` Claim was not auto-submitted: ${
            claimError.message || 'submit it from Claims when ready.'
          }`
        }
      }

      // Clear cart
      reduceSoldDrugQuantities(soldItems)
      setCart([])
      returnHeldCashItemsAfterSale()
      setSearchTerm('')
      syncSearchParam('')
      setReceived('')
      setDiscountType('amount')
      setDiscountValue('')
      setInsuranceCoverage('')
      setPatientTopUp('')
      setPatientTopUpMethod('cash')
      setNhiaDiagnosis('')
      setNhiaDiagnosisDetails([])
      clearNhiaCccFields()
      selectPatientForSale(null)
      
      notify(`Sale completed successfully.${claimMessage}`, 'success')
      
      // Show receipt modal
      setShowReceipt(true)
      void Promise.all([
        refreshDrugs(),
        getOpenShiftForUser(user?.id)
          .then((refreshedShift) => setActiveShift(refreshedShift))
          .catch((shiftRefreshError) => {
            console.error('Failed to refresh active shift:', shiftRefreshError)
          }),
        refreshRecentSales(),
      ]).finally(() => {
        dispatchHealthflowDataChanged()
      })
    } catch (saleError) {
      console.error('Error completing sale:', saleError)
      setError(saleError.message || 'Unable to complete sale.')
    } finally {
      setProcessing(false)
    }
  }

  const handleRefundSale = async (sale) => {
    if (!canProcessRefund || !sale?.id) {
      return
    }

    if (!activeShift?.id) {
      notify('Open a shift before processing refunds.', 'warning')
      return
    }

    const reasonInput = await requestAppPrompt({
      title: 'Refund reason',
      label: 'Reason',
      placeholder: 'Optional reason for this refund',
      confirmText: 'Continue',
      multiline: true,
    })
    if (reasonInput === null) {
      return
    }

    if (!(await confirmAction({
      title: 'Refund this sale?',
      details: [
        { label: 'Sale', value: sale.sale_number },
        { label: 'Amount', value: `GHS ${Number(sale.net_amount || sale.total_amount || 0).toFixed(2)}` },
        { label: 'Payment method', value: sale.payment_method },
        { label: 'Reason', value: reasonInput.trim() || 'No reason supplied' },
      ],
      warning: 'The refund reverses the sale and restores its stock quantities.',
      confirmText: 'process this refund',
    }))) return

    try {
      setRefundingSaleId(sale.id)
      setError('')
      await refundPosSale({
        saleId: sale.id,
        reason: reasonInput.trim() || null,
        role,
        canRefund: Boolean(profile?.can_refund),
      })
      notify(`Sale ${sale.sale_number} refunded successfully.`, 'success')
      const refreshedShift = await getOpenShiftForUser(user?.id)
      setActiveShift(refreshedShift)
      await Promise.all([refreshDrugs(), refreshRecentSales()])
      dispatchHealthflowDataChanged()
    } catch (refundError) {
      console.error('Error refunding sale:', refundError)
      setError(refundError.message || 'Unable to refund sale.')
    } finally {
      setRefundingSaleId(null)
    }
  }

  const handleOpenShift = async (event) => {
    event.preventDefault()

    try {
      setShiftBusy(true)
      setError('')
      if (!effectiveBranchId && !isAdmin) {
        throw new Error('Ask an admin to assign your branch before opening a shift.')
      }
      if (localBranchServerAvailable) {
        const branchId = effectiveBranchId || fallbackBranch?.id
        const branch =
          activeBranches.find((row) => row.id === branchId) ||
          fallbackBranch ||
          profile?.branches ||
          null
        const session = await openBranchPosSession({
          branchId,
          openingCash: Number(openingCash || 0),
        })
        const shift = mapBranchPosSession(session, branch)
        if (!shift) {
          throw new Error('Select a branch before starting the local POS session.')
        }

        setActiveShift(shift)
        setOpeningCash('')
        void saveOfflinePosSnapshot(user?.id, {
          activeShift: shift,
          shiftBranchId: branchId,
          branches: branches.length ? branches : branch ? [branch] : [],
        })
        notify('Local POS session started. Sales will save to SQLite first.', 'success')
        return
      }

      const shift = await openShift({
        organizationId: profile?.organization_id,
        branchId: effectiveBranchId,
        openingCash: Number(openingCash || 0),
        openedBy: user?.id,
      })
      setActiveShift(shift)
      setOpeningCash('')
      notify('Shift opened. Sales can now be processed.', 'success')
    } catch (shiftError) {
      setError(shiftError.message || 'Unable to open shift.')
    } finally {
      setShiftBusy(false)
    }
  }

  const handleCloseShift = async (event) => {
    event.preventDefault()
    if (!activeShift?.id) return

    if (unsyncedOfflineSales > 0) {
      notify('Sync pending offline sales before closing this shift.', 'warning')
      return
    }

    try {
      setShiftBusy(true)
      setError('')
      if (activeShift.isLocalPosShift) {
        await closeBranchPosSession({
          id: activeShift.id,
          countedCash: Number(countedCash || 0),
          notes: shiftNotes,
        })
        setActiveShift(null)
        setCart([])
        setHeldCashItems([])
        setCountedCash('')
        setShiftNotes('')
        void saveOfflinePosSnapshot(user?.id, { activeShift: null })
        notify('Local POS session closed on this device.', 'success')
        return
      }

      await closeShift({
        shiftId: activeShift.id,
        countedCash: Number(countedCash || 0),
        notes: shiftNotes,
        closedBy: user?.id,
      })
      setActiveShift(null)
      setCart([])
      setHeldCashItems([])
      setCountedCash('')
      setShiftNotes('')
      notify('Shift closed successfully.', 'success')
    } catch (shiftError) {
      setError(shiftError.message || 'Unable to close shift.')
    } finally {
      setShiftBusy(false)
    }
  }

  const handleReprintSale = async (sale) => {
    if (!sale?.id) {
      return
    }

    try {
      setReprintingSaleId(sale.id)
      setError('')
      const fullSale = await getPosSaleById(sale.id, {
        useBranch: localBranchServerAvailable,
      })
      const normalizedSale = fullSale.sale_number
        ? fullSale
        : {
            ...fullSale,
            sale_number: fullSale.saleNumber,
            sale_date: fullSale.saleDate,
            total_amount: fullSale.totalAmount,
            net_amount: fullSale.netAmount,
            payment_method: fullSale.paymentMethod,
            amount_paid: fullSale.amountPaid,
            change_given: fullSale.changeGiven,
          }
      const normalizedItems = (fullSale.sale_items || fullSale.items || []).map((item) => ({
        ...item,
        drug_name: item.drug_name || item.drugName,
        unit_price: item.unit_price ?? item.unitPrice,
        total_price: item.total_price ?? item.totalPrice,
      }))
      const receiptData = formatSaleForReceipt(
        normalizedSale,
        normalizedItems,
        fullSale.patients || null,
        fullSale.users?.full_name || fullSale.sold_by || 'Staff User'
      )
      setLastSale(receiptData)
      setShowReceipt(true)
    } catch (reprintError) {
      console.error('Error loading receipt:', reprintError)
      setError(reprintError.message || 'Unable to load receipt for this sale.')
    } finally {
      setReprintingSaleId(null)
    }
  }

  const handlePrintReceipt = () => {
    printReceipt()
  }

  const handleDownloadPDF = () => {
    if (lastSale) {
      downloadReceiptPDF(lastSale, pharmacyInfo)
      notify('Receipt PDF downloaded successfully.', 'success')
    }
  }

  const closeReceiptModal = () => {
    setShowReceipt(false)
  }

  const confirmSaleCompletion = async () => {
    if (confirmingSale || processing) {
      return
    }

    setConfirmingSale(true)
    try {
      await handleCompleteSale({ confirmed: true })
    } finally {
      setConfirmingSale(false)
    }
  }

  const subtotal = calculateSubtotal()
  const saleDiscount = calculateSaleDiscount()
  const total = calculateTotal()
  const change = calculateChange()
  const nhisSettlement = calculateNhisSettlement()
  const nhisCoveredTotal = nhisSettlement.nhisCoveredAmount
  const isNhiaClaimSale = paymentMethod === 'nhia'
  const checkoutTotal = isNhiaClaimSale ? nhisSettlement.patientDueAmount : total
  const nhiaPricingAdjustment = isNhiaClaimSale ? nhisSettlement.policyAdjustmentAmount : 0
  const isInsuranceSale = paymentMethod === 'insurance' || isNhiaClaimSale
  const onlinePaymentDisabled = !isOnline || (!localBranchServerAvailable && !onlineCloudPaymentsEnabled)
  // Only NHIA Claim sales use NHIS rules. A patient's NHIS profile never changes Private Insurance behaviour.
  const insuranceSplitAllowed = !isNhiaClaimSale
  const insuranceHasPatientDetails =
    !isInsuranceSale ||
    Boolean(
      selectedPatientForSale?.insurance_provider &&
        (isNhiaClaimSale ? selectedNhiaMemberNumber : selectedPatientForSale?.insurance_id)
    )
  const confirmationPatientLabel = selectedPatientForSale
    ? formatPatientOption(selectedPatientForSale)
    : 'Walk-in customer'
  const confirmationBranchLabel = branches.find((branch) => branch.id === activeShift?.branch_id)?.name || 'Current branch'
  // NHIA claim or Insurance sale where the patient pays their portion (top-up + private) in cash: the cashier records
  // what the patient handed over and sees the change. Display aid only: stored amounts paid are unchanged.
  const privateInsurance = calculatePrivateInsuranceSettlement({
    normalTotal: total,
    insuranceCover: Number.parseFloat(insuranceCoverage) || 0,
  })
  // Private Insurance: the insurer's agreed prices and per-visit limit, when the pharmacy has set this insurer up.
  const privateInsurer = paymentMethod === 'insurance'
    ? resolvePrivateInsurer()
    : null
  const privateInsuranceCover = paymentMethod === 'insurance'
    ? calculatePrivateInsuranceCover({ items: cart, billTotal: total, insurer: privateInsurer, today: insuranceTodayKey })
    : null
  const privateInsuranceDefaultCover = privateInsurer && privateInsuranceCover ? privateInsuranceCover.insuranceCover : undefined
  const privateInsuranceAdjusted = Boolean(
    privateInsuranceCover && Math.abs((Number.parseFloat(insuranceCoverage) || 0) - privateInsuranceCover.insuranceCover) > 0.004
  )
  const privateInsuranceTopUp = privateInsurance.patientTopUp
  const patientCashDue = isNhiaClaimSale
    ? nhisSettlement.patientDueAmount
    : paymentMethod === 'insurance' && insuranceSplitAllowed
      ? Number.parseFloat(patientTopUp) || 0
      : 0
  const patientCashPortion = patientCashDue > 0 && patientTopUpMethod === 'cash'
  const patientCashReceived = Number.parseFloat(received) || 0
  const patientCashChange = patientCashPortion ? getNhisCashChange(patientCashReceived, patientCashDue) : 0
  const confirmationAmountPaid = paymentMethod === 'cash'
    ? Number.parseFloat(received) || 0
    : isNhiaClaimSale
      ? nhisSettlement.patientDueAmount
      : total

  useEffect(() => {
    if (!isInsuranceSale) {
      return
    }

    if (!cart.length) {
      insuranceEditedFieldRef.current = ''
      if (insuranceCoverage || patientTopUp) {
        setInsuranceCoverage('')
        setPatientTopUp('')
      }
      return
    }

    if (!isNhiaClaimSale) {
      const insurerId = privateInsurer?.id || null
      if (insuranceDefaultInsurerRef.current !== insurerId) {
        insuranceDefaultInsurerRef.current = insurerId
        insuranceEditedFieldRef.current = ''
      }
      const next = reconcilePrivateInsuranceInputs({
        total,
        insuranceCover: insuranceCoverage,
        patientTopUp,
        edited: insuranceEditedFieldRef.current,
        defaultCover: privateInsuranceDefaultCover,
      })
      if (insuranceCoverage !== next.insuranceCover) setInsuranceCoverage(next.insuranceCover)
      if (patientTopUp !== next.patientTopUp) setPatientTopUp(next.patientTopUp)
      return
    }

    // NHIA Claim: the NHIS tariff fixes the cover; the cashier does not edit it. (The patient's due amount comes from
    // the settlement, not from these boxes.)
    const nextCoverage = formatAmountInput(Math.min(nhisCoveredTotal, total))
    const nextTopUp = '0.00'

    if (insuranceCoverage !== nextCoverage) {
      setInsuranceCoverage(nextCoverage)
    }

    if (patientTopUp !== nextTopUp) {
      setPatientTopUp(nextTopUp)
    }
  }, [
    cart,
    insuranceCoverage,
    insuranceSplitAllowed,
    isInsuranceSale,
    isNhiaClaimSale,
    nhisCoveredTotal,
    nhisSettlement.patientDueAmount,
    patientTopUp,
    paymentMethod,
    privateInsuranceDefaultCover,
    privateInsurer?.id,
    total,
  ])

  useEffect(() => {
    let active = true
    // Read once per till session; the copy kept on this computer is used while the internet is down.
    getInsuranceProviders({ organizationId: organization?.id || profile?.organization_id })
      .then((result) => { if (active) setInsuranceProviders(result.providers || []) })
      .catch(() => { if (active) setInsuranceProviders([]) })
    return () => { active = false }
  }, [organization?.id, profile?.organization_id])

  // Insurers that allow only a few visits a month: look up the days this patient was already covered this month.
  const visitCheckPatientId = selectedPatientForSale?.id || ''
  const visitCheckInsurer = paymentMethod === 'insurance'
    ? findInsurerConfig(insuranceProviders, selectedPatientForSale?.insurance_provider)
    : null
  const visitCheckInsurerId = visitCheckInsurer?.max_visits_per_month ? visitCheckInsurer.id : ''
  const visitCheckInsurerName = visitCheckInsurer?.name || ''
  const visitCheckMonth = insuranceTodayKey.slice(0, 7)
  useEffect(() => {
    if (!visitCheckPatientId || !visitCheckInsurerId) return undefined
    const key = `${visitCheckPatientId}|${visitCheckInsurerId}|${visitCheckMonth}`
    const bounds = getMonthBounds(`${visitCheckMonth}-01`)
    let active = true
    setInsurerVisits({ key, days: null, failed: false })
    getInsurancePatientVisits({
      patientId: visitCheckPatientId,
      insuranceProvider: visitCheckInsurerName,
      monthStart: bounds.monthStart,
      monthEnd: bounds.monthEnd,
    })
      .then((days) => { if (active) setInsurerVisits({ key, days, failed: false }) })
      .catch(() => { if (active) setInsurerVisits({ key, days: null, failed: true }) })
    return () => { active = false }
  }, [visitCheckPatientId, visitCheckInsurerId, visitCheckInsurerName, visitCheckMonth])

  if (loading) {
    return (
      <div className="sales-page">
        <div className="page-header">
          <h1>Loading POS...</h1>
        </div>
      </div>
    )
  }

  return (
    <div className={`sales-page ${mobileCartOpen ? 'mobile-cart-open' : ''}`}>
      {/* Hidden Receipt for Printing */}
      {lastSale && <Receipt mode="print" saleData={lastSale} pharmacyInfo={pharmacyInfo} />}

      {earlyRefillDialog}

      {showSaleConfirmation && (
        <div className="sale-confirmation-overlay" role="dialog" aria-modal="true" aria-labelledby="sale-confirmation-title">
          <div className="sale-confirmation-modal">
            <header className="sale-confirmation-header">
              <div>
                <p>Review sale</p>
                <h2 id="sale-confirmation-title">Confirm before completing</h2>
              </div>
              <button
                type="button"
                className="close-btn"
                onClick={() => setShowSaleConfirmation(false)}
                disabled={confirmingSale || processing}
                aria-label="Return to sale editing"
              >
                <X size={20} />
              </button>
            </header>
            <div className="sale-confirmation-body">
              <div className="sale-confirmation-meta">
                <span><strong>Customer</strong>{confirmationPatientLabel}</span>
                <span><strong>Sale type</strong>{isNhiaClaimSale ? 'NHIS split settlement' : paymentMethod}</span>
                <span><strong>Branch</strong>{confirmationBranchLabel}</span>
                <span><strong>Cashier</strong>{displayName || user?.email || 'Current user'}</span>
              </div>
              <div className="sale-confirmation-items">
                {cart.map((item) => (
                  <div key={item.drugId}>
                    <span>{item.name}</span>
                    <span>{item.quantity} × GHS {Number(item.price || 0).toFixed(2)}</span>
                    <strong>GHS {(Number(item.quantity || 0) * Number(item.price || 0)).toFixed(2)}</strong>
                  </div>
                ))}
              </div>
              <div className="sale-confirmation-summary">
                <div><span>Subtotal</span><strong>GHS {subtotal.toFixed(2)}</strong></div>
                <div><span>Discount</span><strong>GHS {saleDiscount.toFixed(2)}</strong></div>
                <div className="sale-confirmation-total"><span>Total</span><strong>GHS {total.toFixed(2)}</strong></div>
                <div><span>Payment method</span><strong>{paymentMethod.toUpperCase()}</strong></div>
                <div><span>Amount paid</span><strong>GHS {confirmationAmountPaid.toFixed(2)}</strong></div>
                {paymentMethod === 'cash' && <div><span>Change due</span><strong>GHS {change.toFixed(2)}</strong></div>}
                {patientCashPortion && patientCashReceived > 0 && (
                  <>
                    <div><span>Cash received</span><strong>GHS {patientCashReceived.toFixed(2)}</strong></div>
                    <div><span>Change due</span><strong>GHS {patientCashChange.toFixed(2)}</strong></div>
                  </>
                )}
                {isNhiaClaimSale && (
                  <>
                    <div><span>NHIS covered</span><strong>GHS {nhisSettlement.nhisCoveredAmount.toFixed(2)}</strong></div>
                    {nhisSettlement.patientTopUpAmount > 0 && <div><span>NHIS top-up</span><strong>GHS {nhisSettlement.patientTopUpAmount.toFixed(2)}</strong></div>}
                    {nhisSettlement.privateNonNhisAmount > 0 && <div><span>Private / non-NHIS</span><strong>GHS {nhisSettlement.privateNonNhisAmount.toFixed(2)}</strong></div>}
                  </>
                )}
              </div>
            </div>
            <footer className="sale-confirmation-actions">
              <button type="button" className="sale-confirmation-back" onClick={() => setShowSaleConfirmation(false)} disabled={confirmingSale || processing}>
                <ArrowLeft size={18} /> Back / Edit
              </button>
              <button type="button" className="sale-confirmation-submit" onClick={confirmSaleCompletion} disabled={confirmingSale || processing}>
                <CheckCircle2 size={18} /> {confirmingSale || processing ? 'Completing sale…' : 'Confirm & Complete Sale'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {cart.some((item) => item.id === instructionsItemId) && (
        <MedicineInstructionsDialog
          key={instructionsItemId}
          item={cart.find((item) => item.id === instructionsItemId)}
          onSave={(instructions) => setItemInstructions(instructionsItemId, instructions)}
          onRemove={() => setItemInstructions(instructionsItemId, null)}
          onCancel={() => setInstructionsItemId(null)}
        />
      )}

      {slipPreview && (
        <MedicineSlipPreview
          slip={slipPreview.slip}
          pharmacy={{ name: getFacilityName(pharmacyInfo), phone: pharmacyInfo?.phone || '' }}
          onClose={() => setSlipPreview(null)}
        />
      )}

      {/* Receipt Modal */}
      {showReceipt && lastSale && (
        <div className="receipt-modal-overlay">
          <div className="receipt-modal">
            <div className="receipt-modal-header">
              <h3>Receipt - {lastSale.saleNumber}</h3>
              <button onClick={closeReceiptModal} className="close-btn" aria-label="Close">
                <X size={20} />
              </button>
            </div>
            <div className="receipt-preview">
              <Receipt mode="preview" saleData={lastSale} pharmacyInfo={pharmacyInfo} />
            </div>
            <div className="receipt-modal-actions">
              <button onClick={handlePrintReceipt} className="btn-print">
                <Printer size={18} />
                Print Receipt
              </button>
              <button onClick={handleDownloadPDF} className="btn-pdf">
                <Download size={18} />
                Download PDF
              </button>
              <button type="button" onClick={() => openSaleSlip(lastSale)} className="btn-pdf">
                <FileText size={18} />
                Instructions slip
              </button>
              <button onClick={closeReceiptModal} className="btn-close-modal">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="page-header">
        <div>
          <h1>Sales (POS)</h1>
          <p>Quick drug dispensing and checkout</p>
        </div>
        {isAdmin && (
          <div className="pos-mode-toggle" aria-label="Sales mode">
            <button
              type="button"
              className={!posAdminMode ? 'active' : ''}
              onClick={() => setSalesMode('pos')}
            >
              POS Mode
            </button>
            <button
              type="button"
              className={posAdminMode ? 'active' : ''}
              onClick={() => setSalesMode('admin')}
            >
              Admin Mode
            </button>
          </div>
        )}
      </div>

      {error && <div className="pos-alert">{error}</div>}

      {(!isOnline || unsyncedOfflineSales > 0) && (
        <div className={`offline-pos-banner ${isOnline ? 'sync-ready' : 'offline'}`}>
          <div>
            <strong>{isOnline ? 'Offline sales waiting to sync' : 'Offline sales mode'}</strong>
            <span>
              {isOnline
                ? `${unsyncedOfflineSales} sale${unsyncedOfflineSales === 1 ? '' : 's'} pending. Sync before closing the shift.`
                : 'Sales will be saved on this device and synced when the internet returns.'}
            </span>
            {offlineSalesSummary.failed > 0 && (
              <span className="offline-pos-warning">
                {offlineSalesSummary.failed} sale{offlineSalesSummary.failed === 1 ? '' : 's'} need retry.
              </span>
            )}
          </div>
          {isOnline && unsyncedOfflineSales > 0 && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => syncPendingOfflineSales()}
              disabled={syncingOfflineSales}
            >
              {syncingOfflineSales ? 'Syncing...' : 'Sync Now'}
            </button>
          )}
        </div>
      )}

      {branchServerModeEnabled && !posAdminMode && (
        <div className={`branch-server-panel ${branchServerStatus.online ? 'connected' : 'disconnected'}`}>
          <div>
            <strong>Local POS Mode</strong>
            <span>
              {canViewLocalPosTechnicalDetails
                ? branchServerStatus.online
                  ? 'Dispensing from the local SQLite cache. Cloud sync runs in the background.'
                  : 'Using the browser cache until the local branch server is reachable.'
                : branchServerStatus.online
                  ? 'POS is ready for sales.'
                  : 'POS connection needs attention.'}
            </span>
          </div>
        </div>
      )}

      {posAdminMode && (
        <div className={`branch-server-panel ${branchServerStatus.online ? 'connected' : 'disconnected'}`}>
          <div>
            <strong>Local Branch Server</strong>
            <span>
              {branchServerStatus.online
                ? `Connected to ${branchServerConfig.url}`
                : branchServerConfig.enabled
                  ? `Unavailable: ${branchServerStatus.message}`
                  : 'Configure this browser to use the pharmacy local server.'}
            </span>
            {branchServerStatus.health?.sync?.inventory?.lastInventoryImportAt && (
              <span>
                Inventory: {branchServerStatus.health.sync.inventory.lastInventoryImportCount || 0} item
                {branchServerStatus.health.sync.inventory.lastInventoryImportCount === 1 ? '' : 's'} cached at{' '}
                {new Date(branchServerStatus.health.sync.inventory.lastInventoryImportAt).toLocaleString()}
              </span>
            )}
            {branchSyncStatus && (
              <div className="branch-sync-status">
                <div className="branch-sync-total">
                  <span>Outbox</span>
                  <strong>
                    {branchSyncStatus.pending || 0} pending / {branchSyncStatus.failed || 0} failed / {branchSyncStatus.synced || 0} synced
                  </strong>
                </div>
                {branchRecordSyncEntries.length > 0 && (
                  <div className="branch-sync-grid">
                    {branchRecordSyncEntries.map(([entityType, summary]) => (
                      <div className="branch-sync-chip" key={entityType}>
                        <span>{BRANCH_SYNC_LABELS[entityType] || entityType}</span>
                        <strong>
                          {summary.pending || 0}/{summary.failed || 0}/{summary.synced || 0}
                        </strong>
                      </div>
                    ))}
                  </div>
                )}
                {branchEventSyncEntries.length > 0 && (
                  <span className="branch-sync-help">Module chips show pending / failed / synced records.</span>
                )}
                {branchSyncStatus.recentFailures?.records?.length > 0 && (
                  <span className="branch-sync-error">
                    Latest failed record: {BRANCH_SYNC_LABELS[branchSyncStatus.recentFailures.records[0].entity_type] || branchSyncStatus.recentFailures.records[0].entity_type} - {branchSyncStatus.recentFailures.records[0].last_sync_error}
                  </span>
                )}
                {branchSyncStatus.recentFailures?.events?.length > 0 && (
                  <span className="branch-sync-error">
                    Latest failed event: {branchSyncStatus.recentFailures.events[0].event_type} - {branchSyncStatus.recentFailures.events[0].last_error}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="branch-server-actions">
            <button type="button" className="btn btn-outline" onClick={configureBranchServer}>
              Configure
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={refreshBranchServerStatus}
              disabled={branchServerBusy}
            >
              Check
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={pullInventoryToBranchServer}
              disabled={!branchServerStatus.online || branchServerBusy}
            >
              {branchServerBusy ? 'Importing...' : 'Pull Inventory'}
            </button>
          </div>
        </div>
      )}

      <div className="shift-panel">
        {activeShift ? (
          <>
            <div className="shift-summary">
              <div>
                <span>{activeShift.isLocalPosShift ? 'Local POS Session' : 'Open Shift'}</span>
                <strong>{activeShift.branches?.name || 'Assigned branch'}</strong>
              </div>
              <div>
                <span>Opening Cash</span>
                <strong>GHS {Number(activeShift.opening_cash || 0).toFixed(2)}</strong>
              </div>
              <div>
                <span>Expected Cash</span>
                <strong>GHS {Number(activeShift.expected_cash || 0).toFixed(2)}</strong>
              </div>
            </div>
            {activeShift.isLocalPosShift && canViewLocalPosTechnicalDetails ? (
              <div className="local-shift-note">
                <span>Sales are written locally first; the background sync worker handles cloud updates.</span>
              </div>
            ) : !activeShift.isLocalPosShift ? (
              <form className="shift-close-form" onSubmit={handleCloseShift}>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Cash at hand / counted cash"
                  value={countedCash}
                  onChange={(event) => setCountedCash(event.target.value)}
                  required
                />
                <input
                  type="text"
                  placeholder="Closing note"
                  value={shiftNotes}
                  onChange={(event) => setShiftNotes(event.target.value)}
                />
                <button type="submit" className="btn btn-outline" disabled={shiftBusy}>
                  {shiftBusy ? 'Closing...' : 'Close Shift'}
                </button>
              </form>
            ) : null}
          </>
        ) : (
          <form className="shift-open-form" onSubmit={handleOpenShift}>
            <strong>{localBranchServerAvailable ? 'Start local POS session' : 'Open a shift to begin sales'}</strong>
            {assignedBranch ? (
              <div className="assigned-branch-field">
                <span>Assigned branch</span>
                <strong>{assignedBranch?.name || 'Assigned branch'}</strong>
              </div>
            ) : canChooseShiftBranch ? (
              <select
                value={shiftBranchId}
                onChange={(event) => setShiftBranchId(event.target.value)}
                required
                disabled={shiftBusy}
              >
                <option value="">Select branch</option>
                {activeBranches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}{branch.code ? ` (${branch.code})` : ''}
                  </option>
                ))}
              </select>
            ) : isAdmin && fallbackBranch ? (
              <div className="assigned-branch-field">
                <span>Branch</span>
                <strong>{fallbackBranch.name || 'Main branch'}</strong>
              </div>
            ) : (
              <div className="assigned-branch-field warning">
                <span>Branch required</span>
                <strong>{isAdmin ? 'Create a branch in Settings' : 'Ask admin to assign your branch'}</strong>
              </div>
            )}
            <input
              type="number"
              min="0"
              step="0.01"
              placeholder="Opening cash"
              value={openingCash}
              onChange={(event) => setOpeningCash(event.target.value)}
            />
            <button
              type="submit"
              className="btn btn-primary"
              disabled={shiftBusy || !effectiveBranchId}
            >
              {shiftBusy ? 'Opening...' : localBranchServerAvailable ? 'Start POS' : 'Open Shift'}
            </button>
          </form>
        )}
      </div>

      <div className="pos-layout">
        <div className="product-section">
          <div className="search-drug">
            <Search size={20} />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder={posLocked ? 'Open a shift to search medicines' : 'Search drug, batch number, or scan barcode...'}
                disabled={posLocked}
              />
          </div>

          <div className="patient-select-card">
            <label htmlFor="sale-patient">Linked Patient (optional)</label>
            <div
              className="patient-combobox"
              onBlur={() => {
                window.setTimeout(() => setIsPatientSearchOpen(false), 120)
              }}
            >
              <input
                id="sale-patient"
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={isPatientSearchOpen}
                aria-controls="sale-patient-options"
                aria-activedescendant={
                  filteredPatients[highlightedPatientIndex]
                    ? `sale-patient-option-${filteredPatients[highlightedPatientIndex].id}`
                    : undefined
                }
                value={patientSearchTerm}
                placeholder="Walk-in customer"
                disabled={posLocked}
                onFocus={() => setIsPatientSearchOpen(true)}
                onChange={(event) => handlePatientSearchChange(event.target.value)}
                onKeyDown={handlePatientSearchKeyDown}
              />
              {patientId && (
                <button
                  type="button"
                  className="patient-clear-btn"
                  onClick={() => selectPatientForSale(null)}
                  aria-label="Clear linked patient"
                  title="Clear linked patient"
                >
                  <X size={16} />
                </button>
              )}
              {!posLocked && isPatientSearchOpen && (
                <div id="sale-patient-options" className="patient-options" role="listbox">
                  <button
                    type="button"
                    className={`patient-option ${!patientId && !patientSearchTerm ? 'selected' : ''}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => selectPatientForSale(null)}
                    role="option"
                    aria-selected={!patientId}
                  >
                    <strong>Walk-in customer</strong>
                    <span>No patient record linked</span>
                  </button>
                  {filteredPatients.length ? (
                    filteredPatients.map((patient, index) => (
                      <button
                        key={patient.id}
                        id={`sale-patient-option-${patient.id}`}
                        type="button"
                        className={`patient-option ${
                          patient.id === patientId || index === highlightedPatientIndex
                            ? 'selected'
                            : ''
                        }`}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setHighlightedPatientIndex(index)}
                        onClick={() => selectPatientForSale(patient)}
                        role="option"
                        aria-selected={patient.id === patientId}
                      >
                        <strong>{patient.full_name}</strong>
                        <span>{[patient.phone, patient.email].filter(Boolean).join(' | ')}</span>
                        {(patient.insurance_provider || patient.insurance_id) && (
                          <span className="patient-option-insurance">
                            Insurance: {patient.insurance_provider || 'No provider'}
                            {patient.insurance_id ? ` (${patient.insurance_id})` : ''}
                          </span>
                        )}
                      </button>
                    ))
                  ) : patientSearchLoading ? (
                    <div className="patient-option-empty">Searching local patients...</div>
                  ) : (
                    <div className="patient-option-empty">No matching patients found.</div>
                  )}
                </div>
              )}
            </div>
          </div>

          {searchTerm.trim() && (
          <div className="quick-add">
            <div className="drug-results-header">
              <div>
                <h3>Drug Results</h3>
                <span>
                  {drugSearchLoading
                    ? 'Searching...'
                    : `${visiblePosDrugs.length} result${visiblePosDrugs.length === 1 ? '' : 's'}`}
                </span>
              </div>
              <span className="drug-results-limit">Top {POS_DRUG_SEARCH_LIMIT}</span>
            </div>
            {posLocked ? (
              <p className="drug-results-empty">Open a shift before searching or selecting medicines.</p>
            ) : null}
            {nhisCatalogueOnlyActive && !posLocked ? (
              <p className="drug-results-empty" role="status">{NHIS_CATALOGUE_ONLY_LIST_NOTE}</p>
            ) : null}
            {nhisCatalogueOnlyActive && !posLocked && !drugSearchLoading && searchTerm.trim()
              && visiblePosDrugs.length === 0 && getInStockPosDrugs(drugs).length > 0 ? (
                <p className="drug-results-empty" role="alert">
                  {getNhisCatalogueOnlyNotListedMessage('This medicine')}
                </p>
              ) : null}
            {drugSearchMessage && !drugSearchLoading ? (
              <p className="drug-results-empty">{drugSearchMessage}</p>
            ) : null}
            <div className="drug-grid" aria-busy={drugSearchLoading}>
              {drugSearchLoading && visiblePosDrugs.length === 0 ? (
                <div className="drug-results-loading">Searching inventory...</div>
              ) : (
                visiblePosDrugs.map((drug) => {
                  const reserved = getReservedQty(drug.id)
                  const remaining = Math.max(0, Number.parseFloat(drug.quantity || 0) - reserved)
                  const soldOut = remaining <= 0
                  const expired = isExpiredMedicine(drug)
                  const retailPrice = getEffectiveSellingPrice(drug)
                  const nhisPrice = getNhisCatalogPrice(drug)

                  return (
                    <button
                      key={drug.id}
                      className="drug-card"
                      onClick={() => addToCart(drug)}
                      disabled={soldOut || expired || posLocked}
                    >
                      <span className="drug-name">{drug.name}</span>
                      <span className="drug-batch">{drug.batch_number || 'No batch'}</span>
                      <span className="drug-price">GHS {(nhisCatalogueOnlyActive ? nhisPrice : retailPrice).toFixed(2)}</span>
                      {hasNhisCatalogPrice(drug) && !nhisCatalogueOnlyActive && (
                        <span className="drug-nhis-price">NHIS GHS {nhisPrice.toFixed(2)}</span>
                      )}
                      {/* ✅ NHIS PHARMACY LEVEL PATCH START */}
                      {(drug.medicine_access_level || drug.required_pharmacy_level || getFacilityPharmacyLevel() !== 'P1') && (
                        <span className="drug-batch">
                          {drug.medicine_access_level || drug.required_pharmacy_level || 'Level not configured'}
                        </span>
                      )}
                      {/* ✅ NHIS PHARMACY LEVEL PATCH END */}
                      <span className={`drug-stock ${soldOut || expired ? 'sold-out' : ''}`}>
                        {expired
                          ? `Expired ${formatExpiryDate(drug)}`
                          : soldOut ? 'Out of stock' : `${remaining} in stock`}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          </div>
          )}

          {recentSales.length > 0 && (
            <div className="refund-panel">
              <div className="refund-panel-header">
                <h3>Recent Sales</h3>
                {loadingRecentSales && <span>Refreshing...</span>}
              </div>
              <div className="refund-sales-list">
                {recentSales.length === 0 ? (
                  <p className="refund-empty">No recent completed sales available.</p>
                ) : (
                  recentSales.map((sale) => (
                    <div key={sale.id} className="refund-sale-row">
                      <div className="refund-sale-main">
                        <strong>{sale.sale_number}</strong>
                        <span>{sale.patients?.full_name || 'Walk-in customer'}</span>
                      </div>
                      <div className="refund-sale-meta">
                        <span>GHS {Number.parseFloat(sale.net_amount || 0).toFixed(2)}</span>
                        <span>{new Date(sale.sale_date).toLocaleString()}</span>
                      </div>
                      <button
                        type="button"
                        className="receipt-reprint-btn"
                        disabled={processing || reprintingSaleId === sale.id}
                        onClick={() => handleReprintSale(sale)}
                      >
                        {reprintingSaleId === sale.id ? 'Loading...' : 'Reprint'}
                      </button>
                      {canProcessRefund && (
                        <button
                          type="button"
                          className="refund-btn"
                          disabled={posLocked || processing || refundingSaleId === sale.id}
                          onClick={() => handleRefundSale(sale)}
                        >
                          {refundingSaleId === sale.id ? 'Refunding...' : 'Refund'}
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        <div className="checkout-section">
          <div className="cart-header">
            <h3>Selected Items</h3>
            <span className="item-count">{cartCount} items</span>
            {/* To print a few ahead, for writing on by hand when the system cannot be used. */}
            <button type="button" className="blank-slip-btn" aria-label="Blank slip" title="Blank medicine instruction slip" onClick={() => setSlipPreview({ slip: null })}>
              <FileText size={15} aria-hidden="true" /> <span>Blank slip</span>
            </button>
            <button
              type="button"
              className="mobile-cart-close"
              onClick={() => setMobileCartOpen(false)}
              aria-label="Close cart"
            >
              <X size={18} />
            </button>
          </div>

          <div className="cart-items">
            {cart.length === 0 ? (
              <div className="empty-cart">
                <ShoppingCart size={48} />
                <p>No items in cart</p>
                <span>Search or select drugs to add</span>
              </div>
            ) : (
              cart.map((item) => (
                <div key={item.id} className="cart-item">
                  <div className="item-info">
                    <span className="item-name">{item.name}</span>
                    <span className="item-price">GHS {item.price.toFixed(2)}</span>
                    <button type="button" className="item-instructions" onClick={() => setInstructionsItemId(item.id)}>
                      {item.instructions
                        ? `${describeInstructions(item.instructions) || item.instructions.note} (edit)`
                        : '+ Add instructions'}
                    </button>
                    {isNhiaClaimSale && (() => {
                      const line = nhisSettlement.lines.find((entry) => entry.id === item.id)
                      const covered = line?.coverage === NHIS_LINE_COVERAGE.FULLY_COVERED ||
                        line?.coverage === NHIS_LINE_COVERAGE.PARTIALLY_COVERED
                      const label = line?.coverage === NHIS_LINE_COVERAGE.UNRESOLVED
                        ? 'NHIS tariff missing'
                        : 'Not NHIS (private)'
                      return line ? (
                        <span className="item-nhis-price" data-coverage={line.coverage}>
                          {covered
                            ? `Normal GHS ${line.netRetailAmount.toFixed(2)} · NHIS GHS ${line.nhisCoveredAmount.toFixed(2)} · Top-up GHS ${line.patientTopUpAmount.toFixed(2)}`
                            : label}
                        </span>
                      ) : null
                    })()}
                    {isNhiaClaimSale && Number.parseFloat(item.nhisPrice) > 0 && (
                      <span className="item-nhis-price">
                        NHIS GHS {Number.parseFloat(item.nhisPrice).toFixed(2)}
                      </span>
                    )}
                  </div>
                  <div className="item-controls">
                    <div className="quantity-controls">
                      <button type="button" onClick={() => updateQuantity(item.id, -1)} aria-label="Decrease quantity">
                        <Minus size={18} />
                      </button>
                      <input
                        type="number"
                        className="quantity-input"
                        value={item.quantity}
                        min="1"
                        max={item.available}
                        onChange={(e) => setItemQuantity(item.id, e.target.value, item.available)}
                        aria-label={`Quantity for ${item.name}`}
                      />
                      <button type="button" onClick={() => updateQuantity(item.id, 1)} aria-label="Increase quantity">
                        <Plus size={18} />
                      </button>
                    </div>
                    <span className="item-total">GHS {(item.price * item.quantity).toFixed(2)}</span>
                    <button className="remove-btn" onClick={() => removeItem(item.id)}>
                      <Trash2 size={18} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="checkout-summary">
            <div className="summary-lines">
              <div className="summary-line">
                <span>Subtotal</span>
                <strong>GHS {subtotal.toFixed(2)}</strong>
              </div>
              <div className="discount-line">
                <label htmlFor="sale-discount">Discount</label>
                <div className="discount-controls">
                  <select
                    value={discountType}
                    onChange={(event) => setDiscountType(event.target.value)}
                    aria-label="Discount type"
                  >
                    <option value="amount">GHS</option>
                    <option value="percent">%</option>
                  </select>
                  <input
                    id="sale-discount"
                    type="number"
                    min="0"
                    max={discountType === 'percent' ? '100' : undefined}
                    step="0.01"
                    value={discountValue}
                    onChange={(event) => setDiscountValue(event.target.value)}
                    placeholder="0.00"
                  />
                </div>
              </div>
              {saleDiscount > 0 && (
                <div className="summary-line summary-line-muted">
                  <span>Discount applied</span>
                  <strong>- GHS {saleDiscount.toFixed(2)}</strong>
                </div>
              )}
            </div>

            <div className="total-section">
              <span className="total-label">{isNhiaClaimSale ? 'Patient Due Now' : 'Net Total'}</span>
              <span className="total-amount">GHS {checkoutTotal.toFixed(2)}</span>
            </div>

            <div className="payment-methods">
              <button
                type="button"
                className={`payment-btn ${paymentMethod === 'cash' ? 'active' : ''}`}
                onClick={() => handlePaymentMethodChange('cash')}
              >
                Cash
              </button>
              <button
                type="button"
                className={`payment-btn ${paymentMethod === 'momo' ? 'active' : ''}`}
                disabled={onlinePaymentDisabled}
                title={onlinePaymentDisabled ? 'Mobile Money requires internet and configured Online Payments or the local branch server.' : ''}
                onClick={() => handlePaymentMethodChange('momo')}
              >
                Mobile Money
              </button>
              <button
                type="button"
                className={`payment-btn ${paymentMethod === 'insurance' ? 'active' : ''}`}
                title="Use for private or other insurers. Coverage is based on the insurer's agreed amount, not NHIS tariffs."
                onClick={() => handlePaymentMethodChange('insurance')}
              >
                Private Insurance
              </button>
              <button
                type="button"
                className={`payment-btn ${paymentMethod === 'nhia' ? 'active' : ''}`}
                title="Use for NHIS claims. The NHIS tariff is applied automatically and a claim is created."
                onClick={() => handlePaymentMethodChange('nhia')}
              >
                NHIA Claim
              </button>
              <button
                type="button"
                className={`payment-btn ${paymentMethod === 'card' ? 'active' : ''}`}
                disabled={onlinePaymentDisabled}
                title={onlinePaymentDisabled ? 'Card payments require internet and configured Online Payments or the local branch server.' : ''}
                onClick={() => handlePaymentMethodChange('card')}
              >
                Card
              </button>
            </div>

            {nhisCatalogueOnlyActive && heldCashItems.length > 0 && (
              <p className="drug-results-empty" role="status">
                Kept for a separate cash sale (not on the NHIS list):{' '}
                {heldCashItems.map((item) => `${item.name} × ${item.quantity}`).join(', ')}.
                They come back to the cart when this NHIS sale is finished or the payment method changes.
              </p>
            )}

            {(paymentMethod === 'momo' || paymentMethod === 'card') && (
              <div className="cash-panel">
                <div className="cash-field cash-field-input">
                  <label htmlFor="payment-provider">Provider</label>
                  <select
                    id="payment-provider"
                    value={paymentProvider}
                    onChange={(event) => setPaymentProvider(event.target.value)}
                  >
                    <option value="hubtel">Hubtel</option>
                    <option value="paystack">Paystack</option>
                  </select>
                </div>
                {(paymentMethod === 'momo' || paymentProvider === 'hubtel') && (
                  <div className="cash-field cash-field-input">
                    <label htmlFor="payment-phone">Mobile Number</label>
                    <input
                      id="payment-phone"
                      value={paymentPhone}
                      onChange={(event) => setPaymentPhone(event.target.value)}
                      placeholder="024XXXXXXX"
                    />
                  </div>
                )}
                <div className="cash-field cash-field-input">
                  <label htmlFor="payment-email">Customer Email</label>
                  <input
                    id="payment-email"
                    type="email"
                    value={paymentEmail}
                    onChange={(event) => setPaymentEmail(event.target.value)}
                    placeholder="Optional for Paystack receipt"
                  />
                </div>
              </div>
            )}

            {paymentMethod === 'cash' && (
              <div className="cash-panel">
                <div className="cash-field cash-field-input">
                  <label htmlFor="cash-received">Cash Received</label>
                  <div className="cash-input-shell">
                    <span className="cash-prefix">GHS</span>
                    <input
                      id="cash-received"
                      type="number"
                      value={received}
                      onChange={(e) => setReceived(e.target.value)}
                      step="0.01"
                      min="0"
                      placeholder="0.00"
                    />
                  </div>
                </div>
                <div className="cash-field cash-field-change">
                  <span className="cash-field-label">Change Due</span>
                  <span className="change-amount">GHS {change.toFixed(2)}</span>
                </div>
              </div>
            )}

            {isInsuranceSale && (
              <div className="insurance-panel">
                {selectedPatientForSale ? (
                  <div
                    className={`insurance-card ${
                      insuranceHasPatientDetails ? '' : 'insurance-card-warning'
                    }`}
                  >
                    <span className="insurance-label">
                      {isNhiaClaimSale ? 'Patient NHIA' : 'Insurance Provider'}
                    </span>
                    <strong>
                      {selectedPatientForSale.insurance_provider || 'No insurance provider saved'}
                    </strong>
                    <span>
                      {(isNhiaClaimSale ? selectedNhiaMemberNumber : selectedPatientForSale.insurance_id)
                        ? `ID: ${isNhiaClaimSale ? selectedNhiaMemberNumber : selectedPatientForSale.insurance_id}`
                        : 'No insurance ID saved'}
                    </span>
                  </div>
                ) : (
                  <div className="insurance-card insurance-card-warning">
                    <span className="insurance-label">
                      {isNhiaClaimSale ? 'Patient NHIA' : 'Insurance Provider'}
                    </span>
                    <strong>Select a linked patient</strong>
                    <span>{isNhiaClaimSale ? 'NHIA claim sales' : 'Private Insurance sales'} need a patient with insurance details.</span>
                  </div>
                )}

                {isNhiaClaimSale && isHospital && (
                  <div className="cash-field cash-field-input nhia-diagnosis-field">
                    <label htmlFor="nhia-diagnosis">Diagnoses</label>
                    <DiagnosisSelector
                      id="nhia-diagnosis"
                      value={nhiaDiagnosis}
                      details={nhiaDiagnosisDetails}
                      onChange={(diagnosis, diagnosisDetails) => {
                        setNhiaDiagnosis(diagnosis)
                        setNhiaDiagnosisDetails(diagnosisDetails)
                      }}
                    />
                  </div>
                )}

                <div className="insurance-split-grid">
                  {isNhiaClaimSale && nhisSettlement.unresolvedLines.length > 0 && (
                    <div className="nhis-price-summary" role="alert">
                      <strong>NHIS tariff missing</strong>
                      <span>
                        {nhisSettlement.unresolvedLines.map((line) => line.name).join(', ')} — listed as NHIS but no
                        NHIS price is set, so it cannot be claimed. Fix it in Inventory or remove it.
                      </span>
                    </div>
                  )}
                  {isNhiaClaimSale && (
                    <div className="nhis-price-summary">
                      <span>Normal total: GHS {total.toFixed(2)}</span>
                      <strong>NHIS covered: GHS {nhisSettlement.nhisCoveredAmount.toFixed(2)}</strong>
                      <span>Top-up: GHS {nhisSettlement.patientTopUpAmount.toFixed(2)}</span>
                      <span>Private / Non-NHIS: GHS {nhisSettlement.privateNonNhisAmount.toFixed(2)}</span>
                      {nhiaPricingAdjustment > 0 && (
                        <span>Other adjustment (not charged): GHS {nhiaPricingAdjustment.toFixed(2)}</span>
                      )}
                      <strong>Patient due now: GHS {nhisSettlement.patientDueAmount.toFixed(2)}</strong>
                    </div>
                  )}
                  {isNhiaClaimSale && (
                    <div className="cash-field cash-field-input">
                      <label htmlFor="nhia-ccc-no">CCC / CC Code *</label>
                      <input
                        id="nhia-ccc-no"
                        className="form-input"
                        inputMode="numeric"
                        maxLength={5}
                        pattern="[0-9]{0,5}"
                        value={nhiaCccNo}
                        disabled={generatingNhiaCcc}
                        onChange={(event) => setNhiaCccNo(normalizeNhisCcCode(event.target.value).slice(0, 5))}
                        placeholder="5-digit code from NHIA"
                      />
                      {nhiaAttendanceDetails?.ccCode === nhiaCccNo && getPosMembershipWarning(nhiaAttendanceDetails) && (
                        <small role="alert" style={{ color: '#9a3412', fontWeight: 600 }}>
                          {getPosMembershipWarning(nhiaAttendanceDetails)}
                        </small>
                      )}
                      {canGenerateNhiaCccHere && (
                        <>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={!canUseNhisPosCccGeneration(nhiaCccPolicy) || generatingNhiaCcc || processing || !selectedNhiaMemberNumber}
                            title={!canUseNhisPosCccGeneration(nhiaCccPolicy) ? getNhisPosCccUnavailableReason(nhiaCccPolicy, { route: nhiaCccRoute }) : undefined}
                            onClick={handleGenerateNhiaCcc}
                          >
                            {generatingNhiaCcc ? 'Validating...' : 'Generate/Validate CC Code via NHIA'}
                          </button>
                          {!canUseNhisPosCccGeneration(nhiaCccPolicy) && (
                            <small>{getNhisPosCccUnavailableReason(nhiaCccPolicy, { route: nhiaCccRoute })}</small>
                          )}
                        </>
                      )}
                    </div>
                  )}
                  {isNhiaClaimSale && canOverrideNhisPosCcc(role) && !normalizeNhisCcCode(nhiaCccNo) && (
                    <div className="cash-field cash-field-input">
                      <label htmlFor="nhia-ccc-override-reason">Reason for completing without a CC code</label>
                      <input
                        id="nhia-ccc-override-reason"
                        className="form-input"
                        maxLength={NHIS_POS_CCC_OVERRIDE_REASON_MAX_LENGTH}
                        value={nhiaCccOverrideReason}
                        onChange={(event) => setNhiaCccOverrideReason(event.target.value)}
                        placeholder="Only if NHIA is unavailable — saved on the claim"
                      />
                    </div>
                  )}
                  {!isNhiaClaimSale && (
                    <div className="nhis-price-summary">
                      <span>Normal total: GHS {total.toFixed(2)}</span>
                      <strong>Insurance cover: GHS {privateInsurance.insuranceCover.toFixed(2)}</strong>
                      <span>Patient top-up: GHS {privateInsuranceTopUp.toFixed(2)}</span>
                      <strong>Patient due now: GHS {privateInsuranceTopUp.toFixed(2)}</strong>
                      {privateInsuranceCover && selectedPatientForSale?.insurance_provider && (
                        privateInsurer ? (
                          <>
                            {privateInsuranceCover.lines.some((line) => line.usesInsurerPrice) && (
                              <span>
                                {selectedPatientForSale.insurance_provider} price used for{' '}
                                {privateInsuranceCover.lines.filter((line) => line.usesInsurerPrice).length} medicine(s)
                                {privateInsuranceCover.priceGapTotal > 0
                                  ? `: patient pays the GHS ${privateInsuranceCover.priceGapTotal.toFixed(2)} difference`
                                  : ''}
                              </span>
                            )}
                            {privateInsuranceCover.visitsExhausted && (
                              <span>
                                {selectedPatientForSale.insurance_provider} allows {privateInsuranceCover.visitStatus.allowed} visit
                                {privateInsuranceCover.visitStatus.allowed === 1 ? '' : 's'} a month and this patient has already had{' '}
                                {privateInsuranceCover.visitStatus.used} this month: not covered, patient pays GHS{' '}
                                {privateInsuranceCover.billTotal.toFixed(2)}
                              </span>
                            )}
                            {privateInsurer.max_visits_per_month && !privateInsuranceCover.visitStatus?.known && (
                              <span>
                                {insurerVisits.failed
                                  ? `Could not check this patient's visits this month (limit ${privateInsurer.max_visits_per_month} a month). Check before covering.`
                                  : 'Checking visits this month for this patient...'}
                              </span>
                            )}
                            {privateInsuranceCover.visitStatus?.known && !privateInsuranceCover.visitsExhausted && (
                              <span>
                                Visit {privateInsuranceCover.visitStatus.visitedToday ? privateInsuranceCover.visitStatus.used : privateInsuranceCover.visitStatus.used + 1} of{' '}
                                {privateInsuranceCover.visitStatus.allowed} allowed this month
                              </span>
                            )}
                            {privateInsuranceCover.limitApplied && (
                              <span>
                                Per-visit limit GHS {privateInsuranceCover.perVisitLimit.toFixed(2)} reached: GHS{' '}
                                {privateInsuranceCover.amountOverLimit.toFixed(2)} moved to the patient
                              </span>
                            )}
                            {!privateInsuranceCover.limitApplied && !privateInsuranceCover.lines.some((line) => line.usesInsurerPrice) && (
                              <span>
                                {selectedPatientForSale.insurance_provider}: normal prices
                                {privateInsuranceCover.perVisitLimit ? `, within its GHS ${privateInsuranceCover.perVisitLimit.toFixed(2)} visit limit` : ''}
                              </span>
                            )}
                            {privateInsuranceAdjusted && (
                              <span>Cover changed by hand (insurer-priced cover: GHS {privateInsuranceCover.insuranceCover.toFixed(2)})</span>
                            )}
                          </>
                        ) : (
                          <span>{selectedPatientForSale.insurance_provider} is not set up in Insurers: normal prices, no visit limit.</span>
                        )
                      )}
                    </div>
                  )}
                  <div className="cash-field cash-field-input">
                    <label htmlFor="insurance-covered">
                      {isNhiaClaimSale ? 'NHIS Covered Amount' : 'Insurance Cover'}
                    </label>
                    <div className="cash-input-shell">
                      <span className="cash-prefix">GHS</span>
                      <input
                        id="insurance-covered"
                        type="number"
                        value={insuranceCoverage}
                        onChange={(event) => handleInsuranceCoverageChange(event.target.value)}
                        disabled={isNhiaClaimSale}
                        step="0.01"
                        min="0"
                        max={total}
                        placeholder="0.00"
                      />
                    </div>
                  </div>
                  {insuranceSplitAllowed && (
                    <div className="cash-field cash-field-input">
                      <label htmlFor="patient-top-up">Patient Top-Up</label>
                      <div className="cash-input-shell">
                        <span className="cash-prefix">GHS</span>
                        <input
                          id="patient-top-up"
                          type="number"
                          value={patientTopUp}
                          onChange={(event) => handlePatientTopUpChange(event.target.value)}
                          step="0.01"
                          min="0"
                          max={total}
                          placeholder="0.00"
                        />
                      </div>
                    </div>
                  )}
                  {insuranceSplitAllowed && Number.parseFloat(patientTopUp) > 0 && (
                    <div className="cash-field cash-field-input insurance-top-up-method">
                      <label htmlFor="patient-top-up-method">Top-Up Paid By</label>
                      <select
                        id="patient-top-up-method"
                        value={patientTopUpMethod}
                        onChange={(event) => setPatientTopUpMethod(event.target.value)}
                      >
                        <option value="cash">Cash</option>
                        <option value="momo">Mobile Money</option>
                        <option value="card">Card</option>
                      </select>
                    </div>
                  )}
                  {isNhiaClaimSale && nhisSettlement.patientDueAmount > 0 && (
                    <div className="cash-field cash-field-input insurance-top-up-method">
                      <label htmlFor="nhia-patient-payment-method">Patient Payment Method</label>
                      <select
                        id="nhia-patient-payment-method"
                        value={patientTopUpMethod}
                        onChange={(event) => setPatientTopUpMethod(event.target.value)}
                      >
                        <option value="cash">Cash</option>
                        <option value="momo">Mobile Money</option>
                        <option value="card">Card</option>
                      </select>
                    </div>
                  )}
                </div>
              </div>
            )}

            {patientCashPortion && (
              <div className="cash-panel">
                <div className="cash-field cash-field-input">
                  <label htmlFor="nhia-cash-received">Cash Received</label>
                  <div className="cash-input-shell">
                    <span className="cash-prefix">GHS</span>
                    <input
                      id="nhia-cash-received"
                      type="number"
                      value={received}
                      onChange={(e) => setReceived(e.target.value)}
                      step="0.01"
                      min="0"
                      placeholder={patientCashDue.toFixed(2)}
                    />
                  </div>
                </div>
                <div className="cash-field cash-field-change">
                  <span className="cash-field-label">Change Due</span>
                  <span className="change-amount">GHS {patientCashChange.toFixed(2)}</span>
                </div>
              </div>
            )}

            <button
              className="complete-sale-btn"
              disabled={
                cart.length === 0 ||
                processing ||
                !activeShift ||
                (isInsuranceSale && !insuranceHasPatientDetails)
              }
              onClick={handleCompleteSale}
            >
              {!activeShift
                ? 'Open Shift to Sell'
                : processing
                  ? isOnline
                    ? 'Completing Sale...'
                    : 'Saving Offline...'
                  : isOnline
                    ? 'Complete Sale'
                    : localBranchServerAvailable
                      ? 'Save to Branch Server'
                      : 'Save Offline Sale'}
            </button>
          </div>
        </div>
      </div>

      <button
        type="button"
        className="mobile-cart-bar"
        onClick={() => setMobileCartOpen(true)}
        aria-label={`View cart with ${cartCount} item${cartCount === 1 ? '' : 's'} totaling GHS ${checkoutTotal.toFixed(2)}`}
      >
        <ShoppingCart size={19} />
        <span>View Cart ({cartCount})</span>
        <strong>GHS {checkoutTotal.toFixed(2)}</strong>
      </button>
    </div>
  )
}

export default Sales
