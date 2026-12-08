import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  DollarSign, TrendingDown, RefreshCcw,
  Plus, X, Calendar, Download, BookOpen, ReceiptText,
  AlertTriangle, Clock, Play, Search
} from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import { isSupabaseConfigured } from '../lib/supabase'
import { formatLocalDate, getFirstDayOfLocalMonth } from '../utils/date'
import { getBranches } from '../services/branchService'
import { useBranchScope } from '../hooks/useBranchScope'
import {
  getExpenses, createExpense, cancelExpense,
  getExpenseCategories,
} from '../services/expenseService'
import {
  getCashbookSessions, getTodaySession,
  openCashbookSession, closeCashbookSession, addCashbookEntry,
} from '../services/cashbookService'
import { getShifts } from '../services/shiftService'
import {
  getReceivables, recordClaimPayment, getReceivablesSummary, getNhisNotYetSubmittedSummary,
} from '../services/receivablesService'
import { getAccountingOverview } from '../services/accountingService'
import { useSessionStorageState } from '../hooks/useSessionStorageState'
import { downloadCsv } from '../services/reportsService'
import { confirmAction } from '../utils/actionConfirmation'
import './Accounting.css'
import '../styles/dashboardDesign.css'

// â”€â”€ helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const today = formatLocalDate()
const firstOfMth = getFirstDayOfLocalMonth()
const ACCOUNTING_STORAGE_KEYS = {
  activeTab: 'healthflow.accounting.activeTab',
  branchFilter: 'healthflow.accounting.branchFilter',
  startDate: 'healthflow.accounting.startDate',
  endDate: 'healthflow.accounting.endDate',
}

const fmt = (n) =>
  `GHS ${Number(n || 0).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const PAYMENT_METHODS = ['cash', 'momo', 'bank_transfer', 'cheque', 'other']

// ✅ NHIS ACCOUNTING BREAKDOWN PATCH START
const formatNhisBreakdown = (receivable) => {
  if (receivable?.source_type !== 'nhis_claim') return ''
  const breakdown = receivable.nhisBreakdown || {}
  const parts = []
  if (Number(breakdown.medicineCount || receivable.medicine_count || 0) > 0) {
    parts.push(`${Number(breakdown.medicineCount || receivable.medicine_count || 0)} med ${fmt(breakdown.medicineAmount || 0)}`)
  }
  if (Number(breakdown.serviceCount || receivable.service_count || 0) > 0) {
    parts.push(`${Number(breakdown.serviceCount || receivable.service_count || 0)} tariff ${fmt(breakdown.serviceAmount || 0)}`)
  }
  if (Number(breakdown.unclassifiedAmount || 0) > 0.01) {
    parts.push(`other ${fmt(breakdown.unclassifiedAmount)}`)
  }
  return parts.length ? parts.join(' | ') : 'No NHIS line breakdown'
}
// ✅ NHIS ACCOUNTING BREAKDOWN PATCH END

// How many receivables are drawn at a time; the totals, search and export always cover all of them.
const RECEIVABLES_STEP = 200

const TABS = [
  { key: 'overview',     label: 'Overview',    icon: DollarSign   },
  { key: 'expenses',     label: 'Expenses',    icon: TrendingDown },
  { key: 'cashbook',     label: 'Cashbook',    icon: BookOpen     },
  { key: 'shifts',       label: 'Shifts',      icon: Clock        },
  { key: 'receivables',  label: 'Receivables', icon: ReceiptText  },
]

const isValidDateInput = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
const isValidAccountingTab = (value) => TABS.some((tab) => tab.key === value)

const blankExpenseForm = {
  expenseDate: today, description: '', amount: '', categoryId: '',
  paymentMethod: 'cash', vendorName: '', referenceNumber: '', notes: '',
}

const blankPaymentForm = {
  paidAmount: '', paymentDate: today, paymentMethod: 'bank_transfer',
  paymentReference: '', notes: '',
}

// â”€â”€ page â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const Accounting = () => {
  const { user } = useAuth()
  const { notify } = useNotification()
  const navigate = useNavigate()

  const [activeTab, setActiveTab] = useSessionStorageState(
    ACCOUNTING_STORAGE_KEYS.activeTab,
    'overview',
    {
      validate: isValidAccountingTab,
    }
  )
  const [startDate, setStartDate] = useSessionStorageState(
    ACCOUNTING_STORAGE_KEYS.startDate,
    firstOfMth,
    {
      validate: isValidDateInput,
    }
  )
  const [endDate, setEndDate] = useSessionStorageState(
    ACCOUNTING_STORAGE_KEYS.endDate,
    today,
    {
      validate: isValidDateInput,
    }
  )
  // BRANCH-005: staff limited to a branch see that branch's money records only.
  const ownBranchId = useBranchScope()
  const [chosenBranch, setBranchFilter] = useSessionStorageState(
    ACCOUNTING_STORAGE_KEYS.branchFilter,
    'all',
    {
      validate: (value) => typeof value === 'string' && value.length > 0,
    }
  )
  const branchFilter = ownBranchId || chosenBranch
  const [branches, setBranches]     = useState([])
  const [loading, setLoading]       = useState(false)
  const [error, setError]           = useState('')
  const [overviewWarning, setOverviewWarning] = useState('')

  // Overview
  const [overview, setOverview]     = useState(null)

  // Expenses
  const [expenses, setExpenses]         = useState([])
  const [categories, setCategories]     = useState([])
  const [showExpenseForm, setShowExpenseForm] = useState(false)
  const [expenseForm, setExpenseForm]   = useState(blankExpenseForm)
  const [savingExpense, setSavingExpense] = useState(false)

  // Cashbook
  const [todaySession, setTodaySession]   = useState(null)
  const [sessions, setSessions]           = useState([])
  const [openingCash, setOpeningCash]     = useState('')
  const [countedCash, setCountedCash]     = useState('')
  const [sessionNotes, setSessionNotes]   = useState('')
  const [closingSession, setClosingSession] = useState(false)
  const [openingSession, setOpeningSession] = useState(false)
  const [adjAmount, setAdjAmount]         = useState('')
  const [adjDirection, setAdjDirection]   = useState('in')
  const [adjDesc, setAdjDesc]             = useState('')
  const [addingEntry, setAddingEntry]     = useState(false)
  const [shifts, setShifts]               = useState([])

  // Receivables
  const [receivables, setReceivables]       = useState([])
  const [receivablesSummary, setReceivablesSummary] = useState(null)
  const [payingClaimId, setPayingClaimId]   = useState(null)
  const [payingClaim, setPayingClaim]       = useState(null)
  const [paymentForm, setPaymentForm]       = useState(blankPaymentForm)
  const [savingPayment, setSavingPayment]   = useState(false)
  const [receivablesSearchTerm, setReceivablesSearchTerm] = useState('')
  const [receivablesShown, setReceivablesShown] = useState(RECEIVABLES_STEP)
  // Loaded on its own: it can run to many thousands of claims and must not hold up the rest of the overview.
  const [notSubmitted, setNotSubmitted] = useState({ status: 'loading', total: 0, count: 0 })
  const notSubmittedToken = useRef(0)

  // â”€â”€ load functions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  const loadBranches = useCallback(async () => {
    if (!isSupabaseConfigured()) return
    try {
      const data = await getBranches()
      setBranches(data)
    } catch { /* silent */ }
  }, [])

  const loadNotSubmitted = useCallback(async () => {
    if (!isSupabaseConfigured()) return
    const token = notSubmittedToken.current + 1
    notSubmittedToken.current = token
    setNotSubmitted({ status: 'loading', total: 0, count: 0 })
    try {
      const summary = await getNhisNotYetSubmittedSummary(branchFilter !== 'all' ? branchFilter : null)
      if (token === notSubmittedToken.current) setNotSubmitted({ status: 'ready', ...summary })
    } catch (loadError) {
      console.warn('Unable to total NHIS claims not yet submitted:', loadError)
      if (token === notSubmittedToken.current) setNotSubmitted({ status: 'failed', total: 0, count: 0 })
    }
  }, [branchFilter])

  // It depends on the branch only, not on the dates.
  useEffect(() => {
    if (activeTab === 'overview') void loadNotSubmitted()
  }, [activeTab, loadNotSubmitted])

  const loadOverview = useCallback(async () => {
    if (!isSupabaseConfigured()) return
    try {
      setLoading(true)
      setError('')
      const branchId = branchFilter !== 'all' ? branchFilter : null
      const data = await getAccountingOverview(startDate, endDate, branchId)
      setOverview(data)
      setOverviewWarning(
        data.warnings?.length
          ? `Some overview sections could not be loaded: ${data.warnings.join(', ')}. Showing available live data only.`
          : ''
      )
    } catch (err) {
      setOverviewWarning('')
      setError(err.message || 'Failed to load accounting overview.')
    } finally {
      setLoading(false)
    }
  }, [startDate, endDate, branchFilter])

  const loadExpenses = useCallback(async () => {
    if (!isSupabaseConfigured()) return
    try {
      setLoading(true)
      setError('')
      setOverviewWarning('')
      const branchId = branchFilter !== 'all' ? branchFilter : null
      const [expData, catData] = await Promise.all([
        getExpenses({ startDate, endDate, branchId }),
        getExpenseCategories(),
      ])
      setExpenses(expData)
      setCategories(catData)
    } catch (err) {
      setError(err.message || 'Failed to load expenses.')
    } finally {
      setLoading(false)
    }
  }, [startDate, endDate, branchFilter])

  const loadCashbook = useCallback(async () => {
    if (!isSupabaseConfigured()) return
    try {
      setLoading(true)
      setError('')
      setOverviewWarning('')
      const branchId = branchFilter !== 'all' ? branchFilter : null
      const [sessData, todaySess] = await Promise.all([
        getCashbookSessions({ startDate, endDate, branchId }),
        branchFilter !== 'all' ? getTodaySession(branchFilter) : Promise.resolve(null),
      ])
      setSessions(sessData)
      setTodaySession(todaySess)
    } catch (err) {
      setError(err.message || 'Failed to load cashbook.')
    } finally {
      setLoading(false)
    }
  }, [startDate, endDate, branchFilter])

  const loadShifts = useCallback(async () => {
    if (!isSupabaseConfigured()) return
    try {
      setLoading(true)
      setError('')
      setOverviewWarning('')
      const branchId = branchFilter !== 'all' ? branchFilter : null
      const data = await getShifts({ startDate, endDate, branchId })
      setShifts(data)
    } catch (err) {
      setError(err.message || 'Failed to load shifts.')
    } finally {
      setLoading(false)
    }
  }, [startDate, endDate, branchFilter])

  const loadReceivables = useCallback(async () => {
    if (!isSupabaseConfigured()) return
    try {
      setLoading(true)
      setError('')
      setOverviewWarning('')
      const branchId = branchFilter !== 'all' ? branchFilter : null
      const [recv, summary] = await Promise.all([
        getReceivables(branchId),
        getReceivablesSummary(branchId),
      ])
      setReceivables(recv)
      setReceivablesSummary(summary)
    } catch (err) {
      setError(err.message || 'Failed to load receivables.')
    } finally {
      setLoading(false)
    }
  }, [branchFilter])

  // â”€â”€ tab routing â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  useEffect(() => { void loadBranches() }, [loadBranches])

  useEffect(() => {
    if (branchFilter === 'all' || branches.length === 0) {
      return
    }

    if (!branches.some((branch) => branch.id === branchFilter)) {
      setBranchFilter('all')
    }
  }, [branchFilter, branches, setBranchFilter])

  useEffect(() => {
    if (activeTab === 'overview')    void loadOverview()
    if (activeTab === 'expenses')    void loadExpenses()
    if (activeTab === 'cashbook')    void loadCashbook()
    if (activeTab === 'shifts')      void loadShifts()
    if (activeTab === 'receivables') void loadReceivables()
  }, [activeTab, loadOverview, loadExpenses, loadCashbook, loadShifts, loadReceivables])

  const refresh = () => {
    if (activeTab === 'overview')    { void loadOverview(); void loadNotSubmitted() }
    if (activeTab === 'expenses')    void loadExpenses()
    if (activeTab === 'cashbook')    void loadCashbook()
    if (activeTab === 'shifts')      void loadShifts()
    if (activeTab === 'receivables') void loadReceivables()
  }

  // â”€â”€ expense handlers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  const handleCreateExpense = async (e) => {
    e.preventDefault()
    if (branchFilter === 'all') return setError('Select a branch before recording an expense.')
    if (!expenseForm.description.trim())   return setError('Description is required.')
    if (!expenseForm.amount || Number(expenseForm.amount) <= 0) return setError('Enter a valid amount.')

    try {
      setSavingExpense(true)
      setError('')
      await createExpense({
        ...expenseForm,
        branchId:  branchFilter !== 'all' ? branchFilter : null,
        createdBy: user?.id,
      })
      notify('Expense recorded.', 'success')
      setShowExpenseForm(false)
      setExpenseForm(blankExpenseForm)
      void loadExpenses()
    } catch (err) {
      setError(err.message || 'Failed to save expense.')
    } finally {
      setSavingExpense(false)
    }
  }

  const handleCancelExpense = async (id) => {
    if (!(await confirmAction({
      title: 'Cancel this expense record?',
      warning: 'The expense will be marked as cancelled and removed from active totals.',
      confirmText: 'cancel this expense',
    }))) return
    try {
      await cancelExpense(id)
      notify('Expense cancelled.', 'info')
      void loadExpenses()
    } catch (err) {
      notify(err.message || 'Failed to cancel expense.', 'error')
    }
  }

  const exportExpensesCsv = () => {
    if (!expenses.length) return
    const rows = expenses.map((e) => [
      e.expense_date,
      e.expense_categories?.name || '',
      e.description,
      e.amount,
      e.payment_method,
      e.vendor_name || '',
      e.reference_number || '',
      e.status,
      e.branches?.name || '',
    ])
    downloadCsv('expenses-report.csv',
      ['Date','Category','Description','Amount','Payment Method','Vendor','Reference','Status','Branch'],
      rows
    )
  }

  // â”€â”€ cashbook handlers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  const handleOpenSession = async (e) => {
    e.preventDefault()
    if (branchFilter === 'all') return setError('Select a branch to open a cashbook session.')
    try {
      setOpeningSession(true)
      setError('')
      const sess = await openCashbookSession({
        branchId:    branchFilter,
        openingCash: Number(openingCash) || 0,
        openedBy:    user?.id,
      })
      setTodaySession(sess)
      setOpeningCash('')
      notify('Cashbook session opened.', 'success')
      void loadCashbook()
    } catch (err) {
      setError(err.message || 'Failed to open session.')
    } finally {
      setOpeningSession(false)
    }
  }

  const handleCloseSession = async (e) => {
    e.preventDefault()
    if (!todaySession) return
    if (!countedCash) return setError('Enter the counted cash amount.')
    if (!(await confirmAction({
      title: 'Close today’s cashbook session?',
      details: [
        { label: 'Counted cash', value: `GHS ${Number(countedCash).toFixed(2)}` },
        { label: 'Notes', value: sessionNotes.trim() },
      ],
      warning: 'Closing locks the session for normal entry and records the final physical cash count.',
      confirmText: 'close this cashbook session',
    }))) return
    try {
      setClosingSession(true)
      setError('')
      await closeCashbookSession({
        sessionId:   todaySession.id,
        countedCash: Number(countedCash),
        notes:       sessionNotes,
        closedBy:    user?.id,
      })
      setCountedCash('')
      setSessionNotes('')
      notify('Cashbook session closed.', 'success')
      void loadCashbook()
    } catch (err) {
      setError(err.message || 'Failed to close session.')
    } finally {
      setClosingSession(false)
    }
  }

  const handleAddEntry = async (e) => {
    e.preventDefault()
    if (!todaySession) return setError('Open a session first.')
    if (!adjAmount || Number(adjAmount) <= 0) return setError('Enter a valid amount.')
    if (!(await confirmAction({
      title: 'Post this manual cashbook entry?',
      details: [
        { label: 'Direction', value: adjDirection === 'in' ? 'Cash in' : 'Cash out' },
        { label: 'Amount', value: `GHS ${Number(adjAmount).toFixed(2)}` },
        { label: 'Description', value: adjDesc.trim() },
      ],
      warning: 'This entry changes the recorded cashbook balance.',
      confirmText: 'post this entry',
    }))) return
    try {
      setAddingEntry(true)
      setError('')
      await addCashbookEntry({
        sessionId:  todaySession.id,
        branchId:   branchFilter,
        entryType:  'adjustment',
        sourceType: 'manual',
        amount:     Number(adjAmount),
        direction:  adjDirection,
        description: adjDesc,
        createdBy:  user?.id,
      })
      setAdjAmount('')
      setAdjDesc('')
      notify('Entry added.', 'success')
      void loadCashbook()
    } catch (err) {
      setError(err.message || 'Failed to add entry.')
    } finally {
      setAddingEntry(false)
    }
  }

  // â”€â”€ receivables handlers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  const openPaymentModal = (claim) => {
    setPayingClaim(claim)
    setPayingClaimId(claim.id)
    setPaymentForm({
      ...blankPaymentForm,
      paidAmount: claim.outstanding.toFixed(2),
    })
  }

  const handleRecordPayment = async (e) => {
    e.preventDefault()
    if (!payingClaim) return
    if (!(await confirmAction({
      title: 'Record this insurer payment?',
      details: [
        { label: 'Claim', value: payingClaim.claim_number },
        { label: 'Insurer', value: payingClaim.insurance_provider },
        { label: 'Outstanding', value: `GHS ${Number(payingClaim.outstanding || 0).toFixed(2)}` },
        { label: 'Payment', value: `GHS ${Number(paymentForm.paidAmount || 0).toFixed(2)}` },
        { label: 'Date', value: paymentForm.paymentDate },
        { label: 'Method', value: paymentForm.paymentMethod },
        { label: 'Reference', value: paymentForm.paymentReference },
      ],
      warning: 'This updates the claim receivable and payment history.',
      confirmText: 'record this payment',
    }))) return
    try {
      setSavingPayment(true)
      setError('')
      await recordClaimPayment({
        claimId:          payingClaimId,
        sourceType:       payingClaim.source_type,
        insurerName:      payingClaim.insurance_provider,
        approvedAmount:   Number(payingClaim.total_amount),
        paidAmount:       Number(paymentForm.paidAmount),
        paymentDate:      paymentForm.paymentDate,
        paymentMethod:    paymentForm.paymentMethod,
        paymentReference: paymentForm.paymentReference,
        notes:            paymentForm.notes,
        branchId:         branchFilter !== 'all' ? branchFilter : null,
        createdBy:        user?.id,
      })
      notify('Payment recorded.', 'success')
      setPayingClaimId(null)
      setPayingClaim(null)
      setPaymentForm(blankPaymentForm)
      void loadReceivables()
    } catch (err) {
      setError(err.message || 'Failed to record payment.')
    } finally {
      setSavingPayment(false)
    }
  }

  // â”€â”€ derived â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  const expenseTotal = useMemo(
    () => expenses.filter((e) => e.status === 'posted').reduce((sum, e) => sum + Number(e.amount), 0),
    [expenses]
  )

  const filteredReceivables = useMemo(() => {
    const term = receivablesSearchTerm.trim().toLowerCase()
    if (!term) {
      return receivables
    }

    return receivables.filter((receivable) =>
      [
        receivable.claim_number,
        receivable.patient_name,
        receivable.insurance_provider,
        receivable.insurance_id,
        // ✅ NHIS ACCOUNTING BREAKDOWN PATCH START
        receivable.nhisBreakdown?.claimType,
        formatNhisBreakdown(receivable),
        // ✅ NHIS ACCOUNTING BREAKDOWN PATCH END
        receivable.patients?.phone,
        receivable.patients?.insurance_id,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(term))
    )
  }, [receivables, receivablesSearchTerm])

  // â”€â”€ render helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  const renderOverview = () => (
    <div className="acc-overview">
      {!overview ? (
        <p className="acc-empty">No data available for the selected period.</p>
      ) : (
        <>
          <div className="acc-kpi-grid">
            <div className="acc-kpi primary">
              <span className="acc-kpi-label">Till Sales Revenue</span>
              <span className="acc-kpi-value">{fmt(overview.sales.revenue)}</span>
              <span className="acc-kpi-sub">{overview.sales.count} completed till sales. NHIS claims are not included.</span>
            </div>
            <div className="acc-kpi danger">
              <span className="acc-kpi-label">Total Expenses</span>
              <span className="acc-kpi-value">{fmt(overview.expenses.totalExpenses)}</span>
            </div>
            <div className={`acc-kpi ${overview.grossProfit >= 0 ? 'success' : 'danger'}`}>
              <span className="acc-kpi-label">Gross Profit</span>
              <span className="acc-kpi-value">{fmt(overview.grossProfit)}</span>
              <span className="acc-kpi-sub">{overview.grossMarginPct.toFixed(1)}% margin on till sales</span>
            </div>
            <div className={`acc-kpi ${overview.netOperatingProfit >= 0 ? 'success' : 'danger'}`}>
              <span className="acc-kpi-label">Net Operating Profit</span>
              <span className="acc-kpi-value">{fmt(overview.netOperatingProfit)}</span>
              <span className="acc-kpi-sub">Till sales profit less expenses</span>
            </div>
            <div className="acc-kpi warning">
              <span className="acc-kpi-label">Outstanding Receivables</span>
              <span className="acc-kpi-value">{fmt(overview.receivables.totalOutstanding)}</span>
              <span className="acc-kpi-sub">{overview.receivables.count} submitted or approved claims not yet paid, all dates</span>
              {overview.receivables.missing?.length > 0 && (
                <span className="acc-kpi-sub acc-kpi-incomplete">Incomplete: {overview.receivables.missing.join(' and ')} could not be loaded.</span>
              )}
            </div>
            <div className="acc-kpi info">
              <span className="acc-kpi-label">NHIS Not Yet Submitted</span>
              <span className="acc-kpi-value">{notSubmitted.status === 'ready' ? fmt(notSubmitted.total) : '\u2014'}</span>
              <span className="acc-kpi-sub">
                {notSubmitted.status === 'ready' && `${notSubmitted.count} served claims not marked submitted, all dates. Not counted as receivables.`}
                {notSubmitted.status === 'loading' && 'Adding up served claims\u2026'}
                {notSubmitted.status === 'failed' && 'Could not be loaded. Press Generate to try again.'}
              </span>
            </div>
            <div className={`acc-kpi ${overview.cashbook.totalVariance < 0 ? 'danger' : 'info'}`}>
              <span className="acc-kpi-label">Cash Variance (period)</span>
              <span className="acc-kpi-value">{fmt(overview.cashbook.totalVariance)}</span>
              <span className="acc-kpi-sub">{overview.cashbook.shortages} shortage{overview.cashbook.shortages !== 1 ? 's' : ''}</span>
            </div>
          </div>

          <div className="acc-overview-panels">
            <div className="acc-panel">
              <h3>Revenue by Payment Method</h3>
              {Object.entries(overview.sales.byMethod).length === 0
                ? <p className="acc-empty-sm">No sales data.</p>
                : Object.entries(overview.sales.byMethod)
                    .sort(([,a],[,b]) => b - a)
                    .map(([method, amount]) => (
                      <div className="acc-bar-row" key={method}>
                        <span className="acc-bar-label">{method}</span>
                        <div className="acc-bar-track">
                          <div
                            className="acc-bar-fill primary"
                            style={{ width: `${overview.sales.revenue > 0 ? (amount/overview.sales.revenue)*100 : 0}%` }}
                          />
                        </div>
                        <span className="acc-bar-value">{fmt(amount)}</span>
                      </div>
                    ))
              }
            </div>

            <div className="acc-panel">
              <h3>Expenses by Category</h3>
              {Object.entries(overview.expenses.byCategory).length === 0
                ? <p className="acc-empty-sm">No expense data.</p>
                : Object.entries(overview.expenses.byCategory)
                    .sort(([,a],[,b]) => b - a)
                    .map(([cat, amount]) => (
                      <div className="acc-bar-row" key={cat}>
                        <span className="acc-bar-label">{cat}</span>
                        <div className="acc-bar-track">
                          <div
                            className="acc-bar-fill danger"
                            style={{ width: `${overview.expenses.totalExpenses > 0 ? (amount/overview.expenses.totalExpenses)*100 : 0}%` }}
                          />
                        </div>
                        <span className="acc-bar-value">{fmt(amount)}</span>
                      </div>
                    ))
              }
            </div>

            {overview.receivables.byInsurer.length > 0 && (
              <div className="acc-panel">
                <h3>Receivables by Insurer</h3>
                {overview.receivables.byInsurer.map((ins) => (
                  <div className="acc-bar-row" key={ins.insurer}>
                    <span className="acc-bar-label">{ins.insurer}</span>
                    <div className="acc-bar-track">
                      <div
                        className="acc-bar-fill warning"
                        style={{ width: `${overview.receivables.totalOutstanding > 0 ? (ins.outstanding/overview.receivables.totalOutstanding)*100 : 0}%` }}
                      />
                    </div>
                    <span className="acc-bar-value">{fmt(ins.outstanding)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )

  const renderExpenses = () => (
    <div className="acc-expenses">
      <div className="acc-tab-toolbar">
        <div className="acc-summary-pill">
          Total posted: <strong>{fmt(expenseTotal)}</strong>
        </div>
        <div className="acc-toolbar-actions">
          <button className="btn btn-outline btn-sm" onClick={exportExpensesCsv} disabled={!expenses.length}>
            <Download size={15} /> Export CSV
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setShowExpenseForm((v) => !v)}>
            {showExpenseForm ? <X size={15} /> : <Plus size={15} />}
            {showExpenseForm ? 'Cancel' : 'New Expense'}
          </button>
        </div>
      </div>

      {showExpenseForm && (
        <form className="acc-form" onSubmit={handleCreateExpense}>
          <h4>Record Expense</h4>
          <div className="acc-form-grid">
            <label>
              Date
              <input type="date" value={expenseForm.expenseDate}
                onChange={(e) => setExpenseForm({ ...expenseForm, expenseDate: e.target.value })} />
            </label>
            <label>
              Category
              <select value={expenseForm.categoryId}
                onChange={(e) => setExpenseForm({ ...expenseForm, categoryId: e.target.value })}>
                <option value="">Select category</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label className="full">
              Description *
              <input type="text" placeholder="Brief description"
                value={expenseForm.description}
                onChange={(e) => setExpenseForm({ ...expenseForm, description: e.target.value })} />
            </label>
            <label>
              Amount (GHS) *
              <input type="number" min="0.01" step="0.01" placeholder="0.00"
                value={expenseForm.amount}
                onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })} />
            </label>
            <label>
              Payment Method
              <select value={expenseForm.paymentMethod}
                onChange={(e) => setExpenseForm({ ...expenseForm, paymentMethod: e.target.value })}>
                {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replace('_',' ')}</option>)}
              </select>
            </label>
            <label>
              Vendor / Payee
              <input type="text" placeholder="Optional"
                value={expenseForm.vendorName}
                onChange={(e) => setExpenseForm({ ...expenseForm, vendorName: e.target.value })} />
            </label>
            <label>
              Reference No.
              <input type="text" placeholder="Invoice / receipt number"
                value={expenseForm.referenceNumber}
                onChange={(e) => setExpenseForm({ ...expenseForm, referenceNumber: e.target.value })} />
            </label>
            <label className="full">
              Notes
              <textarea rows={2} placeholder="Optional notes"
                value={expenseForm.notes}
                onChange={(e) => setExpenseForm({ ...expenseForm, notes: e.target.value })} />
            </label>
          </div>
          <div className="acc-form-actions">
            <button type="submit" className="btn btn-primary" disabled={savingExpense}>
              {savingExpense ? 'Saving...' : 'Save Expense'}
            </button>
            <button type="button" className="btn btn-outline" onClick={() => setShowExpenseForm(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {!expenses.length && !loading && (
        <p className="acc-empty">No expenses found for the selected period.</p>
      )}

      {expenses.length > 0 && (
        <div className="acc-table-wrap">
          <table className="acc-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Category</th>
                <th>Description</th>
                <th>Vendor</th>
                <th>Amount (GHS)</th>
                <th>Method</th>
                <th>Branch</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {expenses.map((exp) => (
                <tr key={exp.id} className={exp.status === 'cancelled' ? 'cancelled-row' : ''}>
                  <td>{exp.expense_date}</td>
                  <td>{exp.expense_categories?.name || '--'}</td>
                  <td>{exp.description}</td>
                  <td>{exp.vendor_name || '--'}</td>
                  <td className="amount-cell">{Number(exp.amount).toFixed(2)}</td>
                  <td>{exp.payment_method.replace('_',' ')}</td>
                  <td>{exp.branches?.name || '--'}</td>
                  <td>
                    <span className={`acc-badge acc-badge-${exp.status}`}>{exp.status}</span>
                  </td>
                  <td>
                    {exp.status === 'posted' && (
                      <button className="btn-icon-sm" title="Cancel expense"
                        onClick={() => handleCancelExpense(exp.id)}>
                        <X size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )

  const renderCashbook = () => {
    const currentSession = todaySession || sessions.find((s) => s.business_date === today)

    return (
      <div className="acc-cashbook">
        {branchFilter === 'all' && (
          <div className="acc-info-banner">
            <AlertTriangle size={16} />
            Select a specific branch to open or manage today's cashbook session.
          </div>
        )}

        {branchFilter !== 'all' && (
          <div className="acc-session-card">
            <h4>
              Today's Session
              {currentSession && (
                <span className={`acc-badge acc-badge-${currentSession.status}`}>
                  {currentSession.status}
                </span>
              )}
            </h4>

            {!currentSession && (
              <form className="acc-form acc-session-form" onSubmit={handleOpenSession}>
                <h5>Open Session</h5>
                <div className="acc-form-grid">
                  <label>
                    Opening Cash (GHS)
                    <input type="number" min="0" step="0.01" placeholder="0.00"
                      value={openingCash}
                      onChange={(e) => setOpeningCash(e.target.value)} />
                  </label>
                </div>
                <button type="submit" className="btn btn-primary" disabled={openingSession}>
                  {openingSession ? 'Opening...' : 'Open Cashbook'}
                </button>
              </form>
            )}

            {currentSession && currentSession.status === 'open' && (
              <>
                <div className="acc-session-stats">
                  <div className="acc-session-stat">
                    <span>Opening</span>
                    <strong>{fmt(currentSession.opening_cash)}</strong>
                  </div>
                  <div className="acc-session-stat">
                    <span>Expected</span>
                    <strong>{fmt(currentSession.expected_cash)}</strong>
                  </div>
                  {currentSession.counted_cash !== null && (
                    <div className="acc-session-stat">
                      <span>Variance</span>
                      <strong className={Number(currentSession.cash_variance) < 0 ? 'text-danger' : 'text-success'}>
                        {fmt(currentSession.cash_variance)}
                      </strong>
                    </div>
                  )}
                </div>

                <div className="acc-entries-list">
                  <h5>Entries</h5>
                  {(currentSession.cashbook_entries || []).length === 0 && (
                    <p className="acc-empty-sm">No entries yet.</p>
                  )}
                  {(currentSession.cashbook_entries || []).map((entry) => (
                    <div key={entry.id} className={`acc-entry-row ${entry.direction}`}>
                      <span className="acc-entry-type">{entry.entry_type.replace('_',' ')}</span>
                      <span className="acc-entry-desc">{entry.description || '--'}</span>
                      <span className="acc-entry-amount">
                        {entry.direction === 'in' ? '+' : '-'} {Number(entry.amount).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="acc-entry-form">
                  <h5>Manual Entry / Adjustment</h5>
                  <form onSubmit={handleAddEntry}>
                    <div className="acc-form-grid">
                      <label>
                        Amount (GHS) *
                        <input type="number" min="0.01" step="0.01" placeholder="0.00"
                          value={adjAmount}
                          onChange={(e) => setAdjAmount(e.target.value)} />
                      </label>
                      <label>
                        Direction
                        <select value={adjDirection} onChange={(e) => setAdjDirection(e.target.value)}>
                          <option value="in">In (receipt)</option>
                          <option value="out">Out (payment)</option>
                        </select>
                      </label>
                      <label className="full">
                        Description
                        <input type="text" placeholder="e.g. Bank deposit, petty cash"
                          value={adjDesc}
                          onChange={(e) => setAdjDesc(e.target.value)} />
                      </label>
                    </div>
                    <button type="submit" className="btn btn-outline btn-sm" disabled={addingEntry}>
                      {addingEntry ? 'Adding...' : 'Add Entry'}
                    </button>
                  </form>
                </div>

                <div className="acc-close-form">
                  <h5>Close Day</h5>
                  <form onSubmit={handleCloseSession}>
                    <div className="acc-form-grid">
                      <label>
                        Counted Cash (GHS) *
                        <input type="number" min="0" step="0.01" placeholder="Physical count"
                          value={countedCash}
                          onChange={(e) => setCountedCash(e.target.value)} />
                      </label>
                      <label className="full">
                        Notes
                        <input type="text" placeholder="Optional notes"
                          value={sessionNotes}
                          onChange={(e) => setSessionNotes(e.target.value)} />
                      </label>
                    </div>
                    <button type="submit" className="btn btn-danger btn-sm" disabled={closingSession}>
                      {closingSession ? 'Closing...' : 'Close Session'}
                    </button>
                  </form>
                </div>
              </>
            )}

            {currentSession && currentSession.status === 'closed' && (
              <div className="acc-session-stats">
                <div className="acc-session-stat">
                  <span>Opening</span>
                  <strong>{fmt(currentSession.opening_cash)}</strong>
                </div>
                <div className="acc-session-stat">
                  <span>Expected</span>
                  <strong>{fmt(currentSession.expected_cash)}</strong>
                </div>
                <div className="acc-session-stat">
                  <span>Counted</span>
                  <strong>{fmt(currentSession.counted_cash)}</strong>
                </div>
                <div className="acc-session-stat">
                  <span>Variance</span>
                  <strong className={Number(currentSession.cash_variance) < 0 ? 'text-danger' : 'text-success'}>
                    {fmt(currentSession.cash_variance)}
                  </strong>
                </div>
              </div>
            )}
          </div>
        )}

        {sessions.length > 0 && (
          <div className="acc-table-wrap">
            <h4>Session History</h4>
            <table className="acc-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Branch</th>
                  <th>Opening</th>
                  <th>Expected</th>
                  <th>Counted</th>
                  <th>Variance</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td>{s.business_date}</td>
                    <td>{s.branches?.name || '--'}</td>
                    <td className="amount-cell">{Number(s.opening_cash).toFixed(2)}</td>
                    <td className="amount-cell">{Number(s.expected_cash).toFixed(2)}</td>
                    <td className="amount-cell">{s.counted_cash !== null ? Number(s.counted_cash).toFixed(2) : '--'}</td>
                    <td className={`amount-cell ${Number(s.cash_variance) < 0 ? 'text-danger' : Number(s.cash_variance) > 0 ? 'text-success' : ''}`}>
                      {s.cash_variance !== null ? Number(s.cash_variance).toFixed(2) : '--'}
                    </td>
                    <td><span className={`acc-badge acc-badge-${s.status}`}>{s.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    )
  }

  const renderReceivables = () => (
    <div className="acc-receivables">
      {receivablesSummary && (
        <div className="acc-kpi-grid receivables-kpis">
          <div className="acc-kpi warning">
            <span className="acc-kpi-label">Outstanding</span>
            <span className="acc-kpi-value">{fmt(receivablesSummary.totalOutstanding)}</span>
            <span className="acc-kpi-sub">{receivablesSummary.count} claims, all dates</span>
            {receivablesSummary.missing?.length > 0 && (
              <span className="acc-kpi-sub acc-kpi-incomplete">Incomplete: {receivablesSummary.missing.join(' and ')} could not be loaded.</span>
            )}
          </div>
          <div className="acc-kpi success">
            <span className="acc-kpi-label">Total Paid</span>
            <span className="acc-kpi-value">{fmt(receivablesSummary.totalPaid)}</span>
          </div>
          <div className="acc-kpi info">
            <span className="acc-kpi-label">Total Approved</span>
            <span className="acc-kpi-value">{fmt(receivablesSummary.totalApproved)}</span>
          </div>
        </div>
      )}

      {receivablesSummary && receivablesSummary.count > 0 && (
        <div className="acc-aging">
          <h4>Receivables Aging</h4>
          <div className="acc-aging-grid">
            {['0-30','31-60','61-90','90+'].map((bucket) => (
              <div key={bucket} className={`acc-aging-bucket${bucket === '90+' ? ' overdue' : ''}`}>
                <span className="aging-days">{bucket} days</span>
                <span className="aging-amount">{fmt(receivablesSummary.byAgeBucket[bucket] || 0)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <label className="acc-search-field">
        <Search size={16} />
        <input
          type="search"
          placeholder="Search receivables by patient, phone, insurer, claim no., or insurance no."
          value={receivablesSearchTerm}
          onChange={(event) => { setReceivablesSearchTerm(event.target.value); setReceivablesShown(RECEIVABLES_STEP) }}
        />
      </label>

      {filteredReceivables.length === 0 && !loading && (
        <p className="acc-empty">No submitted or approved claims are waiting for payment.</p>
      )}

      {filteredReceivables.length > 0 && (
        <div className="acc-table-wrap">
          <table className="acc-table">
            <thead>
              <tr>
                <th>Claim No.</th>
                <th>Patient</th>
                <th>Insurer</th>
                <th>Service Date</th>
                <th>Approved (GHS)</th>
                <th>Paid (GHS)</th>
                <th>Outstanding (GHS)</th>
                <th>Age</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filteredReceivables.slice(0, receivablesShown).map((r) => (
                <tr key={r.id}>
                  <td><code>{r.claim_number}</code></td>
                  <td>{r.patient_name}</td>
                  <td>
                    {r.insurance_provider}
                    <span className="acc-muted-block">
                      {r.source_type === 'nhis_claim'
                        ? 'NHIS claim'
                        : r.insurance_id || r.patients?.insurance_id || 'No insurance no.'}
                    </span>
                    {/* ✅ NHIS ACCOUNTING BREAKDOWN PATCH START */}
                    {r.source_type === 'nhis_claim' && (
                      <span className="acc-nhis-breakdown">
                        <span>{r.nhisBreakdown?.claimType || 'NHIS claim'}</span>
                        <small>{formatNhisBreakdown(r)}</small>
                      </span>
                    )}
                    {/* ✅ NHIS ACCOUNTING BREAKDOWN PATCH END */}
                  </td>
                  <td>{r.service_date}</td>
                  <td className="amount-cell">{Number(r.approved_amount).toFixed(2)}</td>
                  <td className="amount-cell">{r.totalPaid.toFixed(2)}</td>
                  <td className="amount-cell text-danger">{r.outstanding.toFixed(2)}</td>
                  <td>
                    <span className={`acc-badge ${r.ageBucket === '90+' ? 'acc-badge-danger' : r.ageBucket === '61-90' ? 'acc-badge-warning' : 'acc-badge-info'}`}>
                      {r.ageDays}d
                    </span>
                  </td>
                  <td>
                    <button className="btn btn-primary btn-sm"
                      onClick={() => openPaymentModal(r)}>
                      Record Payment
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {filteredReceivables.length > receivablesShown && (
        <div className="acc-show-more">
          <span>Showing {receivablesShown} of {filteredReceivables.length}. Search looks through all of them.</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setReceivablesShown((shown) => shown + RECEIVABLES_STEP)}>
            Show more
          </button>
        </div>
      )}

      {payingClaim && (
        <div className="acc-modal-backdrop" onClick={() => { setPayingClaimId(null); setPayingClaim(null) }}>
          <div className="acc-modal" onClick={(e) => e.stopPropagation()}>
            <div className="acc-modal-header">
              <h4>Record Payment - {payingClaim.claim_number}</h4>
              <button type="button" className="btn-icon-sm" onClick={() => { setPayingClaimId(null); setPayingClaim(null) }}>
                <X size={16} />
              </button>
            </div>
            <p className="acc-modal-subtitle">
              Insurer: <strong>{payingClaim.insurance_provider}</strong> &nbsp;|&nbsp; Outstanding: <strong>{fmt(payingClaim.outstanding)}</strong>
            </p>
            {/* ✅ NHIS ACCOUNTING BREAKDOWN PATCH START */}
            {payingClaim.source_type === 'nhis_claim' && (
              <div className="acc-nhis-breakdown-card">
                <span>{payingClaim.nhisBreakdown?.claimType || 'NHIS claim'}</span>
                <strong>{formatNhisBreakdown(payingClaim)}</strong>
              </div>
            )}
            {/* ✅ NHIS ACCOUNTING BREAKDOWN PATCH END */}
            <form onSubmit={handleRecordPayment}>
              <div className="acc-form-grid">
                <label>
                  Amount Paid (GHS) *
                  <input type="number" min="0.01" step="0.01"
                    value={paymentForm.paidAmount}
                    onChange={(e) => setPaymentForm({ ...paymentForm, paidAmount: e.target.value })} />
                </label>
                <label>
                  Payment Date
                  <input type="date" value={paymentForm.paymentDate}
                    onChange={(e) => setPaymentForm({ ...paymentForm, paymentDate: e.target.value })} />
                </label>
                <label>
                  Payment Method
                  <select value={paymentForm.paymentMethod}
                    onChange={(e) => setPaymentForm({ ...paymentForm, paymentMethod: e.target.value })}>
                    {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replace('_',' ')}</option>)}
                  </select>
                </label>
                <label>
                  Reference No.
                  <input type="text" placeholder="e.g. NHIS-2026-04123"
                    value={paymentForm.paymentReference}
                    onChange={(e) => setPaymentForm({ ...paymentForm, paymentReference: e.target.value })} />
                </label>
                <label className="full">
                  Notes
                  <textarea rows={2}
                    value={paymentForm.notes}
                    onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })} />
                </label>
              </div>
              {error && <p className="acc-form-error">{error}</p>}
              <div className="acc-form-actions">
                <button type="submit" className="btn btn-primary" disabled={savingPayment}>
                  {savingPayment ? 'Saving...' : 'Save Payment'}
                </button>
                <button type="button" className="btn btn-outline"
                  onClick={() => { setPayingClaimId(null); setPayingClaim(null) }}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )

  const renderShifts = () => {
    const closed = shifts.filter((shift) => shift.status === 'closed')
    const open = shifts.filter((shift) => shift.status === 'open')
    const totalVariance = closed.reduce((sum, shift) => sum + Number(shift.cash_variance || 0), 0)

    return (
      <div className="acc-shifts">
        <div className="acc-section-header">
          <div>
            <h3>Shift Register</h3>
            <p>Start shifts from Sales POS, then review cash counts and variances here.</p>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate('/sales')}>
            <Play size={14} />
            Start Shift
          </button>
        </div>

        <div className="acc-kpi-grid">
          <div className="acc-kpi primary">
            <span className="acc-kpi-label">Open Shifts</span>
            <span className="acc-kpi-value">{open.length}</span>
          </div>
          <div className="acc-kpi success">
            <span className="acc-kpi-label">Closed Shifts</span>
            <span className="acc-kpi-value">{closed.length}</span>
          </div>
          <div className={`acc-kpi ${totalVariance < 0 ? 'danger' : 'warning'}`}>
            <span className="acc-kpi-label">Total Variance</span>
            <span className="acc-kpi-value">{fmt(totalVariance)}</span>
          </div>
        </div>

        {shifts.length === 0 ? (
          <div className="acc-empty-action">
            <p>No shifts found for the selected range.</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate('/sales')}>
              <Play size={14} />
              Start Shift
            </button>
          </div>
        ) : (
          <div className="acc-table-wrap">
            <h4>Shift Register</h4>
            <table className="acc-table">
              <thead>
                <tr>
                  <th>Opened</th>
                  <th>Closed</th>
                  <th>Staff</th>
                  <th>Branch</th>
                  <th>Opening</th>
                  <th>Expected</th>
                  <th>Counted</th>
                  <th>Variance</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {shifts.map((shift) => (
                  <tr key={shift.id}>
                    <td>{new Date(shift.opened_at).toLocaleString()}</td>
                    <td>{shift.closed_at ? new Date(shift.closed_at).toLocaleString() : '--'}</td>
                    <td>{shift.opener?.full_name || shift.opener?.email || '--'}</td>
                    <td>{shift.branches?.name || '--'}</td>
                    <td className="amount-cell">{Number(shift.opening_cash || 0).toFixed(2)}</td>
                    <td className="amount-cell">{Number(shift.expected_cash || 0).toFixed(2)}</td>
                    <td className="amount-cell">{shift.counted_cash !== null ? Number(shift.counted_cash).toFixed(2) : '--'}</td>
                    <td className={`amount-cell ${Number(shift.cash_variance) < 0 ? 'text-danger' : Number(shift.cash_variance) > 0 ? 'text-success' : ''}`}>
                      {shift.cash_variance !== null ? Number(shift.cash_variance).toFixed(2) : '--'}
                    </td>
                    <td><span className={`acc-badge acc-badge-${shift.status}`}>{shift.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    )
  }

  // â”€â”€ main render â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  return (
    <div className="accounting-page dashboard-surface">
      <div className="page-header">
        <div>
          <h1>Accounting</h1>
          <p>Financial overview, expenses, cashbook, and insurance receivables</p>
        </div>
        <div className="acc-header-controls">
          <div className="date-range">
            <Calendar size={16} />
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            <span>to</span>
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
          {branches.length > 0 && (
            <select className="acc-branch-select"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}>
              {!ownBranchId && <option value="all">All Branches</option>}
              {branches
                .filter((b) => !ownBranchId || b.id === ownBranchId)
                .map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          <button className="btn btn-primary" onClick={refresh} disabled={loading}>
            <RefreshCcw size={15} />
            {loading ? 'Loading...' : 'Generate'}
          </button>
        </div>
      </div>

      {error && <div className="acc-alert">{error}</div>}
      {!error && activeTab === 'overview' && overviewWarning && (
        <div className="acc-info-banner">
          <AlertTriangle size={16} />
          {overviewWarning}
        </div>
      )}

      <div className="acc-tabs">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            className={`acc-tab ${activeTab === tab.key ? 'active' : ''}`}
            onClick={() => setActiveTab(tab.key)}
          >
            <tab.icon size={16} />
            {tab.label}
          </button>
        ))}
      </div>

      <div className="acc-tab-content">
        {loading && <p className="acc-loading">Loading...</p>}
        {!loading && activeTab === 'overview'    && renderOverview()}
        {!loading && activeTab === 'expenses'    && renderExpenses()}
        {!loading && activeTab === 'cashbook'    && renderCashbook()}
        {!loading && activeTab === 'shifts'      && renderShifts()}
        {!loading && activeTab === 'receivables' && renderReceivables()}
      </div>
    </div>
  )
}

export default Accounting
