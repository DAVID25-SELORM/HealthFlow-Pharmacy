import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Reports from './Reports'
import {
  REPORT_CATALOG,
  REPORT_TABS,
  buildReportHeaderRows,
  canAccessReport,
  getVisibleReportCatalog,
  normalizeReportBundle,
} from '../services/reportsService'

const mocks = vi.hoisted(() => ({
  getReportBundle: vi.fn(),
  getReportDrugMatches: vi.fn(),
  getReportNhisPage: vi.fn(),
  getPharmacyBrandingSettings: vi.fn(),
  useAuth: vi.fn(),
  getBranches: vi.fn(),
  useTenant: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: mocks.useAuth,
}))

vi.mock('../context/TenantContext', () => ({
  useTenant: mocks.useTenant,
}))

vi.mock('../services/settingsService', () => ({
  getPharmacyBrandingSettings: mocks.getPharmacyBrandingSettings,
}))

vi.mock('../services/reportsService', async () => {
  const actual = await vi.importActual('../services/reportsService')
  return {
    ...actual,
    downloadCsv: vi.fn(),
    exportReportPdf: vi.fn(),
    getReportBundle: mocks.getReportBundle,
    getReportDrugMatches: mocks.getReportDrugMatches,
    getReportNhisPage: mocks.getReportNhisPage,
    printReport: vi.fn(),
  }
})

const reportBundle = {
  source: 'test',
  pagination: {
    nhisClaims: {
      offset: 0,
      limit: 1,
      total: 4,
      hasMore: true,
    },
  },
  metrics: {
    salesCount: 2,
    salesAmount: 50,
    lowStockCount: 1,
    expiredCount: 0,
    expiringCount: 1,
    patientCount: 2,
    inventoryCount: 2,
    soldLineItems: 2,
    unitsSold: 3,
    claimsCount: 0,
    nhisClaimsCount: 2,
    approvedNhisClaims: 1,
    rejectedNhisClaims: 1,
    dailySales: {
      '2026-06-01': 50,
    },
  },
  patients: [
    {
      id: 'patient-1',
      full_name: 'Ama Mensah',
      phone: '0244000001',
      insurance_provider: 'NHIS',
      insurance_id: 'NHIS-1234',
    },
    {
      id: 'patient-2',
      full_name: 'Kojo Appiah',
      phone: '0555000002',
      insurance_provider: 'Private Health',
      insurance_id: 'PRV-9988',
    },
  ],
  sales: [
    {
      id: 'sale-1',
      sale_number: 'SALE-001',
      sale_date: '2026-06-01T09:00:00Z',
      patient_id: 'patient-1',
      patients: { full_name: 'Ama Mensah' },
      payment_method: 'cash',
      payment_status: 'completed',
      sold_by: 'staff-1',
      served_by_user: { full_name: 'Adwoa Dispenser' },
      branches: { id: 'branch-1', name: 'Main Branch' },
      net_amount: 30,
      total_amount: 30,
      sale_items: [
        {
          id: 'item-1',
          drug_name: 'Amoxicillin Capsules',
          quantity: 1,
          unit_price: 30,
          total_price: 30,
        },
      ],
    },
    {
      id: 'sale-2',
      sale_number: 'SALE-002',
      sale_date: '2026-06-01T10:00:00Z',
      patient_id: 'patient-2',
      patients: { full_name: 'Kojo Appiah' },
      payment_method: 'momo',
      payment_status: 'completed',
      net_amount: 20,
      total_amount: 20,
      sale_items: [
        {
          id: 'item-2',
          drug_name: 'Paracetamol Tablets',
          quantity: 2,
          unit_price: 10,
          total_price: 20,
        },
      ],
    },
  ],
  claims: [],
  nhisClaims: [
    {
      id: 'nhis-insulin',
      claim_number: 'NHIS-000016',
      surname: 'ARMAH',
      other_names: 'ABRAHAM NII ADAMAH',
      member_no: '15171866',
      insurance_provider: 'NHIS',
      status: 'served',
      total_amount: 587.52,
      service_date_from: '2026-06-09',
      physician_name: 'DR. ANGELINA KUMI',
      branches: { id: 'branch-1', name: 'Main Branch' },
      folder_no: '833357',
      nhis_claim_medicines: [{
        id: 'nhis-insulin-line',
        drug_code: 'INPRMIIN1',
        description: 'Insulin premixed (30/70) HM Injection, 100 units/mL in 10 mL',
        dispensed_qty: 6,
        served_by_mca: 'staff-2',
        served_by_user: { id: 'staff-2', full_name: 'Mavis Mensah' },
        unit: 'Vial',
        unit_price: 84.42,
        total_amount: 506.52,
      }],
    },
    {
      id: 'nhis-1',
      claimNumber: 'NHIA-001',
      patientName: 'Ama Mensah',
      insuranceProvider: 'NHIS',
      status: 'accepted',
      totalAmount: 30,
      serviceDate: '2026-06-01',
      items: [{ id: 'nhis-item-1', drugName: 'Amoxicillin Capsules', quantity: 1, unitPrice: 30, totalPrice: 30 }],
    },
    {
      id: 'nhis-2',
      claimNumber: 'NHIA-002',
      patientName: 'Kojo Appiah',
      insuranceProvider: 'NHIS',
      status: 'failed',
      totalAmount: 20,
      serviceDate: '2026-06-01',
      unservedMedicinesNote: 'Paracetamol unavailable',
      items: [{ id: 'nhis-item-2', drugName: 'Paracetamol Tablets', quantity: 2, unitPrice: 10, totalPrice: 20 }],
      services: [{ id: 'svc-1', gdrgCode: 'GDRG-01', description: 'Consultation', quantity: 1, totalAmount: 12 }],
    },
  ],
  drugs: [
    { id: 'drug-1', name: 'Amoxicillin Capsules', quantity: 4, reorder_level: 5, expiry_date: '2026-06-20' },
    { id: 'drug-2', name: 'Paracetamol Tablets', quantity: 20, reorder_level: 5, expiry_date: '2027-01-01' },
  ],
  lowStock: [{ id: 'drug-1', name: 'Amoxicillin Capsules', quantity: 4, reorder_level: 5 }],
  expiring: [{ id: 'drug-1', name: 'Amoxicillin Capsules', quantity: 4, expiry_date: '2026-06-20' }],
  expired: [],
  purchases: [],
  suppliers: [],
  exportHistory: [],
  submissionLogs: [
    { id: 'log-1', action: 'cc_code.generate.complete', status: 'success', createdAt: '2026-06-01T09:00:00Z' },
  ],
  monthlyNhisSubmission: [{ month: '2026-06', count: 2, totalAmount: 50, accepted: 1, rejected: 1, pending: 0 }],
  staffActivity: [],
}

vi.mock('../services/branchService', () => ({ getBranches: mocks.getBranches }))

describe('Reports', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getBranches.mockResolvedValue([])
    mocks.useAuth.mockReturnValue({
      role: 'admin',
      displayName: 'Admin User',
      branch: { id: 'branch-1', name: 'Main Branch' },
    })
    mocks.useTenant.mockReturnValue({
      organization: { name: 'HealthFlow Test Pharmacy', nhis_code: 'NHIS-001' },
      canUseClaims: true,
      tierLimits: {
        hasClaims: true,
        hasReports: true,
      },
    })
    mocks.getPharmacyBrandingSettings.mockResolvedValue({})
    mocks.getReportBundle.mockResolvedValue(reportBundle)
    mocks.getReportDrugMatches.mockResolvedValue({
      sales: reportBundle.sales,
      nhisClaims: reportBundle.nhisClaims,
    })
    mocks.getReportNhisPage.mockResolvedValue({
      nhisClaims: [{
        ...reportBundle.nhisClaims[0],
        id: 'nhis-2',
        claim_number: 'NHIS-000002',
      }],
      pagination: {
        offset: 3,
        limit: 1,
        total: 4,
        hasMore: false,
      },
    })
  })

  describe('honest figures', () => {
    const complete = { ...reportBundle, pagination: { nhisClaims: { offset: 0, limit: 200, total: reportBundle.nhisClaims.length, hasMore: false } } }
    const generate = () => fireEvent.click(screen.getByRole('button', { name: /generate reports/i }))
    const summaryCard = (container, label) =>
      within(container.querySelector('.reports-summary-grid')).getByText(label).closest('.report-summary-card')

    it('shows a dash, not zero, until the reports are generated', async () => {
      const { container } = render(<Reports />)
      for (const label of ['Sales', 'Inventory', 'NHIS Claims', 'Purchases']) {
        expect(summaryCard(container, label)).toHaveTextContent('—')
        expect(summaryCard(container, label)).toHaveTextContent('Click Generate Reports')
        expect(summaryCard(container, label)).not.toHaveTextContent('0')
      }
      expect(screen.getByText('Patients served').parentElement).toHaveTextContent('—')
      generate()
      await waitFor(() => expect(summaryCard(container, 'Sales')).toHaveTextContent('transactions'))
      expect(summaryCard(container, 'Sales')).not.toHaveTextContent('—')
    }, 15000)

    it('lets an administrator report on all branches or one', async () => {
      mocks.getBranches.mockResolvedValue([{ id: 'branch-1', name: 'Main Branch' }, { id: 'branch-2', name: 'East Branch' }])
      render(<Reports />)
      const picker = (await screen.findByRole('option', { name: 'East Branch' })).closest('select')
      expect(picker.value).toBe('')
      fireEvent.change(picker, { target: { value: 'branch-2' } })
      generate()
      await waitFor(() => expect(mocks.getReportBundle).toHaveBeenCalledWith(expect.objectContaining({ branchId: 'branch-2' })))
    }, 15000)

    it('does not offer filters that change nothing', () => {
      const { container } = render(<Reports />)
      const labels = [...container.querySelectorAll('.reports-filter-panel label > span')].map((node) => node.textContent)
      for (const hidden of ['Branch', 'Facility', 'Payment type', 'Insurance provider', 'NHIS status', 'Claim status']) {
        expect(labels).not.toContain(hidden)
      }
      expect(labels).toEqual(expect.arrayContaining(['Period', 'Date range', 'Facility branch', 'Drug', 'Patient type', 'Patient']))
    })

    it('says on screen and in the export when only part of the NHIS claims is loaded', async () => {
      const { downloadCsv } = await import('../services/reportsService')
      mocks.getReportBundle.mockResolvedValue({ ...reportBundle, pagination: { nhisClaims: { offset: 0, limit: 200, total: 1234, hasMore: true } } })
      const { container } = render(<Reports />)
      generate()
      const warning = await screen.findByText(/Some figures on this page are incomplete/)
      expect(warning.closest('.reports-incomplete')).toHaveTextContent(`Only ${reportBundle.nhisClaims.length} of 1,234 NHIS claims are loaded`)
      // a till-sales report is not affected, so neither it nor its export carries the warning
      expect(container.querySelector('.reports-incomplete--table')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: /export all csv/i }))
      expect(JSON.stringify(downloadCsv.mock.calls.at(-1)[3])).not.toContain('INCOMPLETE')

      fireEvent.click(screen.getByRole('tab', { name: /nhis/i }))
      await waitFor(() => expect(container.querySelector('.reports-incomplete--table')).not.toBeNull())
      expect(container.querySelector('.report-table-card')).toHaveTextContent('(loaded claims only)')
      fireEvent.click(screen.getByRole('button', { name: /export all csv/i }))
      expect(JSON.stringify(downloadCsv.mock.calls.at(-1)[3])).toContain(`WARNING, INCOMPLETE: Only ${reportBundle.nhisClaims.length} of 1,234`)
    }, 20000)

    const claimNumbered = (number) => ({ ...reportBundle.nhisClaims[0], id: `paged-${number}`, claim_number: `NHIS-P${number}` })
    const partial = {
      ...reportBundle,
      nhisClaims: [claimNumbered(1)],
      pagination: { nhisClaims: { offset: 0, limit: 1, total: 3, hasMore: true } },
    }
    const pageOf = (number, hasMore) => ({ nhisClaims: [claimNumbered(number)], pagination: { total: 3, hasMore } })

    it('loads every NHIS claim, with the dates the report was generated for, and then drops the warning', async () => {
      mocks.getReportBundle.mockResolvedValue(partial)
      mocks.getReportNhisPage.mockResolvedValueOnce(pageOf(2, true)).mockResolvedValueOnce(pageOf(3, false))
      render(<Reports />)
      generate()
      const button = await screen.findByRole('button', { name: 'Load all 3 NHIS claims' })
      const generatedWith = mocks.getReportBundle.mock.calls[0][0]
      // editing the dates afterwards must not mix another period into these figures
      // the start date box comes first; on the 1st of a month the end date box shows the same day
      fireEvent.change(screen.getAllByDisplayValue(generatedWith.startDate)[0], { target: { value: '2020-01-01' } })
      fireEvent.click(button)
      await waitFor(() => expect(screen.queryByText(/figures on this page are incomplete/)).not.toBeInTheDocument())
      expect(mocks.getReportNhisPage.mock.calls.map(([options]) => [options.offset, options.limit, options.startDate])).toEqual([
        [1, 250, generatedWith.startDate],
        [2, 250, generatedWith.startDate],
      ])
    }, 20000)

    it('keeps the claims it did load when a page fails, still warns, and can continue', async () => {
      mocks.getReportBundle.mockResolvedValue(partial)
      mocks.getReportNhisPage.mockResolvedValueOnce(pageOf(2, true)).mockRejectedValueOnce(new Error('Connection lost.'))
      render(<Reports />)
      generate()
      fireEvent.click(await screen.findByRole('button', { name: 'Load all 3 NHIS claims' }))
      expect(await screen.findByText(/Connection lost\. 2 claims are loaded; try again to continue\./)).toBeInTheDocument()
      expect(screen.getByText(/Only 2 of 3 NHIS claims are loaded/)).toBeInTheDocument()

      mocks.getReportNhisPage.mockResolvedValueOnce(pageOf(3, false))
      fireEvent.click(screen.getByRole('button', { name: 'Load all 3 NHIS claims' }))
      await waitFor(() => expect(screen.queryByText(/figures on this page are incomplete/)).not.toBeInTheDocument())
      expect(mocks.getReportNhisPage.mock.calls.at(-1)[0].offset).toBe(2)
    }, 20000)

    it('asks for a shorter period instead of loading an enormous number of claims', async () => {
      mocks.getReportBundle.mockResolvedValue({ ...partial, pagination: { nhisClaims: { offset: 0, limit: 1, total: 25000, hasMore: true } } })
      render(<Reports />)
      generate()
      expect(await screen.findByText(/Choose a shorter period/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Load all/ })).not.toBeInTheDocument()
    }, 15000)

    it('shows a dash, not zero, for the amount an export record does not have', async () => {
      const { downloadCsv } = await import('../services/reportsService')
      mocks.getReportBundle.mockResolvedValue({
        ...complete,
        exportHistory: [{ id: 'x', batch_number: 'abc123', status: 'exported', export_format: 'CXF', claim_count: 7, total_amount: null, branch_name: '-' }],
      })
      const { container } = render(<Reports />)
      generate()
      await waitFor(() => expect(summaryCard(container, 'Sales')).toHaveTextContent('transactions'))
      fireEvent.click(screen.getByRole('tab', { name: /export/i }))
      await waitFor(() => expect(container.querySelector('.report-table-card')).toHaveTextContent('abc123'))
      fireEvent.click(screen.getByRole('button', { name: /export all csv/i }))
      const row = downloadCsv.mock.calls.at(-1)[2][0]
      expect(row[3]).toBe(7)
      expect(row[4]).toBe('-')
      expect(row[9]).toBe('-')
    }, 20000)

    it('counts completed sales only, and says what was left out', async () => {
      const { downloadCsv } = await import('../services/reportsService')
      const uncounted = ['refunded', 'cancelled', 'pending'].map((status) => ({
        ...reportBundle.sales[0], id: `sale-${status}`, sale_number: `SALE-${status}`, payment_status: status, net_amount: 100, total_amount: 100,
      }))
      mocks.getReportBundle.mockResolvedValue({ ...complete, metrics: {}, sales: [...reportBundle.sales, ...uncounted] })
      const { container } = render(<Reports />)
      generate()
      await waitFor(() => expect(summaryCard(container, 'Sales')).toHaveTextContent('2 completed transactions'))
      expect(summaryCard(container, 'Sales')).toHaveTextContent('50.00')
      fireEvent.click(screen.getByRole('tab', { name: /sales/i }))
      await waitFor(() => expect(container.querySelector('.report-table-card')).toHaveTextContent('SALE-refunded'))
      fireEvent.click(screen.getByRole('button', { name: /export all csv/i }))
      const [, , rows, metadata] = downloadCsv.mock.calls.at(-1)
      expect(rows).toHaveLength(5)
      const summary = JSON.stringify(metadata)
      expect(summary).toContain('Completed sales: 2')
      expect(summary).toMatch(/Not counted \(refunded, cancelled or pending\): 3 \([^)]*300\.00\)/)
    }, 20000)

    const exportReport = async (title) => {
      const { downloadCsv } = await import('../services/reportsService')
      const card = [...document.querySelectorAll('.report-card')].find((node) => node.textContent.includes(title))
      const button = within(card).getAllByRole('button')[0]
      fireEvent.click(button)
      fireEvent.click(screen.getByRole('button', { name: /export all csv/i }))
      const [, headers, rows, metadata] = downloadCsv.mock.calls.at(-1)
      return { headers, rows, metadata: JSON.stringify(metadata) }
    }

    it('gives one movement row per medicine and counts only stock that arrived', async () => {
      mocks.getReportBundle.mockResolvedValue({
        ...complete,
        metrics: {},
        nhisClaims: [],
        drugs: [
          { id: 'batch-a', name: 'Cetirizine', unit: 'tablet', quantity: 6, expiry_date: '2020-01-01' },
          { id: 'batch-b', name: 'Cetirizine', unit: 'tablet', quantity: 10, expiry_date: '2099-01-01' },
        ],
        sales: [{ id: 's1', payment_status: 'completed', sale_items: [{ drug_id: 'batch-a', drug_name: 'Cetirizine', quantity: 2 }, { drug_id: 'batch-b', drug_name: 'Cetirizine', quantity: 3 }] }],
        purchases: [
          { id: 'p1', status: 'completed', total_amount: 40, purchase_items: [{ drug_id: 'batch-b', drug_name: 'Cetirizine', quantity: 8 }] },
          { id: 'p2', status: 'ordered', total_amount: 25, purchase_items: [{ drug_id: 'batch-b', drug_name: 'Cetirizine', quantity: 50, received_quantity: 0 }] },
        ],
      })
      const { container } = render(<Reports />)
      generate()
      await waitFor(() => expect(summaryCard(container, 'Sales')).toHaveTextContent('transactions'))
      fireEvent.click(screen.getByRole('tab', { name: /drug utilization/i }))
      const { headers, rows } = await exportReport('Drug Movement Report')
      expect(headers).toEqual(['Drug', 'Opening Stock Estimate', 'Received', 'Dispensed', 'Expired In Stock', 'Current Balance', 'Unit', 'Branch'])
      expect(rows).toEqual([['Cetirizine', 13, 8, 5, 6, 16, 'tablet', 'Main']])
    }, 20000)

    it('shows what was ordered from suppliers, with no invented payment figures', async () => {
      mocks.getReportBundle.mockResolvedValue({
        ...complete,
        metrics: {},
        suppliers: [{ id: 'sup-1', name: 'Acme', is_active: false }],
        purchases: [
          { id: 'p1', supplier_id: 'sup-1', status: 'completed', total_amount: 40 },
          { id: 'p2', supplier_id: 'sup-1', status: 'draft', total_amount: 1000 },
          { id: 'p3', supplier_id: 'sup-1', status: 'cancelled', total_amount: 2000 },
        ],
      })
      const { container } = render(<Reports />)
      generate()
      await waitFor(() => expect(summaryCard(container, 'Purchases')).toHaveTextContent('40.00'))
      fireEvent.click(screen.getByRole('tab', { name: /purchases/i }))
      const suppliers = await exportReport('Supplier Purchases Report')
      expect(suppliers.headers).not.toContain('Outstanding Balance')
      expect(suppliers.rows[0][5]).toBe(1)
      expect(suppliers.rows[0][6]).toContain('40.00')
      expect(suppliers.rows[0][7]).toBe('inactive')
      const purchases = await exportReport('Purchases Report')
      expect(purchases.headers).not.toContain('Balance')
      expect(purchases.headers).not.toContain('Paid')
      expect(purchases.metadata).toMatch(/Ordered value: [^"]*40\.00/)
      expect(purchases.metadata).toContain('Not counted (draft or cancelled): 2')
    }, 20000)

    it('shows no warning when everything is loaded', async () => {
      mocks.getReportBundle.mockResolvedValue(complete)
      const { container } = render(<Reports />)
      generate()
      await waitFor(() => expect(summaryCard(container, 'Sales')).toHaveTextContent('transactions'))
      expect(screen.queryByText(/figures on this page are incomplete/)).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('tab', { name: /nhis/i }))
      expect(container.querySelector('.reports-incomplete')).toBeNull()
      expect(container.querySelector('.report-table-card')).not.toHaveTextContent('(loaded claims only)')
    }, 15000)
  })

  it('generates report cards and filters the selected report rows by visible values', async () => {
    const { container } = render(<Reports />)

    await waitFor(() => {
      expect(screen.getAllByText('Sales/POS Report').length).toBeGreaterThan(0)
    })

    const reportTableCard = container.querySelector('.report-table-card')
    expect(reportTableCard).toBeTruthy()

    fireEvent.click(screen.getAllByRole('button', { name: /^Generate$/i })[0])
    expect(await within(reportTableCard).findByText('SALE-001')).toBeInTheDocument()
    expect(within(reportTableCard).getByText('SALE-002')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/search reports/i), { target: { value: 'Kojo' } })
    expect(within(reportTableCard).queryByText('SALE-001')).not.toBeInTheDocument()
    expect(within(reportTableCard).getByText('SALE-002')).toBeInTheDocument()
    expect(screen.getByText('1 rows')).toBeInTheDocument()
  }, 15000)

  it('shows NHIS reports with medicine and GDRG report generation for authorized claims staff', async () => {
    mocks.useAuth.mockReturnValue({
      role: 'claims_officer',
      displayName: 'Claims Officer',
      branch: { id: 'branch-1', name: 'Main Branch' },
    })

    render(<Reports />)

    await waitFor(() => {
      expect(screen.getAllByText('NHIS Claims Summary').length).toBeGreaterThan(0)
    })

    expect(screen.queryByText('Sales/POS Report')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /NHIS Claims/i }))
    expect(screen.getByText('NHIS Medicines Dispensed Report')).toBeInTheDocument()
    expect(screen.getByText('Tariff/GDRG Services Report')).toBeInTheDocument()

    const gdrgCard = screen.getByText('Tariff/GDRG Services Report').closest('.report-card')
    fireEvent.click(within(gdrgCard).getByRole('button', { name: /^Generate$/i }))
    expect(await screen.findByText('GDRG-01')).toBeInTheDocument()
    expect(screen.getByText('Consultation')).toBeInTheDocument()
  })

  it('shows drug utilization analytics with fast search and patient drill down', async () => {
    render(<Reports />)

    await waitFor(() => {
      expect(screen.getByText('Drug Utilization Report')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /Generate Reports/i }))
    await waitFor(() => {
      expect(mocks.getReportBundle).toHaveBeenCalled()
    })

    expect(screen.getAllByText('Top 10 Dispensed Drugs').length).toBeGreaterThan(0)
    fireEvent.change(screen.getByLabelText(/fast search drug utilization/i), { target: { value: 'Amoxicillin' } })
    await waitFor(() => expect(mocks.getReportDrugMatches).toHaveBeenCalledWith(
      expect.objectContaining({
        drug: 'Amoxicillin',
        branchId: '',
      })
    ))
    expect((await screen.findAllByText('2 patients')).length).toBeGreaterThan(0)

    const amoxicillinButton = screen.getByRole('button', { name: /Amoxicillin Capsules/i })
    fireEvent.click(amoxicillinButton)
    expect(screen.getByText('Amoxicillin Capsules - Patients Given This Drug')).toBeInTheDocument()
    expect(screen.getByText('Total matching records: 2. Showing: 1-2 for Amoxicillin Capsules.')).toBeInTheDocument()
    expect(screen.getAllByText('Ama Mensah').length).toBeGreaterThan(0)
    expect(screen.getAllByText('SALE-001').length).toBeGreaterThan(0)
    expect(screen.getAllByText('NHIA-001').length).toBeGreaterThan(0)
    expect(screen.getByText('View patients who received this drug')).toBeInTheDocument()
  }, 15000)

  it('keeps drill-down rows visible when a delayed server search returns no additional rows', async () => {
    mocks.getReportDrugMatches.mockResolvedValue({ sales: [], nhisClaims: [] })
    render(<Reports />)

    fireEvent.click(screen.getByRole('button', { name: /Generate Reports/i }))
    await waitFor(() => expect(mocks.getReportBundle).toHaveBeenCalled())

    fireEvent.change(screen.getByLabelText(/fast search drug utilization/i), {
      target: { value: 'Amoxicillin Capsules' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Amoxicillin Capsules/i }))
    fireEvent.click(screen.getByRole('button', { name: /Open Drill Down/i }))

    await waitFor(() => expect(mocks.getReportDrugMatches).toHaveBeenCalled())
    expect(screen.getByText('Amoxicillin Capsules - Patients Given This Drug')).toBeInTheDocument()
    expect(screen.getAllByText('Ama Mensah').length).toBeGreaterThan(0)
    expect(screen.getAllByText('SALE-001').length).toBeGreaterThan(0)
    expect(screen.getAllByText('NHIA-001').length).toBeGreaterThan(0)
  })

  it('finds served NHIS medicines stored with claim schema field names', async () => {
    render(<Reports />)

    await waitFor(() => {
      expect(screen.getByLabelText(/fast search drug utilization/i)).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /Generate Reports/i }))
    await waitFor(() => {
      expect(mocks.getReportBundle).toHaveBeenCalled()
    })

    fireEvent.change(screen.getByLabelText(/fast search drug utilization/i), {
      target: { value: 'INSULI' },
    })

    expect(await screen.findByText(/Insulin premixed \(30\/70\)/i)).toBeInTheDocument()
    expect(screen.getAllByText('6 Vial')).toHaveLength(2)
    expect(screen.getByText('ARMAH ABRAHAM NII ADAMAH')).toBeInTheDocument()
    expect(screen.getByText('NHIS-000016')).toBeInTheDocument()
    expect(screen.getByText('Mavis Mensah')).toBeInTheDocument()
    expect(screen.queryByText('staff-2')).not.toBeInTheDocument()
  })

  it('keeps report tabs and preview navigation in sync', async () => {
    render(<Reports />)

    await waitFor(() => {
      expect(screen.getByText('Drug Utilization Report')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('tab', { name: /Accounting/i }))
    expect(screen.getByRole('tab', { name: /Accounting/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByRole('heading', { name: 'Accounting/Cashier Shifts Report' }).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('tab', { name: /Drug Utilization/i }))
    expect(screen.getByRole('tab', { name: /Drug Utilization/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByRole('heading', { name: 'Drug Utilization Report' }).length).toBeGreaterThan(0)
  })

  it('filters patient, prescriber, and serving staff independently', async () => {
    render(<Reports />)
    fireEvent.click(screen.getByRole('button', { name: /Generate Reports/i }))
    await waitFor(() => expect(mocks.getReportBundle).toHaveBeenCalled())

    fireEvent.change(screen.getByLabelText(/^Patient$/i), { target: { value: 'Ama Mensah' } })
    fireEvent.change(screen.getByLabelText(/^Prescriber$/i), { target: { value: 'DR. ANGELINA' } })
    fireEvent.change(screen.getByLabelText(/^Served By$/i), { target: { value: 'staff-2' } })
    fireEvent.change(screen.getByLabelText(/fast search drug utilization/i), { target: { value: 'Insulin' } })

    await waitFor(() => expect(mocks.getReportDrugMatches).toHaveBeenCalledWith(expect.objectContaining({
      patient: 'Ama Mensah',
      prescriber: 'DR. ANGELINA',
      servedBy: 'staff-2',
    })))
  })

  it('applies local-time period presets and shows friendly branch and served-by values', async () => {
    render(<Reports />)
    fireEvent.change(screen.getByLabelText(/^Period$/i), { target: { value: 'this_year' } })
    expect(screen.getByLabelText(/^Period$/i)).toHaveValue('this_year')

    fireEvent.click(screen.getByRole('button', { name: /Generate Reports/i }))
    await waitFor(() => expect(mocks.getReportBundle).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('tab', { name: /Drug Utilization/i }))
    const drilldown = screen.getByText('Patient-Level Drug Drill Down').closest('.report-card')
    fireEvent.click(within(drilldown).getByRole('button', { name: /View/i }))
    expect(await screen.findAllByText('Main Branch')).not.toHaveLength(0)
    expect(await screen.findAllByText('Adwoa Dispenser')).not.toHaveLength(0)
  })

  it('loads additional NHIS detail pages without regenerating the full bundle', async () => {
    // a first batch of the size the server was asked for, with more still to read
    const batch = reportBundle.nhisClaims.length
    mocks.getReportBundle.mockResolvedValue({
      ...reportBundle,
      pagination: { nhisClaims: { offset: 0, limit: batch, total: batch + 1, hasMore: true } },
    })
    render(<Reports />)
    fireEvent.click(screen.getByRole('button', { name: /Generate Reports/i }))
    await waitFor(() => expect(mocks.getReportBundle).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('tab', { name: /NHIS Claims/i }))
    fireEvent.click(screen.getByRole('button', { name: /Load more/i }))

    await waitFor(() => expect(mocks.getReportNhisPage).toHaveBeenCalledWith(
      expect.objectContaining({ offset: batch, limit: batch })
    ))
    expect(mocks.getReportBundle).toHaveBeenCalledTimes(1)
  })

  it('opens the selected medicine drill down and shows unavailable tab feedback', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    const { unmount } = render(<Reports />)

    fireEvent.click(screen.getByRole('button', { name: /Generate Reports/i }))
    await waitFor(() => expect(mocks.getReportBundle).toHaveBeenCalled())

    fireEvent.change(screen.getByLabelText(/fast search drug utilization/i), {
      target: { value: 'Amoxicillin' },
    })
    fireEvent.click(await screen.findByRole('button', { name: /Amoxicillin Capsules/i }))
    fireEvent.click(screen.getByRole('button', { name: /Open Drill Down/i }))

    expect(screen.getAllByRole('heading', { name: 'Patient-Level Drug Drill Down' }).length).toBeGreaterThan(0)
    expect(screen.getByText(/Opened the patient drill down for Amoxicillin Capsules/i)).toBeInTheDocument()
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())

    unmount()
    mocks.useAuth.mockReturnValue({
      role: 'cashier',
      displayName: 'Cashier',
      branch: { id: 'branch-1', name: 'Main Branch' },
    })
    render(<Reports />)
    fireEvent.click(screen.getByRole('tab', { name: /NHIS Claims/i }))
    expect(screen.getByText(/NHIS Claims is not available yet.*future update/i)).toBeInTheDocument()
  })

  it('opens and focuses the Top 10 dispensed drugs report', async () => {
    const scrollIntoView = vi.fn()
    const focus = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    HTMLElement.prototype.focus = focus
    render(<Reports />)

    fireEvent.click(screen.getByRole('button', { name: /Generate Reports/i }))
    await waitFor(() => expect(mocks.getReportBundle).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'View Report' }))

    expect(screen.getAllByRole('heading', { name: 'Top 10 Dispensed Drugs' }).length).toBeGreaterThan(0)
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
      expect(focus).toHaveBeenCalled()
    })
  })

  it('does not expose the drug analytics panel to roles without analytics reports', async () => {
    mocks.useAuth.mockReturnValue({
      role: 'cashier',
      displayName: 'Cashier User',
      branch: { id: 'branch-1', name: 'Main Branch' },
    })

    render(<Reports />)

    await waitFor(() => {
      expect(screen.getAllByText('Sales/POS Report').length).toBeGreaterThan(0)
    })

    expect(screen.queryByLabelText(/fast search drug utilization/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Drug Utilization Report')).not.toBeInTheDocument()
  })
})

describe('reportsService access helpers', () => {
  it('limits report catalog by role', () => {
    expect(getVisibleReportCatalog('claims_officer').every((report) => report.category === 'nhis')).toBe(true)
    expect(getVisibleReportCatalog('cashier').some((report) => report.id === 'sales-summary')).toBe(true)
    expect(getVisibleReportCatalog('cashier').some((report) => report.id === 'inventory-stock')).toBe(false)
    expect(canAccessReport('inventory_officer', 'purchases')).toBe(true)
    expect(canAccessReport('inventory_officer', 'nhis-summary')).toBe(false)
  })

  it('normalizes report bundle metrics for filtering tests and exposes all tabs', () => {
    const normalized = normalizeReportBundle(reportBundle)
    expect(normalized.metrics.pendingNhisClaims).toBe(1)
    expect(normalized.metrics.approvedNhisClaims).toBe(1)
    expect(REPORT_TABS.map((tab) => tab.id)).toContain('nhis')
    expect(REPORT_TABS.map((tab) => tab.id)).toContain('analytics')
    expect(REPORT_CATALOG.map((report) => report.id)).toContain('cc-code-generation')
    expect(REPORT_CATALOG.map((report) => report.id)).toContain('drug-utilization')
    expect(buildReportHeaderRows({
      title: 'Claims',
      filters: { startDate: '2026-06-01', endDate: '2026-06-30' },
      branding: { facilityName: 'Facility', nhisCode: 'NHIS-001' },
      generatedBy: 'Tester',
      branchName: 'Main',
    }).flat()).toContain('Generated by: Tester')
  })
})
