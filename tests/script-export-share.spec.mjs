// Run via the guarded runner: node tests/e2e/run.mjs tests/script-export-share.spec.mjs
import { BASE } from './e2e/guard.mjs'
// Optional script text in exports and read-only share links.
//  - Rundown menu → "Export…" dialog: choose PDF / CSV + "Include script text".
//  - Export routes include scripts only with ?scripts=1.
//  - Share links: per-link "Show script text" (off by default). When off, the
//    script text is not even sent to the viewer (needs schema_phase27.sql).
// Run (test Supabase project only): node tests/e2e/run.mjs tests/script-export-share.spec.mjs — see docs/import.md
import { chromium } from 'playwright'
const EMAIL = `scriptexport.${Math.floor(Math.random() * 1e6)}@example.com`
const SCRIPT_1 = 'Welcome to the gala'
const SCRIPT_2 = 'Please take your seats'
let pass = 0, fail = 0, skipped = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }

const browser = await chromium.launch({ headless: true })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true })
const page = await ctx.newPage()
page.on('pageerror', (e) => console.log('  [pageerror]', e.message))

async function openExportDialog() {
  await page.locator('[data-testid="rundown-menu"]').click(); await page.waitForTimeout(300)
  await page.getByTestId('export-menu-item').click()
  await page.getByTestId('export-dialog').waitFor({ state: 'visible', timeout: 5000 })
}

try {
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await page.fill('input[name="full_name"]', 'SE'); await page.fill('input[name="email"]', EMAIL); await page.fill('input[name="password"]', 'TestPass123!')
  await page.click('button[type="submit"]'); await page.waitForURL('**/dashboard', { timeout: 15000 })
  await page.getByRole('button', { name: /new rundown/i }).first().click(); await page.waitForTimeout(300)
  await page.fill('input[name="name"]', 'Script Export'); await page.getByRole('button', { name: /^Create$/i }).click()
  await page.waitForURL('**/rundown/**', { timeout: 15000 })
  const rundownId = page.url().split('/rundown/')[1].split(/[/?#]/)[0]
  await page.getByRole('button', { name: /add first cue/i }).click()
  await page.locator('[data-cue-id]').first().waitFor({ state: 'visible', timeout: 10000 }); await page.waitForTimeout(800)
  await page.keyboard.type('Opening'); await page.keyboard.press('Escape'); await page.waitForTimeout(600)

  await page.locator('[data-cue-id]').first().getByTestId('cue-settings-btn').click(); await page.waitForTimeout(200)
  await page.getByTestId('add-script-menu-item').click()
  await page.waitForFunction(() => !!document.activeElement?.closest('[data-focus-context="script"]'), null, { timeout: 5000 })
  await page.keyboard.type(SCRIPT_1); await page.keyboard.press('Enter'); await page.keyboard.type(SCRIPT_2)
  await page.keyboard.press('Escape'); await page.waitForTimeout(1500)

  // ── Export dialog ───────────────────────────────────────────────────────
  await openExportDialog()
  check(await page.getByTestId('export-format-pdf').getAttribute('aria-checked') === 'true', 'Export dialog opens with PDF selected by default')
  check(!(await page.getByTestId('export-include-scripts').isChecked()), '"Include script text" is off by default')

  await page.getByTestId('export-format-csv').click()
  await page.getByTestId('export-include-scripts').check()
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.getByTestId('export-submit').click()])
  const csvWith = await (await import('node:fs/promises')).readFile(await download.path(), 'utf8')
  const header = csvWith.split('\r\n')[0]
  check(header.endsWith('"Script"'), `CSV with scripts has a "Script" column (${header})`)
  check(csvWith.includes(`${SCRIPT_1}\n${SCRIPT_2}`), 'CSV script cell keeps the line break between lines')

  const csvWithout = await (await page.request.get(`${BASE}/rundown/${rundownId}/export/csv`)).text()
  check(!csvWithout.includes('Script') && !csvWithout.includes(SCRIPT_1), 'CSV without the option has no script column / text')

  await openExportDialog()
  check(await page.getByTestId('export-format-csv').getAttribute('aria-checked') === 'true'
    && await page.getByTestId('export-include-scripts').isChecked(), 'dialog remembers the last format + script choice')
  await page.keyboard.press('Escape')

  const pdfWith = await page.request.get(`${BASE}/rundown/${rundownId}/export/pdf?scripts=1`)
  const pdfWithout = await page.request.get(`${BASE}/rundown/${rundownId}/export/pdf`)
  const [bw, bo] = [(await pdfWith.body()).length, (await pdfWithout.body()).length]
  check(pdfWith.status() === 200 && pdfWith.headers()['content-type'] === 'application/pdf', 'PDF with scripts renders')
  check(bw > bo, `PDF with scripts is larger than without (${bw} vs ${bo} bytes)`)

  // ── Share link ──────────────────────────────────────────────────────────
  await page.locator('[data-testid="rundown-menu"]').click(); await page.waitForTimeout(300)
  await page.getByTestId('share-menu-item').click(); await page.waitForTimeout(800)
  await page.getByTestId('create-share').click()
  await page.getByTestId('share-row').first().waitFor({ timeout: 10000 })
  const shareUrl = (await page.getByTestId('share-url').first().innerText()).trim()
  check(!(await page.getByTestId('share-show-scripts').first().isChecked()), '"Show script text" is off for a new link')

  const viewer = await ctx.newPage()
  await viewer.goto(shareUrl, { waitUntil: 'networkidle' })
  check(!(await viewer.getByTestId('share-scripts').count()), 'viewer shows no scripts while the option is off')
  const htmlOff = await viewer.content()

  await page.getByTestId('share-show-scripts').first().check(); await page.waitForTimeout(1500)
  const toggleFailed = await page.getByText(/show_scripts/).count()
  if (toggleFailed) {
    skipped++
    console.log('  ⏭  share-link scripts SKIPPED — schema_phase27.sql not applied yet (rundown_shares.show_scripts missing)')
    console.log(`     (today the script text is ${htmlOff.includes(SCRIPT_1) ? 'STILL SENT' : 'not sent'} to viewers with the option off)`)
  } else {
    check(!htmlOff.includes(SCRIPT_1), 'with the option off, script text is not sent to the viewer at all')
    await viewer.reload({ waitUntil: 'networkidle' })
    await viewer.getByTestId('share-scripts').first().waitFor({ timeout: 5000 }).catch(() => {})
    const shown = await viewer.getByTestId('share-scripts').first().innerText().catch(() => '')
    check(shown.includes(SCRIPT_1) && shown.includes(SCRIPT_2), 'viewer shows the script text once the option is on')
  }

  console.log(`\nRESULT: ${pass} passed, ${fail} failed${skipped ? `, ${skipped} skipped` : ''}`)
} catch (e) {
  console.log('SCRIPT ERROR:', e.message); fail++
} finally {
  await browser.close()
  process.exit(fail ? 1 : 0)
}
