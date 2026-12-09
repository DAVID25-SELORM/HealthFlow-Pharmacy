import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import InsuranceBilling from './InsuranceBilling'

const mocks = vi.hoisted(() => ({
  getInsuranceBillingWorkspace: vi.fn(),
  createInsuranceBill: vi.fn(),
  submitInsuranceBill: vi.fn(),
  recordInsuranceBillResponse: vi.fn(),
  recordInsuranceBillPayment: vi.fn(),
  notify: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ organization: { id: 'org-1', name: 'Health Light Pharmacy' }, branch: null }) }))
vi.mock('../context/TenantContext', () => ({ useTenant: () => ({ canUseClaims: true, tierLimits: { hasClaims: true } }) }))
vi.mock('../context/NotificationContext', () => ({ useNotification: () => ({ notify: mocks.notify }) }))
vi.mock('../lib/appEvents', () => ({ dispatchHealthflowDataChanged: vi.fn() }))
vi.mock('../services/insuranceService', () => ({
  getInsuranceBillingWorkspace: mocks.getInsuranceBillingWorkspace,
  createInsuranceBill: mocks.createInsuranceBill,
  submitInsuranceBill: mocks.submitInsuranceBill,
  recordInsuranceBillResponse: mocks.recordInsuranceBillResponse,
  recordInsuranceBillPayment: mocks.recordInsuranceBillPayment,
  addClaimsToInsuranceBill: vi.fn(),
  removeClaimFromInsuranceBill: vi.fn(),
  deleteInsuranceBill: vi.fn(),
  correctBillingClaim: vi.fn(),
}))

const claim = (id, overrides = {}) => ({
  id,
  claim_number: `CLM-${id}`,
  patient_name: `Patient ${id}`,
  insurance_provider: 'GLICO Healthcare',
  insurance_id: `G-${id}`,
  service_date: '2026-11-05',
  total_amount: 50,
  claim_status: 'pending',
  billing_stage: 'to_bill',
  claim_items: [{ id: `${id}-1`, drug_name: 'Amoxicillin 500mg', quantity: 1, unit_price: 50, total_price: 50 }],
  claim_payments: [],
  ...overrides,
})

const renderPage = (path = '/insurance-billing') => render(
  <MemoryRouter initialEntries={[path]}>
    <InsuranceBilling />
  </MemoryRouter>
)

describe('Insurance Billing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('groups visits waiting to be billed by insurer and prepares a bill for the period', async () => {
    mocks.getInsuranceBillingWorkspace.mockResolvedValue({
      toBill: [claim('1'), claim('2', { service_date: '2026-11-20', total_amount: 30 }), claim('3', { insurance_provider: 'Acacia' })],
      bills: [],
    })
    mocks.createInsuranceBill.mockResolvedValue({ bill_id: 'bill-1', bill_number: 'INS-202611-0001', claim_count: 2 })

    renderPage()
    const glicoCard = (await screen.findByRole('heading', { name: 'GLICO Healthcare' })).closest('.insurance-card')
    expect(within(glicoCard).getByText('GHS 80.00')).toBeTruthy()
    expect(within(glicoCard).getByText(/2 visits/)).toBeTruthy()

    fireEvent.click(within(glicoCard).getByRole('button', { name: /Prepare bill/ }))
    const dialog = (await screen.findByText(/2 visits served in this period are waiting/)).closest('.modal-content')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Prepare bill' }))

    await waitFor(() => expect(mocks.createInsuranceBill).toHaveBeenCalledWith({
      insuranceProvider: 'GLICO Healthcare',
      periodStart: '2026-11-05',
      periodEnd: '2026-11-20',
      claimIds: null,
      notes: '',
    }))
    expect(mocks.notify).toHaveBeenCalledWith('Bill INS-202611-0001 prepared with 2 visits.', 'success')
  })

  it('shows submitted bills with what is approved, paid and still owed, and records a payment', async () => {
    const bill = {
      id: 'bill-9',
      bill_number: 'INS-202611-0009',
      insurance_provider: 'GLICO Healthcare',
      period_start: '2026-11-01',
      period_end: '2026-11-30',
      status: 'submitted',
      submitted_on: '2026-12-01',
      submission_method: 'email',
      claims: [
        claim('1', { billing_stage: 'submitted', claim_status: 'approved', approval_amount: 45, claim_payments: [{ paid_amount: 20 }] }),
        claim('2', { billing_stage: 'submitted', claim_status: 'rejected', rejection_reason: 'Not covered' }),
      ],
    }
    mocks.getInsuranceBillingWorkspace.mockResolvedValue({ toBill: [], bills: [bill] })
    mocks.recordInsuranceBillPayment.mockResolvedValue({ closed: true })

    renderPage('/insurance-billing?tab=submitted')
    const row = (await screen.findByText('INS-202611-0009')).closest('tr')
    expect(within(row).getByText('Partly paid')).toBeTruthy()
    expect(within(row).getByText('GHS 25.00')).toBeTruthy()

    fireEvent.click(row)
    fireEvent.click(await screen.findByRole('button', { name: /Record payment/ }))
    expect(screen.getByDisplayValue('25.00')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: /Record payment/ }).at(-1))

    await waitFor(() => expect(mocks.recordInsuranceBillPayment).toHaveBeenCalledWith(expect.objectContaining({
      billId: 'bill-9', amount: 25, method: 'bank_transfer', billNumber: 'INS-202611-0009',
    })))
    expect(mocks.notify).toHaveBeenCalledWith('Payment recorded. Bill INS-202611-0009 is fully settled.', 'success')
  })

  it('offers older bills when there are more than are shown', async () => {
    const bill = { id: 'bill-1', bill_number: 'INS-202611-0001', status: 'draft', insurance_provider: 'GLICO Healthcare', claims: [] }
    mocks.getInsuranceBillingWorkspace.mockResolvedValue({ toBill: [], bills: [bill], hasMoreBills: true })

    renderPage('/insurance-billing?tab=drafts')
    fireEvent.click(await screen.findByRole('button', { name: 'Show older bills' }))

    await waitFor(() => expect(mocks.getInsuranceBillingWorkspace).toHaveBeenLastCalledWith({ billLimit: 600 }))
  })

  it('hides the older-bills button when nothing is hidden', async () => {
    mocks.getInsuranceBillingWorkspace.mockResolvedValue({ toBill: [], bills: [], hasMoreBills: false })
    renderPage('/insurance-billing?tab=drafts')
    await screen.findByText(/No bills waiting to be submitted/)
    expect(screen.queryByRole('button', { name: 'Show older bills' })).toBeNull()
  })

  it('explains when billing cannot load', async () => {
    mocks.getInsuranceBillingWorkspace.mockRejectedValue(new Error('Insurance billing needs an internet connection.'))
    renderPage()
    expect(await screen.findByText('Insurance billing needs an internet connection.')).toBeTruthy()
  })
})
