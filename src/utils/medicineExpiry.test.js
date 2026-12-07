import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { getExpiredSaleMessage, isExpiredMedicine } from './medicineExpiry'

const now = new Date('2026-12-07T23:30:00Z')

it('treats a medicine as expired only after its expiry date', () => {
  expect(isExpiredMedicine({ expiry_date: '2026-12-06' }, now)).toBe(true)
  expect(isExpiredMedicine({ expiry_date: '2026-12-07' }, now)).toBe(false)
  expect(isExpiredMedicine({ expiry_date: '2027-01-01' }, now)).toBe(false)
  expect(isExpiredMedicine({ expiry_date: null }, now)).toBe(false)
  expect(isExpiredMedicine({}, now)).toBe(false)
})

it('says which medicine, when it expired and what to do', () => {
  expect(getExpiredSaleMessage({ name: 'Old Syrup', expiry_date: '2026-03-12' }))
    .toBe('Old Syrup expired on 12 Mar 2026 and cannot be sold. If the date is wrong, correct it in Inventory.')
})

it('is checked by the till when adding and completing, and by the offline server', () => {
  const till = readFileSync('src/pages/Sales.jsx', 'utf8')
  expect(till).toContain('if (isExpiredMedicine(drug)) {')
  expect(till).toContain('.find((line) => isExpiredMedicine(line))')
  expect(till).toContain('disabled={soldOut || expired || posLocked}')
  expect(readFileSync('local-branch-server/src/salesRepository.js', 'utf8')).toContain('expiry < nowIso().slice(0, 10)')
})
