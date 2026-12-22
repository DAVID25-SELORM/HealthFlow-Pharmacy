import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Inventory from './Inventory'

const mocks = vi.hoisted(() => ({
  addDrug: vi.fn(),
  calculateDrugStatus: vi.fn(),
  deleteDrug: vi.fn(),
  dispatchHealthflowDataChanged: vi.fn(),
  generateTemplate: vi.fn(),
  getAllDrugs: vi.fn(),
  getOpenOrderQuantitiesByDrug: vi.fn(),
  getPharmacySettings: vi.fn(),
  importDrugs: vi.fn(),
  isDefaultCatalogDrug: vi.fn(),
  isSupabaseConfigured: vi.fn(),
  getBranches: vi.fn(),
  navigate: vi.fn(),
  notify: vi.fn(),
  parseExcelFile: vi.fn(),
  provisionDefaultMedicationCatalog: vi.fn(),
  setSearchParams: vi.fn(),
  updateDrug: vi.fn(),
  useAuth: vi.fn(),
  useTenant: vi.fn(),
  validateImportData: vi.fn(),
}))

vi.mock('react-router-dom', () => ({
  useNavigate: () => mocks.navigate,
  useSearchParams: () => [new URLSearchParams(), mocks.setSearchParams],
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: mocks.useAuth,
}))

vi.mock('../context/NotificationContext', () => ({
  useNotification: () => ({ notify: mocks.notify }),
}))

vi.mock('../context/TenantContext', () => ({
  useTenant: mocks.useTenant,
}))

vi.mock('../lib/appEvents', () => ({
  dispatchHealthflowDataChanged: mocks.dispatchHealthflowDataChanged,
}))

vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: mocks.isSupabaseConfigured,
}))

vi.mock('../services/branchService', () => ({
  getBranches: mocks.getBranches,
}))

vi.mock('../services/drugImportService', () => ({
  generateTemplate: mocks.generateTemplate,
  importDrugs: mocks.importDrugs,
  parseExcelFile: mocks.parseExcelFile,
  validateImportData: mocks.validateImportData,
}))

vi.mock('../services/drugService', () => ({
  addDrug: mocks.addDrug,
  calculateDrugStatus: mocks.calculateDrugStatus,
  deleteDrug: mocks.deleteDrug,
  getAllDrugs: mocks.getAllDrugs,
  isDefaultCatalogDrug: mocks.isDefaultCatalogDrug,
  provisionDefaultMedicationCatalog: mocks.provisionDefaultMedicationCatalog,
  updateDrug: mocks.updateDrug,
}))

vi.mock('../services/settingsService', () => ({
  getPharmacySettings: mocks.getPharmacySettings,
}))

vi.mock('../services/purchasesApi', () => ({
  getOpenOrderQuantitiesByDrug: mocks.getOpenOrderQuantitiesByDrug,
}))

const getFieldAfterLabel = (labelText) => {
  const label = screen.getByText(labelText)
  return label.parentElement.querySelector('input')
}

describe('Inventory', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    mocks.useAuth.mockReturnValue({ role: 'admin', canAdjustStock: true })
    mocks.getBranches.mockResolvedValue([])
    mocks.useTenant.mockReturnValue({ tierLimits: { hasAdvancedInventory: true } })
    mocks.isSupabaseConfigured.mockReturnValue(true)
    mocks.getAllDrugs.mockResolvedValue([])
    mocks.getOpenOrderQuantitiesByDrug.mockResolvedValue(new Map())
    mocks.getPharmacySettings.mockResolvedValue({ default_markup_percent: 25 })
    mocks.provisionDefaultMedicationCatalog.mockResolvedValue({ inserted: 0, reactivated: 0, claimed: 0 })
    mocks.calculateDrugStatus.mockReturnValue({ class: 'good', label: 'Good Stock' })
    mocks.isDefaultCatalogDrug.mockReturnValue(false)
  })

  it('asks what to do with existing stock and imports into the selected branch', async () => {
    const rows = [{ name: 'Paracetamol', expiry_date: '2030-01-01', quantity: 10, price: 6 }]
    mocks.getBranches.mockResolvedValue([{ id: 'b2', name: 'Korle Bu', is_active: true }])
    mocks.useAuth.mockReturnValue({ role: 'admin', canAdjustStock: true, profile: { branch_id: 'b2' } })
    mocks.parseExcelFile.mockResolvedValue(rows)
    mocks.validateImportData.mockReturnValue({ validRows: rows, invalidRows: [], validCount: 1, invalidCount: 0, totalRows: 1 })
    mocks.importDrugs.mockResolvedValue({ created: [], reactivated: [], updated: rows, successful: rows, failed: [] })
    const { container } = render(<Inventory />)
    await screen.findByRole('option', { name: 'Korle Bu' })
    await waitFor(() => expect(screen.getByRole('combobox', { name: /branch stock/i })).toHaveValue('b2'))

    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: { files: [new File(['x'], 'stock.xlsx')] },
    })
    const importButton = await screen.findByRole('button', { name: 'Import 1 Drug(s)' })
    expect(importButton).toBeDisabled()
    expect(screen.getByRole('combobox', { name: /import into branch/i })).toHaveValue('b2')

    fireEvent.click(screen.getByRole('radio', { name: /add to current stock/i }))
    fireEvent.click(importButton)

    await waitFor(() =>
      expect(mocks.importDrugs).toHaveBeenCalledWith(rows, { branchId: 'b2', quantityMode: 'add', onProgress: expect.any(Function) })
    )
  })

  it('lets an admin with no branch pick the branch inside the import window', async () => {
    const rows = [{ name: 'Paracetamol', expiry_date: '2030-01-01', quantity: 10, price: 6 }]
    mocks.getBranches.mockResolvedValue([
      { id: 'b1', name: 'West Point', is_active: true },
      { id: 'b2', name: 'Korle Bu', is_active: true },
    ])
    mocks.parseExcelFile.mockResolvedValue(rows)
    mocks.validateImportData.mockReturnValue({ validRows: rows, invalidRows: [], validCount: 1, invalidCount: 0, totalRows: 1 })
    mocks.importDrugs.mockResolvedValue({ created: [], reactivated: [], updated: rows, successful: rows, failed: [] })
    const { container } = render(<Inventory />)
    await screen.findAllByRole('option', { name: 'Korle Bu' })

    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: { files: [new File(['x'], 'stock.xlsx')] },
    })
    const picker = await screen.findByRole('combobox', { name: /import into branch/i })
    expect(picker).not.toBeDisabled()
    fireEvent.change(picker, { target: { value: 'b2' } })
    fireEvent.click(screen.getByRole('radio', { name: /add to current stock/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 Drug(s)' }))

    await waitFor(() =>
      expect(mocks.importDrugs).toHaveBeenCalledWith(rows, { branchId: 'b2', quantityMode: 'add', onProgress: expect.any(Function) })
    )
  })

  it('lets an administrator whose profile carries a branch still choose any branch, but keeps other staff in their own', async () => {
    const rows = [{ name: 'Paracetamol', expiry_date: '2030-01-01', quantity: 10, price: 6 }]
    const branches = [
      { id: 'b1', name: 'West Point', is_active: true },
      { id: 'b2', name: 'Korle Bu', is_active: true },
    ]
    mocks.getBranches.mockResolvedValue(branches)
    mocks.parseExcelFile.mockResolvedValue(rows)
    mocks.validateImportData.mockReturnValue({ validRows: rows, invalidRows: [], validCount: 1, invalidCount: 0, totalRows: 1 })

    mocks.useAuth.mockReturnValue({ role: 'admin', canAdjustStock: true, profile: { branch_id: 'b2' } })
    const admin = render(<Inventory />)
    await screen.findAllByRole('option', { name: 'Korle Bu' })
    expect(screen.getByRole('combobox', { name: /branch stock/i })).not.toBeDisabled()
    fireEvent.change(admin.container.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'stock.xlsx')] } })
    expect(await screen.findByRole('combobox', { name: /import into branch/i })).not.toBeDisabled()
    admin.unmount()

    mocks.useAuth.mockReturnValue({ role: 'pharmacist', canAdjustStock: true, profile: { branch_id: 'b2' } })
    const staff = render(<Inventory />)
    await screen.findAllByRole('option', { name: 'Korle Bu' })
    expect(screen.getByRole('combobox', { name: /branch stock/i })).toBeDisabled()
    fireEvent.change(staff.container.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'stock.xlsx')] } })
    expect(await screen.findByRole('combobox', { name: /import into branch/i })).toBeDisabled()
  })

  it('loads both regular and NHIS reference medicines without triggering catalogue maintenance', async () => {
    render(<Inventory />)

    await waitFor(() => {
      expect(mocks.getAllDrugs).toHaveBeenCalledWith({
        includeCatalog: true,
        branchId: undefined,
      })
    })
  })

  it('auto-calculates selling price from cost price until the price is edited manually', async () => {
    render(<Inventory />)

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /inventory management/i })).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /add drug/i }))

    const costPriceInput = getFieldAfterLabel('Cost Price (GHS)')
    const sellingPriceInput = getFieldAfterLabel('Selling Price (GHS) *')

    fireEvent.change(costPriceInput, { target: { value: '10' } })

    expect(sellingPriceInput).toHaveValue(12.5)

    fireEvent.change(sellingPriceInput, { target: { value: '13.75' } })
    fireEvent.change(costPriceInput, { target: { value: '20' } })

    expect(sellingPriceInput).toHaveValue(13.75)
  })

  it('shows no expiry date for a catalogue medicine that has never been stocked', async () => {
    mocks.getAllDrugs.mockResolvedValue([
      { id: 'cat-1', name: 'Unstocked Syrup', batch_number: 'PDF-IMP-00001', expiry_date: '2028-12-31', quantity: 0, price: 1, status: 'active' },
    ])
    render(<Inventory />)
    const row = (await screen.findByText('Unstocked Syrup')).closest('tr')
    expect(row.querySelector('[data-label="Expiry"]')).toHaveTextContent('Not set')
  })

  it('shows at the top how many medicines are listed', async () => {
    mocks.getAllDrugs.mockResolvedValue([
      { id: 'd1', name: 'Paracetamol Tablet', batch_number: 'B1', expiry_date: '2030-01-01', quantity: 5, price: 3, status: 'active' },
      { id: 'd2', name: 'Cough Syrup', batch_number: 'B2', expiry_date: '2030-01-01', quantity: 5, price: 9, status: 'active' },
    ])
    const { unmount } = render(<Inventory />)
    await waitFor(() => expect(screen.getByText(/items match/)).toHaveTextContent('2 items match in this branch'))
    unmount()

    mocks.getAllDrugs.mockResolvedValue([
      { id: 'd1', name: 'Paracetamol Tablet', batch_number: 'B1', expiry_date: '2030-01-01', quantity: 5, price: 3, status: 'active' },
    ])
    render(<Inventory />)
    await waitFor(() => expect(screen.getByText(/item matches/)).toHaveTextContent('1 item matches in this branch'))
  })

  it('only shows NHIS prices for medicines matched to the NHIS catalog', async () => {
    mocks.useTenant.mockReturnValue({
      canUseNhisTopups: true,
      tierLimits: { hasAdvancedInventory: true },
    })
    mocks.getAllDrugs.mockResolvedValue([
      {
        id: 'nhis-listed',
        name: 'Aciclovir Cream, 5%',
        batch_number: 'PDF-IMP-00848',
        expiry_date: '2028-12-31',
        quantity: 0,
        price: 133,
        cost_price: 106.4,
        nhis_code: 'ACICLOCR1',
        nhis_price: 38.5,
        is_nhis_listed: true,
        status: 'active',
      },
      {
        id: 'not-listed',
        name: 'Actifed Multi-Action Cough Syrup',
        batch_number: 'PDF-IMP-00001',
        expiry_date: '2028-12-31',
        quantity: 0,
        price: 43,
        cost_price: 34.4,
        nhis_code: null,
        nhis_price: 0,
        is_nhis_listed: false,
        status: 'active',
      },
    ])

    render(<Inventory />)

    await waitFor(() => {
      expect(screen.getByText('Aciclovir Cream, 5%')).toBeInTheDocument()
    })

    expect(screen.getByText('GHS 38.50')).toBeInTheDocument()
    expect(screen.getAllByText('-').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByTitle('Edit Aciclovir Cream, 5%'))
    expect(getFieldAfterLabel('NHIS Code')).toHaveValue('ACICLOCR1')
    expect(getFieldAfterLabel('NHIS Price (GHS)')).toHaveValue(38.5)

    fireEvent.click(screen.getByRole('button', { name: /cancel/i }))
    fireEvent.click(screen.getByTitle('Edit Actifed Multi-Action Cough Syrup'))
    expect(getFieldAfterLabel('NHIS Code')).toHaveDisplayValue('')
    expect(getFieldAfterLabel('NHIS Price (GHS)')).toHaveDisplayValue('')
  })

  describe('reordering low stock', () => {
    const lowDrug = {
      id: 'low-1',
      name: 'Amoxicillin 500mg',
      quantity: 2,
      reorder_level: 10,
      cost_price: 3.5,
      price: 5,
      unit: 'capsule',
      supplier: 'MedSupply Ltd',
      expiry_date: '2028-12-31',
      status: 'active',
    }
    const goodDrug = {
      id: 'good-1',
      name: 'Vitamin C 500mg',
      quantity: 200,
      reorder_level: 10,
      price: 4,
      expiry_date: '2028-12-31',
      status: 'active',
    }

    beforeEach(() => {
      mocks.useAuth.mockReturnValue({ role: 'admin', canAdjustStock: true, canManagePurchases: true })
      mocks.getAllDrugs.mockResolvedValue([lowDrug, goodDrug])
      mocks.calculateDrugStatus.mockImplementation((drug) => (drug.id === 'low-1' ? 'low' : 'good'))
    })

    it('shows a per-row Reorder button only on the low-stock item and navigates to Purchases with it pre-filled', async () => {
      render(<Inventory />)
      await waitFor(() => expect(screen.getByText('Amoxicillin 500mg')).toBeInTheDocument())

      expect(screen.getByTitle('Reorder Amoxicillin 500mg')).toBeInTheDocument()
      expect(screen.queryByTitle('Reorder Vitamin C 500mg')).not.toBeInTheDocument()

      fireEvent.click(screen.getByTitle('Reorder Amoxicillin 500mg'))

      expect(mocks.navigate).toHaveBeenCalledWith('/purchases', {
        state: {
          reorderItems: [
            expect.objectContaining({
              drugId: 'low-1',
              drugName: 'Amoxicillin 500mg',
              unit: 'capsule',
              unitCost: 3.5,
              supplier: 'MedSupply Ltd',
              suggestedQuantity: 8,
            }),
          ],
        },
      })
    })

    it('shows a bulk Reorder Low Stock button with the correct count and navigates with every low-stock item', async () => {
      render(<Inventory />)
      await waitFor(() => expect(screen.getByText('Amoxicillin 500mg')).toBeInTheDocument())

      const bulkButton = screen.getByRole('button', { name: /reorder low stock \(1\)/i })
      fireEvent.click(bulkButton)

      expect(mocks.navigate).toHaveBeenCalledWith('/purchases', {
        state: { reorderItems: [expect.objectContaining({ drugId: 'low-1' })] },
      })
    })

    it('hides both Reorder actions when the user cannot manage purchases', async () => {
      mocks.useAuth.mockReturnValue({ role: 'pharmacist', canAdjustStock: true, canManagePurchases: false })
      render(<Inventory />)
      await waitFor(() => expect(screen.getByText('Amoxicillin 500mg')).toBeInTheDocument())

      expect(screen.queryByTitle('Reorder Amoxicillin 500mg')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /reorder low stock/i })).not.toBeInTheDocument()
    })

    it('subtracts quantity already on an open purchase order from the suggestion, and never suggests a duplicate order', async () => {
      // target falls back to reorder_level (10); quantity 2 + 8 already on order -> 0 needed.
      mocks.getOpenOrderQuantitiesByDrug.mockResolvedValue(new Map([['low-1', { quantity: 8 }]]))
      render(<Inventory />)
      await waitFor(() => expect(screen.getByText('Amoxicillin 500mg')).toBeInTheDocument())
      await waitFor(() => expect(mocks.getOpenOrderQuantitiesByDrug).toHaveBeenCalled())

      fireEvent.click(screen.getByRole('button', { name: /reorder low stock \(1\)/i }))

      expect(mocks.notify).toHaveBeenCalledWith(
        expect.stringContaining('already has enough on order'),
        'info'
      )
      expect(mocks.navigate).not.toHaveBeenCalled()
    })
  })
})
