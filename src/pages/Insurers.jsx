import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Pencil, Plus, Search, Trash2, Upload } from 'lucide-react'
import { readSheet } from 'read-excel-file/browser'
import writeExcelFile from 'write-excel-file/browser'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import {
  deleteInsuranceProviderPrice,
  getInsuranceProviders,
  saveInsuranceProvider,
  saveInsuranceProviderPrices,
} from '../services/insuranceService'
import { getAllDrugs } from '../services/drugService'
import { INSURANCE_PROVIDERS } from '../utils/insuranceProviders'
import {
  PRICE_IMPORT_MAX_FILE_BYTES,
  parseCsvRows,
  parseInsurerPriceRows,
} from '../utils/insurerPriceImport'
import { formatMoney } from '../utils/insuranceBillSummary'
import { normalizeMedicineKey } from '../utils/privateInsurancePricing'
import { confirmAction } from '../utils/actionConfirmation'
import './InsuranceBilling.css'

const blankProviderForm = { id: '', name: '', perVisitLimit: '', maxVisitsPerMonth: '', isActive: true, notes: '' }
const STANDARD_INSURERS = INSURANCE_PROVIDERS.filter((name) => name !== 'NHIS')
const knownInsurerId = (name) => `standard:${normalizeMedicineKey(name)}`

const readPriceFile = async (file) => {
  if (!file) throw new Error('Choose a file to import.')
  if (file.size > PRICE_IMPORT_MAX_FILE_BYTES) throw new Error('The file is too large. Use a file smaller than 5 MB.')
  if (/\.xlsx?$/i.test(file.name)) {
    try {
      return await readSheet(file)
    } catch (error) {
      throw new Error(`Could not read this Excel file: ${error.message || error}`)
    }
  }
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') return parseCsvRows(await file.text())
  throw new Error('Upload a .xlsx or .csv file.')
}

const Insurers = () => {
  const { organization } = useAuth()
  const { notify } = useNotification()
  const [providers, setProviders] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [providerForm, setProviderForm] = useState(null)
  const [priceSearch, setPriceSearch] = useState('')
  const [newPrice, setNewPrice] = useState({ medicineName: '', price: '' })
  const [medicineNames, setMedicineNames] = useState([])
  const [pendingImport, setPendingImport] = useState(null)
  const [listSearch, setListSearch] = useState('')
  const fileInputRef = useRef(null)

  const load = async (keepSelection = true) => {
    setLoading(true)
    setError('')
    try {
      const result = await getInsuranceProviders({ organizationId: organization?.id })
      setProviders(result.providers)
      setSelectedId((current) => {
        if (keepSelection && result.providers.some((provider) => provider.id === current)) return current
        return result.providers[0]?.id || knownInsurerId(STANDARD_INSURERS[0])
      })
      if (result.fromCache) setError('Showing the copy saved on this computer because HealthFlow Cloud could not be reached. Changes need the internet.')
    } catch (loadError) {
      setError(loadError.message || 'Unable to load insurers.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(false)
    getAllDrugs()
      .then((drugs) => {
        const names = new Map()
        for (const drug of drugs || []) {
          const name = String(drug?.name || '').trim()
          if (name) names.set(normalizeMedicineKey(name), name)
        }
        setMedicineNames([...names.values()].sort((a, b) => a.localeCompare(b)))
      })
      .catch(() => setMedicineNames([]))
  }, [organization?.id])

  // Every insurer the pharmacy can pick at the till: the ones set up here, then HealthFlow's standard list.
  // A standard insurer that is not set up yet is shown so staff can set its limit or prices without retyping it.
  const insurerList = useMemo(() => {
    const setUp = new Set(providers.map((provider) => normalizeMedicineKey(provider.name)))
    const known = STANDARD_INSURERS
      .filter((name) => !setUp.has(normalizeMedicineKey(name)))
      .map((name) => ({ id: knownInsurerId(name), name, notSetUp: true, prices: [] }))
    return [...providers, ...known]
  }, [providers])
  const visibleInsurers = useMemo(() => {
    const term = normalizeMedicineKey(listSearch)
    return insurerList.filter((insurer) => !term || normalizeMedicineKey(insurer.name).includes(term))
  }, [insurerList, listSearch])

  const selected = insurerList.find((provider) => provider.id === selectedId) || null
  const prices = useMemo(() => {
    const term = normalizeMedicineKey(priceSearch)
    return [...(selected?.prices || [])]
      .sort((a, b) => String(a.medicine_name).localeCompare(String(b.medicine_name)))
      .filter((row) => !term || normalizeMedicineKey(row.medicine_name).includes(term))
  }, [selected, priceSearch])

  const suggestedNames = useMemo(() => {
    const existing = new Set(providers.map((provider) => normalizeMedicineKey(provider.name)))
    return STANDARD_INSURERS.filter((name) => !existing.has(normalizeMedicineKey(name)))
  }, [providers])

  const openProviderForm = (provider = null) => {
    if (provider?.notSetUp) {
      setProviderForm({ ...blankProviderForm, name: provider.name })
      return
    }
    setProviderForm(provider
      ? {
          id: provider.id,
          name: provider.name,
          perVisitLimit: provider.per_visit_limit ?? '',
          maxVisitsPerMonth: provider.max_visits_per_month ?? '',
          isActive: provider.is_active !== false,
          notes: provider.notes || '',
        }
      : { ...blankProviderForm })
  }

  const submitProvider = async (event) => {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      const saved = await saveInsuranceProvider({
        id: providerForm.id || undefined,
        name: providerForm.name,
        perVisitLimit: providerForm.perVisitLimit === '' ? null : providerForm.perVisitLimit,
        maxVisitsPerMonth: providerForm.maxVisitsPerMonth === '' ? null : providerForm.maxVisitsPerMonth,
        isActive: providerForm.isActive,
        notes: providerForm.notes,
      })
      notify(providerForm.id ? 'Insurer updated.' : 'Insurer added.', 'success')
      setProviderForm(null)
      await load()
      if (saved?.id) setSelectedId(saved.id)
    } catch (saveError) {
      setError(saveError.message || 'Unable to save the insurer.')
    } finally {
      setSaving(false)
    }
  }

  const addPrice = async (event) => {
    event.preventDefault()
    if (!selected || selected.notSetUp) return
    setSaving(true)
    setError('')
    try {
      await saveInsuranceProviderPrices({
        providerId: selected.id,
        prices: [{ medicineName: newPrice.medicineName, price: newPrice.price }],
      })
      setNewPrice({ medicineName: '', price: '' })
      notify('Price saved.', 'success')
      await load()
    } catch (saveError) {
      setError(saveError.message || 'Unable to save the price.')
    } finally {
      setSaving(false)
    }
  }

  const removePrice = async (row) => {
    if (!(await confirmAction({
      title: 'Remove this insurer price?',
      details: [
        { label: 'Insurer', value: selected?.name },
        { label: 'Medicine', value: row.medicine_name },
        { label: 'Price', value: formatMoney(row.price) },
      ],
      warning: 'The till will charge the insurer the normal selling price for this medicine from now on.',
      confirmText: 'remove this price',
    }))) return
    setSaving(true)
    try {
      await deleteInsuranceProviderPrice({ providerId: selected.id, priceId: row.id, medicineName: row.medicine_name })
      notify('Price removed.', 'info')
      await load()
    } catch (removeError) {
      setError(removeError.message || 'Unable to remove the price.')
    } finally {
      setSaving(false)
    }
  }

  const chooseImportFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    try {
      const rows = await readPriceFile(file)
      const parsed = parseInsurerPriceRows(rows)
      setPendingImport({ fileName: file.name, ...parsed, replace: false })
    } catch (importError) {
      setError(importError.message || 'Unable to read the price list.')
    }
  }

  const confirmImport = async () => {
    if (!selected || !pendingImport) return
    if (pendingImport.replace && !(await confirmAction({
      title: 'Replace the whole price list?',
      details: [
        { label: 'Insurer', value: selected.name },
        { label: 'Current prices', value: String(selected.prices?.length || 0) },
        { label: 'New prices', value: String(pendingImport.prices.length) },
      ],
      warning: 'Medicines not in the new file lose their insurer price and go back to the normal selling price.',
      confirmText: 'replace the price list',
    }))) return
    setSaving(true)
    setError('')
    try {
      const result = await saveInsuranceProviderPrices({
        providerId: selected.id,
        prices: pendingImport.prices,
        replace: pendingImport.replace,
      })
      notify(`${result?.saved ?? pendingImport.prices.length} prices saved for ${selected.name}.`, 'success')
      setPendingImport(null)
      await load()
    } catch (importError) {
      setError(importError.message || 'Unable to save the price list.')
    } finally {
      setSaving(false)
    }
  }

  const downloadTemplate = async () => {
    await writeExcelFile([
      [{ value: 'Medicine', fontWeight: 'bold' }, { value: 'Price', fontWeight: 'bold' }],
      [{ value: 'Amoxicillin 500mg capsules' }, { value: 35, type: Number }],
      [{ value: 'Paracetamol 500mg tablets' }, { value: 2.5, type: Number }],
    ], { columns: [{ width: 40 }, { width: 12 }] }).toFile('insurer_price_list_template.xlsx')
  }

  return (
    <div className="insurance-page">
      <div className="page-header">
        <div>
          <h1>Insurers</h1>
          <p>Private insurers this pharmacy serves, their per-visit limits and agreed medicine prices.</p>
        </div>
        <button className="btn btn-primary" type="button" onClick={() => openProviderForm()}>
          <Plus size={18} /> Add insurer
        </button>
      </div>

      <div className="insurance-note">
        At the till, the patient is billed the normal selling price. The insurer covers its agreed price where one is
        listed here, otherwise the normal price, and the patient pays any difference. If the insurer has a per-visit
        limit, the insurer pays up to the limit and the patient pays the rest. Insurers that are not set up are covered
        at normal prices with no limit. Pick an insurer below to set its limit or prices.
      </div>

      {error && <div className="insurance-alert">{error}</div>}

      {loading ? (
        <div className="insurance-empty">Loading insurers…</div>
      ) : (
        <div className="insurance-split">
          <div className="insurance-list-column">
            <label className="insurance-list-search">
              <span className="sr-only">Find an insurer</span>
              <Search size={15} aria-hidden="true" />
              <input type="search" value={listSearch} onChange={(event) => setListSearch(event.target.value)} placeholder="Find an insurer" />
            </label>
            <div className="insurance-list" role="list">
              {visibleInsurers.length === 0 && (
                <p className="muted">No insurer matches. Use <strong>Add insurer</strong> to add it.</p>
              )}
              {visibleInsurers.map((provider) => (
                <button
                  key={provider.id}
                  type="button"
                  role="listitem"
                  className={provider.id === selectedId ? 'active' : ''}
                  onClick={() => setSelectedId(provider.id)}
                >
                  <strong>{provider.name}</strong>
                  <span className="muted">
                    {provider.notSetUp
                      ? 'Not set up: normal prices, no limit'
                      : (
                        <>
                          {provider.per_visit_limit ? `Limit ${formatMoney(provider.per_visit_limit)} per visit` : 'No visit limit'}{provider.max_visits_per_month ? `, ${provider.max_visits_per_month} visit${provider.max_visits_per_month === 1 ? '' : 's'}/month` : ''}
                          {' · '}
                          {provider.prices?.length ? `${provider.prices.length} prices` : 'Normal prices'}
                        </>
                      )}
                  </span>
                  {provider.is_active === false && <span className="insurance-badge inactive">Switched off</span>}
                </button>
              ))}
            </div>
          </div>

          {selected?.notSetUp && (
            <div className="insurance-panel">
              <h2>{selected.name}</h2>
              <p className="muted">
                Not set up yet. At the till this insurer covers the normal selling price, with no per-visit limit.
              </p>
              <p>Set it up to give it a per-visit limit or its own medicine prices.</p>
              <div>
                <button className="btn btn-primary" type="button" onClick={() => openProviderForm(selected)}>
                  <Pencil size={16} /> Set up {selected.name}
                </button>
              </div>
            </div>
          )}

          {selected && !selected.notSetUp && (
            <div className="insurance-panel">
              <div className="page-header">
                <div>
                  <h2>{selected.name}</h2>
                  <p className="muted">
                    {selected.per_visit_limit ? `Pays up to ${formatMoney(selected.per_visit_limit)} per visit.` : 'No per-visit limit.'}{' '}
                    {selected.max_visits_per_month ? `Allows ${selected.max_visits_per_month} visit${selected.max_visits_per_month === 1 ? '' : 's'} a month.` : 'No monthly visit limit.'}
                    {selected.is_active === false ? ' Switched off: the till treats it as not set up.' : ''}
                  </p>
                </div>
                <div className="header-actions">
                  <button className="btn btn-outline" type="button" onClick={() => openProviderForm(selected)}>
                    <Pencil size={16} /> Edit insurer
                  </button>
                </div>
              </div>

              <h3>Agreed medicine prices</h3>
              <p className="muted">
                Only medicines listed here use the insurer&apos;s price. Leave the list empty if the insurer pays normal prices.
              </p>

              <div className="header-actions">
                <button className="btn btn-outline" type="button" onClick={() => fileInputRef.current?.click()} disabled={saving}>
                  <Upload size={16} /> Import from Excel or CSV
                </button>
                <button className="btn btn-outline" type="button" onClick={() => void downloadTemplate()}>
                  <Download size={16} /> Download template
                </button>
                <input ref={fileInputRef} type="file" accept=".xlsx,.csv,text/csv" hidden onChange={chooseImportFile} />
              </div>

              <form className="insurance-form" onSubmit={addPrice}>
                <label>
                  Medicine
                  <input
                    list="insurer-medicine-names"
                    value={newPrice.medicineName}
                    onChange={(event) => setNewPrice((current) => ({ ...current, medicineName: event.target.value }))}
                    placeholder="Start typing a medicine"
                    required
                  />
                </label>
                <label>
                  Insurer price (GHS)
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={newPrice.price}
                    onChange={(event) => setNewPrice((current) => ({ ...current, price: event.target.value }))}
                    required
                  />
                </label>
                <label>
                  &nbsp;
                  <button className="btn btn-primary" type="submit" disabled={saving}>
                    <Plus size={16} /> Add or update price
                  </button>
                </label>
                <datalist id="insurer-medicine-names">
                  {medicineNames.slice(0, 3000).map((name) => <option key={name} value={name} />)}
                </datalist>
              </form>

              <label className="insurance-filters">
                <span className="muted"><Search size={14} /> Search prices</span>
                <input type="search" value={priceSearch} onChange={(event) => setPriceSearch(event.target.value)} placeholder="Medicine name" />
              </label>

              <div className="insurance-table-wrap">
                <table className="insurance-table">
                  <thead>
                    <tr>
                      <th>Medicine</th>
                      <th className="num">Insurer price</th>
                      <th>Last changed</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {prices.length === 0 ? (
                      <tr><td colSpan="4" className="insurance-empty">
                        {selected.prices?.length ? 'No prices match your search.' : 'No agreed prices. This insurer pays normal selling prices.'}
                      </td></tr>
                    ) : prices.map((row) => (
                      <tr key={row.id}>
                        <td>{row.medicine_name}</td>
                        <td className="num">{formatMoney(row.price)}</td>
                        <td className="muted">{row.updated_at ? new Date(row.updated_at).toLocaleDateString() : ''}</td>
                        <td className="num">
                          <button type="button" className="btn btn-outline btn-sm" title="Remove price" onClick={() => void removePrice(row)} disabled={saving}>
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {providerForm && (
        <div className="modal-overlay" onClick={() => setProviderForm(null)}>
          <div className="modal-content" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <h2>{providerForm.id ? 'Edit insurer' : 'Add insurer'}</h2>
              <button className="close-btn" type="button" onClick={() => setProviderForm(null)}>x</button>
            </div>
            <form className="insurance-form" onSubmit={submitProvider}>
              <label className="wide">
                Insurer name
                <input
                  list="insurer-name-suggestions"
                  value={providerForm.name}
                  onChange={(event) => setProviderForm((current) => ({ ...current, name: event.target.value }))}
                  required
                  minLength={2}
                  maxLength={120}
                />
                <datalist id="insurer-name-suggestions">
                  {suggestedNames.map((name) => <option key={name} value={name} />)}
                </datalist>
                {providerForm.id && <span className="muted">Only capital letters and spacing can be changed, because patients and claims use this name.</span>}
              </label>
              <label>
                Per-visit limit (GHS)
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={providerForm.perVisitLimit}
                  onChange={(event) => setProviderForm((current) => ({ ...current, perVisitLimit: event.target.value }))}
                  placeholder="Leave empty if none"
                />
              </label>
              <label>
                Visits allowed per month
                <input
                  type="number"
                  min="1"
                  max="31"
                  step="1"
                  value={providerForm.maxVisitsPerMonth}
                  onChange={(event) => setProviderForm((current) => ({ ...current, maxVisitsPerMonth: event.target.value }))}
                  placeholder="Leave empty if none"
                />
                <span className="muted">For example 2 or 3. A patient already seen that many days this month is not covered again until next month.</span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={providerForm.isActive}
                  onChange={(event) => setProviderForm((current) => ({ ...current, isActive: event.target.checked }))}
                />
                In use
              </label>
              <label className="wide">
                Notes
                <textarea
                  rows={2}
                  value={providerForm.notes}
                  onChange={(event) => setProviderForm((current) => ({ ...current, notes: event.target.value }))}
                  placeholder="e.g. contact person, how they want bills sent"
                />
              </label>
              <div className="insurance-modal-actions wide">
                <button className="btn btn-outline" type="button" onClick={() => setProviderForm(null)}>Cancel</button>
                <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save insurer'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {pendingImport && selected && !selected.notSetUp && (
        <div className="modal-overlay" onClick={() => setPendingImport(null)}>
          <div className="modal-content" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <h2>Import prices for {selected.name}</h2>
              <button className="close-btn" type="button" onClick={() => setPendingImport(null)}>x</button>
            </div>
            <p>
              <strong>{pendingImport.prices.length}</strong> medicine prices found in {pendingImport.fileName}.
              {pendingImport.skipped.length > 0 && ` ${pendingImport.skipped.length} rows were skipped.`}
            </p>
            {pendingImport.skipped.length > 0 && (
              <div className="insurance-note warning">
                {pendingImport.skipped.slice(0, 8).map((row) => <div key={row.row}>Row {row.row}: {row.reason}</div>)}
                {pendingImport.skipped.length > 8 && <div>…and {pendingImport.skipped.length - 8} more</div>}
              </div>
            )}
            <div className="insurance-table-wrap" style={{ maxHeight: 240, overflowY: 'auto' }}>
              <table className="insurance-table">
                <thead><tr><th>Medicine</th><th className="num">Price</th></tr></thead>
                <tbody>
                  {pendingImport.prices.slice(0, 50).map((row) => (
                    <tr key={row.medicineName}><td>{row.medicineName}</td><td className="num">{formatMoney(row.price)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="insurance-form">
              <label className="check wide">
                <input type="radio" name="import-mode" checked={!pendingImport.replace} onChange={() => setPendingImport((current) => ({ ...current, replace: false }))} />
                Add to the current list (medicines already listed get the new price)
              </label>
              <label className="check wide">
                <input type="radio" name="import-mode" checked={pendingImport.replace} onChange={() => setPendingImport((current) => ({ ...current, replace: true }))} />
                Replace the whole list with this file
              </label>
            </div>
            <div className="insurance-modal-actions">
              <button className="btn btn-outline" type="button" onClick={() => setPendingImport(null)}>Cancel</button>
              <button className="btn btn-primary" type="button" onClick={() => void confirmImport()} disabled={saving}>
                {saving ? 'Saving…' : 'Save prices'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default Insurers
