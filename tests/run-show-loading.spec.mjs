// Run via the guarded runner: node tests/e2e/run.mjs tests/run-show-loading.spec.mjs
import { BASE } from './e2e/guard.mjs'
// "Run show" click feedback (the shared ActionButton pattern): the button is
// disabled + aria-busy on the next frame after the click; the spinner +
// "Starting…" appear after ~150 ms (no flicker on fast starts) and stay until
// live mode is on; repeat clicks are ignored; on failure it is restored and an
// error toast (with Retry) is shown.
import { chromium } from 'playwright'
const EMAIL = `runshow.${Math.floor(Math.random() * 1e6)}@example.com`
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }

const browser = await chromium.launch({ headless: true })
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
page.on('pageerror', (e) => console.log('  [pageerror]', e.message))

// Server actions are POSTs carrying a `next-action` header. `mode` controls
// how they're treated while armed: 'delay' holds them, 'fail' aborts them.
let mode = null, actionPosts = 0
await page.route('**/rundown/**', async (route) => {
  const req = route.request()
  if (req.method() !== 'POST' || !req.headers()['next-action'] || !mode) return route.continue()
  actionPosts++
  if (mode === 'fail') return route.abort('failed')
  await new Promise((r) => setTimeout(r, 1500))
  return route.continue()
})

const btn = () => page.getByTestId('run-show-btn')
// Click and read the button on the very next animation frame.
const clickAndReadNextFrame = () => page.evaluate(() => new Promise((resolve) => {
  const b = document.querySelector('[data-testid="run-show-btn"]')
  b.click()
  requestAnimationFrame(() => resolve({
    text: b.textContent?.trim(),
    disabled: b.disabled,
    busy: b.getAttribute('aria-busy') === 'true',
  }))
}))
const readBtn = () => page.evaluate(() => {
  const b = document.querySelector('[data-testid="run-show-btn"]')
  return { text: b?.textContent?.trim(), disabled: !!b?.disabled, spinner: !!b?.querySelector('svg[class*="animate-spin"]') }
})

try {
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await page.fill('input[name="full_name"]', 'RS'); await page.fill('input[name="email"]', EMAIL); await page.fill('input[name="password"]', 'TestPass123!')
  await page.click('button[type="submit"]'); await page.waitForURL('**/dashboard', { timeout: 15000 })
  await page.getByRole('button', { name: /new rundown/i }).first().click(); await page.waitForTimeout(300)
  await page.fill('input[name="name"]', 'RS'); await page.getByRole('button', { name: /^Create$/i }).click()
  await page.waitForURL('**/rundown/**', { timeout: 15000 })
  await page.getByRole('button', { name: /add first cue/i }).click()
  await page.locator('[data-cue-id]').first().waitFor({ state: 'visible', timeout: 10000 }); await page.waitForTimeout(1200)
  await page.keyboard.press('Escape'); await page.waitForTimeout(300)

  // ── failure path first: request fails → button restored + error toast ──
  mode = 'fail'
  const f = await clickAndReadNextFrame()
  check(f.disabled && f.busy, `disabled + aria-busy on the next frame (${JSON.stringify(f)})`)
  await page.getByText(/Couldn't start the show/).first().waitFor({ timeout: 10000 })
  check(true, 'failure surfaces an error toast')
  await page.waitForTimeout(200)
  check((await btn().textContent()).trim() === 'Run show' && !(await btn().isDisabled()), 'button restored to "Run show" after failure')
  check(!(await page.getByRole('button', { name: /end show/i }).isVisible()), 'show mode did not start after failure')

  // ── success path with a slow server action ─────────────────────────────
  mode = 'delay'; actionPosts = 0
  const s = await clickAndReadNextFrame()
  check(s.disabled && s.busy && s.text === 'Run show', `disabled at once, no spinner flash yet (${JSON.stringify(s)})`)
  await page.waitForTimeout(250)
  const s2 = await readBtn()
  check(s2.text === 'Starting…' && s2.disabled && s2.spinner, `spinner + "Starting…" after the 150 ms delay (${JSON.stringify(s2)})`)
  await btn().click({ force: true }).catch(() => {}) // double-click while starting
  await btn().click({ force: true }).catch(() => {})
  await page.waitForTimeout(700)
  check((await btn().textContent()).trim() === 'Starting…', 'still "Starting…" mid-request (not cleared prematurely)')
  await page.getByRole('button', { name: /end show/i }).waitFor({ timeout: 10000 })
  check(true, 'show mode opens once control is taken')
  check(actionPosts === 1, `repeat clicks ignored — one take-control request (${actionPosts})`)
  mode = null

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
} catch (e) {
  console.log('SCRIPT ERROR:', e.message); fail++
} finally {
  await browser.close()
  process.exit(fail ? 1 : 0)
}
