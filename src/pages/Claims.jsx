import { useEffect, useMemo, useState } from 'react'
import { Plus, Download, Eye, CheckCircle2, XCircle, Search, Pencil } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { dispatchHealthflowDataChanged } from '../lib/appEvents'
import {
  approveClaim,
  createClaim,
  getClaimsWorkspace,
  rejectClaim,
  updateClaim,
} from '../services/claimsService'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import { useTenant } from '../context/TenantContext'
import { formatAppDate, formatAppDateKey } from '../utils/date'
import { getInsuranceProviderOptions } from '../utils/insuranceProviders'
import { useConfiguredInsurerNames } from '../hooks/useConfiguredInsurerNames'
import { CLAIMS_ROLES, hasRole } from '../utils/roles'
import { confirmAction } from '../utils/actionConfirmation'
import { requestAppPrompt } from '../utils/appDialog'
import UpgradeGate from '../components/UpgradeGate'
import './Claims.css'

const blankForm = {
  patientId: '',
  patientName: '',
  insuranceProvider: '',
  insuranceId: '',
  notes: '',
}
const makeBlankForm = () => ({ ...blankForm, serviceDate: formatAppDateKey() })

const validClaimTabs = ['all', 'pending', 'approved', 'rejected']

const compactLookupText = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')

const matchesSearch = (values, term) => {
  const normalizedTerm = term.trim().toLowerCase()
  const compactTerm = compactLookupText(term)
  if (!normalizedTerm && !compactTerm) {
    return true
  }

  return values
    .filter(Boolean)
    .some((value) => {
      const normalizedValue = String(value).toLowerCase()
      return (
        normalizedValue.includes(normalizedTerm) ||
        (compactTerm && compactLookupText(value).includes(compactTerm))
      )
    })
}

const getPatientInsuranceProvider = (patient) => {
  const provider = patient?.insurance_provider || patient?.insuranceProvider || ''
  if (provider) {
    return provider
  }

  if (patient?.nhis_member_no || patient?.nhis_hin) {
    return 'NHIS'
  }

  return ''
}

// Where a private insurance claim is in billing: waiting to be billed, on a draft bill, or sent to the insurer.
const BILLING_STAGE_LABELS = {
  to_bill: 'To bill',
  on_bill: 'On a draft bill',
  submitted: 'Submitted to insurer',
}

const canCorrectClaim = (claim) => claim.claim_status === 'pending' && claim.billing_stage !== 'submitted'
const canDecideClaim = (claim) => claim.claim_status === 'pending' && claim.billing_stage === 'submitted'

const getPatientInsuranceId = (patient) =>
  patient?.insurance_id ||
  patient?.insuranceId ||
  patient?.nhis_member_no ||
  patient?.nhis_hin ||
  ''

const Claims = () => {
  const [searchParams, setSearchParams] = useSearchParams()
  const { user, role, profile, branch, canManageClaims } = useAuth()
  const { notify } = useNotification()
  const configuredInsurerNames = useConfiguredInsurerNames()
  const { canUseClaims, tierLimits } = useTenant()
  const canProcess = canManageClaims || hasRole(role, CLAIMS_ROLES)

  const [showNewClaimModal, setShowNewClaimModal] = useState(false)
  const [activeTab, setActiveTab] = useState('all')
  const [claims, setClaims] = useState([])
  const [stats, setStats] = useState({ total: 0, pending: 0, approved: 0, rejected: 0 })
  const [patients, setPatients] = useState([])
  const [drugs, setDrugs] = useState([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [formData, setFormData] = useState(makeBlankForm)
  const [claimItems, setClaimItems] = useState([])
  const [selectedDrugId, setSelectedDrugId] = useState('')
  const [selectedQty, setSelectedQty] = useState('1')
  const [drugLookupTerm, setDrugLookupTerm] = useState('')
  const [claimToReject, setClaimToReject] = useState(null)
  const [editingClaim, setEditingClaim] = useState(null)
  const [rejectionReason, setRejectionReason] = useState('')
  const [claimSearchTerm, setClaimSearchTerm] = useState('')
  const [patientLookupTerm, setPatientLookupTerm] = useState('')

  useEffect(() => {
    if (!canUseClaims || !tierLimits.hasClaims) {
      setClaims([])
      setStats({ total: 0, pending: 0, approved: 0, rejected: 0 })
      setPatients([])
      setDrugs([])
      setError('')
      setLoading(false)
      return
    }

    void loadClaims()
  }, [canUseClaims, tierLimits.hasClaims])

  useEffect(() => {
    const routeTab = searchParams.get('tab')
    const nextTab = validClaimTabs.includes(routeTab) ? routeTab : 'all'
    setActiveTab((current) => (current === nextTab ? current : nextTab))
  }, [searchParams])

  const setTabAndRoute = (tab) => {
    setActiveTab(tab)

    const params = new URLSearchParams(searchParams)
    if (tab === 'all') {
      params.delete('tab')
    } else {
      params.set('tab', tab)
    }

    setSearchParams(params, { replace: true })
  }

  const loadClaims = async () => {
    try {
      setLoading(true)
      setError('')

      const workspace = await getClaimsWorkspace()

      setClaims(workspace.claims)
      setStats(workspace.statistics)
      setPatients(workspace.patients)
      setDrugs(workspace.drugs)
    } catch (loadError) {
      console.error('Error loading claims:', loadError)
      setError(loadError.message || 'Unable to load claims.')
    } finally {
      setLoading(false)
    }
  }

  const selectedPatient = useMemo(
    () => patients.find((patient) => patient.id === formData.patientId),
    [patients, formData.patientId]
  )

  const filteredPatientsForClaim = useMemo(
    () =>
      patients.filter((patient) =>
        matchesSearch(
          [
            patient.full_name,
            patient.phone,
            patient.email,
            getPatientInsuranceProvider(patient),
            getPatientInsuranceId(patient),
            patient.nhis_member_no,
            patient.nhis_hin,
          ],
          patientLookupTerm
        )
      ),
    [patients, patientLookupTerm]
  )

  const visiblePatientMatches = useMemo(
    () => (patientLookupTerm.trim() ? filteredPatientsForClaim.slice(0, 8) : []),
    [patientLookupTerm, filteredPatientsForClaim]
  )

  const claimTotal = useMemo(
    () => claimItems.reduce((sum, item) => sum + item.price * item.quantity, 0),
    [claimItems]
  )

  const filteredDrugsForClaim = useMemo(
    () =>
      drugs.filter((drug) =>
        matchesSearch(
          [
            drug.name,
            drug.generic_name,
            drug.brand,
            drug.batch_number,
            drug.barcode,
            drug.code,
            drug.sku,
            drug.price,
          ],
          drugLookupTerm
        )
      ),
    [drugs, drugLookupTerm]
  )

  const visibleDrugMatches = useMemo(
    () => (drugLookupTerm.trim() ? filteredDrugsForClaim.slice(0, 8) : []),
    [drugLookupTerm, filteredDrugsForClaim]
  )

  const selectedDrugForClaim = useMemo(
    () => drugs.find((drug) => drug.id === selectedDrugId),
    [drugs, selectedDrugId]
  )

  const selectDrugForClaim = (drug) => {
    setSelectedDrugId(drug.id)
    setDrugLookupTerm(drug.name)
  }

  const selectPatientForClaim = (patientId) => {
    const nextPatient = patients.find((patient) => patient.id === patientId)
    setFormData((current) => ({
      ...current,
      patientId,
      patientName: nextPatient?.full_name || '',
      insuranceProvider: nextPatient ? getPatientInsuranceProvider(nextPatient) : '',
      insuranceId: nextPatient ? getPatientInsuranceId(nextPatient) : '',
    }))
    setPatientLookupTerm(nextPatient?.full_name || '')
  }

  const resetClaimForm = () => {
    setFormData({ ...blankForm, serviceDate: formatAppDateKey() })
    setClaimItems([])
    setSelectedDrugId('')
    setSelectedQty('1')
    setDrugLookupTerm('')
    setPatientLookupTerm('')
    setEditingClaim(null)
  }

  const openNewClaimModal = () => {
    resetClaimForm()
    setShowNewClaimModal(true)
  }

  const closeClaimModal = () => {
    setShowNewClaimModal(false)
    resetClaimForm()
  }

  const openEditClaimModal = (claim) => {
    const claimPatientName = claim.patient_name || claim.patients?.full_name || ''

    setEditingClaim(claim)
    setFormData({
      patientId: claim.patient_id || '',
      patientName: claimPatientName,
      insuranceProvider: claim.insurance_provider || '',
      insuranceId: claim.insurance_id || '',
      serviceDate: claim.service_date || formatAppDateKey(),
      notes: claim.notes || '',
    })
    setPatientLookupTerm(claimPatientName)
    setClaimItems(
      (claim.claim_items || []).map((item) => ({
        drugId: item.drug_id || item.id,
        name: item.drug_name,
        quantity: Number.parseFloat(item.quantity || 0),
        price: Number.parseFloat(item.unit_price || item.price || 0),
      }))
    )
    setSelectedDrugId('')
    setSelectedQty('1')
    setDrugLookupTerm('')
    setShowNewClaimModal(true)
  }

  const addClaimItem = () => {
    const drug = drugs.find((row) => row.id === selectedDrugId)
    const qty = Number.parseFloat(selectedQty)

    if (!drug || !Number.isFinite(qty) || qty <= 0) {
      return
    }

    setClaimItems((current) => {
      const existing = current.find((item) => item.drugId === drug.id)
      if (existing) {
        return current.map((item) =>
          item.drugId === drug.id ? { ...item, quantity: item.quantity + qty } : item
        )
      }

      return [
        ...current,
        {
          drugId: drug.id,
          name: drug.name,
          quantity: qty,
          price: Number.parseFloat(drug.price),
        },
      ]
    })

    setSelectedDrugId('')
    setSelectedQty('1')
    setDrugLookupTerm('')
  }

  const removeClaimItem = (drugId) => {
    setClaimItems((current) => current.filter((item) => item.drugId !== drugId))
  }

  const handleSubmit = async (event) => {
    event.preventDefault()

    const patientId = selectedPatient?.id || formData.patientId || null
    const patientName = selectedPatient?.full_name || formData.patientName || patientLookupTerm.trim()

    if (!patientName) {
      setError('Select a patient before submitting a claim.')
      return
    }

    if (!claimItems.length) {
      setError('Add at least one drug item to submit a claim.')
      return
    }

    try {
      setSubmitting(true)
      setError('')

      const payload = {
        patientId,
        patientName,
        insuranceProvider:
          formData.insuranceProvider || selectedPatient?.insurance_provider || '',
        insuranceId: formData.insuranceId || selectedPatient?.insurance_id || '',
        serviceDate: formData.serviceDate,
        notes: formData.notes,
        items: claimItems,
        submittedBy: user?.id || null,
        branchId: profile?.branch_id || branch?.id || null,
      }

      if (editingClaim) {
        await updateClaim(editingClaim.id, payload)
        notify(`Claim ${editingClaim.claim_number} corrected.`, 'success')
      } else {
        await createClaim(payload)
        notify('Claim submitted for review.', 'success')
      }

      closeClaimModal()
      await loadClaims()
      dispatchHealthflowDataChanged()
    } catch (submitError) {
      console.error('Error saving claim:', submitError)
      setError(submitError.message || 'Unable to save claim.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleApprove = async (claim) => {
    const amountText = await requestAppPrompt({
      title: "Record the insurer's approval",
      label: 'Amount approved by the insurer (GHS)',
      defaultValue: Number(claim.total_amount || 0).toFixed(2),
      required: true,
      details: [
        { label: 'Claim', value: claim.claim_number },
        { label: 'Patient', value: claim.patient_name },
        { label: 'Provider', value: claim.insurance_provider },
        { label: 'Amount claimed', value: `GHS ${Number(claim.total_amount || 0).toFixed(2)}` },
      ],
      warning: 'Enter a lower amount if the insurer approved only part of the claim. Approval makes it available for receivables processing.',
      confirmText: 'Approve',
    })
    if (amountText === null) return
    const approvedAmount = Number.parseFloat(String(amountText).replace(/,/g, ''))
    if (!Number.isFinite(approvedAmount) || approvedAmount <= 0 || approvedAmount > Number(claim.total_amount || 0) + 0.004) {
      setError('Enter an approved amount more than 0 and not more than the amount claimed.')
      return
    }
    try {
      await approveClaim(claim.id, approvedAmount)
      notify(`Claim ${claim.claim_number} approved for GHS ${approvedAmount.toFixed(2)}.`, 'success')
      await loadClaims()
      dispatchHealthflowDataChanged()
    } catch (actionError) {
      setError(actionError.message || 'Unable to approve claim.')
    }
  }

  const openRejectModal = (claim) => {
    setClaimToReject(claim)
    setRejectionReason('')
  }

  const handleReject = async () => {
    if (!claimToReject) {
      return
    }

    if (!rejectionReason.trim()) {
      notify('Rejection reason is required.', 'warning')
      return
    }

    if (!(await confirmAction({
      title: 'Reject this insurance claim?',
      details: [
        { label: 'Claim', value: claimToReject.claim_number },
        { label: 'Patient', value: claimToReject.patient_name },
        { label: 'Reason', value: rejectionReason.trim() },
      ],
      warning: 'The rejection and reason will be recorded in the claim history.',
      confirmText: 'reject this claim',
    }))) return

    try {
      await rejectClaim(claimToReject.id, rejectionReason.trim())
      notify(`Claim ${claimToReject.claim_number} rejected.`, 'info')
      setClaimToReject(null)
      setRejectionReason('')
      await loadClaims()
      dispatchHealthflowDataChanged()
    } catch (actionError) {
      setError(actionError.message || 'Unable to reject claim.')
    }
  }

  const downloadClaimCsv = (claim) => {
    const itemSummary =
      claim.claim_items?.map((item) => `${item.drug_name} x${item.quantity}`).join(' | ') ||
      'No claim items recorded'

    const rows = [
      ['Claim Number', claim.claim_number],
      ['Patient', claim.patient_name],
      ['Insurance Provider', claim.insurance_provider],
      ['Insurance ID', claim.insurance_id],
      ['Service Date', claim.service_date],
      ['Status', claim.claim_status],
      ['Total Amount', Number.parseFloat(claim.total_amount || 0).toFixed(2)],
      ['Items', itemSummary],
      ['Notes', claim.notes || ''],
    ]

    const csv = rows
      .map(([label, value]) => `"${label}","${String(value ?? '').replace(/"/g, '""')}"`)
      .join('\n')

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${claim.claim_number}.csv`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
  }

  const handleExport = (claim) => {
    try {
      downloadClaimCsv(claim)
      notify(`Claim ${claim.claim_number} exported successfully.`, 'success')
    } catch (exportError) {
      console.error('Unable to export claim:', exportError)
      notify('Unable to export this claim right now.', 'error')
    }
  }

  const filteredClaims = useMemo(() => {
    const tabbedClaims =
      activeTab === 'all'
        ? claims
        : claims.filter((claim) => claim.claim_status === activeTab)

    return tabbedClaims.filter((claim) =>
      matchesSearch(
        [
          claim.claim_number,
          claim.patient_name,
          claim.insurance_provider,
          claim.insurance_id,
          claim.patients?.phone,
        ],
        claimSearchTerm
      )
    )
  }, [claims, activeTab, claimSearchTerm])

  const getStatusClass = (status) => {
    const classes = {
      approved: 'status-approved',
      pending: 'status-pending',
      rejected: 'status-rejected',
      processing: 'status-processing',
      cancelled: 'status-cancelled',
    }

    return classes[status] || 'status-pending'
  }

  if (loading) {
    return (
      <div className="claims-page">
        <div className="page-header">
          <h1>Loading Claims...</h1>
        </div>
      </div>
    )
  }

  return (
    <UpgradeGate locked={!canUseClaims || !tierLimits.hasClaims} feature="Insurance Claims" requiredTier="module">
    <div className="claims-page">
      <div className="page-header">
        <div>
          <h1>Insurance Claims</h1>
          <p>
            Every insurance claim and the insurer&apos;s decision. Private insurance visits are billed and submitted from{' '}
            <Link to="/insurance-billing">Insurance Billing</Link>.
          </p>
        </div>
        <button className="btn btn-primary" onClick={openNewClaimModal}>
          <Plus size={20} />
          New Claim
        </button>
      </div>

      {error && <div className="claims-alert">{error}</div>}

      <div className="claims-stats">
        <div className="stat-box">
          <span className="stat-label">Total Claims</span>
          <span className="stat-value">{stats.total}</span>
        </div>
        <div className="stat-box approved">
          <span className="stat-label">Approved</span>
          <span className="stat-value">{stats.approved}</span>
        </div>
        <div className="stat-box pending">
          <span className="stat-label">Pending</span>
          <span className="stat-value">{stats.pending}</span>
        </div>
        <div className="stat-box rejected">
          <span className="stat-label">Rejected</span>
          <span className="stat-value">{stats.rejected}</span>
        </div>
      </div>

      <div className="claims-tabs">
        {validClaimTabs.map((tab) => (
          <button
            key={tab}
            type="button"
            className={`tab-btn ${activeTab === tab ? 'active' : ''}`}
            onClick={() => setTabAndRoute(tab)}
          >
            {tab.charAt(0).toUpperCase() + tab.slice(1)}
            <span className="tab-count">{tab === 'all' ? stats.total : stats[tab] || 0}</span>
          </button>
        ))}
      </div>

      <label className="claims-search">
        <Search size={18} />
        <input
          type="search"
          placeholder="Search claims by patient, phone, insurer, claim no., or insurance no."
          value={claimSearchTerm}
          onChange={(event) => setClaimSearchTerm(event.target.value)}
        />
      </label>

      <div className="table-container">
        <table className="claims-table">
          <thead>
            <tr>
              <th>Claim ID</th>
              <th>Patient</th>
              <th>Insurance</th>
              <th>Amount (GHS)</th>
              <th>Service Date</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filteredClaims.length === 0 ? (
              <tr>
                <td colSpan="7" style={{ textAlign: 'center', padding: '2rem' }}>
                  No claims found for this filter.
                </td>
              </tr>
            ) : (
              filteredClaims.map((claim) => (
                <tr key={claim.id}>
                  <td className="claim-id">{claim.claim_number}</td>
                  <td>{claim.patient_name}</td>
                  <td>
                    {claim.insurance_provider}
                    <span className="claim-insurance-id">{claim.insurance_id}</span>
                  </td>
                  <td className="amount-cell">
                    GHS {Number.parseFloat(claim.total_amount || 0).toFixed(2)}
                  </td>
                  <td>{formatAppDate(claim.service_date)}</td>
                  <td>
                    <span className={`status-badge ${getStatusClass(claim.claim_status)}`}>
                      {claim.claim_status}
                    </span>
                    {claim.sale_refunded_at && (
                      <span className="claim-insurance-id">
                        {claim.claim_status === 'cancelled' ? 'Sale refunded' : 'Sale refunded: tell the insurer'}
                      </span>
                    )}
                    {claim.claim_status === 'pending' && BILLING_STAGE_LABELS[claim.billing_stage] && (
                      <span className="claim-insurance-id">{BILLING_STAGE_LABELS[claim.billing_stage]}</span>
                    )}
                    {claim.claim_status === 'approved' && claim.approval_amount != null &&
                      Number(claim.approval_amount) < Number(claim.total_amount) - 0.004 && (
                      <span className="claim-insurance-id">Approved GHS {Number(claim.approval_amount).toFixed(2)}</span>
                    )}
                  </td>
                  <td>
                    <div className="action-buttons">
                      <button
                        type="button"
                        className="icon-btn"
                        title="View Notes"
                        onClick={() =>
                          notify(claim.notes || 'No notes recorded for this claim.', 'info')
                        }
                      >
                        <Eye size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Export"
                        onClick={() => handleExport(claim)}
                      >
                        <Download size={16} />
                      </button>
                      {canProcess && canCorrectClaim(claim) && (
                        <button
                          type="button"
                          className="icon-btn edit"
                          title="Edit corrections"
                          onClick={() => openEditClaimModal(claim)}
                        >
                          <Pencil size={16} />
                        </button>
                      )}
                      {canProcess && canDecideClaim(claim) && (
                        <>
                          <button
                            type="button"
                            className="icon-btn success"
                            title="Approve"
                            onClick={() => handleApprove(claim)}
                          >
                            <CheckCircle2 size={16} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn danger"
                            title="Reject"
                            onClick={() => openRejectModal(claim)}
                          >
                            <XCircle size={16} />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {showNewClaimModal && (
        <div className="modal-overlay" onClick={closeClaimModal}>
          <div className="modal-content" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <h2>{editingClaim ? `Edit Claim ${editingClaim.claim_number}` : 'Submit New Claim'}</h2>
              <button className="close-btn" onClick={closeClaimModal}>
                x
              </button>
            </div>
            <form className="claim-form" onSubmit={handleSubmit}>
              <div className="form-row">
                <div className="form-group">
                  <label>Patient *</label>
                  <label className="claim-patient-search">
                    <Search size={16} />
                    <input
                      type="search"
                      placeholder="Find by name, phone, insurer, or insurance no."
                      value={patientLookupTerm}
                      onChange={(event) => {
                        setPatientLookupTerm(event.target.value)
                      }}
                    />
                  </label>
                  {visiblePatientMatches.length > 0 && (
                    <div className="claim-patient-results">
                      {visiblePatientMatches.map((patient) => {
                        const insuranceId = getPatientInsuranceId(patient)
                        const insuranceProvider = getPatientInsuranceProvider(patient)

                        return (
                          <button
                            key={patient.id}
                            type="button"
                            className="claim-patient-result"
                            onClick={() => selectPatientForClaim(patient.id)}
                          >
                            <span>
                              <strong>{patient.full_name}</strong>
                              <small>
                                {patient.phone || 'No phone'}
                                {insuranceProvider ? ` / ${insuranceProvider}` : ''}
                                {insuranceId ? ` / ${insuranceId}` : ''}
                              </small>
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                  {patientLookupTerm.trim() && filteredPatientsForClaim.length === 0 && (
                    <div className="claim-patient-empty">No matching patients found.</div>
                  )}
                  <select
                    required
                    value={formData.patientId}
                    onChange={(event) => selectPatientForClaim(event.target.value)}
                  >
                    <option value="">Select patient</option>
                    {formData.patientId &&
                      formData.patientName &&
                      !filteredPatientsForClaim.some((patient) => patient.id === formData.patientId) && (
                        <option value={formData.patientId}>{formData.patientName}</option>
                      )}
                    {filteredPatientsForClaim.map((patient) => (
                      <option key={patient.id} value={patient.id}>
                        {patient.full_name} ({patient.phone || 'No phone'})
                        {getPatientInsuranceId(patient)
                          ? ` - ${getPatientInsuranceId(patient)}`
                          : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label>Date of Service *</label>
                  <input
                    type="date"
                    required
                    value={formData.serviceDate}
                    onChange={(event) =>
                      setFormData({ ...formData, serviceDate: event.target.value })
                    }
                  />
                </div>
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>Insurance Provider *</label>
                  <select
                    required
                    value={formData.insuranceProvider}
                    onChange={(event) =>
                      setFormData({ ...formData, insuranceProvider: event.target.value })
                    }
                  >
                    <option value="">Select insurance provider</option>
                    {getInsuranceProviderOptions(formData.insuranceProvider, configuredInsurerNames).map((provider) => (
                      <option key={provider} value={provider}>
                        {provider}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label>Insurance ID *</label>
                  <input
                    type="text"
                    required
                    value={formData.insuranceId}
                    onChange={(event) =>
                      setFormData({ ...formData, insuranceId: event.target.value })
                    }
                  />
                </div>
              </div>

              <div className="claim-items-box">
                <h4>Claim Items</h4>
                <label className="claim-drug-search">
                  <Search size={16} />
                  <input
                    type="search"
                    placeholder="Search drugs by name, batch, barcode, code, or price"
                    value={drugLookupTerm}
                    onChange={(event) => {
                      setDrugLookupTerm(event.target.value)
                      setSelectedDrugId('')
                    }}
                  />
                </label>
                {visibleDrugMatches.length > 0 && !selectedDrugId && (
                  <div className="claim-drug-results">
                    {visibleDrugMatches.map((drug) => (
                      <button
                        key={drug.id}
                        type="button"
                        className="claim-drug-result"
                        onClick={() => selectDrugForClaim(drug)}
                      >
                        <span>
                          <strong>{drug.name}</strong>
                          <small>
                            {drug.batch_number ? `Batch ${drug.batch_number}` : 'No batch'}
                            {drug.barcode ? ` / ${drug.barcode}` : ''}
                          </small>
                        </span>
                        <b>GHS {Number.parseFloat(drug.price || 0).toFixed(2)}</b>
                      </button>
                    ))}
                  </div>
                )}
                {drugLookupTerm.trim() && filteredDrugsForClaim.length === 0 && (
                  <div className="claim-drug-empty">No matching drugs found.</div>
                )}
                <div className="item-inputs">
                  <select
                    value={selectedDrugId}
                    onChange={(event) => {
                      const nextDrug = drugs.find((drug) => drug.id === event.target.value)
                      setSelectedDrugId(event.target.value)
                      setDrugLookupTerm(nextDrug?.name || '')
                    }}
                  >
                    <option value="">
                      {filteredDrugsForClaim.length ? 'Select drug' : 'No matching drugs'}
                    </option>
                    {filteredDrugsForClaim.map((drug) => (
                      <option key={drug.id} value={drug.id}>
                        {drug.name} - GHS {Number.parseFloat(drug.price || 0).toFixed(2)}
                        {drug.batch_number ? ` - Batch ${drug.batch_number}` : ''}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={selectedQty}
                    onChange={(event) => setSelectedQty(event.target.value)}
                  />
                  <button type="button" className="btn btn-outline" onClick={addClaimItem}>
                    Add Item
                  </button>
                </div>
                {selectedDrugForClaim && (
                  <div className="claim-selected-drug">
                    Selected: <strong>{selectedDrugForClaim.name}</strong>
                  </div>
                )}

                <div className="claim-item-list">
                  {claimItems.map((item, index) => (
                    <div key={`${item.drugId || item.name}-${index}`} className="claim-item-row">
                      <span>{item.name}</span>
                      <span>
                        {item.quantity} x GHS {item.price.toFixed(2)} = GHS{' '}
                        {(item.quantity * item.price).toFixed(2)}
                      </span>
                      <button
                        type="button"
                        className="icon-btn danger"
                        onClick={() => removeClaimItem(item.drugId)}
                      >
                        <XCircle size={14} />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="claim-total">Total Claim: GHS {claimTotal.toFixed(2)}</div>
              </div>

              <div className="form-group">
                <label>Additional Notes</label>
                <textarea
                  rows="2"
                  value={formData.notes}
                  onChange={(event) =>
                    setFormData({ ...formData, notes: event.target.value })
                  }
                />
              </div>

              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={closeClaimModal}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  {submitting
                    ? editingClaim
                      ? 'Saving...'
                      : 'Submitting...'
                    : editingClaim
                      ? 'Save Corrections'
                      : 'Submit Claim'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {claimToReject && (
        <div className="modal-overlay" onClick={() => setClaimToReject(null)}>
          <div className="modal-content reject-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <h2>Reject Claim {claimToReject.claim_number}</h2>
              <button className="close-btn" onClick={() => setClaimToReject(null)}>
                x
              </button>
            </div>
            <div className="claim-form">
              <div className="form-group">
                <label>Reason for rejection *</label>
                <textarea
                  rows="3"
                  value={rejectionReason}
                  onChange={(event) => setRejectionReason(event.target.value)}
                  placeholder="Provide a clear reason for rejection"
                />
              </div>
              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setClaimToReject(null)}
                >
                  Cancel
                </button>
                <button type="button" className="btn btn-primary" onClick={handleReject}>
                  Confirm Rejection
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
    </UpgradeGate>
  )
}

export default Claims
