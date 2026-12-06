import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Insurers from './Insurers'

const mocks = vi.hoisted(() => ({
  getInsuranceProviders: vi.fn(),
  saveInsuranceProvider: vi.fn(),
  notify: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ organization: { id: 'org-1' } }) }))
vi.mock('../context/NotificationContext', () => ({ useNotification: () => ({ notify: mocks.notify }) }))
vi.mock('../services/drugService', () => ({ getAllDrugs: vi.fn().mockResolvedValue([]) }))
vi.mock('../services/insuranceService', () => ({
  getInsuranceProviders: mocks.getInsuranceProviders,
  saveInsuranceProvider: mocks.saveInsuranceProvider,
  saveInsuranceProviderPrices: vi.fn(),
  deleteInsuranceProviderPrice: vi.fn(),
}))

const list = () => screen.getByRole('list')

describe('Insurers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('lists the standard insurers before any are set up, and sets one up with its name filled in', async () => {
    mocks.getInsuranceProviders.mockResolvedValue({ providers: [] })
    mocks.saveInsuranceProvider.mockResolvedValue({ id: 'p-1' })
    render(<Insurers />)

    const glico = (await within(await screen.findByRole('list')).findByText('GLICO Healthcare')).closest('button')
    expect(within(glico).getByText('Not set up: normal prices, no limit')).toBeTruthy()
    expect(within(list()).queryByText('NHIS')).toBeNull()

    fireEvent.click(glico)
    fireEvent.click(screen.getByRole('button', { name: 'Set up GLICO Healthcare' }))
    expect(screen.getByDisplayValue('GLICO Healthcare')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Per-visit limit/), { target: { value: '300' } })
    fireEvent.change(screen.getByLabelText(/Visits allowed per month/), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save insurer' }))

    await waitFor(() => expect(mocks.saveInsuranceProvider).toHaveBeenCalledWith(expect.objectContaining({
      id: undefined, name: 'GLICO Healthcare', perVisitLimit: '300', maxVisitsPerMonth: '3',
    })))
    expect(mocks.notify).toHaveBeenCalledWith('Insurer added.', 'success')
  })

  it('shows a set-up insurer once, with its limit, and finds insurers by name', async () => {
    mocks.getInsuranceProviders.mockResolvedValue({
      providers: [{ id: 'p-1', name: 'glico healthcare', per_visit_limit: 300, is_active: true, prices: [] }],
    })
    render(<Insurers />)

    const items = (await within(await screen.findByRole('list')).findAllByText(/glico healthcare/i)).map((node) => node.closest('button'))
    expect(items).toHaveLength(1)
    expect(within(items[0]).getByText(/Limit GHS 300.00 per visit/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Edit insurer/ })).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('Find an insurer'), { target: { value: 'acacia' } })
    expect(within(list()).getAllByRole('listitem')).toHaveLength(1)
    expect(within(list()).getByText('Acacia Health Insurance')).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('Find an insurer'), { target: { value: 'zzz' } })
    expect(within(list()).getByText(/No insurer matches/)).toBeTruthy()
  })
})
