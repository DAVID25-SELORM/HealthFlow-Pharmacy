import { beforeEach, describe, expect, it, vi } from 'vitest'

const eq = vi.fn()
const select = vi.fn()
vi.mock('../lib/supabase', () => ({ supabase: { from: () => ({ select: (...a) => select(...a) }) } }))

import { countNewEpharmacyOrders } from './epharmacyOrderAlerts'

describe('countNewEpharmacyOrders', () => {
  beforeEach(() => {
    eq.mockReset()
    select.mockReset()
    const chain = { eq: (...a) => { eq(...a); return a[0] === 'status' ? Promise.resolve(chain.result) : chain } }
    chain.result = { count: 4, error: null }
    select.mockReturnValue(chain)
    select.chain = chain
  })

  it('counts only orders waiting for review at this pharmacy', async () => {
    expect(await countNewEpharmacyOrders('org-1')).toBe(4)
    expect(eq).toHaveBeenCalledWith('seller_organization_id', 'org-1')
    expect(eq).toHaveBeenCalledWith('status', 'pending_review')
  })

  it('gives zero without a pharmacy or on any error', async () => {
    expect(await countNewEpharmacyOrders('')).toBe(0)
    select.chain.result = { count: null, error: new Error('boom') }
    expect(await countNewEpharmacyOrders('org-1')).toBe(0)
  })
})
