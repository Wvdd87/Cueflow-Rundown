// Run via the guarded runner: node tests/e2e/run.mjs tests/script-line-breaks.spec.mjs
import { BASE } from './e2e/guard.mjs'
// Script line breaks: blank lines (Enter on an empty line) must still show
// after the script is saved (empty <p></p> used to collapse to 0px), and words
// either side of a line break must not be glued together in the word count or
// the collapsed preview.
// Run (test Supabase project only): node tests/e2e/run.mjs tests/script-line-breaks.spec.mjs — see docs/import.md
import { chromium } from 'playwright'
const EMAIL = `scriptbreaks.${Math.floor(Math.random() * 1e6)}@example.com`
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }

const browser = await chromium.launch({ headless: true })
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
page.on('pageerror', (e) => console.log('  [pageerror]', e.message))

const paraHeights = (sel) => page.evaluate((sel) => {
  const root = document.querySelector(sel)
  return root ? [...root.querySelectorAll('p')].map((p) => Math.round(p.getBoundingClientRect().height)) : null
}, sel)
const ED = '[data-focus-context="script"] [contenteditable="true"]'
const SHOWN = '[data-focus-context="script"] button span.tiptap-cell'

try {
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await page.fill('input[name="full_name"]', 'SB'); await page.fill('input[name="email"]', EMAIL); await page.fill('input[name="password"]', 'TestPass123!')
  await page.click('button[type="submit"]'); await page.waitForURL('**/dashboard', { timeout: 15000 })
  await page.getByRole('button', { name: /new rundown/i }).first().click(); await page.waitForTimeout(300)
  await page.fill('input[name="name"]', 'SB'); await page.getByRole('button', { name: /^Create$/i }).click()
  await page.waitForURL('**/rundown/**', { timeout: 15000 })
  await page.getByRole('button', { name: /add first cue/i }).click()
  await page.locator('[data-cue-id]').first().waitFor({ state: 'visible', timeout: 10000 }); await page.waitForTimeout(1000)
  await page.keyboard.press('Escape'); await page.waitForTimeout(300)

  await page.locator('[data-cue-id]').first().getByTestId('cue-settings-btn').click(); await page.waitForTimeout(200)
  await page.getByTestId('add-script-menu-item').click()
  await page.waitForFunction(() => !!document.activeElement?.closest('[data-focus-context="script"]'), null, { timeout: 5000 })
  // "Good evening" ⏎ "and welcome" ⏎ ⏎ (blank line) "to the show"  → 7 words, 4 lines
  await page.keyboard.type('Good evening'); await page.keyboard.press('Enter')
  await page.keyboard.type('and welcome'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter')
  await page.keyboard.type('to the show')
  await page.waitForTimeout(200)
  const edit = await paraHeights(ED)
  check(edit?.length === 4 && edit.every((h) => h > 0), `editor shows 4 lines incl. the blank one (${JSON.stringify(edit)})`)

  await page.keyboard.press('Escape'); await page.waitForTimeout(800)
  const shown = await paraHeights(SHOWN)
  check(shown?.length === 4, `saved view keeps 4 paragraphs (${JSON.stringify(shown)})`)
  check(shown?.[2] > 0 && shown[2] === edit?.[2], `blank line keeps its height after saving (${shown?.[2]}px vs ${edit?.[2]}px while editing)`)

  const words = await page.locator('[data-focus-context="script"]').getByText(/\d+ words?/).first().innerText()
  check(words.trim() === '7 words', `word count counts words across line breaks (got "${words.trim()}")`)

  await page.locator('[data-focus-context="script"] button[title="Collapse script"]').first().click(); await page.waitForTimeout(600)
  const preview = await page.getByTestId('script-collapsed').locator('p').first().innerText()
  check(preview.includes('evening and welcome to'), `collapsed preview keeps spaces at line breaks (got "${preview}")`)

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
} catch (e) {
  console.log('SCRIPT ERROR:', e.message); fail++
} finally {
  await browser.close()
  process.exit(fail ? 1 : 0)
}
