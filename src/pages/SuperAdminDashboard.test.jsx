import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SuperAdminDashboard from './SuperAdminDashboard'

const mocks = vi.hoisted(() => ({
  getTenantAdminDashboard: vi.fn(),
  getOverdueInvoiceCounts: vi.fn(),
  navigate: vi.fn(),
}))

vi.mock('react-router-dom', () => ({
  useNavigate: () => mocks.navigate,
}))

vi.mock('../services/tenantAdminService', () => ({
  getTenantAdminDashboard: mocks.getTenantAdminDashboard,
}))

vi.mock('../services/overdueInvoicesService', () => ({
  getOverdueInvoiceCounts: mocks.getOverdueInvoiceCounts,
}))

describe('SuperAdminDashboard', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-04-18T12:00:00+01:00'))
    vi.clearAllMocks()
    mocks.getOverdueInvoiceCounts.mockResolvedValue({})
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders platform metrics and setup alerts from the tenant snapshot', async () => {
    mocks.getTenantAdminDashboard.mockResolvedValue({
      organizations: [
        {
          id: 'org-1',
          name: 'Alpha Pharmacy',
          status: 'active',
          subscription_tier: 'pro',
          created_at: '2026-04-01T09:00:00.000Z',
          updated_at: '2026-04-18T08:30:00.000Z',
          subscription_ends_at: '2026-04-21T00:00:00.000Z',
          email: 'hello@alpha.test',
          phone: '+233 000 111 222',
        },
        {
          id: 'org-2',
          name: 'Beta Pharmacy',
          status: 'trial',
          subscription_tier: 'basic',
          created_at: '2026-04-16T10:00:00.000Z',
          updated_at: '2026-04-17T14:15:00.000Z',
          trial_ends_at: '2026-04-25T00:00:00.000Z',
          email: null,
          phone: '+233 000 111 333',
        },
      ],
      userCounts: {
        'org-1': 5,
        'org-2': 1,
      },
      branchCounts: {
        'org-1': 2,
        'org-2': 0,
      },
    })

    render(<SuperAdminDashboard />)

    await waitFor(() => {
      expect(screen.getByText('Platform command center')).toBeInTheDocument()
    })

    expect(screen.getByText('Total Pharmacies')).toBeInTheDocument()
    expect(screen.getByText('Platform Users')).toBeInTheDocument()
    expect(screen.getByText('Renewal watchlist')).toBeInTheDocument()
    expect(screen.getAllByText('Alpha Pharmacy').length).toBeGreaterThan(0)
    expect(screen.getByText('Beta Pharmacy needs its first branch.')).toBeInTheDocument()
    expect(screen.getByText('Beta Pharmacy is missing a contact email or phone number.')).toBeInTheDocument()
  })

  it('lists overdue facilities apart from renewals coming up, including unpaid invoices', async () => {
    const facility = (id, name, ends) => ({
      id, name, status: 'active', subscription_tier: 'basic', subscription_ends_at: ends,
      created_at: '2026-04-01T09:00:00.000Z', email: 'a@b.test', phone: '+233 000 000 000',
    })
    mocks.getTenantAdminDashboard.mockResolvedValue({
      organizations: [
        facility('late', 'Late Pharmacy', '2025-01-01T00:00:00.000Z'),
        facility('owing', 'Owing Pharmacy', '2027-01-01T00:00:00.000Z'),
        facility('soon', 'Soon Pharmacy', '2026-04-20T00:00:00.000Z'),
      ],
      userCounts: { late: 1, owing: 1, soon: 1 },
      branchCounts: { late: 1, owing: 1, soon: 1 },
    })
    mocks.getOverdueInvoiceCounts.mockResolvedValue({ owing: 2 })
    render(<SuperAdminDashboard />)
    expect(await screen.findByText('2 unpaid invoices past due')).toBeInTheDocument()
    expect(screen.getByText(/Subscription overdue by/)).toBeInTheDocument()
    expect(screen.getByText('Renewals due soon').parentElement).toHaveTextContent('1')
    expect(screen.getByText('Attention Needed').closest('article')).toHaveTextContent('2 overdue, 1 due soon')
  })

  it('counts every setup gap, not just the ones listed', async () => {
    mocks.getTenantAdminDashboard.mockResolvedValue({
      organizations: Array.from({ length: 12 }, (_, index) => ({
        id: `org-${index}`, name: `Facility ${index}`, status: 'active', subscription_tier: 'basic',
        created_at: '2026-04-01T09:00:00.000Z', email: 'a@b.test', phone: '+233 000 000 000',
      })),
      userCounts: {},
      branchCounts: {},
    })
    render(<SuperAdminDashboard />)
    await screen.findByText('Platform command center')
    expect(screen.getByText('Setup gaps').parentElement).toHaveTextContent('24')
    expect(screen.getByText('Attention Needed').closest('article')).toHaveTextContent('24')
    expect(screen.getByText(/Showing 8 of 24 setup gaps/)).toBeInTheDocument()
  })
})
