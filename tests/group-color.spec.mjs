// Run via the guarded runner: node tests/e2e/run.mjs tests/group-color.spec.mjs
import { BASE } from './e2e/guard.mjs'
// Group header colour: a group header can be given a background colour from
// its options menu (same palette as cues), the band turns that colour, its text
// stays readable, child cues pick up the accent, and it survives a reload.
// Run (test Supabase project only): node tests/e2e/run.mjs tests/group-color.spec.mjs — see docs/import.md
import { chromium } from 'playwright'
const EMAIL = `groupcolor.${Math.floor(Math.random() * 1e6)}@example.com`
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }

const browser = await chromium.launch({ headless: true })
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
page.on('pageerror', (e) => console.log('  [pageerror]', e.message))

const cueRows = () => page.locator('[data-cue-id]').filter({ has: page.getByTestId('cue-settings-btn') })
const groupRow = () => page.locator('[data-cue-id]').filter({ has: page.getByTestId('group-collapse') }).first()
const bandBg = () => groupRow().evaluate((el) => getComputedStyle(el.children[1]).backgroundColor)
async function openGroupMenu() {
  await groupRow().locator('button[title="Group options"]').click(); await page.waitForTimeout(300)
}

try {
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await page.fill('input[name="full_name"]', 'GC'); await page.fill('input[name="email"]', EMAIL); await page.fill('input[name="password"]', 'TestPass123!')
  await page.click('button[type="submit"]'); await page.waitForURL('**/dashboard', { timeout: 15000 })
  await page.getByRole('button', { name: /new rundown/i }).first().click(); await page.waitForTimeout(300)
  await page.fill('input[name="name"]', 'GC'); await page.getByRole('button', { name: /^Create$/i }).click()
  await page.waitForURL('**/rundown/**', { timeout: 15000 })
  await page.getByRole('button', { name: /add first cue/i }).click()
  await cueRows().first().waitFor({ state: 'visible', timeout: 10000 }); await page.waitForTimeout(600)
  await page.keyboard.press('Escape')
  for (let i = 0; i < 8 && (await cueRows().count()) < 2; i++) {
    await page.getByTestId('add-cue-btn').click().catch(() => {}); await page.waitForTimeout(900)
    await page.keyboard.press('Escape')
  }
  await page.waitForTimeout(500)

  // Select both cues via the number box, then group them.
  await cueRows().nth(0).locator('[title="Click to select"]').click(); await page.waitForTimeout(200)
  await cueRows().nth(1).locator('[title="Click to select"]').click({ modifiers: ['Shift'] }); await page.waitForTimeout(200)
  await page.getByTestId('batch-group').click(); await page.waitForTimeout(1500)
  check(await groupRow().isVisible(), 'group header created')
  const before = await bandBg()

  await openGroupMenu()
  check(await page.getByTestId('heading-color-picker').isVisible(), 'group options menu offers a colour picker')
  await page.getByTestId('heading-color-1').click(); await page.waitForTimeout(800) // #4a1d96
  await page.keyboard.press('Escape'); await page.waitForTimeout(200)
  const after = await bandBg()
  check(after === 'rgb(74, 29, 150)' && after !== before, `group band takes the colour (got ${after})`)

  const countColor = await groupRow().evaluate((el) => {
    const t = [...el.querySelectorAll('div')].find((d) => /cues?$/.test(d.textContent?.trim() ?? '') && d.className.includes('font-mono'))
    return t ? getComputedStyle(t).color : null
  })
  check(countColor && countColor !== 'rgb(136, 139, 150)', `aggregate text adapts to the colour for contrast (got ${countColor})`)

  const childAccent = await cueRows().nth(0).evaluate((el) => {
    const g = [...el.querySelectorAll('div')].find((d) => /inset/.test(d.style.boxShadow || '') && /3px/.test(d.style.boxShadow || ''))
    return g?.style.boxShadow ?? ''
  })
  check(/74,\s*29,\s*150|4a1d96/i.test(childAccent), `child cues pick up the group colour accent (got ${childAccent})`)

  await page.reload({ waitUntil: 'networkidle' }); await page.waitForTimeout(1500)
  check((await bandBg()) === 'rgb(74, 29, 150)', 'group colour persists after reload')

  await openGroupMenu()
  await page.getByTestId('heading-color-0').click(); await page.waitForTimeout(800)
  await page.keyboard.press('Escape'); await page.waitForTimeout(200)
  check((await bandBg()) === before, 'choosing ✕ clears the colour back to default')

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
} catch (e) {
  console.log('SCRIPT ERROR:', e.message); fail++
  await page.screenshot({ path: '/private/tmp/claude-501/s/956336686196/scratchpad/group-color-fail.png' }).catch(() => {})
} finally {
  await browser.close()
  process.exit(fail ? 1 : 0)
}
