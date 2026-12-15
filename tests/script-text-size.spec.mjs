// Run via the guarded runner: node tests/e2e/run.mjs tests/script-text-size.spec.mjs
import { BASE } from './e2e/guard.mjs'
// Script text size setting (Display tab): Small 11 / Medium 13 (default) /
// Large 15 px, live preview before saving, applies to all script blocks via
// --script-font-size, and persists across reload (per-user, localStorage).
// Run (test Supabase project only): node tests/e2e/run.mjs tests/script-text-size.spec.mjs — see docs/import.md
import { chromium } from 'playwright'
const EMAIL = `scriptsize.${Math.floor(Math.random() * 1e6)}@example.com`
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }

const browser = await chromium.launch({ headless: true })
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
page.on('pageerror', (e) => console.log('  [pageerror]', e.message))

const scriptPx = () => page.evaluate(() => {
  const el = document.querySelector('[data-focus-context="script"] .tiptap-cell, [data-testid="script-collapsed"] p')
  return el ? getComputedStyle(el).fontSize : null
})
const previewPx = () => page.getByTestId('script-size-preview').evaluate((el) => getComputedStyle(el).fontSize)
async function openSettings() {
  await page.locator('[data-testid="rundown-menu"]').click(); await page.waitForTimeout(300)
  await page.getByRole('menuitem', { name: /settings/i }).first().click(); await page.waitForTimeout(400)
}

try {
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await page.fill('input[name="full_name"]', 'Size'); await page.fill('input[name="email"]', EMAIL); await page.fill('input[name="password"]', 'TestPass123!')
  await page.click('button[type="submit"]'); await page.waitForURL('**/dashboard', { timeout: 15000 })
  await page.getByRole('button', { name: /new rundown/i }).first().click(); await page.waitForTimeout(300)
  await page.fill('input[name="name"]', 'Size'); await page.getByRole('button', { name: /^Create$/i }).click()
  await page.waitForURL('**/rundown/**', { timeout: 15000 })
  await page.getByRole('button', { name: /add first cue/i }).click()
  await page.locator('[data-cue-id]').first().waitFor({ state: 'visible', timeout: 10000 }); await page.waitForTimeout(800)
  await page.keyboard.press('Escape'); await page.waitForTimeout(300)

  // Add a script with text, then leave edit mode so the display version shows.
  await page.locator('[data-cue-id]').first().getByTestId('cue-settings-btn').click(); await page.waitForTimeout(200)
  await page.getByTestId('add-script-menu-item').click()
  await page.waitForFunction(() => !!document.activeElement?.closest('[data-focus-context="script"]'), null, { timeout: 5000 })
  await page.keyboard.type('Welcome everyone to tonight')
  await page.keyboard.press('Escape'); await page.waitForTimeout(800)
  const scriptDisplay = () => page.evaluate(() => {
    const el = document.querySelector('[data-focus-context="script"] span.tiptap-cell')
    return el ? getComputedStyle(el).fontSize : null
  })
  check((await scriptDisplay()) === '13px', `default script size is Medium 13px (got ${await scriptDisplay()})`)

  await openSettings()
  check(await page.getByTestId('script-size-medium').getAttribute('aria-checked') === 'true', 'Medium is selected by default')
  check((await previewPx()) === '13px', 'preview starts at 13px')
  check((await page.getByTestId('script-size-preview').innerText()).startsWith('Good evening and welcome'), 'preview shows the sample sentence')

  await page.getByTestId('script-size-large').click(); await page.waitForTimeout(100)
  check((await previewPx()) === '15px', 'preview updates live to 15px on Large (before saving)')
  await page.getByTestId('script-size-small').click(); await page.waitForTimeout(100)
  check((await previewPx()) === '11px', 'preview updates live to 11px on Small')
  check((await scriptDisplay()) === '13px', 'script blocks unchanged until Save')

  await page.getByTestId('script-size-large').click()
  await page.getByTestId('save-display-btn').click(); await page.waitForTimeout(800)
  await page.keyboard.press('Escape'); await page.waitForTimeout(300)
  check((await scriptDisplay()) === '15px', 'Save applies Large (15px) to script blocks')

  // Editing mode picks it up too.
  await page.locator('[data-focus-context="script"] button').filter({ hasText: 'Welcome' }).first().click(); await page.waitForTimeout(400)
  const editPx = await page.evaluate(() => getComputedStyle(document.querySelector('[data-focus-context="script"] [contenteditable="true"]')).fontSize)
  check(editPx === '15px', `script editor uses 15px too (got ${editPx})`)
  await page.keyboard.press('Escape'); await page.waitForTimeout(600)

  await page.reload({ waitUntil: 'networkidle' }); await page.waitForTimeout(1200)
  check((await scriptDisplay()) === '15px', 'setting survives a page reload')
  await openSettings()
  check(await page.getByTestId('script-size-large').getAttribute('aria-checked') === 'true', 'dialog reopens with Large selected')

  // X-Large 17px — fourth option, same mechanism.
  const segs = await page.locator('[role="radiogroup"][aria-label="Script text size"] button').evaluateAll((bs) => bs.map((b) => ({ t: b.textContent, top: Math.round(b.getBoundingClientRect().top), h: Math.round(b.getBoundingClientRect().height) })))
  check(segs.length === 4 && segs[3].t.includes('X-Large') && segs[3].t.includes('17px'), `four options, X-Large 17px last (${segs.map((x) => x.t).join(' / ')})`)
  check(segs.every((x) => x.top === segs[0].top && x.h === 30), 'segmented control stays on one line')
  await page.getByTestId('script-size-xlarge').click(); await page.waitForTimeout(100)
  const pv = await page.getByTestId('script-size-preview').evaluate((el) => { const cs = getComputedStyle(el); return { fs: cs.fontSize, lh: parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) } })
  check(pv.fs === '17px' && Math.abs(pv.lh - 1.6) < 0.01, `preview updates live to 17px, line-height ratio 1.6 (got ${pv.fs}, ${pv.lh.toFixed(2)})`)
  if (process.env.SHOTS) await page.locator('[role="dialog"]').screenshot({ path: `${process.env.SHOTS}/settings-xlarge.png` })
  await page.getByTestId('save-display-btn').click(); await page.waitForTimeout(800)
  await page.keyboard.press('Escape'); await page.waitForTimeout(300)
  check((await scriptDisplay()) === '17px', 'Save applies X-Large (17px) to script blocks')
  await page.reload({ waitUntil: 'networkidle' }); await page.waitForTimeout(1200)
  check((await scriptDisplay()) === '17px', 'X-Large survives a page reload')
  await openSettings()
  check(await page.getByTestId('script-size-xlarge').getAttribute('aria-checked') === 'true', 'dialog reopens with X-Large selected')

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
} catch (e) {
  console.log('SCRIPT ERROR:', e.message); fail++
} finally {
  await browser.close()
  process.exit(fail ? 1 : 0)
}
