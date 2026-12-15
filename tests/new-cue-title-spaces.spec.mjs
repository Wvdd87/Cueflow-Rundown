// Run via the guarded runner: node tests/e2e/run.mjs tests/new-cue-title-spaces.spec.mjs
import { BASE } from './e2e/guard.mjs'
// Regression: typing a new cue's title must keep its spaces. The title is
// focused under the cue's optimistic temp id, which is then swapped for the real
// id; the grid used to treat the field as "not editing" and swallow Space.
// Run (test Supabase project only): node tests/e2e/run.mjs tests/new-cue-title-spaces.spec.mjs — see docs/import.md
import { chromium } from 'playwright'
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }
const EMAIL=`probespace.${Math.floor(Math.random()*1e6)}@example.com`
const browser = await chromium.launch({ headless: true })
const page = await (await browser.newContext({ viewport:{width:1400,height:900} })).newPage()
await page.goto(`${BASE}/signup`, { waitUntil:'networkidle' })
await page.fill('input[name="full_name"]','S'); await page.fill('input[name="email"]',EMAIL); await page.fill('input[name="password"]','TestPass123!')
await page.click('button[type="submit"]'); await page.waitForURL('**/dashboard',{timeout:15000})
await page.getByRole('button',{name:/new rundown/i}).first().click(); await page.waitForTimeout(300)
await page.fill('input[name="name"]','S'); await page.getByRole('button',{name:/^Create$/i}).click()
await page.waitForURL('**/rundown/**',{timeout:15000})
await page.getByRole('button',{name:/add first cue/i}).click(); await page.waitForTimeout(1500)
await page.keyboard.type('Opening remarks here'); await page.waitForTimeout(200)
const t1 = await page.evaluate(() => document.activeElement?.textContent)
check(t1 === 'Opening remarks here', `first cue title keeps spaces (got ${JSON.stringify(t1)})`)
await page.keyboard.press('Escape'); await page.waitForTimeout(800)
await page.getByTestId('add-cue-btn').click(); await page.waitForTimeout(150)
await page.keyboard.type('Second cue words', { delay: 30 }); await page.waitForTimeout(200)
const t2 = await page.evaluate(() => document.activeElement?.textContent)
check(t2 === 'Second cue words', `title typed during the id swap keeps spaces (got ${JSON.stringify(t2)})`)
await browser.close()
console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
