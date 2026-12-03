import { test, expect } from '@playwright/test'
import { installFakeBackend, FAKE_CLOUD_ORIGIN } from './support/fakeBackend.js'
import { findPanelProblems } from './support/layoutChecks.js'

// NHIS-010: on the real NHIS page, adding a medicine the patient still has offers "Allow an early refill?" to an
// approver, and adds the medicine only after a reason is saved. Everything here is invented.
const DRUG = {
  id: 'nhis-drug-guard-1',
  organization_id: 'org-guard-1',
  code: 'TESTMED1',
  description: 'Testmedicine Tablet 20mg',
  generic_name: 'Testmedicine',
  strength: '20mg',
  dosage_form: 'Tablet',
  unit: 'tablet',
  unit_price: 2,
  price: 2,
  category: 'Tablet',
  is_active: true,
}

const EARLIER_SUPPLY = {
  severity: 'strong_warning',
  match_type: 'early_refill_review',
  medicine_code: 'TESTMED1',
  medicine_description: 'Testmedicine Tablet 20mg',
  previous_dispensed_date: '2030-03-01',
  coverage_end_date: '2030-03-30',
  remaining_days: 20,
  source_label: 'Another Test Pharmacy With A Deliberately Long Name For Small Screens',
  previous_claim_reference: null,
  risk_reasons: ['Previous supply was recorded by another participating facility.'],
}

test('an early refill is added only after an approver gives a reason', async ({ page }) => {
  await installFakeBackend(page, 'admin', { tables: { nhis_drugs: [DRUG] } })
  const approvals = []
  let approved = false
  const answer = (route, body) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
    body: JSON.stringify(body),
  })
  await page.route(`${FAKE_CLOUD_ORIGIN}/rest/v1/rpc/*`, (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback()
    const name = new URL(route.request().url()).pathname.split('/').pop()
    if (name === 'check_nhis_active_medication_overlap') return answer(route, [EARLIER_SUPPLY])
    if (name === 'get_nhis_early_refill_status') return answer(route, { approved })
    if (name === 'approve_nhis_early_refill') {
      approvals.push(route.request().postDataJSON())
      approved = true
      return answer(route, { id: 'approval-guard-1' })
    }
    return route.fallback()
  })

  await page.goto('/nhis')
  await page.getByRole('button', { name: 'New Claim' }).first().click()
  await page.getByPlaceholder('12345678 or GHA-XXXXXXXXX-X').fill('90000001')
  await page.getByRole('button', { name: 'Add Medicine' }).first().click()

  const medicineBox = page.locator('.modal-panel--medicine')
  await medicineBox.getByPlaceholder('Search medicine or enter NHIS code').fill('Testmedicine')
  await medicineBox.locator('.drug-dropdown-item').first().click()
  await medicineBox.locator('input[type="number"]').first().fill('30')
  for (const [label, value] of [['Medicine dose', '20 mg'], ['Medicine frequency', 'Daily'], ['Medicine duration', '30 days']]) {
    await medicineBox.getByLabel(label, { exact: true }).fill(value)
    await medicineBox.getByLabel(label, { exact: true }).press('Tab')
  }
  await medicineBox.getByRole('button', { name: '+ Add', exact: true }).click()

  const dialog = page.getByRole('dialog', { name: 'Allow an early refill?' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Another pharmacy supplied this medicine.')).toBeVisible()
  expect(await findPanelProblems(page, '.early-refill', 'The early refill box')).toEqual([])

  // Nothing is added or recorded until a reason is given and the prescriber is confirmed.
  const allow = dialog.getByRole('button', { name: 'Allow early refill' })
  await expect(allow).toBeInViewport()
  await allow.click()
  await expect(dialog.getByRole('alert')).toHaveText('Choose the reason.')
  await dialog.getByLabel('Reason').selectOption('prescriber_requested')
  await allow.click()
  await expect(dialog.getByRole('alert')).toContainText('Tick the box')
  // The message must be on screen, not hidden in the part of the box that scrolls.
  await expect(dialog.getByRole('alert')).toBeInViewport({ ratio: 1 })
  expect(await dialog.getByRole('alert').evaluate((element) => !element.closest('.early-refill__body'))).toBe(true)
  expect(approvals).toHaveLength(0)
  await page.screenshot({ path: test.info().outputPath('early-refill-message.png') })
  await dialog.getByRole('checkbox').check()
  await page.screenshot({ path: test.info().outputPath('early-refill-dialog.png') })
  await allow.click()

  await expect(dialog).toBeHidden()
  expect(approvals).toHaveLength(1)
  expect(approvals[0]).toMatchObject({
    p_member_no: '90000001',
    p_medicine_code: 'TESTMED1',
    p_reason_code: 'prescriber_requested',
    p_prescriber_confirmed: true,
  })
  expect(approvals[0].p_quantity).toBeGreaterThan(0)
  expect(approvals[0].p_dispensing_date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  // The medicine is now on the claim.
  await expect(page.getByText('Testmedicine Tablet 20mg').first()).toBeVisible()
  await expect(page.getByText('Medicine was not added', { exact: false })).toHaveCount(0)
})
