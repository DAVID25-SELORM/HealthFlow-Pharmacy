import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import TenantAdmin from './TenantAdmin'

vi.mock('../services/cccIntegrationService', () => ({
  cccIntegration: vi.fn(async () => ({ policy: { provider:'existing', enabled:true, status:'existing_configuration' }, history:[], requests:[] })),
}))

const mocks = vi.hoisted(() => ({
  checkSubdomainAvailable: vi.fn(),
  createPharmacyTenant: vi.fn(),
  getOrganizationUsers: vi.fn(),
  getTenantAdminDashboard: vi.fn(),
  notify: vi.fn(),
  updateOrganizationDetails: vi.fn(),
  updateOrganizationStatus: vi.fn(),
  updateOrganizationUser: vi.fn(),
  updateSubscriptionTier: vi.fn(),
}))

vi.mock('../context/NotificationContext', () => ({
  useNotification: () => ({ notify: mocks.notify }),
}))

vi.mock('../services/tenantAdminService', () => ({
  getTenantAdminDashboard: mocks.getTenantAdminDashboard,
  createPharmacyTenant: mocks.createPharmacyTenant,
  updateOrganizationStatus: mocks.updateOrganizationStatus,
  updateSubscriptionTier: mocks.updateSubscriptionTier,
  updateOrganizationDetails: mocks.updateOrganizationDetails,
  updateOrganizationUser: mocks.updateOrganizationUser,
  getOrganizationUsers: mocks.getOrganizationUsers,
  checkSubdomainAvailable: mocks.checkSubdomainAvailable,
}))

describe('TenantAdmin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.sessionStorage.clear()
  })

  it('filters across all pages and resets pagination when criteria change', async () => {
    mocks.getTenantAdminDashboard.mockResolvedValue({
      organizations: Array.from({ length: 10 }, (_, index) => ({
        id: `org-${index}`, name: `Facility ${index}`, subdomain: `facility-${index}`,
        status: index === 9 ? 'trial' : 'active', subscription_tier: 'basic',
        organization_type: index === 9 ? 'hospital' : 'pharmacy', plan_code: 'starter',
        created_at: '2026-04-01T09:00:00.000Z',
      })), userCounts: {}, branchCounts: {},
    })
    render(<TenantAdmin />)
    await screen.findByText('Showing 1 to 8 of 10 facilities')
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByText('Facility 9')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by status' }), { target: { value: 'trial' } })
    expect(screen.getByText('Showing 1 to 1 of 1 facilities')).toBeInTheDocument()
    expect(screen.queryByText('Facility 8')).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search facilities' }), { target: { value: 'missing' } })
    expect(screen.getByText('No facilities match your filters.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.getByText('Showing 1 to 8 of 10 facilities')).toBeInTheDocument()
  })

  it('reopens the saved organization detail panel after a same-tab refresh', async () => {
    window.sessionStorage.setItem('healthflow.tenantAdmin.expandedOrgId', JSON.stringify('org-1'))

    mocks.getTenantAdminDashboard.mockResolvedValue({
      organizations: [
        {
          id: 'org-1',
          name: 'Alpha Pharmacy',
          subdomain: 'alpha',
          status: 'active',
          subscription_tier: 'pro',
          created_at: '2026-04-01T09:00:00.000Z',
          email: 'hello@alpha.test',
        },
      ],
      userCounts: { 'org-1': 2 },
      branchCounts: { 'org-1': 1 },
    })
    mocks.getOrganizationUsers.mockResolvedValue([
      {
        id: 'user-1',
        full_name: 'Alice Mensah',
        email: 'alice@alpha.test',
        role: 'admin',
        is_active: true,
        created_at: '2026-04-03T10:00:00.000Z',
      },
    ])

    render(<TenantAdmin />)

    await waitFor(() => {
      expect(screen.getByText('Users in Alpha Pharmacy')).toBeInTheDocument()
    })

    await waitFor(() => {
      expect(mocks.getOrganizationUsers).toHaveBeenCalledWith('org-1')
      expect(screen.getByText('Alice Mensah')).toBeInTheDocument()
    })
  })

  it('says when a facility user list cannot be loaded, and can try again', async () => {
    window.sessionStorage.setItem('healthflow.tenantAdmin.expandedOrgId', JSON.stringify('org-1'))
    mocks.getTenantAdminDashboard.mockResolvedValue({
      organizations: [{ id: 'org-1', name: 'Alpha Pharmacy', subdomain: 'alpha', status: 'active', subscription_tier: 'pro', created_at: '2026-04-01T09:00:00.000Z' }],
      userCounts: {},
      branchCounts: {},
    })
    mocks.getOrganizationUsers
      .mockRejectedValueOnce(new Error('Connection lost.'))
      .mockResolvedValue([{ id: 'user-1', full_name: 'Alice Mensah', email: 'alice@alpha.test', role: 'admin', is_active: true }])

    render(<TenantAdmin />)

    expect(await screen.findByText(/users could not be loaded/i)).toHaveTextContent('Connection lost.')
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Alice Mensah')).toBeInTheDocument()
  })

  it('asks before saving a status or tier picked in the facility list', async () => {
    mocks.getTenantAdminDashboard.mockResolvedValue({
      organizations: [{
        id: 'org-1', name: 'Alpha Pharmacy', subdomain: 'alpha', status: 'active', subscription_tier: 'pro',
        created_at: '2026-04-01T09:00:00.000Z',
      }],
      userCounts: {}, branchCounts: {},
    })
    const asked = []
    let answer = false
    const respond = (event) => {
      event.detail.markHandled()
      asked.push(event.detail)
      event.detail.resolve(answer)
    }
    window.addEventListener('healthflow:app-dialog', respond)

    render(<TenantAdmin />)
    const status = await screen.findByDisplayValue('Active', { selector: 'select.status-select' })
    const tier = screen.getByDisplayValue('Professional', { selector: 'select.tier-select' })

    fireEvent.change(status, { target: { value: 'suspended' } })
    fireEvent.change(tier, { target: { value: 'basic' } })

    await waitFor(() => expect(asked).toHaveLength(2))
    expect(asked[0].title).toBe('Change status for "Alpha Pharmacy"?')
    expect(asked[0].warning).toContain('locked out')
    expect(asked[1].title).toBe('Change tier for "Alpha Pharmacy"?')
    expect(mocks.updateOrganizationStatus).not.toHaveBeenCalled()
    expect(mocks.updateSubscriptionTier).not.toHaveBeenCalled()
    expect(status).toHaveValue('active')
    expect(tier).toHaveValue('pro')

    answer = true
    fireEvent.change(status, { target: { value: 'suspended' } })
    await waitFor(() => expect(mocks.updateOrganizationStatus).toHaveBeenCalledWith('org-1', 'suspended'))
    fireEvent.change(await screen.findByDisplayValue('Professional', { selector: 'select.tier-select' }), { target: { value: 'basic' } })
    await waitFor(() => expect(mocks.updateSubscriptionTier).toHaveBeenCalledWith('org-1', 'basic'))

    window.removeEventListener('healthflow:app-dialog', respond)
  })

  it('sends only the dates the administrator changed when saving a facility', async () => {
    mocks.getTenantAdminDashboard.mockResolvedValue({
      organizations: [{
        id: 'org-1', name: 'Alpha Pharmacy', subdomain: 'alpha', status: 'active', subscription_tier: 'pro',
        created_at: '2026-04-01T09:00:00.000Z',
        last_payment_at: '2026-11-05T14:32:10.000Z',
        subscription_ends_at: '2027-01-01T00:00:00.000Z',
      }],
      userCounts: {}, branchCounts: {},
    })
    mocks.updateOrganizationDetails.mockResolvedValue({})

    const { container } = render(<TenantAdmin />)
    fireEvent.click(await screen.findByTitle('Edit facility'))
    const subscriptionEnds = container.querySelector('input[type="date"][value="2027-01-01"]')
    fireEvent.change(subscriptionEnds, { target: { value: '2027-06-30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => expect(mocks.updateOrganizationDetails).toHaveBeenCalled())
    const sent = mocks.updateOrganizationDetails.mock.calls[0][1]
    expect(sent.subscriptionEndsAt).toBe('2027-06-30T00:00:00.000Z')
    expect(sent.lastPaymentAt).toBeUndefined()
    expect(sent.trialEndsAt).toBeUndefined()
    expect(sent.nextPaymentDueAt).toBeUndefined()
  })

  it('allows tenant admin to assign extra staff roles', async () => {
    window.sessionStorage.setItem('healthflow.tenantAdmin.expandedOrgId', JSON.stringify('org-1'))

    mocks.getTenantAdminDashboard.mockResolvedValue({
      organizations: [
        {
          id: 'org-1',
          name: 'Alpha Pharmacy',
          subdomain: 'alpha',
          status: 'active',
          subscription_tier: 'pro',
          created_at: '2026-04-01T09:00:00.000Z',
          email: 'hello@alpha.test',
        },
      ],
      userCounts: { 'org-1': 1 },
      branchCounts: { 'org-1': 1 },
    })
    mocks.getOrganizationUsers.mockResolvedValue([
      {
        id: 'user-1',
        full_name: 'Alice Mensah',
        email: 'alice@alpha.test',
        role: 'assistant',
        assigned_roles: ['assistant'],
        is_active: true,
        created_at: '2026-04-03T10:00:00.000Z',
      },
    ])
    mocks.updateOrganizationUser.mockResolvedValue({
      id: 'user-1',
      full_name: 'Alice Mensah',
      email: 'alice@alpha.test',
      role: 'assistant',
      assigned_roles: ['assistant', 'claims_officer'],
      is_active: true,
    })

    render(<TenantAdmin />)

    await waitFor(() => {
      expect(screen.getByText('Alice Mensah')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTitle('Edit user'))
    fireEvent.click(screen.getByLabelText('Claims Officer'))
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => {
      expect(mocks.updateOrganizationUser).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({
          role: 'assistant',
          assignedRoles: ['assistant', 'claims_officer'],
        })
      )
    })
  })
})
