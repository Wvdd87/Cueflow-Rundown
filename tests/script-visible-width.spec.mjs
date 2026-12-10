// Script drawers and group/heading bands are constrained to the visible width
// of the rundown scroll container: text wraps inside the window, stays put when
// the grid scrolls sideways, and script blocks span the full visible width.
// Run: node tests/script-visible-width.spec.mjs   (dev server on localhost:3000)
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
const BASE = 'http://localhost:3000'
const EMAIL = `scriptw.${Math.floor(Math.random() * 1e6)}@gmail.com`
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }
const env = Object.fromEntries((await readFile('.env.local', 'utf8')).split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]))
const SB = env.NEXT_PUBLIC_SUPABASE_URL, ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY

const browser = await chromium.launch({ headless: true })
const newPage = async () => { const p = await (await browser.newContext({ viewport: { width: 900, height: 900 } })).newPage(); p.on('pageerror', (e) => console.log('  [pageerror]', e.message)); return p }
const owner = await newPage()

const isHiddenRow = (p, id) => p.locator(`[data-cue-id="${id}"][data-hidden-cue]`).count().then((n) => n > 0)
const present = (p, id) => p.locator(`[data-cue-id="${id}"]`).count().then((n) => n > 0)
const startOf = (p, id) => p.locator(`[data-row-id="${id}"][data-col-id="start"]`).innerText().then((t) => t.trim().split('\n')[0])
const numOf = (p, id) => p.locator(`[data-cue-id="${id}"]`).first().evaluate((el) =>
  el.querySelector(el.hasAttribute('data-hidden-cue') ? 'span.font-mono' : 'span.font-mono.text-sm.font-bold')?.textContent?.trim())
const gear = async (p, id) => { await p.locator(`[data-cue-id="${id}"] [data-testid="cue-settings-btn"]`).click(); await p.waitForTimeout(250) }
const settle = (p, ms = 900) => p.waitForTimeout(ms)
const blur = async (p) => { await p.keyboard.press('Escape'); await p.mouse.click(1450, 880); await p.waitForTimeout(150) }

try {
  await owner.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await owner.fill('input[name="full_name"]', 'H'); await owner.fill('input[name="email"]', EMAIL); await owner.fill('input[name="password"]', 'TestPass123!')
  await owner.click('button[type="submit"]'); await owner.waitForURL('**/dashboard', { timeout: 15000 })
  await owner.getByRole('button', { name: /new rundown/i }).first().click(); await owner.waitForTimeout(300)
  await owner.fill('input[name="name"]', 'Script width'); await owner.getByRole('button', { name: /^Create$/i }).click()
  await owner.waitForURL('**/rundown/**', { timeout: 15000 })
  const rundownId = owner.url().split('/rundown/')[1].split(/[/?#]/)[0]
  const cookies = (await owner.context().cookies()).filter((c) => /^sb-.*-auth-token(\.\d+)?$/.test(c.name)).sort((a, b) => a.name.localeCompare(b.name))
  let raw = cookies.map((c) => decodeURIComponent(c.value)).join('')
  if (raw.startsWith('base64-')) raw = Buffer.from(raw.slice(7), 'base64').toString('utf8')
  const H = { apikey: ANON, Authorization: `Bearer ${JSON.parse(raw).access_token}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }
  const ins = async (t, rows) => { const r = await owner.request.post(`${SB}/rest/v1/${t}`, { headers: H, data: rows }); if (!r.ok()) throw new Error(await r.text()); return r.json() }

  // 6 wide columns → the grid is far wider than the window.
  await ins('columns', Array.from({ length: 6 }, (_, i) => ({ rundown_id: rundownId, name: `Col ${i + 1}`, position: i, width: 320 })))
  const LONG = Array.from({ length: 220 }, (_, i) => `word${i}`).join(' ')
  const script = (content, collapsed = false) => ({ id: crypto.randomUUID(), content, collapsed })
  let pos = 0
  const cue = async (title, extra = {}) => (await ins('cues', [{ rundown_id: rundownId, position: pos++, title: `<p>${title}</p>`, duration_ms: 60000, ...extra }]))[0].id
  const A = await cue('Alpha', { scripts: [script(`<p>Start <mark data-color="#f0a838" style="background-color:#f0a838">TAGGED</mark> ${LONG} END_OF_SCRIPT</p>`), script(`<p>${LONG}</p>`, true)] })
  const G = (await ins('cues', [{ rundown_id: rundownId, position: pos++, cue_type: 'heading', title: '<p>Golf group with a fairly long title that would run under the columns</p>', duration_ms: 0 }]))[0].id
  await cue('Golf one', { group_id: G })
  const Hd = (await ins('cues', [{ rundown_id: rundownId, position: pos++, cue_type: 'heading', group_id: null, title: '<p>Standalone heading</p>', duration_ms: 0 }]))[0].id
  await cue('After heading')
  await owner.reload({ waitUntil: 'networkidle' }); await settle(owner, 1200)

  const measure = (p, drawerSel = '[data-testid="script-drawer"]') => p.evaluate((drawerSel) => {
    const sc = document.querySelector('[data-cue-scroll]'); const sr = sc.getBoundingClientRect()
    const d = document.querySelector(drawerSel); const dr = d.getBoundingClientRect()
    const blocks = [...d.children].map((b) => b.getBoundingClientRect())
    const texts = [...d.querySelectorAll('.tiptap-cell')]
    const del = d.querySelector('button[title="Delete script"]')?.getBoundingClientRect()
    const bands = [...document.querySelectorAll('[data-cue-id] .sticky, [data-testid="band-content"]')]
    const bandEls = [...document.querySelectorAll('[data-testid="band-content"]')]
    const chev = document.querySelector('[data-testid="group-collapse"], [data-testid="share-group-collapse"]')?.getBoundingClientRect()
    return {
      visL: sr.left, visR: sr.left + sc.clientWidth, overflowX: sc.scrollWidth - sc.clientWidth,
      dL: dr.left, dR: dr.right, blockL: Math.min(...blocks.map((b) => b.left)), blockR: Math.max(...blocks.map((b) => b.right)), blockW: Math.max(...blocks.map((b) => b.width)),
      textOverflow: texts.some((t) => t.scrollWidth > t.clientWidth + 1),
      delR: del?.right ?? null, chevL: chev?.left ?? null, chevR: chev?.right ?? null,
      bandR: bandEls.length ? Math.max(...bandEls.map((b) => b.getBoundingClientRect().right)) : null,
      bandL: bandEls.map((b) => Math.round(b.getBoundingClientRect().left)),
      endVisible: (() => { const r = document.createRange(); const w = [...d.querySelectorAll('.tiptap-cell')].find((t) => t.textContent.includes('END_OF_SCRIPT')); if (!w) return null; const x = w.getBoundingClientRect(); return x.right <= sr.left + sc.clientWidth })(),
    }
  }, drawerSel)
  const scrollX = (p, x) => p.evaluate((x) => { document.querySelector('[data-cue-scroll]').scrollLeft = x }, x).then(() => p.waitForTimeout(150))

  console.log('• Narrow window (900px)')
  let m = await measure(owner)
  check(m.overflowX > 800, `grid overflows horizontally (${m.overflowX}px)`)
  check(m.blockR <= m.visR - 10 && m.blockR >= m.visR - 17, `script blocks end at the window edge minus padding (right ${m.blockR}, visible ${m.visR})`)
  check(!m.textOverflow && m.endVisible, 'script text wraps — last word is on screen')
  check(m.delR !== null && m.delR <= m.visR - 10, `delete button inside the window (${m.delR})`)
  check(m.bandR <= m.visR - 10 && m.chevR <= m.visR - 10, `group/heading band content + chevron inside the window (${m.bandR}, ${m.chevR})`)
  const before = m
  await owner.screenshot({ path: `${process.env.SHOTS ?? '.'}/sw-narrow.png` })

  console.log('• Scrolled sideways')
  await scrollX(owner, 700); m = await measure(owner)
  check(Math.abs(m.dL - before.dL) < 1 && Math.abs(m.blockR - before.blockR) < 1, `script drawer stays in place (left ${before.dL}→${m.dL})`)
  check(m.chevR <= m.visR - 10 && m.chevL >= m.visL, `group chevron still on screen (${m.chevL}–${m.chevR})`)
  check(m.bandL.every((l) => l >= m.visL), `band content stays on screen (${m.bandL})`)
  await owner.screenshot({ path: `${process.env.SHOTS ?? '.'}/sw-scrolled.png` })
  await scrollX(owner, 99999); m = await measure(owner)
  check(m.blockR <= m.visR - 10 && m.dL >= m.visL - 1, `scrolled fully right: script still fully visible (${m.dL}–${m.blockR})`)
  check(m.chevR <= m.visR - 10 && m.bandL.every((l) => Math.abs(l - before.bandL[0]) < 1), `scrolled fully right: band content still in place (${m.bandL}, chevron ${m.chevR})`)
  await scrollX(owner, 0)

  console.log('• Script text size + collapsed + live resize / zoom')
  await owner.evaluate(() => document.documentElement.style.setProperty('--script-font-size', '22px')); await owner.waitForTimeout(150)
  m = await measure(owner)
  check(m.blockR <= m.visR - 10 && !m.textOverflow && m.endVisible, 'large script font still wraps inside the window')
  await owner.evaluate(() => document.documentElement.style.removeProperty('--script-font-size'))
  check(await owner.getByTestId('script-collapsed').count() === 1, 'collapsed script block still renders')
  await owner.setViewportSize({ width: 640, height: 900 }); await owner.waitForTimeout(300)
  m = await measure(owner)
  check(m.blockR <= m.visR - 10 && m.endVisible && m.delR <= m.visR, `resized to 640px: still fits (${m.blockR}/${m.visR})`)
  // Browser zoom = a smaller CSS viewport at a higher device pixel ratio:
  // 200% zoom on a 1280px window is 640 CSS px @2x.
  const zctx = await browser.newContext({ viewport: { width: 640, height: 900 }, deviceScaleFactor: 2, storageState: await owner.context().storageState() })
  const zp = await zctx.newPage(); await zp.goto(owner.url(), { waitUntil: 'networkidle' }); await zp.waitForTimeout(1000)
  m = await measure(zp)
  check(m.blockR <= m.visR - 10 && m.endVisible && m.chevR <= m.visR - 10, `200% zoom (640 CSS px @2x): script + band fit (${m.blockR}/${m.visR})`)
  await zp.screenshot({ path: `${process.env.SHOTS ?? '.'}/sw-zoom2x.png` })
  await zctx.close()

  console.log('• Very wide window')
  await owner.setViewportSize({ width: 3200, height: 900 }); await owner.waitForTimeout(300)
  m = await measure(owner)
  check(Math.abs(m.blockR - (m.visR - 16)) < 1, `script block reaches the visible right edge minus padding (right ${m.blockR}, visible ${m.visR})`)
  check(Math.abs(m.blockL - (m.dL + 66)) < 1, 'block stays left-aligned with the row text')
  await owner.screenshot({ path: `${process.env.SHOTS ?? '.'}/sw-wide.png` })
  await owner.setViewportSize({ width: 900, height: 900 }); await owner.waitForTimeout(300)

  console.log('• Editing still works')
  await owner.locator('[data-testid="script-drawer"] button.block').first().click()
  await owner.locator('[data-testid="script-drawer"] [contenteditable="true"]').waitFor()
  m = await measure(owner)
  check(m.blockR <= m.visR - 10 && !m.textOverflow, 'script in edit mode wraps inside the window')
  await owner.keyboard.press('Escape'); await owner.mouse.click(5, 880); await owner.waitForTimeout(300)

  console.log('• Read-only share view')
  await owner.getByTestId('rundown-menu').click(); await owner.getByTestId('share-menu-item').click(); await owner.waitForTimeout(800)
  await owner.getByTestId('create-share').click(); await owner.getByTestId('share-row').first().waitFor()
  await owner.getByTestId('share-show-scripts').first().check(); await owner.waitForTimeout(800)
  const shareUrl = (await owner.getByTestId('share-url').first().innerText()).trim()
  const viewer = await newPage(); await viewer.goto(shareUrl, { waitUntil: 'networkidle' }); await viewer.waitForTimeout(800)
  m = await measure(viewer, '[data-testid="share-scripts"]')
  check(m.overflowX > 500 && m.blockR <= m.visR - 10 && m.endVisible, `share view: script fits the window (${m.blockR}/${m.visR})`)
  await scrollX(viewer, 600); const m2 = await measure(viewer, '[data-testid="share-scripts"]')
  check(Math.abs(m2.dL - m.dL) < 1 && m2.chevR <= m2.visR - 10, 'share view: script and group chevron stay put while scrolling')
} catch (e) { fail++; console.log('  ❌ FAILED:', e.message) } finally {
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
  await browser.close()
  process.exit(fail ? 1 : 0)
}
