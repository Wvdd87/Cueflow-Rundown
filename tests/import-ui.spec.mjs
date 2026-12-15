// Run via the guarded runner: node tests/e2e/run.mjs tests/import-ui.spec.mjs
import { BASE } from './e2e/guard.mjs'
// Browser check of the CSV/XLSX import UI (/import).
//
//   IMPORT_ENABLED=1 npm run dev               # or: IMPORT_ENABLED=1 npx next start
//   node tests/e2e/run.mjs tests/import-ui.spec.mjs   (test Supabase project only — see docs/import.md)
//   OFF_BASE=http://localhost:3001 …            # optional: a second server WITHOUT the flag
//   SHOTS=/some/dir …                           # optional: where screenshots go
//
// Signs up a throwaway user (like the other specs). Prints only pass/fail lines —
// never file contents. The final import click is expected to fail with the
// friendly "function missing" message until supabase/schema_phase29.sql is applied;
// once applied it should succeed instead (both outcomes are reported).
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const OFF_BASE = process.env.OFF_BASE
const SHOTS = process.env.SHOTS ?? tmpdir()
const FIX = 'tests/fixtures/import'
const EMAIL = `importui.${Math.floor(Math.random() * 1e6)}@example.com`
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }
const shot = (p, name) => p.screenshot({ path: join(SHOTS, `import-${name}.png`), fullPage: false })

const browser = await chromium.launch({ headless: true })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true })
const page = await ctx.newPage()
page.on('pageerror', (e) => { fail++; console.log('  [pageerror]', e.name) })

const tid = (id) => page.getByTestId(id)
const upload = async (name, buffer, mimeType = 'text/csv') => {
  await tid('import-file-input').setInputFiles({ name, mimeType, buffer })
  await page.waitForTimeout(600)
}
const uploadFixture = async (file) => {
  const buffer = await readFile(join(FIX, file))
  await upload(file, buffer, file.endsWith('.xlsx') ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv')
}
const backToFile = async () => { await page.goto(`${BASE}/import`, { waitUntil: 'networkidle' }) }

try {
  console.log('Sign up')
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await page.fill('input[name="full_name"]', 'Import Tester')
  await page.fill('input[name="email"]', EMAIL)
  await page.fill('input[name="password"]', 'TestPass123!')
  await page.click('button[type="submit"]')
  await page.waitForURL('**/dashboard', { timeout: 15000 })

  console.log('Entry points (flag on)')
  check(await tid('dashboard-import').isVisible(), 'dashboard shows Import button')
  await page.getByRole('button', { name: /new rundown/i }).first().click()
  await page.waitForTimeout(300)
  check(await tid('import-from-file-link').isVisible(), 'New rundown dialog shows "Import from file…"')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)

  // An existing event to import into (created through the normal dashboard UI).
  const EVENT_NAME = `Import target ${Math.floor(Math.random() * 1e4)}`
  await page.getByRole('button', { name: /new event/i }).first().click()
  await page.fill('#event-name', EVENT_NAME)
  await page.locator('form button[type="submit"]').last().click()
  await page.waitForTimeout(1500)
  await tid('dashboard-import').click()
  await page.waitForURL('**/import', { timeout: 15000 })
  check(await tid('import-page').isVisible(), '/import renders')
  await shot(page, '01-file-step')
  check((await tid('import-event').count()) === 0, 'file step no longer asks for an event')

  console.log('File errors')
  await upload('notes.pdf', Buffer.from('%PDF-1.4'), 'application/pdf')
  check(/Only \.csv/.test(await tid('import-file-error').innerText()), 'wrong file type → clear error')
  await upload('empty.csv', Buffer.alloc(0))
  check(/empty/i.test(await tid('import-file-error').innerText()), 'empty file → error')
  await upload('huge.csv', Buffer.alloc(5 * 1024 * 1024 + 10, 97))
  check(/maximum/i.test(await tid('import-file-error').innerText()), 'file over 5 MB → error')
  await upload('blank.csv', Buffer.from('\n\n;;\n'))
  check(await tid('import-file-error').isVisible(), 'file with no content → error')
  await upload('broken.xlsx', Buffer.from('not a zip'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  check(await tid('import-file-error').isVisible(), 'corrupt .xlsx → error, no crash')
  await shot(page, '02-file-error')

  console.log('NL semicolon cp1252 CSV')
  await uploadFixture('nl-semicolon-cp1252.csv')
  check(await tid('import-encoding').isVisible(), 'mapping screen opens')
  check((await tid('import-encoding').inputValue()) === 'windows-1252', 'encoding detected as windows-1252')
  check((await tid('import-delimiter').inputValue()) === ';', 'delimiter detected as ;')
  const roleOf = (i) => page.locator(`[data-testid="import-role"][data-col="${i}"]`).inputValue()
  check((await roleOf(1)) === 'title', 'column "Onderdeel" guessed as Title')
  check((await page.getByTestId('import-error').count()) === 0, 'no blocking errors')
  check(/\d+ warnings?/.test(await tid('import-result-bar').innerText()), 'warning count shown in the live result bar')
  await shot(page, '03-mapping-nl')

  // nothing mapped → title error, continue disabled
  const titleSel = page.locator('[data-testid="import-role"][data-col="1"]')
  await titleSel.selectOption('ignore')
  await page.waitForTimeout(300)
  check((await page.getByTestId('import-error').count()) > 0, 'no Title column → blocking error')
  check(await tid('import-continue').isDisabled(), 'Continue disabled while there are errors')
  await shot(page, '04-no-title')
  await titleSel.selectOption('title')
  await page.waitForTimeout(300)

  // keyboard: role select reachable via Tab
  await page.locator('[data-testid="import-role"][data-col="0"]').focus()
  check(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'import-role'), 'role select is keyboard-focusable')

  await tid('import-continue').click()
  await page.waitForTimeout(300)
  check(await tid('review-table').isVisible(), 'review screen shows')
  check(/\(imported\)$/.test(await tid('import-name').inputValue()), 'default name ends with "(imported)"')
  await shot(page, '05-review-nl')

  // review: untick a row, flip a kind, edit a cell, warning jumps
  const inc = () => page.locator('[data-testid="import-row"][data-included="1"]').count()
  const rowsBefore = await inc()
  await page.getByTestId('import-row-include').first().click()
  await page.waitForTimeout(200)
  check((await inc()) === rowsBefore - 1, 'unticking a row excludes it')
  await page.getByTestId('import-row-include').first().click()
  await page.waitForTimeout(200)
  const headingsBefore = await page.locator('[data-testid="import-row"][data-kind="heading"]').count()
  await page.locator('[data-testid="import-row"][data-kind="cue"] [data-testid="import-kind-heading"]').first().click()
  await page.waitForTimeout(200)
  check((await page.locator('[data-testid="import-row"][data-kind="heading"]').count()) === headingsBefore + 1, 'Cue→Group toggle turns a row into a group')
  await page.locator('[data-testid="import-row"][data-kind="heading"] [data-testid="import-kind-cue"]').last().click()
  await page.waitForTimeout(200)
  const cell = page.getByTestId('import-edit-cell').first()
  await cell.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Edited title')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  check((await page.getByTestId('review-table').innerText()).includes('Edited title'), 'inline edit updates the preview')
  check((await page.getByTestId('import-warning').count()) > 0, 'warnings are listed on review')
  await page.getByTestId('import-warning').first().click()
  await page.waitForTimeout(500)
  check((await page.locator('[data-testid="import-row"][class*="outline-2"]').count()) === 1, 'clicking a warning highlights its row')
  await shot(page, '05b-review-jump')

  await tid('import-name').fill('')
  check(await tid('import-submit').isDisabled(), 'Import disabled with empty name')
  await tid('import-name').fill('Fixture NL (imported)')

  // Target dialog: nothing preselected without a remembered event → confirm disabled
  await page.evaluate(() => localStorage.removeItem('import:lastEvent'))
  await tid('import-submit').click()
  check(await tid('import-target-dialog').isVisible(), 'Import as new rundown opens the "which event" dialog')
  check((await tid('import-target-event').inputValue()) === '', 'no event preselected without a remembered one')
  check(await tid('import-confirm').isDisabled(), 'confirm disabled until a target is chosen')
  const eventOpts = await tid('import-target-event').locator('option').allTextContents()
  check(eventOpts.includes(EVENT_NAME) && eventOpts.includes('+ New event…'), 'dropdown lists team events and "+ New event…"')
  await tid('import-target-event').selectOption({ label: EVENT_NAME })
  check(await tid('import-confirm').isEnabled(), 'existing event selected → confirm enabled')
  await tid('import-target-event').selectOption({ label: '+ New event…' })
  check((await tid('import-target-new-name').inputValue()) === 'nl-semicolon-cp1252', 'new event name prefilled with file name without extension')
  await tid('import-target-new-name').fill('   ')
  check(await tid('import-confirm').isDisabled(), 'blank new event name → confirm disabled')
  await tid('import-target-new-name').fill('Gala from spec')
  check(await tid('import-confirm').isEnabled(), 'new event name filled → confirm enabled')
  await shot(page, '05c-target-dialog')
  await tid('import-target-cancel').click()
  await page.waitForTimeout(300)
  check((await tid('import-target-dialog').count()) === 0 && await tid('review-table').isVisible(), 'Cancel returns to the review screen')
  check((await tid('import-done').count()) === 0 && (await tid('import-failed').count()) === 0, 'Cancel imports nothing')

  // Remembered event is preselected (if it is still one of the team's events)
  await tid('import-submit').click()
  const optId = await tid('import-target-event').locator('option', { hasText: EVENT_NAME }).getAttribute('value')
  await tid('import-target-cancel').click()
  await page.evaluate((id) => localStorage.setItem('import:lastEvent', id), optId)
  await tid('import-submit').click()
  check((await tid('import-target-event').inputValue()) === optId, 'remembered event is preselected')
  await page.evaluate(() => localStorage.setItem('import:lastEvent', 'not-a-team-event'))
  await tid('import-target-cancel').click()
  await tid('import-submit').click()
  check((await tid('import-target-event').inputValue()) === '', 'stale remembered event is not preselected')

  await tid('import-target-event').selectOption({ label: '+ New event…' })
  await tid('import-confirm').click()
  check(await tid('import-confirm').isDisabled(), 'confirm disabled right after click')
  check(await tid('import-target-cancel').isDisabled(), 'Cancel disabled while importing')
  await page.waitForFunction(() => document.querySelector('[data-testid="import-failed"],[data-testid="import-done"]'), null, { timeout: 15000 })
  if (await tid('import-done').count()) {
    check(true, 'import succeeded (RPC is applied)')
    await shot(page, '06-done')
    const links = await page.getByTestId('import-warning-link').count()
    check(links > 0, 'summary has warning links')
    if (await tid('import-done-event').count()) {
      check((await tid('import-done-event').innerText()).includes('nl-semicolon-cp1252'), 'summary names the new event (phase 30 applied)')
    } else {
      check((await page.getByTestId('import-done').innerText()).includes('schema_phase30.sql'), 'phase 30 not applied → summary says the new event was not created')
    }

    // Second real import, into the existing event; it must be remembered afterwards
    await page.getByRole('button', { name: /import another file/i }).click()
    await uploadFixture('en-comma-12h.csv')
    await tid('import-continue').click()
    await tid('import-submit').click()
    await tid('import-target-event').selectOption({ label: EVENT_NAME })
    await tid('import-confirm').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="import-failed"],[data-testid="import-done"]'), null, { timeout: 15000 })
    check((await tid('import-done-event').count()) && (await tid('import-done-event').innerText()).includes(EVENT_NAME), 'import into an existing event → summary names it')
    check((await page.evaluate(() => localStorage.getItem('import:lastEvent'))) === optId, 'chosen event is remembered for next time')
  } else {
    const msg = await tid('import-failed').innerText()
    check(/set up on this database|function is missing/i.test(msg), 'RPC missing → friendly error (expected until SQL is applied)')
    check(await tid('import-target-dialog').isVisible(), 'failure is shown in the dialog, which stays open')
    check(await tid('import-confirm').isEnabled(), 'confirm re-enabled after failure for retry')
    await tid('import-target-cancel').click()
    await shot(page, '06-failed')
  }

  console.log('EN 12h CSV')
  await backToFile()
  await uploadFixture('en-comma-12h.csv')
  check((await tid('import-delimiter').inputValue()) === ',', 'delimiter detected as ,')
  check((await tid('import-start-format').inputValue()) === '12h', '12h start format detected')
  check((await tid('import-derive').getAttribute('aria-checked')) === 'true', 'derive durations on (no duration column)')
  await shot(page, '07-mapping-en')

  console.log('Messy XLSX')
  await backToFile()
  await uploadFixture('messy.xlsx')
  check(await tid('import-sheet').isVisible(), 'sheet picker shown for .xlsx')
  check((await page.locator('[data-testid="import-row"][data-kind="heading"]').count()) >= 2, 'title-only rows suggested as groups')
  await shot(page, '08-mapping-xlsx')
  // escaped HTML-like text must not create elements
  check((await page.locator('[data-testid="mapping-preview"] script, [data-testid="mapping-preview"] img').count()) === 0, 'HTML-like cell text is not rendered as markup')

  console.log('Template round-trip')
  await backToFile()
  const [dl] = await Promise.all([page.waitForEvent('download'), tid('import-download-template').click()])
  const tpl = await readFile(await dl.path())
  check(tpl.length > 0, 'template CSV downloads')
  await upload('template.csv', tpl)
  check(await tid('review-table').isVisible(), 'exact template header skips straight to review')

  console.log('Narrow window')
  await page.setViewportSize({ width: 420, height: 800 })
  await backToFile()
  await shot(page, '09-narrow-file')
  await uploadFixture('nl-semicolon-cp1252.csv')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  check(overflow <= 1, 'no page-level horizontal overflow at 420px')
  await shot(page, '10-narrow-mapping')

  if (OFF_BASE) {
    console.log('Flag off')
    await page.setViewportSize({ width: 1400, height: 900 })
    const res = await page.goto(`${OFF_BASE}/import`)
    check(res?.status() === 404, '/import is 404 without IMPORT_ENABLED')
    await page.goto(`${OFF_BASE}/dashboard`, { waitUntil: 'networkidle' })
    check((await tid('dashboard-import').count()) === 0, 'dashboard hides Import without flag')
    await page.getByRole('button', { name: /new rundown/i }).first().click()
    await page.waitForTimeout(300)
    check((await tid('import-from-file-link').count()) === 0, 'dialog hides "Import from file…" without flag')
  }
} catch (e) {
  fail++
  console.log('  ❌ crashed:', e.message.split('\n')[0])
  await shot(page, 'crash').catch(() => {})
} finally {
  await browser.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
