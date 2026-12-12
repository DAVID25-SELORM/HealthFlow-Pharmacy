import { test, expect } from '@playwright/test'
import { installFakeBackend, FAKE_CLOUD_ORIGIN } from './support/fakeBackend.js'
import { findPanelProblems } from './support/layoutChecks.js'

// SALES-001: on the real till, the seller adds how to take a medicine, sells it, and gets the slip. The dialogs have
// to fit a small phone, with their buttons in reach. Everything here is invented.
const MEDICINE = {
  id: 'med-instructions-1',
  organization_id: 'org-guard-1',
  name: 'Testmedicine Tablet With A Deliberately Long Name For Small Screens 500mg',
  generic_name: 'Testmedicine',
  category: 'Tablet',
  unit: 'tablet',
  quantity: 40,
  price: 2,
  expiry_date: '2030-12-31',
  status: 'active',
  is_active: true,
}

const SHIFT = {
  id: 'shift-instructions-1',
  organization_id: 'org-guard-1',
  branch_id: 'branch-guard-1',
  status: 'open',
  opening_cash: 0,
  opened_at: '2030-01-01T08:00:00Z',
}

const answer = (route, body, status = 200) => route.fulfill({
  status,
  contentType: 'application/json',
  headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' },
  body: JSON.stringify(body),
})

test('a seller adds instructions, sells the medicine and gets the slip', async ({ page }) => {
  const crashes = []
  page.on('pageerror', (error) => crashes.push(error.message))
  await installFakeBackend(page, 'cashier', { tables: { drugs: [MEDICINE], shifts: [SHIFT] } })
  // In cloud mode the till gets its medicines from this cloud function.
  await page.route(`${FAKE_CLOUD_ORIGIN}/functions/v1/tier-access`, (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback()
    return route.request().postDataJSON()?.action === 'get_drugs' ? answer(route, { drugs: [MEDICINE] }) : route.fallback()
  })
  const saved = []
  await page.route(`${FAKE_CLOUD_ORIGIN}/rest/v1/rpc/create_sale_transaction`, (route) => (
    route.request().method() === 'OPTIONS' ? route.fallback() : answer(route, { sale_id: 'sale-instructions-1', sale_number: 'TEST-SALE-1' })
  ))
  await page.route(`${FAKE_CLOUD_ORIGIN}/rest/v1/sale_medicine_instructions*`, (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    saved.push(route.request().postDataJSON())
    return answer(route, [], 201)
  })
  // Counts print requests from any frame, instead of opening a print window.
  await page.addInitScript(() => { window.print = () => { window.top.printRequests = (window.top.printRequests || 0) + 1 } })

  const fitsTheScreen = async (dialog, button) => {
    expect(await findPanelProblems(page, '.med-instructions')).toEqual([])
    const box = await dialog.getByRole('button', { name: button }).boundingBox()
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height)
  }

  await page.goto('/sales')
  // Medicines are listed only once the seller starts typing in the search box.
  await page.getByPlaceholder(/Search drug/).fill('Testmedicine')
  await page.getByText(MEDICINE.name).first().click()
  // The cart's heading stays on one line beside the new button.
  const heading = await page.getByRole('heading', { name: 'Selected Items' }).boundingBox()
  expect(heading.height).toBeLessThan(40)

  await page.getByRole('button', { name: '+ Add instructions' }).click()
  const dialog = page.getByRole('dialog', { name: 'Medicine instructions' })
  await fitsTheScreen(dialog, 'Save instructions')
  await expect(dialog.getByLabel('Other amount')).toHaveValue('')

  await dialog.getByRole('button', { name: 'Save instructions' }).click()
  await expect(dialog.getByRole('alert')).toBeInViewport()

  await dialog.getByRole('group', { name: 'How much each time' }).getByRole('button', { name: '2', exact: true }).click()
  await dialog.getByRole('group', { name: 'How many times a day' }).getByRole('button', { name: '3', exact: true }).click()
  await dialog.getByRole('group', { name: 'For how many days (optional)' }).getByRole('button', { name: '5', exact: true }).click()
  await expect(dialog.getByText('Take 2 tablets, 3 times a day, for 5 days.')).toBeInViewport()
  await fitsTheScreen(dialog, 'Save instructions')
  await dialog.getByRole('button', { name: 'Save instructions' }).click()
  await expect(page.getByRole('button', { name: 'Take 2 tablets, 3 times a day, for 5 days. (edit)' })).toBeVisible()

  await page.getByRole('spinbutton', { name: 'Cash Received' }).fill('2')
  await page.getByRole('button', { name: /^Complete Sale/ }).click()
  await page.getByRole('button', { name: 'Confirm & Complete Sale' }).click()
  await page.getByRole('button', { name: 'Instructions slip' }).click()

  const preview = page.getByRole('dialog', { name: 'Medicine Instructions slip' })
  await expect(preview.frameLocator('iframe').getByText('Take 2 tablets, 3 times a day, for 5 days.')).toBeVisible()
  await fitsTheScreen(preview, 'Print slip')
  await preview.getByRole('button', { name: 'Print slip' }).click()
  await expect.poll(() => page.evaluate(() => window.printRequests || 0)).toBe(1)

  expect(saved).toEqual([{
    sale_id: 'sale-instructions-1',
    organization_id: 'org-guard-1',
    lines: [{
      drug_id: MEDICINE.id,
      name: MEDICINE.name,
      instructions: { unit: 'tablet', amount: 2, timesPerDay: 3, whenNeeded: false, days: 5, timesOfDay: ['morning', 'afternoon', 'evening'], note: '' },
    }],
  }])
  expect(crashes).toEqual([])
})
