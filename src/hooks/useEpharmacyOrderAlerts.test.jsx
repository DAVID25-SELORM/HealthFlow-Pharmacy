import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const countNewEpharmacyOrders = vi.fn()
vi.mock('../services/epharmacyOrderAlerts', () => ({ countNewEpharmacyOrders: (...args) => countNewEpharmacyOrders(...args) }))
vi.mock('../lib/appEvents', () => ({ subscribeToHealthflowDataChanged: () => () => {} }))

import { useEpharmacyOrderAlerts } from './useEpharmacyOrderAlerts'

describe('EPHARM-003: bell alert for new online orders', () => {
  beforeEach(() => countNewEpharmacyOrders.mockReset())

  it('shows one alert with the number of orders waiting', async () => {
    countNewEpharmacyOrders.mockResolvedValue(3)
    const { result } = renderHook(() => useEpharmacyOrderAlerts({ enabled: true, organizationId: 'org-1' }))
    await waitFor(() => expect(result.current).toHaveLength(1))
    expect(result.current[0]).toMatchObject({ id: 'epharmacy-new-orders', count: 3, path: '/e-pharmacy?tab=orders' })
    expect(countNewEpharmacyOrders).toHaveBeenCalledWith('org-1')
  })

  it('shows nothing when no order is waiting', async () => {
    countNewEpharmacyOrders.mockResolvedValue(0)
    const { result } = renderHook(() => useEpharmacyOrderAlerts({ enabled: true, organizationId: 'org-1' }))
    await waitFor(() => expect(countNewEpharmacyOrders).toHaveBeenCalled())
    expect(result.current).toEqual([])
  })

  it('does not look when switched off or without a pharmacy', () => {
    renderHook(() => useEpharmacyOrderAlerts({ enabled: false, organizationId: 'org-1' }))
    renderHook(() => useEpharmacyOrderAlerts({ enabled: true, organizationId: null }))
    expect(countNewEpharmacyOrders).not.toHaveBeenCalled()
  })
})
