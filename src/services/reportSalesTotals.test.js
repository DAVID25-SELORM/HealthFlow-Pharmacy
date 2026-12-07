import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { isCompletedSale } from '../utils/saleStatus'
import { normalizeReportBundle } from './reportsService'

const sale = (payment_status, net_amount, quantity) => ({ payment_status, net_amount, sale_items: [{ quantity }] })

it('totals completed sales and keeps every sale in the list', () => {
  const sales = [sale('completed', 10, 1), sale(undefined, 5, 2), sale('refunded', 100, 4), sale('Cancelled', 100, 4), sale('pending', 100, 4)]
  const bundle = normalizeReportBundle({ sales })
  expect(bundle.sales).toHaveLength(5)
  expect(bundle.metrics).toMatchObject({ salesCount: 2, salesAmount: 15, soldLineItems: 2, unitsSold: 3 })
  expect(sales.filter(isCompletedSale)).toHaveLength(2)
})

// The cloud and offline servers work out their own totals, which the page shows as they are.
it.each([
  ['supabase/functions/tier-access/index.ts', 'cloud', 'completedSales.reduce<Record<string, number>>'],
  ['local-branch-server/src/reportsRepository.js', 'offline', 'dailySales: getDailySales(completedSales)'],
])('%s builds its sales totals from completed sales (%s)', (file, _label, dailySales) => {
  const source = readFileSync(file, 'utf8')
  for (const total of ['salesCount: completedSales.length', 'salesAmount: completedSales.reduce', 'soldLineItems: completedSales.reduce', 'unitsSold: completedSales.reduce', dailySales]) {
    expect(source).toContain(total)
  }
})
