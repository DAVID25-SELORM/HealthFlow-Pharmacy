import SupplierEditor from '../components/SupplierEditor'
import { useEffect, useMemo, useState } from 'react'
import {
  Plus,
  Search,
  Package,
  X,
  CheckCircle2,
  XCircle,
  Eye,
  RefreshCcw,
  Send,
  PackageCheck,
  Printer,
} from 'lucide-react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { isSupabaseConfigured } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import { tryLogAuditEvent } from '../services/auditService'
import PurchaseItemImportPanel from '../components/purchases/PurchaseItemImportPanel'
import { formatAppDate } from '../utils/date'
import { confirmAction } from '../utils/actionConfirmation'
import {
  cancelPurchaseDraft,
  completePurchaseDraft,
  createPurchaseDraft,
  createPurchaseSupplier,
  getOfflinePurchasesSummary,
  getPurchaseCompletionAudit,
  getPurchaseStats,
  listPurchases,
  listPurchaseReceipts,
  listSuppliers,
  getPurchaseCreatorName,
  placePurchaseOrder,
  receivePurchaseOrderGoods,
  subscribeOfflinePurchasesQueue,
  syncOfflinePurchases,
} from '../services/purchasesApi'
import { getAllDrugs } from '../services/drugService'
import { getBranches } from '../services/branchService'
import ReceiveGoodsModal from '../components/purchases/ReceiveGoodsModal'
import CancelOrderModal from '../components/purchases/CancelOrderModal'
import PurchaseOrderDocument from '../components/purchases/PurchaseOrderDocument'
import {
  PURCHASE_STATUS_TABS,
  canCancelOrder,
  canPlaceOrder,
  canReceiveGoods,
  getOrderTotals,
  getOutstandingQuantity,
  getPurchaseStatusLabel,
} from '../utils/purchaseOrders'
import './Purchases.css'

const blankPurchaseForm = {
  supplierId:    '',
  supplierName:  '',
  invoiceNumber: '',
  purchaseDate:  new Date().toISOString().split('T')[0],
  notes:         '',
}

const blankItemForm = {
  drugId:          '',
  drugName:        '',
  brandName:       '',
  genericName:     '',
  unit:            'tablet',
  quantity:        '',
  unitCost:        '',
  discountType:    'percent',
  discountAmount:  '0',
  discountPercent: '0',
  saleOnReturn:    false,
  batchNumber:     '',
  expiryDate:      '',
}

const unitOptions = [
  { value: 'tablet', label: 'Tablet' },
  { value: 'capsule', label: 'Capsule' },
  { value: 'vial', label: 'Vial' },
  { value: 'bottle', label: 'Bottle' },
  { value: 'sachet', label: 'Sachet' },
  { value: 'syrup', label: 'Syrup' },
  { value: 'cream', label: 'Cream' },
  { value: 'ointment', label: 'Ointment' },
  { value: 'drops', label: 'Drops' },
  { value: 'injection', label: 'Injection' },
  { value: 'pack', label: 'Pack' },
  { value: 'unit', label: 'Unit' },
]

const STATUS_TABS = PURCHASE_STATUS_TABS

const calcGrossTotal = (qty, cost) => {
  const q = Number.parseFloat(qty) || 0
  const c = Number.parseFloat(cost) || 0
  return q * c
}

const calcDiscountValue = (qty, cost, discountType, discountValue) => {
  const gross = calcGrossTotal(qty, cost)
  const value = Number.parseFloat(discountValue) || 0
  if (discountType === 'amount') {
    return Math.min(Math.max(value, 0), gross)
  }
  return Math.min(Math.max((gross * value) / 100, 0), gross)
}

const calcDiscountPercent = (qty, cost, discountType, discountValue) => {
  const gross = calcGrossTotal(qty, cost)
  if (gross <= 0) return 0
  return (calcDiscountValue(qty, cost, discountType, discountValue) / gross) * 100
}

const calcNetTotal = (qty, cost, discountType, discountValue) => {
  return Math.max(0, calcGrossTotal(qty, cost) - calcDiscountValue(qty, cost, discountType, discountValue))
}

const fmtCurrency = (n) =>
  `GHS ${Number(n || 0).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const StatusBadge = ({ status }) => (
  <span className={`purchase-badge purchase-badge--${status}`}>{getPurchaseStatusLabel(status)}</span>
)

const Purchases = () => {
  const {
    profile,
    branch,
    organization,
    user,
    canManagePurchases,
    canApprovePurchases,
  } = useAuth()
  const { notify } = useNotification()
  const organizationId =
    organization?.id || organization?.organization_id || profile?.organization_id || ''
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()

  const canWrite = canManagePurchases

  // ── data state ──────────────────────────────────────────────
  const [purchases, setPurchases]   = useState([])
  const [suppliers, setSuppliers]   = useState([])
  const [editingSupplier, setEditingSupplier] = useState(null)
  const [showSuppliers, setShowSuppliers] = useState(false)
  const [supplierSearch, setSupplierSearch] = useState('')
  const [drugs, setDrugs]           = useState([])
  const [stats, setStats]           = useState({ totalThisMonth: 0, totalAllTime: 0, draftCount: 0, completedCount: 0 })
  const [loading, setLoading]       = useState(true)
  const [error, setError]           = useState('')

  // ── UI state ────────────────────────────────────────────────
  const [activeTab, setActiveTab]           = useState('all')
  const [searchTerm, setSearchTerm]         = useState('')
  const [showNewModal, setShowNewModal]     = useState(false)
  const [itemEntryMode, setItemEntryMode]   = useState('manual')
  const [viewPurchase, setViewPurchase]     = useState(null)
  const [submitting, setSubmitting]         = useState(false)
  const [completing, setCompleting]         = useState(null)
  const [cancelling, setCancelling]         = useState(null)
  const [receiveTarget, setReceiveTarget]   = useState(null)
  const [receiving, setReceiving]           = useState(false)
  const [cancelTarget, setCancelTarget]     = useState(null)
  const [printTarget, setPrintTarget]       = useState(null)
  const [printCreator, setPrintCreator]     = useState('')
  const [placing, setPlacing]               = useState(null)
  const [receipts, setReceipts]             = useState([])
  const [completionDetails, setCompletionDetails] = useState([])
  const [completionDetailsLoading, setCompletionDetailsLoading] = useState(false)
  const [completionDetailsError, setCompletionDetailsError] = useState('')
  const [branches, setBranches]             = useState([])
  const [selectedBranchId, setSelectedBranchId] = useState('')
  const [offlineSummary, setOfflineSummary] = useState({
    pending: 0,
    syncing: 0,
    failed: 0,
    synced: 0,
    unsynced: 0,
    total: 0,
  })
  const [syncingOfflinePurchases, setSyncingOfflinePurchases] = useState(false)

  // ── new purchase form ────────────────────────────────────────
  const [purchaseForm, setPurchaseForm] = useState(blankPurchaseForm)
  const [lineItems, setLineItems]       = useState([])
  const [itemForm, setItemForm]         = useState(blankItemForm)
  const [drugSearch, setDrugSearch]     = useState('')
  const [showNewSupplierInline, setShowNewSupplierInline] = useState(false)
  const [newSupplierName, setNewSupplierName]             = useState('')

  // ── sync tab from URL ────────────────────────────────────────
  useEffect(() => {
    const t = searchParams.get('tab')
    setActiveTab(STATUS_TABS.includes(t) ? t : 'all')
  }, [searchParams])

  const setTab = (tab) => {
    setActiveTab(tab)
    const p = new URLSearchParams(searchParams)
    tab === 'all' ? p.delete('tab') : p.set('tab', tab)
    setSearchParams(p, { replace: true })
  }

  // ── load data ────────────────────────────────────────────────
  const loadAll = async (branchIdOverride = selectedBranchId) => {
    if (!isSupabaseConfigured()) {
      setError('HealthFlow Cloud is not configured.')
      setLoading(false)
      return
    }
    try {
      setLoading(true)
      setError('')
      const [purchasesData, suppliersData, drugsData, statsData] = await Promise.all([
        listPurchases(),
        listSuppliers({ includeInactive: true }),
        getAllDrugs({ useTierAccess: true, branchId: branchIdOverride || undefined }),
        getPurchaseStats(),
      ])
      setPurchases(purchasesData)
      setSuppliers(suppliersData)
      setDrugs(drugsData)
      setStats(statsData)
    } catch (err) {
      setError(err.message || 'Unable to load purchases.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void loadAll() }, [])

  // Arriving from Inventory's Reorder / Reorder Low Stock action: seed the new-purchase
  // form with the requested items and open it. Nothing is submitted automatically — the
  // supplier, cost, batch and expiry are all still editable before Save. Waits for
  // suppliers to finish loading so a shared supplier name can be matched to its record.
  useEffect(() => {
    const items = location.state?.reorderItems
    if (!canWrite || !items || items.length === 0 || loading) return

    const seeded = items.map((item) => {
      const parsedQuantity = Number.parseFloat(item.suggestedQuantity)
      // A suggested quantity of 0 is meaningful (already fully covered by stock
      // and open orders) and must stay 0, not be coerced up to 1.
      const quantity = Number.isFinite(parsedQuantity) && parsedQuantity >= 0 ? parsedQuantity : 1
      const unitCost = Number.parseFloat(item.unitCost) || 0
      return {
        drugId: item.drugId || null,
        drugName: item.drugName || '',
        brandName: item.brandName || '',
        genericName: item.genericName || '',
        unit: item.unit || 'tablet',
        quantity,
        unitCost,
        discountType: 'percent',
        discountAmount: 0,
        discountPercent: 0,
        netTotal: calcNetTotal(quantity, unitCost, 'percent', 0),
        saleOnReturn: Boolean(item.saleOnReturn),
        batchNumber: '',
        expiryDate: '',
        // Price context from the Reorder Centre (last vs previous cost). Display only.
        priceNote: item.priceNote || '',
        priceFlagged: Boolean(item.priceFlagged),
      }
    })
    setLineItems(seeded)

    const supplierNames = new Set(
      items.map((item) => (item.supplier || '').trim().toLowerCase()).filter(Boolean)
    )
    if (supplierNames.size === 1) {
      const [onlyName] = supplierNames
      const match = suppliers.find((s) => (s.name || '').trim().toLowerCase() === onlyName)
      if (match) setPurchaseForm((prev) => ({ ...prev, supplierId: match.id, supplierName: match.name }))
    }

    setShowNewModal(true)
    notify(
      `${seeded.length} item${seeded.length === 1 ? '' : 's'} added from Low Stock. Confirm the supplier, cost, batch and expiry for each, then save.`,
      'info'
    )
    navigate(location.pathname, { replace: true, state: null })
  }, [location.state, loading, canWrite])

  useEffect(() => {
    const refreshSummary = async () => {
      setOfflineSummary(await getOfflinePurchasesSummary({ organizationId }))
    }
    const syncOnReconnect = async () => {
      if (!organizationId) return
      try {
        const summary = await getOfflinePurchasesSummary({ organizationId })
        if (summary.unsynced <= 0) return
        const result = await syncOfflinePurchases({ organizationId })
        await refreshSummary()
        if (result.synced > 0) {
          notify(
            `${result.synced} purchase draft${result.synced === 1 ? '' : 's'} synced.`,
            'success'
          )
          await loadAll(selectedBranchId)
        }
      } catch (syncError) {
        console.warn('Automatic offline purchase sync failed:', syncError)
        await refreshSummary()
      }
    }

    void refreshSummary()
    const unsubscribe = subscribeOfflinePurchasesQueue(() => {
      void refreshSummary()
    })
    window.addEventListener('online', syncOnReconnect)
    if (navigator.onLine) void syncOnReconnect()

    return () => {
      unsubscribe()
      window.removeEventListener('online', syncOnReconnect)
    }
  }, [organizationId])

  useEffect(() => {
    let cancelled = false

    const loadBranches = async () => {
      try {
        const rows = await getBranches()
        if (cancelled) return
        const defaultBranchId =
          profile?.branch_id ||
          branch?.id ||
          rows.find((row) => row.is_active !== false && row.is_main)?.id ||
          rows.find((row) => row.is_active !== false)?.id ||
          ''
        setBranches(rows)
        setSelectedBranchId((current) => current || defaultBranchId)
        if (defaultBranchId) {
          await loadAll(defaultBranchId)
        }
      } catch (branchError) {
        console.warn('Unable to load purchase branches:', branchError)
      }
    }

    void loadBranches()
    return () => { cancelled = true }
  }, [branch?.id, profile?.branch_id])

  useEffect(() => {
    let cancelled = false

    const loadCompletionDetails = async () => {
      if (!viewPurchase || !['completed', 'partially_received'].includes(viewPurchase.status)) {
        setCompletionDetails([])
        setCompletionDetailsError('')
        setCompletionDetailsLoading(false)
        return
      }

      try {
        setCompletionDetailsLoading(true)
        setCompletionDetailsError('')
        const details = await getPurchaseCompletionAudit(viewPurchase)
        if (!cancelled) {
          setCompletionDetails(details)
        }
      } catch (err) {
        if (!cancelled) {
          setCompletionDetails([])
          setCompletionDetailsError(err.message || 'Unable to load completion details.')
        }
      } finally {
        if (!cancelled) {
          setCompletionDetailsLoading(false)
        }
      }
    }

    void loadCompletionDetails()

    return () => { cancelled = true }
  }, [viewPurchase])

  // Receipt history (what arrived, when, which batch, who received it) for placed orders.
  useEffect(() => {
    let cancelled = false
    if (!viewPurchase || !['ordered', 'partially_received', 'completed'].includes(viewPurchase.status)) {
      setReceipts([])
      return undefined
    }
    listPurchaseReceipts(viewPurchase.id)
      .then((rows) => { if (!cancelled) setReceipts(rows) })
      .catch(() => { if (!cancelled) setReceipts([]) })
    return () => { cancelled = true }
  }, [viewPurchase])

  // ── filtered list ────────────────────────────────────────────
  const filteredPurchases = useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    return purchases.filter((p) => {
      if (activeTab !== 'all' && p.status !== activeTab) return false
      if (!term) return true
      return (
        (p.purchase_number || '').toLowerCase().includes(term) ||
        (p.supplier_name   || '').toLowerCase().includes(term) ||
        (p.invoice_number  || '').toLowerCase().includes(term)
      )
    })
  }, [purchases, activeTab, searchTerm])

  // ── drug search for item entry ───────────────────────────────
  const filteredDrugs = useMemo(() => {
    const term = drugSearch.trim().toLowerCase()
    if (!term) return drugs.slice(0, 30)
    return drugs
      .filter((d) =>
        d.name.toLowerCase().includes(term) ||
        (d.brand_name || '').toLowerCase().includes(term) ||
        (d.generic_name || '').toLowerCase().includes(term) ||
        (d.batch_number || '').toLowerCase().includes(term)
      )
      .slice(0, 30)
  }, [drugs, drugSearch])

  const selectDrug = (drug) => {
    setItemForm((prev) => ({
      ...prev,
      drugId:   drug.id,
      drugName: drug.name,
      brandName: drug.brand_name || '',
      genericName: drug.generic_name || '',
      unit:     drug.unit || 'tablet',
      unitCost: String(drug.cost_price || drug.price || ''),
      saleOnReturn: Boolean(drug.sale_on_return),
    }))
    setDrugSearch(drug.name)
  }

  // ── add item to line ─────────────────────────────────────────
  const addLineItem = () => {
    const qty  = Number.parseFloat(itemForm.quantity)
    const cost = Number.parseFloat(itemForm.unitCost)
    if (!itemForm.drugName.trim()) { notify('Select a drug first.', 'warning'); return }
    if (!Number.isFinite(qty) || qty <= 0) { notify('Enter a valid quantity.', 'warning'); return }
    if (!Number.isFinite(cost) || cost < 0) { notify('Enter a valid unit cost.', 'warning'); return }

    const discountValue = itemForm.discountType === 'amount'
      ? itemForm.discountAmount
      : itemForm.discountPercent
    const discountAmount = calcDiscountValue(qty, cost, itemForm.discountType, discountValue)
    const discountPercent = calcDiscountPercent(qty, cost, itemForm.discountType, discountValue)
    const netTotal = calcNetTotal(qty, cost, itemForm.discountType, discountValue)

    setLineItems((prev) => [
      ...prev,
      {
        drugId:          itemForm.drugId   || null,
        drugName:        itemForm.drugName.trim(),
        brandName:       itemForm.brandName.trim(),
        genericName:     itemForm.genericName.trim(),
        unit:            itemForm.unit     || 'tablet',
        quantity:        qty,
        unitCost:        cost,
        discountType:    itemForm.discountType,
        discountAmount,
        discountPercent,
        netTotal,
        saleOnReturn:    Boolean(itemForm.saleOnReturn),
        batchNumber:     itemForm.batchNumber.trim() || '',
        expiryDate:      itemForm.expiryDate         || '',
      },
    ])

    setItemForm(blankItemForm)
    setDrugSearch('')
  }

  const removeLineItem = (index) => {
    setLineItems((prev) => prev.filter((_, i) => i !== index))
  }

  const lineTotal = useMemo(
    () => lineItems.reduce((s, i) => s + i.netTotal, 0),
    [lineItems]
  )

  // ── add new supplier inline ──────────────────────────────────
  const handleAddSupplierInline = async () => {
    if (!newSupplierName.trim()) return
    try {
      const supplier = await createPurchaseSupplier({ name: newSupplierName.trim() })
      setSuppliers((prev) => [supplier, ...prev])
      setPurchaseForm((prev) => ({ ...prev, supplierId: supplier.id, supplierName: supplier.name }))
      setNewSupplierName('')
      setShowNewSupplierInline(false)
      notify(`Supplier "${supplier.name}" added.`, 'success')
    } catch (err) {
      notify(err.message || 'Unable to add supplier.', 'error')
    }
  }

  // ── save purchase ────────────────────────────────────────────
  const handleSavePurchase = async (e) => {
    e.preventDefault()
    if (!lineItems.length) { setError('Add at least one item.'); return }
    if (!purchaseForm.supplierId) { setError('Select a supplier before saving this purchase.'); return }
    try {
      setSubmitting(true)
      setError('')
      const result = await createPurchaseDraft(
        { ...purchaseForm, branchId: selectedBranchId || undefined },
        lineItems,
        {
          organizationId,
          branchId: selectedBranchId || branch?.id || profile?.branch_id || null,
          createdBy: user?.id || null,
        }
      )
      setShowNewModal(false)
      setPurchaseForm(blankPurchaseForm)
      setLineItems([])
      if (result?.offlineQueued) {
        notify('Purchase draft saved offline and will sync when connection returns.', 'success')
      } else {
        await loadAll()
        notify('Purchase saved as draft.', 'success')
      }
    } catch (err) {
      setError(err.message || 'Unable to save purchase.')
    } finally {
      setSubmitting(false)
    }
  }

  // ── complete purchase ────────────────────────────────────────
  const handleComplete = async (purchase) => {
    if (!canApprovePurchases) {
      notify('You do not have permission to approve purchases.', 'warning')
      return
    }
    if (!(await confirmAction({
      title: 'Complete this purchase?',
      details: [
        { label: 'Purchase', value: purchase.purchase_number },
        { label: 'Supplier', value: purchase.supplier_name || purchase.supplier?.name },
        { label: 'Items', value: purchase.items?.length },
        { label: 'Total', value: `GHS ${Number(purchase.total_amount || 0).toFixed(2)}` },
      ],
      warning: 'Completing this purchase updates inventory stock and cannot be undone.',
      confirmText: 'complete the purchase and update stock',
    }))) return
    try {
      setCompleting(purchase.id)
      await completePurchaseDraft(purchase.id, { canApprove: canApprovePurchases })
      await loadAll()
      notify(`${purchase.purchase_number} completed — stock updated.`, 'success')
    } catch (err) {
      notify(err.message || 'Unable to complete purchase.', 'error')
    } finally {
      setCompleting(null)
    }
  }

  // ── place order (draft -> ordered; no stock change) ───────────
  const handlePlaceOrder = async (purchase) => {
    if (!(await confirmAction({
      title: 'Place this order with the supplier?',
      details: [
        { label: 'Purchase', value: purchase.purchase_number },
        { label: 'Supplier', value: purchase.supplier_name },
        { label: 'Items', value: purchase.purchase_items?.length },
        { label: 'Total', value: `GHS ${Number(purchase.total_amount || 0).toFixed(2)}` },
      ],
      warning: 'Placing an order does not change your stock. Stock is added only when you receive the goods.',
      confirmText: 'place the order',
    }))) return
    try {
      setPlacing(purchase.id)
      await placePurchaseOrder(purchase.id)
      await loadAll()
      notify(`${purchase.purchase_number} placed. Print it or send it to the supplier.`, 'success')
    } catch (err) {
      notify(err.message || 'Unable to place the order.', 'error')
    } finally {
      setPlacing(null)
    }
  }

  // ── receive goods (partial or full) ──────────────────────────
  const handleReceiveSubmit = async (lines, { receiptKey, notes }) => {
    try {
      setReceiving(true)
      const result = await receivePurchaseOrderGoods(receiveTarget.id, lines, { receiptKey, notes })
      const number = receiveTarget.purchase_number
      setReceiveTarget(null)
      setViewPurchase(null)
      await loadAll()
      notify(
        result?.status === 'completed'
          ? `${number} fully received — stock updated.`
          : `Partly received — stock updated. ${result?.outstanding ?? ''} still outstanding on ${number}.`,
        'success'
      )
    } catch (err) {
      notify(err.message || 'Unable to receive the goods.', 'error')
    } finally {
      setReceiving(false)
    }
  }

  // ── cancel purchase (reason captured for placed orders) ──────
  const handleCancelConfirm = async (reason) => {
    const purchase = cancelTarget
    try {
      setCancelling(purchase.id)
      await cancelPurchaseDraft(purchase.id, { reason })
      setCancelTarget(null)
      setViewPurchase(null)
      await loadAll()
      notify(`${purchase.purchase_number} cancelled.`, 'info')
    } catch (err) {
      notify(err.message || 'Unable to cancel purchase.', 'error')
    } finally {
      setCancelling(null)
    }
  }

  const openPrint = async (purchase) => {
    setPrintTarget(purchase)
    setPrintCreator('')
    try {
      setPrintCreator(await getPurchaseCreatorName(purchase.created_by))
    } catch {
      setPrintCreator('')
    }
  }

  const resetModal = () => {
    setShowNewModal(false)
    setPurchaseForm(blankPurchaseForm)
    setLineItems([])
    setItemForm(blankItemForm)
    setDrugSearch('')
    setItemEntryMode('manual')
    setError('')
  }

  // Bulk-import only ever appends to the same lineItems the manual entry panel writes to — it never touches the
  // database itself, so it inherits the exact stock-safety guarantee already in place: stock only ever changes
  // later, through completePurchase/receive, never here.
  const handleImportItems = (items, summary) => {
    if (!items.length) return
    setLineItems((prev) => [...prev, ...items])
    tryLogAuditEvent({
      eventType: 'purchase.items_imported',
      entityType: 'purchases',
      entityId: purchaseForm.id || null,
      action: 'import_purchase_items',
      details: {
        file_name: summary?.fileName || null,
        total_rows: summary?.totalRows || 0,
        valid_rows: summary?.validRows || 0,
        invalid_rows: summary?.invalidRows || 0,
      },
    })
  }

  const handleOfflinePurchaseSync = async () => {
    try {
      setSyncingOfflinePurchases(true)
      const result = await syncOfflinePurchases({ organizationId })
      setOfflineSummary(await getOfflinePurchasesSummary({ organizationId }))
      if (result.skipped) {
        notify('Connect to the internet or local branch server before syncing.', 'warning')
      } else if (result.failed > 0) {
        notify(
          `${result.failed} purchase draft${result.failed === 1 ? '' : 's'} could not sync. Retry shortly.`,
          'error'
        )
      } else {
        notify(
          `${result.synced} purchase draft${result.synced === 1 ? '' : 's'} synced successfully.`,
          'success'
        )
        await loadAll(selectedBranchId)
      }
    } catch (syncError) {
      console.error('Unable to sync offline purchase drafts:', syncError)
      notify(syncError.message || 'Unable to sync offline purchase drafts.', 'error')
    } finally {
      setSyncingOfflinePurchases(false)
    }
  }

  // ── render ───────────────────────────────────────────────────
  return (
    <div className="purchases-page">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="page-title">Purchases</h1>
          <p className="page-subtitle">Manage supplier orders and update stock</p>
        </div>
        <div className="header-actions">
          {branches.length > 0 && (
            <label className="purchase-branch-select">
              <span>Branch stock</span>
              <select
                value={selectedBranchId}
                onChange={(event) => {
                  setSelectedBranchId(event.target.value)
                  void loadAll(event.target.value)
                }}
                disabled={Boolean(profile?.branch_id)}
              >
                {branches.filter((row) => row.is_active !== false).map((row) => (
                  <option key={row.id} value={row.id}>{row.name}</option>
                ))}
              </select>
            </label>
          )}
          {canWrite && (
            <button className="btn btn-secondary" onClick={() => setShowSuppliers(true)}>
              Manage suppliers
            </button>
          )}
          {canWrite && (
            <button className="btn btn-primary" onClick={() => setShowNewModal(true)}>
              <Plus size={16} /> New Purchase
            </button>
          )}
        </div>
      </div>

      {error && <div className="purchases-alert" role="alert">{error}</div>}

      {showSuppliers && <div className="modal-overlay">
        <section className="modal-content" role="dialog" aria-modal="true" aria-labelledby="suppliers-title"
          style={{ width: 'min(700px, 95vw)', maxHeight: '90dvh', overflowY: 'auto', padding: '1.5rem' }}>
          <div className="modal-header"><h2 id="suppliers-title">Manage suppliers</h2>
            <button className="btn btn-secondary" onClick={() => setShowSuppliers(false)}>Close</button></div>
          <input className="form-input" aria-label="Search suppliers" placeholder="Search name, contact or phone"
            value={supplierSearch} onChange={(event) => setSupplierSearch(event.target.value)} />
          {suppliers.filter((supplier) => [supplier.name, supplier.contact_person, supplier.phone, supplier.email]
            .some((value) => String(value || '').toLowerCase().includes(supplierSearch.trim().toLowerCase())))
            .map((supplier) => <div key={supplier.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', padding: '1rem 0' }}>
              <div><strong>{supplier.name}</strong> <span>{supplier.is_active === false ? 'Suspended' : 'Active'}</span><div>{[supplier.contact_person, supplier.phone, supplier.email].filter(Boolean).join(' · ')}</div></div>
              <button className="btn btn-secondary btn-sm" onClick={() => setEditingSupplier(supplier)}>Edit supplier</button>
            </div>)}
          {!suppliers.length && <p>No suppliers yet. Add a supplier when creating a purchase.</p>}
        </section>
      </div>}
      {editingSupplier && <SupplierEditor key={editingSupplier.id} supplier={editingSupplier}
        onDeleted={(supplier) => {
          setSuppliers((previous) => previous.filter((row) => row.id !== supplier.id))
          setPurchaseForm((previous) => previous.supplierId === supplier.id ? { ...previous, supplierId: '', supplierName: '' } : previous)
          setEditingSupplier(null)
          notify('Supplier deleted.', 'success')
        }}
        onClose={() => setEditingSupplier(null)} onSaved={(supplier) => {
          setSuppliers((previous) => previous.map((row) => row.id === supplier.id ? supplier : row))
          setPurchaseForm((previous) => previous.supplierId !== supplier.id ? previous : supplier.is_active === false
            ? { ...previous, supplierId: '', supplierName: '' } : { ...previous, supplierName: supplier.name })
          setEditingSupplier(null)
          notify('Supplier information updated.', 'success')
        }} />}

      {offlineSummary.unsynced > 0 && (
        <div className="purchases-sync-banner" role="status">
          <div>
            <strong>Purchase drafts waiting to sync</strong>
            <span>
              {offlineSummary.unsynced} draft
              {offlineSummary.unsynced === 1 ? '' : 's'} stored securely on this device.
              {offlineSummary.failed > 0
                ? ` ${offlineSummary.failed} need retry.`
                : ' They will sync automatically when connection returns.'}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-outline"
            onClick={handleOfflinePurchaseSync}
            disabled={syncingOfflinePurchases}
          >
            <RefreshCcw size={16} />
            {syncingOfflinePurchases ? 'Syncing...' : 'Sync Now'}
          </button>
        </div>
      )}

      {/* Stats */}
      <div className="purchases-stats">
        <div className="stat-box">
          <span className="stat-label">Spent This Month</span>
          <span className="stat-value">{fmtCurrency(stats.totalThisMonth)}</span>
        </div>
        <div className="stat-box">
          <span className="stat-label">Total Spent (All Time)</span>
          <span className="stat-value">{fmtCurrency(stats.totalAllTime)}</span>
        </div>
        <div className="stat-box pending">
          <span className="stat-label">Draft Orders</span>
          <span className="stat-value">{stats.draftCount}</span>
        </div>
        <div className="stat-box">
          <span className="stat-label">Open Orders</span>
          <span className="stat-value">{stats.orderedCount || 0}</span>
        </div>
        <div className="stat-box approved">
          <span className="stat-label">Completed Orders</span>
          <span className="stat-value">{stats.completedCount}</span>
        </div>
      </div>

      {/* Tabs + Search */}
      <div className="purchases-controls">
        <div className="purchases-tabs">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab}
              className={`tab-btn ${activeTab === tab ? 'active' : ''}`}
              onClick={() => setTab(tab)}
            >
              {tab === 'all' ? 'All' : getPurchaseStatusLabel(tab)}
            </button>
          ))}
        </div>
        <div className="search-box">
          <Search size={16} className="search-icon" />
          <input
            className="search-input"
            placeholder="Search by PO #, supplier, invoice..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
      </div>

      {/* Table */}
      <div className="purchases-table-wrap">
        {loading ? (
          <div className="purchases-loading">Loading purchases...</div>
        ) : filteredPurchases.length === 0 ? (
          <div className="purchases-empty">
            <Package size={40} />
            <p>No purchases found.</p>
            {canWrite && (
              <button className="btn btn-primary" onClick={() => setShowNewModal(true)}>
                <Plus size={16} /> New Purchase
              </button>
            )}
          </div>
        ) : (
          <table className="purchases-table">
            <thead>
              <tr>
                <th>PO #</th>
                <th>Supplier</th>
                <th>Invoice No.</th>
                <th>Date</th>
                <th>Items</th>
                <th>Total</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredPurchases.map((p) => (
                <tr key={p.id}>
                  <td className="po-number" data-label="Purchase order">{p.purchase_number}</td>
                  <td data-label="Supplier">{p.supplier_name || '—'}</td>
                  <td data-label="Invoice">{p.invoice_number || '—'}</td>
                  <td data-label="Date">{formatAppDate(p.purchase_date)}</td>
                  <td data-label="Items">{p.purchase_items?.length || 0}</td>
                  <td data-label="Total">{fmtCurrency(p.total_amount)}</td>
                  <td data-label="Status"><StatusBadge status={p.status} /></td>
                  <td className="purchases-actions" data-label="Actions">
                    <button
                      className="action-btn action-btn--view"
                      title="View details"
                      onClick={() => setViewPurchase(p)}
                    >
                      <Eye size={14} />
                    </button>
                    {p.status !== 'cancelled' && (
                      <button
                        className="action-btn action-btn--view"
                        title="Print purchase order"
                        onClick={() => openPrint(p)}
                      >
                        <Printer size={14} />
                      </button>
                    )}
                    {canPlaceOrder(p) && canWrite && (
                      <button
                        className="action-btn action-btn--submit"
                        title="Place order with supplier"
                        disabled={placing === p.id}
                        onClick={() => handlePlaceOrder(p)}
                      >
                        <Send size={14} />
                      </button>
                    )}
                    {canReceiveGoods(p) && canApprovePurchases && (
                      <button
                        className="action-btn action-btn--complete"
                        title={`Receive goods (${getOrderTotals(p).outstanding} outstanding)`}
                        onClick={() => setReceiveTarget(p)}
                      >
                        <PackageCheck size={14} />
                      </button>
                    )}
                    {p.status === 'draft' && canWrite && (
                      <>
                        {canApprovePurchases && (
                        <button
                          className="action-btn action-btn--complete"
                          title="Complete — update stock"
                          disabled={completing === p.id}
                          onClick={() => handleComplete(p)}
                        >
                          <CheckCircle2 size={14} />
                        </button>
                        )}
                        <button
                          className="action-btn action-btn--cancel"
                          title="Cancel"
                          disabled={cancelling === p.id}
                          onClick={() => setCancelTarget(p)}
                        >
                          <XCircle size={14} />
                        </button>
                      </>
                    )}
                    {canReceiveGoods(p) && canWrite && (
                      <button
                        className="action-btn action-btn--cancel"
                        title="Cancel order"
                        disabled={cancelling === p.id}
                        onClick={() => setCancelTarget(p)}
                      >
                        <XCircle size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* ── NEW PURCHASE MODAL ─────────────────────────────────────────── */}
      {showNewModal && (
        <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && resetModal()}>
          <div className="modal-panel modal-panel--purchase">
            <div className="modal-header">
              <h2>New Purchase Order</h2>
              <button className="modal-close" onClick={resetModal}><X size={18} /></button>
            </div>

            {error && <div className="purchases-alert" role="alert">{error}</div>}

            <div className="purchase-modal-body">
              {/* Left — header + items table */}
              <div className="purchase-modal-left">
                {/* Purchase header */}
                <div className="purchase-header-form">
                  <div className="form-group">
                    <label>Supplier *</label>
                    {showNewSupplierInline ? (
                      <div className="inline-supplier">
                        <input
                          className="form-input"
                          placeholder="New supplier name"
                          value={newSupplierName}
                          onChange={(e) => setNewSupplierName(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleAddSupplierInline()}
                        />
                        <button className="btn btn-primary btn-sm" onClick={handleAddSupplierInline}>Add</button>
                        <button className="btn btn-secondary btn-sm" onClick={() => setShowNewSupplierInline(false)}>Cancel</button>
                      </div>
                    ) : (
                      <div className="supplier-select-row">
                        <select
                          className="form-input"
                          value={purchaseForm.supplierId}
                          onChange={(e) => {
                            const sup = suppliers.find((s) => s.id === e.target.value)
                            setPurchaseForm((prev) => ({
                              ...prev,
                              supplierId:   e.target.value,
                              supplierName: sup?.name || '',
                            }))
                          }}
                        >
                          <option value="">— Select supplier —</option>
                          {suppliers.filter((supplier) => supplier.is_active !== false).map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setShowNewSupplierInline(true)}
                        >
                          + New
                        </button>
                        {canWrite && purchaseForm.supplierId && <button type="button" className="btn btn-secondary btn-sm"
                          onClick={() => setEditingSupplier(suppliers.find((supplier) => supplier.id === purchaseForm.supplierId))}>
                          Edit supplier
                        </button>}
                      </div>
                    )}
                  </div>

                  <div className="form-row">
                    <div className="form-group">
                      <label>Invoice No.</label>
                      <input
                        className="form-input"
                        placeholder="INV-0001"
                        value={purchaseForm.invoiceNumber}
                        onChange={(e) => setPurchaseForm((prev) => ({ ...prev, invoiceNumber: e.target.value }))}
                      />
                    </div>
                    <div className="form-group">
                      <label>Purchase Date</label>
                      <input
                        type="date"
                        className="form-input"
                        value={purchaseForm.purchaseDate}
                        onChange={(e) => setPurchaseForm((prev) => ({ ...prev, purchaseDate: e.target.value }))}
                      />
                    </div>
                  </div>
                </div>

                {/* Added items */}
                <div className="purchase-items-section">
                  <table className="purchase-items-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Description</th>
                        <th>Qty</th>
                        <th>Unit</th>
                        <th>U/Cost</th>
                        <th>Discount</th>
                        <th>Net Total</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {lineItems.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="empty-row">No items added.</td>
                        </tr>
                      ) : (
                        lineItems.map((item, idx) => (
                          <tr key={idx}>
                            <td>{idx + 1}</td>
                            <td>
                              <div className="item-name">{item.drugName}</div>
                              {item.brandName && <div className="item-meta">Brand: {item.brandName}</div>}
                              {item.genericName && <div className="item-meta">Generic: {item.genericName}</div>}
                              {item.saleOnReturn && <div className="item-meta item-meta--flag">Sale on return</div>}
                              {item.priceNote && (
                                <div className={`item-meta ${item.priceFlagged ? 'item-meta--flag' : ''}`}>
                                  {item.priceNote}{item.priceFlagged ? ' — large change, please check' : ''}
                                </div>
                              )}
                              {item.batchNumber && <div className="item-meta">Batch: {item.batchNumber}</div>}
                              {item.expiryDate  && <div className="item-meta">Exp: {item.expiryDate}</div>}
                            </td>
                            <td>{item.quantity}</td>
                            <td>{item.unit}</td>
                            <td>{fmtCurrency(item.unitCost)}</td>
                            <td>
                              {item.discountType === 'amount'
                                ? fmtCurrency(item.discountAmount)
                                : `${Number(item.discountPercent || 0).toFixed(2)}%`}
                            </td>
                            <td>{fmtCurrency(item.netTotal)}</td>
                            <td>
                              <button className="action-btn action-btn--cancel" onClick={() => removeLineItem(idx)}>
                                <X size={12} />
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    {lineItems.length > 0 && (
                      <tfoot>
                        <tr>
                          <td colSpan={6} className="total-label">Total</td>
                          <td className="total-value">{fmtCurrency(lineTotal)}</td>
                          <td></td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>

              {/* Right — item entry panel */}
              <div className="purchase-modal-right">
                <h3 className="entry-panel-title">Enter Purchased Item</h3>

                <div className="purchase-item-mode-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={itemEntryMode === 'manual'}
                    className={`purchase-item-mode-tab ${itemEntryMode === 'manual' ? 'active' : ''}`}
                    onClick={() => setItemEntryMode('manual')}
                  >
                    Manual Entry
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={itemEntryMode === 'import'}
                    className={`purchase-item-mode-tab ${itemEntryMode === 'import' ? 'active' : ''}`}
                    onClick={() => setItemEntryMode('import')}
                  >
                    Import Excel/CSV
                  </button>
                </div>

                {itemEntryMode === 'import' && (
                  <PurchaseItemImportPanel
                    drugs={drugs}
                    allowedUnits={unitOptions.map((option) => option.value)}
                    fallbackUnit={blankItemForm.unit}
                    calcDiscountValue={calcDiscountValue}
                    calcNetTotal={calcNetTotal}
                    fmtCurrency={fmtCurrency}
                    onImport={handleImportItems}
                  />
                )}

                {itemEntryMode === 'manual' && (
                  <>
                <div className="form-group">
                  <label>Drug / Item *</label>
                  <div className="drug-search-wrap">
                    <input
                      className="form-input"
                      placeholder="Search by name..."
                      value={drugSearch}
                      onChange={(e) => {
                        setDrugSearch(e.target.value)
                        if (!e.target.value) setItemForm((prev) => ({ ...prev, drugId: '', drugName: '' }))
                      }}
                    />
                    {drugSearch && !itemForm.drugId && filteredDrugs.length > 0 && (
                      <div className="drug-dropdown">
                        {filteredDrugs.map((d) => (
                          <button
                            key={d.id}
                            className="drug-dropdown-item"
                            onClick={() => selectDrug(d)}
                          >
                            <span>
                              <span className="drug-name">{d.name}</span>
                              {(d.brand_name || d.generic_name) && (
                                <span className="drug-meta drug-meta--block">
                                  {[d.brand_name, d.generic_name].filter(Boolean).join(' / ')}
                                </span>
                              )}
                            </span>
                            <span className="drug-meta">{d.unit}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label>Unit</label>
                    <select
                      className="form-input"
                      value={itemForm.unit}
                      onChange={(e) => setItemForm((prev) => ({ ...prev, unit: e.target.value }))}
                    >
                      {unitOptions.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Qty *</label>
                    <input
                      type="number"
                      className="form-input"
                      min="0"
                      value={itemForm.quantity}
                      onChange={(e) => setItemForm((prev) => ({ ...prev, quantity: e.target.value }))}
                    />
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label>Brand Name</label>
                    <input
                      className="form-input"
                      placeholder="e.g. Panadol"
                      value={itemForm.brandName}
                      onChange={(e) => setItemForm((prev) => ({ ...prev, brandName: e.target.value }))}
                    />
                  </div>
                  <div className="form-group">
                    <label>Generic Name</label>
                    <input
                      className="form-input"
                      placeholder="e.g. Paracetamol"
                      value={itemForm.genericName}
                      onChange={(e) => setItemForm((prev) => ({ ...prev, genericName: e.target.value }))}
                    />
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label>Unit Cost (GHS)</label>
                    <input
                      type="number"
                      className="form-input"
                      min="0"
                      step="0.01"
                      value={itemForm.unitCost}
                      onChange={(e) => setItemForm((prev) => ({ ...prev, unitCost: e.target.value }))}
                    />
                  </div>
                  <div className="form-group">
                    <label>{itemForm.discountType === 'amount' ? 'Discount Value (GHS)' : 'Discount Value (%)'}</label>
                    <div className="discount-input-row">
                      <select
                        className="form-input"
                        value={itemForm.discountType}
                        onChange={(e) => setItemForm((prev) => ({ ...prev, discountType: e.target.value }))}
                      >
                        <option value="percent">%</option>
                        <option value="amount">GHS</option>
                      </select>
                      <input
                        type="number"
                        className="form-input"
                        min="0"
                        max={itemForm.discountType === 'percent' ? '100' : undefined}
                        step="0.01"
                        placeholder={itemForm.discountType === 'amount' ? 'Amount' : 'Percent'}
                        aria-label={itemForm.discountType === 'amount' ? 'Discount amount in Ghana cedis' : 'Discount percentage'}
                        value={itemForm.discountType === 'amount' ? itemForm.discountAmount : itemForm.discountPercent}
                        onChange={(e) =>
                          setItemForm((prev) => ({
                            ...prev,
                            [prev.discountType === 'amount' ? 'discountAmount' : 'discountPercent']: e.target.value,
                          }))
                        }
                      />
                    </div>
                  </div>
                </div>

                <label className="checkbox-field">
                  <input
                    type="checkbox"
                    checked={itemForm.saleOnReturn}
                    onChange={(e) => setItemForm((prev) => ({ ...prev, saleOnReturn: e.target.checked }))}
                  />
                  <span>Sale on return</span>
                </label>

                <div className="form-group net-total-display">
                  <label>Net Total</label>
                  <span>
                    {fmtCurrency(
                      calcNetTotal(
                        itemForm.quantity,
                        itemForm.unitCost,
                        itemForm.discountType,
                        itemForm.discountType === 'amount'
                          ? itemForm.discountAmount
                          : itemForm.discountPercent
                      )
                    )}
                  </span>
                </div>

                <div className="form-group">
                  <label>Batch No.</label>
                  <input
                    className="form-input"
                    value={itemForm.batchNumber}
                    onChange={(e) => setItemForm((prev) => ({ ...prev, batchNumber: e.target.value }))}
                  />
                </div>

                <div className="form-group">
                  <label>Expiry Date</label>
                  <input
                    type="date"
                    className="form-input"
                    value={itemForm.expiryDate}
                    onChange={(e) => setItemForm((prev) => ({ ...prev, expiryDate: e.target.value }))}
                  />
                </div>

                <div className="entry-panel-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => { setItemForm(blankItemForm); setDrugSearch('') }}
                  >
                    Clear
                  </button>
                  <button type="button" className="btn btn-primary" onClick={addLineItem}>
                    + Add
                  </button>
                </div>
                  </>
                )}
              </div>
            </div>

            {/* Modal footer */}
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={resetModal}>Cancel</button>
              <button
                className="btn btn-primary"
                disabled={submitting || !lineItems.length || !purchaseForm.supplierId}
                onClick={handleSavePurchase}
              >
                {submitting ? 'Saving...' : 'Save Draft'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── VIEW PURCHASE MODAL ────────────────────────────────────────── */}
      {viewPurchase && (
        <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && setViewPurchase(null)}>
          <div className="modal-panel modal-panel--view">
            <div className="modal-header">
              <h2>
                {viewPurchase.purchase_number}
                <StatusBadge status={viewPurchase.status} />
              </h2>
              <button className="modal-close" onClick={() => setViewPurchase(null)}><X size={18} /></button>
            </div>
            <div className="view-purchase-meta">
              <div><strong>Supplier:</strong> {viewPurchase.supplier_name || '—'}</div>
              <div><strong>Invoice:</strong>  {viewPurchase.invoice_number || '—'}</div>
              <div><strong>Date:</strong>     {formatAppDate(viewPurchase.purchase_date)}</div>
              {viewPurchase.notes && <div><strong>Notes:</strong> {viewPurchase.notes}</div>}
            </div>
            <table className="purchases-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Drug / Item</th>
                  <th>Qty ordered</th>
                  {viewPurchase.status !== 'draft' && <th>Received</th>}
                  {viewPurchase.status !== 'draft' && <th>Outstanding</th>}
                  <th>Unit</th>
                  <th>Unit Cost</th>
                  <th>Discount</th>
                  <th>Net Total</th>
                  <th>Batch</th>
                  <th>Expiry</th>
                </tr>
              </thead>
              <tbody>
                {(viewPurchase.purchase_items || []).map((item, idx) => (
                  <tr key={item.id}>
                    <td>{idx + 1}</td>
                    <td>
                      <div className="item-name">{item.drug_name}</div>
                      {item.brand_name && <div className="item-meta">Brand: {item.brand_name}</div>}
                      {item.generic_name && <div className="item-meta">Generic: {item.generic_name}</div>}
                      {Boolean(item.sale_on_return) && <div className="item-meta item-meta--flag">Sale on return</div>}
                    </td>
                    <td>{item.quantity}</td>
                    {viewPurchase.status !== 'draft' && <td>{item.received_quantity ?? 0}</td>}
                    {viewPurchase.status !== 'draft' && <td>{viewPurchase.status === 'cancelled' ? '—' : getOutstandingQuantity(item)}</td>}
                    <td>{item.unit}</td>
                    <td>{fmtCurrency(item.unit_cost)}</td>
                    <td>{Number(item.discount_percent || 0).toFixed(2)}%</td>
                    <td>{fmtCurrency(item.net_total)}</td>
                    <td>{item.batch_number || '—'}</td>
                    <td>{item.expiry_date ? formatAppDate(item.expiry_date) : '—'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={viewPurchase.status === 'draft' ? 6 : 8} className="total-label">Total</td>
                  <td colSpan={3} className="total-value">{fmtCurrency(viewPurchase.total_amount)}</td>
                </tr>
              </tfoot>
            </table>
            {viewPurchase.status === 'cancelled' && viewPurchase.cancellation_reason && (
              <div className="view-purchase-meta"><div><strong>Cancelled:</strong> {viewPurchase.cancellation_reason}</div></div>
            )}
            {receipts.length > 0 && (
              <div className="purchase-completion-audit purchase-receipts">
                <div className="purchase-completion-audit__header">
                  <h3>Goods received</h3>
                  <span>{receipts.length} line{receipts.length === 1 ? '' : 's'}</span>
                </div>
                <table className="purchase-completion-table">
                  <thead>
                    <tr><th>Date</th><th>Item</th><th>Qty</th><th>Batch</th><th>Expiry</th><th>Unit cost</th><th>Received by</th></tr>
                  </thead>
                  <tbody>
                    {receipts.map((receipt) => {
                      const item = (viewPurchase.purchase_items || []).find((row) => row.id === receipt.purchase_item_id)
                      return (
                        <tr key={receipt.id}>
                          <td>{formatAppDate(receipt.received_at)}</td>
                          <td>{item?.drug_name || '—'}</td>
                          <td>{receipt.received_quantity}</td>
                          <td>{receipt.batch_number || '—'}</td>
                          <td>{receipt.expiry_date ? formatAppDate(receipt.expiry_date) : '—'}</td>
                          <td>{fmtCurrency(receipt.unit_cost)}</td>
                          <td>{receipt.received_by_user?.full_name || '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {['completed', 'partially_received'].includes(viewPurchase.status) && (
              <div className="purchase-completion-audit">
                <div className="purchase-completion-audit__header">
                  <h3>Inventory Changes</h3>
                  <span>{completionDetails.length} item{completionDetails.length === 1 ? '' : 's'}</span>
                </div>
                {completionDetailsLoading ? (
                  <div className="purchase-completion-audit__empty">Loading inventory changes...</div>
                ) : completionDetailsError ? (
                  <div className="purchase-completion-audit__error">{completionDetailsError}</div>
                ) : completionDetails.length === 0 ? (
                  <div className="purchase-completion-audit__empty">No stock movement details found for this purchase.</div>
                ) : (
                  <table className="purchase-completion-table">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th>Qty Added</th>
                        <th>Stock Before</th>
                        <th>Stock After</th>
                        <th>Fields Updated</th>
                      </tr>
                    </thead>
                    <tbody>
                      {completionDetails.map((detail) => {
                        const hasExactStockMovement = detail.source === 'stock_movements'
                        const updatedFields = [
                          detail.brand_name ? `Brand: ${detail.brand_name}` : '',
                          detail.generic_name ? `Generic: ${detail.generic_name}` : '',
                          detail.sale_on_return ? 'Sale on return' : '',
                          detail.batch_number ? `Batch: ${detail.batch_number}` : '',
                          detail.expiry_date ? `Exp: ${formatAppDate(detail.expiry_date)}` : '',
                          detail.unit_cost != null ? `Cost: ${fmtCurrency(detail.unit_cost)}` : '',
                        ].filter(Boolean)

                        return (
                          <tr key={detail.id}>
                            <td>{detail.drug_name}</td>
                            <td>{detail.quantity_added}</td>
                            <td>{hasExactStockMovement ? detail.previous_quantity : 'Not recorded'}</td>
                            <td>{hasExactStockMovement ? detail.new_quantity : 'After completion'}</td>
                            <td>{updatedFields.join(' | ') || '-'}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            )}
            <div className="modal-footer">
              {viewPurchase.status === 'draft' && canWrite && (
                <>
                  {canApprovePurchases && (
                  <button
                    className="btn btn-primary"
                    disabled={completing === viewPurchase.id}
                    onClick={async () => {
                      await handleComplete(viewPurchase)
                      setViewPurchase(null)
                    }}
                  >
                    <CheckCircle2 size={14} /> Complete &amp; Update Stock
                  </button>
                  )}
                  <button
                    className="btn btn-danger"
                    disabled={cancelling === viewPurchase.id}
                    onClick={() => setCancelTarget(viewPurchase)}
                  >
                    Cancel Order
                  </button>
                  <button
                    className="btn btn-outline"
                    disabled={placing === viewPurchase.id}
                    onClick={async () => {
                      await handlePlaceOrder(viewPurchase)
                      setViewPurchase(null)
                    }}
                  >
                    <Send size={14} /> Place Order
                  </button>
                </>
              )}
              {canReceiveGoods(viewPurchase) && (
                <>
                  {canApprovePurchases && (
                    <button className="btn btn-primary" onClick={() => setReceiveTarget(viewPurchase)}>
                      <PackageCheck size={14} /> Receive Goods
                    </button>
                  )}
                  {canWrite && canCancelOrder(viewPurchase) && (
                    <button className="btn btn-danger" onClick={() => setCancelTarget(viewPurchase)}>Cancel Order</button>
                  )}
                </>
              )}
              {viewPurchase.status !== 'cancelled' && (
                <button className="btn btn-outline" onClick={() => openPrint(viewPurchase)}>
                  <Printer size={14} /> Print PO
                </button>
              )}
              <button className="btn btn-secondary" onClick={() => setViewPurchase(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
      {receiveTarget && (
        <ReceiveGoodsModal
          purchase={receiveTarget}
          submitting={receiving}
          onClose={() => setReceiveTarget(null)}
          onSubmit={handleReceiveSubmit}
        />
      )}

      {cancelTarget && (
        <CancelOrderModal
          purchase={cancelTarget}
          submitting={cancelling === cancelTarget.id}
          onClose={() => setCancelTarget(null)}
          onConfirm={handleCancelConfirm}
        />
      )}

      {printTarget && (
        <PurchaseOrderDocument
          purchase={printTarget}
          facility={{
            name: organization?.name,
            address: organization?.address,
            city: organization?.city,
            region: organization?.region,
            phone: organization?.phone,
            email: organization?.email,
          }}
          supplier={suppliers.find((row) => row.id === printTarget.supplier_id) || null}
          createdBy={printCreator}
          onClose={() => setPrintTarget(null)}
        />
      )}
    </div>
  )
}

export default Purchases
