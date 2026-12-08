import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import RestrictedInventory from './RestrictedInventory'

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
  useTenant: vi.fn(),
  getRestrictedInventory: vi.fn(),
  getAllOrganizations: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({ useAuth: mocks.useAuth }))
vi.mock('../context/TenantContext', () => ({ useTenant: mocks.useTenant }))
vi.mock('../services/restrictedInventoryService', () => ({
  getRestrictedInventory: mocks.getRestrictedInventory,
  getRestrictedInventoryAudit: vi.fn(),
  updateRestrictedInventoryStatus: vi.fn(),
}))
vi.mock('../services/tenantAdminService', () => ({ getAllOrganizations: mocks.getAllOrganizations }))

describe('Restricted Inventory', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getRestrictedInventory.mockResolvedValue([])
    mocks.getAllOrganizations.mockResolvedValue([
      { id: 'shop-1', name: 'Corner Chemical', organization_type: 'chemical_shop' },
      { id: 'pharm-1', name: 'City Pharmacy', organization_type: 'pharmacy' },
    ])
  })

  it('lets a super admin choose which Chemical Shop to review', async () => {
    mocks.useAuth.mockReturnValue({ role: 'super_admin' })
    mocks.useTenant.mockReturnValue({ organization: null, organizationId: null })
    render(<RestrictedInventory />)
    expect(await screen.findByRole('option', { name: 'Corner Chemical' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'City Pharmacy' })).toBeNull()
    expect(mocks.getRestrictedInventory).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'shop-1' } })
    await waitFor(() => expect(mocks.getRestrictedInventory).toHaveBeenCalledWith('shop-1'))
  })

  it('shows a Chemical Shop its own stock with no picker', async () => {
    mocks.useAuth.mockReturnValue({ role: 'admin' })
    mocks.useTenant.mockReturnValue({ organization: { organization_type: 'chemical_shop' }, organizationId: 'shop-9' })
    render(<RestrictedInventory />)
    await waitFor(() => expect(mocks.getRestrictedInventory).toHaveBeenCalledWith('shop-9'))
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(mocks.getAllOrganizations).not.toHaveBeenCalled()
  })
})
