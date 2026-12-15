// Run via the guarded runner: node tests/e2e/run.mjs tests/action-feedback.spec.mjs
import { BASE } from './e2e/guard.mjs'
// The shared action-feedback pattern in the editor:
//  - rapid double clicks on Duplicate / Add cue create exactly one row each
//  - with a slow network the new row shows at once and is marked pending
//  - a failing server action rolls the change back and shows an error with Retry
//  - a second window sees the result once (after its own load), not twice
import { chromium } from 'playwright'
const EMAIL = `actionfb.${Math.floor(Math.random() * 1e6)}@example.com`
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }

const browser = await chromium.launch({ headless: true })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
const page = await ctx.newPage()
page.on('pageerror', (e) => console.log('  [pageerror]', e.message))

// Server actions are POSTs with a `next-action` header. mode: 'delay' holds
// them 1.5 s, 'fail' answers 500 (a server error, not a network outage).
let mode = null, actionPosts = 0
await page.route('**/rundown/**', async (route) => {
  const req = route.request()
  if (req.method() !== 'POST' || !req.headers()['next-action'] || !mode) return route.continue()
  actionPosts++
  if (mode === 'fail') return route.fulfill({ status: 500, body: 'simulated failure' })
  await new Promise((r) => setTimeout(r, 1500))
  return route.continue()
})

const rows = () => page.locator('[data-cue-id]')
const openGear = async (i) => { await page.locator('[data-testid="cue-settings-btn"]').nth(i).click(); await page.waitForTimeout(150) }

try {
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await page.fill('input[name="full_name"]', 'AF'); await page.fill('input[name="email"]', EMAIL); await page.fill('input[name="password"]', 'TestPass123!')
  await page.click('button[type="submit"]'); await page.waitForURL('**/dashboard', { timeout: 15000 })
  await page.getByRole('button', { name: /new rundown/i }).first().click(); await page.waitForTimeout(300)
  await page.fill('input[name="name"]', 'AF'); await page.getByRole('button', { name: /^Create$/i }).click()
  await page.waitForURL('**/rundown/**', { timeout: 15000 })
  await page.getByRole('button', { name: /add first cue/i }).click()
  await rows().first().waitFor({ state: 'visible', timeout: 10000 }); await page.waitForTimeout(1200)
  await page.keyboard.press('Escape'); await page.waitForTimeout(300)
  check(await rows().count() === 1, 'one cue to start')

  // ── Duplicate with a slow server: appears at once, pending, menu closed ──
  mode = 'delay'; actionPosts = 0
  await openGear(0)
  await page.getByTestId('duplicate-cue-menu-item').click()
  await page.waitForTimeout(100)
  check(await rows().count() === 2, 'copy appears immediately (optimistic)')
  check(await page.locator('[data-cue-id][data-pending="true"]').count() === 1, 'copy is marked pending')
  check(!(await page.getByTestId('duplicate-cue-menu-item').isVisible().catch(() => false)), 'gear menu closed at once')
  // Second duplicate while the first is in flight: ignored.
  await openGear(0)
  await page.getByTestId('duplicate-cue-menu-item').click().catch(() => {})
  await page.waitForTimeout(2500)
  check(await page.locator('[data-cue-id][data-pending="true"]').count() === 0, 'pending cleared once confirmed')
  check(await rows().count() === 2, `double duplicate made one copy (${await rows().count()} rows)`)
  check(actionPosts === 1, `one duplicate request (${actionPosts})`)
  mode = null

  // ── Add cue: rapid double click adds one ──────────────────────────────
  mode = 'delay'; actionPosts = 0
  const addBtn = page.getByTestId('add-cue-btn')
  await addBtn.click(); await addBtn.click({ force: true }).catch(() => {}); await addBtn.click({ force: true }).catch(() => {})
  await page.waitForTimeout(2500)
  await page.keyboard.press('Escape')
  check(await rows().count() === 3, `rapid Add cue clicks added one row (${await rows().count()} rows)`)
  mode = null

  // ── Failure: rolled back, error with Retry ────────────────────────────
  mode = 'fail'
  await openGear(0)
  await page.getByTestId('duplicate-cue-menu-item').click()
  await page.getByText(/Duplicate cue failed/).first().waitFor({ timeout: 10000 })
  await page.waitForTimeout(200)
  check(await rows().count() === 3, 'failed duplicate rolled back')
  check(await page.getByRole('button', { name: /^retry$/i }).first().isVisible(), 'error toast offers Retry')
  mode = null
  await page.getByRole('button', { name: /^retry$/i }).first().click()
  await page.waitForTimeout(2000)
  check(await rows().count() === 4, 'Retry duplicates once')

  // ── Second window sees each row once ──────────────────────────────────
  const other = await ctx.newPage()
  await other.goto(page.url(), { waitUntil: 'networkidle' })
  await other.locator('[data-cue-id]').first().waitFor({ timeout: 10000 })
  const ids = await other.locator('[data-cue-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-cue-id')))
  check(ids.length === 4 && new Set(ids).size === 4, `second window shows 4 distinct rows (${ids.length})`)
  await other.close()

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
} catch (e) {
  console.log('SCRIPT ERROR:', e.message); fail++
} finally {
  await browser.close()
  process.exit(fail ? 1 : 0)
}
