import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { mayRefundSales } from './refundPermission'

describe('mayRefundSales', () => {
  it.each([
    ['admin', false, true],
    [' Admin ', false, true],
    ['pharmacist', true, true],
    ['cashier', true, true],
    ['pharmacist', false, false],
    ['super_admin', false, false],
    ['', undefined, false],
  ])('role "%s" with permission %s: %s', (role, canRefund, expected) => {
    expect(mayRefundSales(role, canRefund)).toBe(expected)
  })

  it('is the rule for both the till button and the refund request', async () => {
    const read = async (file) => await fs.readFile(path.resolve(file), 'utf8')
    expect(await read('src/pages/Sales.jsx')).toContain('const canProcessRefund = mayRefundSales(role, profile?.can_refund)')
    expect(await read('src/services/salesService.js')).toContain('if (!mayRefundSales(role, canRefund)) {')
  })
})
