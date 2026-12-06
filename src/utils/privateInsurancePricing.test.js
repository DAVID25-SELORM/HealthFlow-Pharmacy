import { describe, expect, it } from 'vitest'
import {
  buildPrivateInsuranceClaimItems,
  calculatePrivateInsuranceCover,
  findInsurerConfig,
  getMonthBounds,
  normalizeMedicineKey,
} from './privateInsurancePricing'

const items = [
  { drugId: 'd-para', name: 'Paracetamol 500mg', quantity: 2, price: 10 },
  { drugId: 'd-amox', name: 'Amoxicillin 500mg', quantity: 1, price: 50 },
]

describe('private insurance cover at the till', () => {
  it('covers the whole bill at normal prices when the insurer has no price list or limit', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer: { name: 'Acacia', prices: [] } })
    expect(cover.billTotal).toBe(70)
    expect(cover.insuranceCover).toBe(70)
    expect(cover.patientPays).toBe(0)
    expect(cover.limitApplied).toBe(false)
  })

  it('behaves like today when the insurer is not configured at all', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer: null })
    expect(cover.insuranceCover).toBe(70)
    expect(cover.patientPays).toBe(0)
  })

  it('uses the insurer price for listed medicines and the patient pays the gap', () => {
    const cover = calculatePrivateInsuranceCover({
      items,
      insurer: { name: 'GLICO', prices: [{ drug_id: 'd-amox', medicine_name: 'Amoxicillin 500mg', price: 35 }] },
    })
    expect(cover.lines[1]).toMatchObject({ usesInsurerPrice: true, insurerUnitPrice: 35, priceGap: 15 })
    expect(cover.lines[0]).toMatchObject({ usesInsurerPrice: false, insurerUnitPrice: 10, priceGap: 0 })
    expect(cover.insuranceCover).toBe(55)
    expect(cover.patientPays).toBe(15)
    expect(cover.priceGapTotal).toBe(15)
  })

  it('matches an insurer price by medicine name when the stock row id differs (another branch)', () => {
    const cover = calculatePrivateInsuranceCover({
      items: [{ drugId: 'branch-2-amox', name: '  amoxicillin   500MG ', quantity: 2, price: 50 }],
      insurer: { name: 'GLICO', prices: [{ drug_id: 'd-amox', medicine_name: 'Amoxicillin 500mg', price: 40 }] },
    })
    expect(cover.insuranceCover).toBe(80)
    expect(cover.patientPays).toBe(20)
  })

  it('never lets an insurer price above the selling price raise the cover', () => {
    const cover = calculatePrivateInsuranceCover({
      items: [{ drugId: 'd-para', name: 'Paracetamol 500mg', quantity: 1, price: 10 }],
      insurer: { name: 'X', prices: [{ drug_id: 'd-para', price: 25 }] },
    })
    expect(cover.lines[0].insurerUnitPrice).toBe(10)
    expect(cover.insuranceCover).toBe(10)
  })

  it('caps the insurer share at the per-visit limit and moves the rest to the patient', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer: { name: 'Star', per_visit_limit: 50, prices: [] } })
    expect(cover.insuranceCover).toBe(50)
    expect(cover.patientPays).toBe(20)
    expect(cover.limitApplied).toBe(true)
    expect(cover.amountOverLimit).toBe(20)
  })

  it('applies insurer prices first, then the per-visit limit', () => {
    const cover = calculatePrivateInsuranceCover({
      items,
      insurer: { name: 'Star', per_visit_limit: 40, prices: [{ drug_id: 'd-amox', price: 35 }] },
    })
    expect(cover.insurerPriceTotal).toBe(55)
    expect(cover.insuranceCover).toBe(40)
    expect(cover.patientPays).toBe(30)
  })

  it('does not apply a limit that is not exceeded', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer: { name: 'Star', per_visit_limit: 200, prices: [] } })
    expect(cover.insuranceCover).toBe(70)
    expect(cover.limitApplied).toBe(false)
  })

  it('never covers more than a discounted bill', () => {
    const cover = calculatePrivateInsuranceCover({ items, billTotal: 60, insurer: { name: 'A', prices: [] } })
    expect(cover.insuranceCover).toBe(60)
    expect(cover.patientPays).toBe(0)
  })

  it('finds the insurer configuration by name, ignoring case, and skips inactive insurers', () => {
    const providers = [{ name: 'GLICO Healthcare', is_active: true }, { name: 'Old Insurer', is_active: false }]
    expect(findInsurerConfig(providers, 'glico  healthcare')?.name).toBe('GLICO Healthcare')
    expect(findInsurerConfig(providers, 'Old Insurer')).toBeNull()
    expect(findInsurerConfig(providers, '')).toBeNull()
    expect(normalizeMedicineKey(' A  B ')).toBe('a b')
  })
})

describe('private insurance claim lines', () => {
  it('carries insurer unit prices that add up to the cover', () => {
    const cover = calculatePrivateInsuranceCover({
      items,
      insurer: { name: 'GLICO', prices: [{ drug_id: 'd-amox', price: 35 }] },
    })
    const claimItems = buildPrivateInsuranceClaimItems(cover)
    expect(claimItems).toEqual([
      { drugId: 'd-para', name: 'Paracetamol 500mg', quantity: 2, price: 10 },
      { drugId: 'd-amox', name: 'Amoxicillin 500mg', quantity: 1, price: 35 },
    ])
  })

  it('scales the lines down when the per-visit limit applies', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer: { name: 'Star', per_visit_limit: 35, prices: [] } })
    const claimItems = buildPrivateInsuranceClaimItems(cover)
    const total = claimItems.reduce((sum, item) => sum + item.quantity * item.price, 0)
    expect(total).toBeCloseTo(35, 2)
  })

  it('follows a cashier-adjusted cover and returns no lines when nothing is covered', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer: null })
    const half = buildPrivateInsuranceClaimItems(cover, 35)
    expect(half.reduce((sum, item) => sum + item.quantity * item.price, 0)).toBeCloseTo(35, 2)
    expect(buildPrivateInsuranceClaimItems(cover, 0)).toEqual([])
  })
})

describe('monthly visit limit', () => {
  const insurer = { name: 'Apex', max_visits_per_month: 2, prices: [] }
  const today = '2026-12-10'

  it('covers the visit while the patient is within the allowed visits', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer: { ...insurer, visit_days: ['2026-12-01'] }, today })
    expect(cover.visitsExhausted).toBe(false)
    expect(cover.insuranceCover).toBe(70)
    expect(cover.visitStatus).toMatchObject({ allowed: 2, used: 1, known: true })
  })

  it('covers nothing once the patient has used every visit this month', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer: { ...insurer, visit_days: ['2026-12-01', '2026-12-03'] }, today })
    expect(cover.visitsExhausted).toBe(true)
    expect(cover.insuranceCover).toBe(0)
    expect(cover.patientPays).toBe(70)
    expect(cover.amountNotCoveredByVisits).toBe(70)
  })

  it('treats a second sale on a day the patient was already covered as the same visit', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer: { ...insurer, visit_days: ['2026-12-01', today] }, today })
    expect(cover.visitsExhausted).toBe(false)
    expect(cover.insuranceCover).toBe(70)
  })

  it('does not block cover when the visits are not known', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer, today })
    expect(cover.visitStatus).toMatchObject({ allowed: 2, known: false })
    expect(cover.visitsExhausted).toBe(false)
    expect(cover.insuranceCover).toBe(70)
  })

  it('ignores the rule when the insurer has no monthly limit', () => {
    const cover = calculatePrivateInsuranceCover({ items, insurer: { name: 'Apex', visit_days: ['a', 'b', 'c'] }, today })
    expect(cover.visitStatus).toBeNull()
    expect(cover.insuranceCover).toBe(70)
  })

  it('finds the first and last day of the month', () => {
    expect(getMonthBounds('2026-02-15')).toEqual({ monthStart: '2026-02-01', monthEnd: '2026-02-28' })
    expect(getMonthBounds('2028-02-15').monthEnd).toBe('2028-02-29')
    expect(getMonthBounds('2026-12-10')).toEqual({ monthStart: '2026-12-01', monthEnd: '2026-12-31' })
  })
})
