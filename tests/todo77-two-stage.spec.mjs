// Run via the guarded runner: node tests/e2e/run.mjs tests/todo77-two-stage.spec.mjs
import { BASE } from './e2e/guard.mjs'
// Cell interaction model: clicking directly IN a text field enters edit mode
// immediately; clicking the cell area OUTSIDE the field only selects it.
// Run: node tests/todo77-two-stage.spec.mjs
import { chromium } from 'playwright'
const rand = Math.floor(Math.random() * 1e6)
const EMAIL = `todo77.${rand}@example.com`
const PASSWORD = 'TestPass123!'
const log = (...a) => console.log('•', ...a)
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }

const browser = await chromium.launch({ headless: true })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
const page = await ctx.newPage()
page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
const editing = () => page.evaluate(() => !!document.activeElement?.isContentEditable || document.activeElement?.tagName === 'INPUT')

try {
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await page.fill('input[name="full_name"]', 'Todo77'); await page.fill('input[name="email"]', EMAIL); await page.fill('input[name="password"]', PASSWORD)
  await page.click('button[type="submit"]'); await page.waitForURL('**/dashboard', { timeout: 15000 })
  await page.getByRole('button', { name: /new rundown/i }).first().click(); await page.waitForTimeout(300)
  await page.fill('input[name="name"]', 'Todo77'); await page.getByRole('button', { name: /^Create$/i }).click()
  await page.waitForURL('**/rundown/**', { timeout: 15000 })
  await page.getByRole('button', { name: /add first cue/i }).click()
  await page.locator('[data-cue-id]').first().waitFor({ state: 'visible', timeout: 10000 }); await page.waitForTimeout(400)
  await page.getByTestId('edit-columns-btn').click(); await page.waitForTimeout(150)
  await page.getByTestId('add-column-btn').click(); await page.waitForTimeout(250)
  await page.getByTestId('column-name').fill('Notes'); await page.getByTestId('add-column-submit').click(); await page.waitForTimeout(700)
  log('setup done')

  const col = () => page.getByTestId('richtext-cell').first()
  const dur = () => page.locator('[data-cue-id]').first().locator('[data-col-id="dur"]')

  // Custom column — a single click on the field edits immediately
  await page.mouse.click(700, 8); await page.waitForTimeout(200)
  await col().click(); await page.waitForTimeout(400)
  check(await editing(), 'custom column: single click on the field edits immediately')
  await page.mouse.click(700, 8); await page.waitForTimeout(300)

  // Duration — a single click edits immediately
  await dur().click(); await page.waitForTimeout(400)
  check(await editing(), 'duration: single click edits immediately')
  await page.keyboard.press('Escape'); await page.mouse.click(700, 8); await page.waitForTimeout(300)

  // Title field — single click edits
  const titleBtn = page.locator('[data-cue-id]').first().locator('[data-col-id="title"] [data-cell-trigger]').first()
  await titleBtn.click(); await page.waitForTimeout(400)
  check(await editing(), 'title: single click on the field edits immediately')
  await page.mouse.click(700, 8); await page.waitForTimeout(300)

  // Clicking the cell area OUTSIDE the field (bottom of the title cell) only selects
  const box = await page.locator('[data-cue-id]').first().locator('[data-col-id="title"]').boundingBox()
  await page.mouse.click(box.x + box.width - 12, box.y + box.height - 6) // bottom-right empty area
  await page.waitForTimeout(400)
  check(!(await editing()), 'clicking the empty cell area selects (does not edit)')

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
} catch (e) {
  console.log('SCRIPT ERROR:', e.message); fail++
} finally {
  await browser.close()
  process.exit(fail > 0 ? 1 : 0)
}
