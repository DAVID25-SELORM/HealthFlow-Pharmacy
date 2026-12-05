import { test, expect } from '@playwright/test'
import { installFakeBackend } from './support/fakeBackend.js'

// The top bar search must stay usable on every computer and tablet width: the
// button reads "Search" on one line, the box is wide enough to type in, and
// nothing else in the top bar sits on top of it.
const WIDTHS = [1025, 1100, 1180, 1280, 1366, 1440, 1536]

test('top bar search stays usable at every computer width', async ({ page }) => {
  test.skip(page.viewportSize().width < 1366, 'Runs once, on the computer project, across several widths.')
  await installFakeBackend(page, 'admin')
  await page.goto('/dashboard')
  await expect(page.locator('.topbar-search-submit')).toBeVisible()

  const problems = []
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 })
    await page.waitForTimeout(100)
    const m = await page.evaluate(() => {
      const box = (sel) => document.querySelector(sel)?.getBoundingClientRect() || null
      const button = document.querySelector('.topbar-search-submit')
      const range = document.createRange()
      range.selectNodeContents(button)
      const lineTops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)))
      const form = box('.topbar-search-container')
      const others = ['.topbar-live-time', '.topbar-actions']
        .map((sel) => [sel, box(sel)])
        .filter(([, r]) => r && r.width > 0 && r.height > 0)
      const overlaps = others
        .filter(([, r]) => form && r.left < form.right - 1 && r.right > form.left + 1 && r.top < form.bottom && r.bottom > form.top)
        .map(([sel]) => sel)
      return {
        buttonLines: lineTops.size,
        buttonText: button.textContent.trim(),
        inputWidth: box('.topbar-search-input').width,
        overlaps,
      }
    })
    if (m.buttonLines > 1) problems.push(`${width}px: Search button wraps onto ${m.buttonLines} lines`)
    if (m.inputWidth < 220) problems.push(`${width}px: search box only ${Math.round(m.inputWidth)}px wide`)
    if (m.overlaps.length) problems.push(`${width}px: search overlaps ${m.overlaps.join(', ')}`)
  }
  expect(problems).toEqual([])
})
