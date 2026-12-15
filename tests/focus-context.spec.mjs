// Run via the guarded runner: node tests/e2e/run.mjs tests/focus-context.spec.mjs
import { BASE } from './e2e/guard.mjs'
// Focus-context fixes: grid shortcuts must not fire inside script fields
// (Space / Enter / ⌘V), pasted text loses its colour, `> ` is typed literally,
// clicking a collapsed script expands + focuses it, and cell copy/paste is the
// explicit "Copy cells" / "Paste cells" buttons (⌘C/⌘V no longer grid shortcuts).
// Run (test Supabase project only): node tests/e2e/run.mjs tests/focus-context.spec.mjs — see docs/import.md
import { chromium } from 'playwright'
const rand = Math.floor(Math.random() * 1e6)
const EMAIL = `focusctx.${rand}@example.com`
const PASSWORD = 'TestPass123!'
const log = (...a) => console.log('•', ...a)
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }

const browser = await chromium.launch({ headless: true })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE })
const page = await ctx.newPage()
page.on('pageerror', (e) => console.log('  [pageerror]', e.message))

const row = (i) => page.locator('[data-cue-id]').nth(i)
const notesCell = (i) => row(i).getByTestId('richtext-cell').first()
const notesText = (i) => row(i).locator('[data-col-id]').filter({ has: page.getByTestId('richtext-cell') }).first().innerText()
const activeInScript = () => page.evaluate(() => !!document.activeElement?.closest('[data-focus-context="script"]') && !!document.activeElement?.isContentEditable)
const scriptEditorHtml = () => page.evaluate(() => document.querySelector('[data-focus-context="script"] [contenteditable="true"]')?.innerHTML ?? '')
const clickAway = async () => { await page.mouse.click(700, 8); await page.waitForTimeout(400) }

// Single click on a text field edits immediately; clicking the cell area
// outside the field (bottom strip of the wrapper) only selects it — focus mode.
const notesWrapper = (i) => row(i).locator('[data-col-id]').filter({ has: page.getByTestId('richtext-cell') }).first()
async function focusMode(i) {
  const box = await notesWrapper(i).boundingBox()
  await page.mouse.click(box.x + box.width - 4, box.y + box.height - 2)
  await page.waitForTimeout(300)
}

async function fillCol(i, text) {
  await notesCell(i).dblclick()
  await page.waitForFunction(() => !!document.activeElement?.isContentEditable, null, { timeout: 5000 })
  await page.keyboard.type(text)
  await clickAway()
}

try {
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await page.fill('input[name="full_name"]', 'FocusCtx'); await page.fill('input[name="email"]', EMAIL); await page.fill('input[name="password"]', PASSWORD)
  await page.click('button[type="submit"]'); await page.waitForURL('**/dashboard', { timeout: 15000 })
  await page.getByRole('button', { name: /new rundown/i }).first().click(); await page.waitForTimeout(300)
  await page.fill('input[name="name"]', 'FocusCtx'); await page.getByRole('button', { name: /^Create$/i }).click()
  await page.waitForURL('**/rundown/**', { timeout: 15000 })
  await page.getByRole('button', { name: /add first cue/i }).click()
  await row(0).waitFor({ state: 'visible', timeout: 10000 }); await page.waitForTimeout(400)
  for (let i = 0; i < 8 && (await page.locator('[data-cue-id]').count()) < 3; i++) {
    await page.locator('[data-testid="add-cue-btn"]').click().catch(() => {})
    await page.waitForTimeout(700)
  }
  await page.waitForFunction(() => document.querySelectorAll('[data-cue-id]').length >= 3, null, { timeout: 10000 })
  await page.getByTestId('edit-columns-btn').click(); await page.waitForTimeout(150)
  await page.getByTestId('add-column-btn').click(); await page.waitForTimeout(250)
  await page.getByTestId('column-name').fill('Notes'); await page.getByTestId('add-column-submit').click(); await page.waitForTimeout(700)
  await fillCol(0, 'ALPHA')
  log('setup: 3 cues + Notes column, row0 = ALPHA')

  // ── 1–3: script field owns the keyboard ────────────────────────────────
  await focusMode(1) // grid focus on row1 Notes
  check(await page.getByTestId('copy-cells-btn').isVisible(), 'focus mode shows the "Copy cells" button')
  await row(0).getByTestId('cue-settings-btn').click(); await page.waitForTimeout(200)
  await page.getByTestId('add-script-menu-item').click()
  await page.waitForFunction(() => !!document.activeElement?.closest('[data-focus-context="script"]'), null, { timeout: 5000 })
  await page.waitForTimeout(300)
  check(!(await page.getByTestId('copy-cells-btn').isVisible()), 'focusing a script clears the grid focus (no Copy button)')

  await page.keyboard.type('hello world')
  await page.keyboard.press('Enter')
  await page.keyboard.type('second line')
  await page.waitForTimeout(200)
  check(await activeInScript(), 'focus stays in the script after Space/Enter')
  const html1 = await scriptEditorHtml()
  check(html1.includes('hello world'), 'Space types a space inside the script')
  check((html1.match(/<p>/g) || []).length >= 2, 'Enter inserts a new paragraph in the script')
  check(!/hello|second/.test(await notesText(1)), 'row1 Notes cell untouched by Space/Enter')

  await page.evaluate(() => navigator.clipboard.writeText(' PASTEDTEXT'))
  await page.keyboard.press('ControlOrMeta+V'); await page.waitForTimeout(400)
  check((await scriptEditorHtml()).includes('PASTEDTEXT'), '⌘V pastes into the script')
  check(!(await notesText(1)).includes('PASTEDTEXT'), '⌘V does not paste into the last grid cell')

  // ── 5: pasted colour is stripped ───────────────────────────────────────
  await page.evaluate(() => {
    const el = document.querySelector('[data-focus-context="script"] [contenteditable="true"]')
    const dt = new DataTransfer()
    dt.setData('text/html', '<p><span style="color: rgb(255, 0, 0); font-weight: 700; background-color: yellow">REDTEXT</span> <mark>MARKED</mark></p>')
    dt.setData('text/plain', 'REDTEXT MARKED')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await page.waitForTimeout(300)
  const html2 = await scriptEditorHtml()
  check(html2.includes('REDTEXT') && html2.includes('MARKED'), 'coloured HTML paste lands in the script')
  check(!/color|<mark/i.test(html2), 'pasted text carries no colour / highlight')
  check(/<strong>|font-weight/i.test(html2), 'non-colour formatting (bold) survives the paste')

  await page.keyboard.press('Escape'); await page.waitForTimeout(500)

  // ── 7: clicking a collapsed script expands + focuses it ────────────────
  await page.locator('[title="Collapse script"]').first().click(); await page.waitForTimeout(500)
  check(await page.getByTestId('script-collapsed').isVisible(), 'script collapsed')
  await page.getByTestId('script-collapsed').locator('p').first().click(); await page.waitForTimeout(500)
  check(await activeInScript(), 'click on collapsed script expands it and focuses the editor')
  await page.keyboard.type('END')
  const html3 = await scriptEditorHtml()
  check(/END<\/p>\s*$/.test(html3), 'caret is placed at the end of the content')
  await page.keyboard.press('Escape'); await page.waitForTimeout(500)

  // ── 6: `> ` typed literally in an empty field ──────────────────────────
  await notesCell(2).dblclick()
  await page.waitForFunction(() => !!document.activeElement?.isContentEditable, null, { timeout: 5000 })
  await page.keyboard.type('> quote')
  const gtHtml = await page.evaluate(() => document.activeElement?.innerHTML ?? '')
  check(gtHtml.includes('&gt; quote') && !gtHtml.includes('blockquote'), '`> ` + text is kept literally (no blockquote swallow)')
  await clickAway()

  // ── 4: ⌘C/⌘V are not grid shortcuts; buttons copy/paste cells ──────────
  await focusMode(0)
  await page.keyboard.press('ControlOrMeta+C'); await page.keyboard.press('ArrowDown'); await page.waitForTimeout(200)
  await page.keyboard.press('ControlOrMeta+V'); await page.waitForTimeout(600)
  check(!(await notesText(1)).includes('ALPHA'), '⌘C/⌘V in focus mode no longer copy/paste cells')

  await page.keyboard.press('ArrowUp'); await page.waitForTimeout(250) // back to row0 Notes
  await page.getByTestId('copy-cells-btn').click(); await page.waitForTimeout(300)
  check(await page.getByTestId('copied-cells-border').isVisible(), 'copied block shows a dashed border')
  await page.keyboard.press('ArrowDown'); await page.waitForTimeout(300)
  check(await page.getByTestId('paste-cells-btn').isVisible(), '"Paste cells" shows at the new focused cell')
  check(await page.getByTestId('cancel-copy-btn').isVisible(), '"Cancel" shows next to Paste')
  await page.getByTestId('paste-cells-btn').click(); await page.waitForTimeout(800)
  check((await notesText(1)).includes('ALPHA'), 'Paste cells fills the target cell')
  await page.getByTestId('cancel-copy-btn').click(); await page.waitForTimeout(300)
  check(!(await page.getByTestId('copied-cells-border').isVisible()), 'Cancel clears the copied block')

  // ── background click deselects all cells ───────────────────────────────
  await focusMode(0)
  await page.keyboard.press('Shift+ArrowDown'); await page.waitForTimeout(250)
  check((await page.evaluate(() => document.querySelectorAll('.cf-cell-selected').length)) >= 2, 'multi-cell selection active')
  await page.mouse.click(1200, 700); await page.waitForTimeout(300) // empty grid background
  check((await page.evaluate(() => document.querySelectorAll('.cf-cell-selected').length)) === 0, 'background click clears the multi-cell selection')
  check(!(await page.getByTestId('copy-cells-btn').isVisible()), 'background click deselects the focused cell (no Copy button)')
  await page.keyboard.press('ArrowDown'); await page.waitForTimeout(200)
  check(!(await page.getByTestId('copy-cells-btn').isVisible()), 'arrow keys do nothing once deselected')

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
} catch (e) {
  console.log('SCRIPT ERROR:', e.message); fail++
  await page.screenshot({ path: 'tests/focus-context-failure.png' }).catch(() => {})
} finally {
  await browser.close()
  process.exit(fail ? 1 : 0)
}
