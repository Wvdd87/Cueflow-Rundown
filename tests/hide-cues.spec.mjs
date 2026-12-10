// Hide cue: a hidden cue keeps its number (nothing renumbers), drops out of the
// timing cascade (hard start ignored while hidden, restored on unhide), syncs
// live to a second session, is undoable, vanishes from show mode and shared
// views (next/prev skip it), can't be hidden while running, hides groups as a
// unit, and is excluded from exports unless asked for.
// Requires supabase/schema_phase28.sql.
// Run: node tests/hide-cues.spec.mjs   (dev server on localhost:3000)
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
const BASE = 'http://localhost:3000'
const EMAIL = `hide.${Math.floor(Math.random() * 1e6)}@gmail.com`
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }
const env = Object.fromEntries((await readFile('.env.local', 'utf8')).split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]))
const SB = env.NEXT_PUBLIC_SUPABASE_URL, ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY

const browser = await chromium.launch({ headless: true })
const newPage = async () => { const p = await (await browser.newContext({ viewport: { width: 1500, height: 900 } })).newPage(); p.on('pageerror', (e) => console.log('  [pageerror]', e.message)); return p }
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
  await owner.fill('input[name="name"]', 'Hide'); await owner.getByRole('button', { name: /^Create$/i }).click()
  await owner.waitForURL('**/rundown/**', { timeout: 15000 })
  const rundownId = owner.url().split('/rundown/')[1].split(/[/?#]/)[0]
  const cookies = (await owner.context().cookies()).filter((c) => /^sb-.*-auth-token(\.\d+)?$/.test(c.name)).sort((a, b) => a.name.localeCompare(b.name))
  let raw = cookies.map((c) => decodeURIComponent(c.value)).join('')
  if (raw.startsWith('base64-')) raw = Buffer.from(raw.slice(7), 'base64').toString('utf8')
  const H = { apikey: ANON, Authorization: `Bearer ${JSON.parse(raw).access_token}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }
  const ins = async (t, rows) => { const r = await owner.request.post(`${SB}/rest/v1/${t}`, { headers: H, data: rows }); if (!r.ok()) throw new Error(await r.text()); return r.json() }
  const probe = await owner.request.get(`${SB}/rest/v1/cues?select=hidden&limit=1`, { headers: H })
  if (!probe.ok()) throw new Error('cues.hidden missing — apply supabase/schema_phase28.sql first')

  // 1 A 1:00 · 2 B 2:00 · 3 C 1:00 · 4 D hard 00:10:00 1:00 · 5 G{5.1 5.2 5.3 0:30} · 6 E 1:00
  let pos = 0
  const cue = async (title, extra = {}) => (await ins('cues', [{ rundown_id: rundownId, position: pos++, title: `<p>${title}</p>`, duration_ms: 60000, ...extra }]))[0].id
  const A = await cue('Alpha'), B = await cue('Bravo', { duration_ms: 120000 }), C = await cue('Charlie')
  const D = await cue('Delta', { start_type: 'hard', start_time_override: '00:10:00' })
  const G = (await ins('cues', [{ rundown_id: rundownId, position: pos++, cue_type: 'heading', title: '<p>Golf group</p>', duration_ms: 0 }]))[0].id
  const G1 = await cue('Golf one', { group_id: G, duration_ms: 30000 }), G2 = await cue('Golf two', { group_id: G, duration_ms: 30000 }), G3 = await cue('Golf three', { group_id: G, duration_ms: 30000 })
  const E = await cue('Echo')
  await owner.reload({ waitUntil: 'networkidle' }); await settle(owner)

  // Collaborator link = second editor session; read-only link = viewer.
  await owner.getByTestId('rundown-menu').click(); await owner.getByTestId('share-menu-item').click(); await owner.waitForTimeout(800)
  await owner.getByTestId('create-share').click(); await owner.getByTestId('share-row').first().waitFor()
  const shareUrl = (await owner.getByTestId('share-url').first().innerText()).trim()
  await owner.getByTestId('new-collab-link-btn').click(); await owner.waitForTimeout(150)
  await owner.getByTestId('collab-link-label').fill('SM'); await owner.getByTestId('collab-toggle-run-show').click()
  await owner.getByTestId('create-collab-link').click(); await owner.waitForTimeout(900)
  const collabUrl = (await owner.getByTestId('collab-link-url').first().textContent()).trim()
  await owner.keyboard.press('Escape'); await owner.waitForTimeout(300)
  const collab = await newPage(), viewer = await newPage()
  await collab.goto(collabUrl, { waitUntil: 'networkidle' }); await viewer.goto(shareUrl, { waitUntil: 'networkidle' })
  await settle(collab, 1500)

  const before = { C: await startOf(owner, C), G1: await startOf(owner, G1) }
  check(before.C === '00:03:00' && before.G1 === '00:11:00', `baseline starts (C ${before.C}, 5.1 ${before.G1})`)

  // ── Hide a middle cue via the gear menu ───────────────────────────────────
  await gear(owner, B); await owner.getByTestId('hide-cue-menu-item').click(); await settle(owner)
  check(await isHiddenRow(owner, B), 'B renders as a slim hidden row')
  check(await numOf(owner, B) === '2', `hidden B keeps number 2 (got ${await numOf(owner, B)})`)
  check(await numOf(owner, C) === '3' && await numOf(owner, D) === '4' && await numOf(owner, E) === '6', 'no other cue renumbers')
  check(await startOf(owner, C) === '00:01:00', `C starts when A ends (got ${await startOf(owner, C)})`)
  check((await owner.getByTestId('hidden-count').textContent()).trim() === '1', 'top-bar hidden button shows count 1')
  check(await isHiddenRow(collab, B), 'second session (collaborator) shows B hidden live, no reload')
  check(!(await present(viewer, B)), 'read-only viewer drops B live')

  // ── Undo / redo ───────────────────────────────────────────────────────────
  await blur(owner); await owner.keyboard.press('Control+z'); await settle(owner)
  check(!(await isHiddenRow(owner, B)) && await startOf(owner, C) === '00:03:00', 'undo unhides B and restores timing')
  check(!(await isHiddenRow(collab, B)), 'undo syncs to the second session')
  await owner.keyboard.press('Control+Shift+z'); await settle(owner)
  check(await isHiddenRow(owner, B), 'redo hides B again')

  // ── Hard start ignored while hidden, restored on unhide ───────────────────
  await gear(owner, D); await owner.getByTestId('hide-cue-menu-item').click(); await settle(owner)
  check(await startOf(owner, G1) === '00:02:00', `hiding hard-start D: 5.1 follows C (got ${await startOf(owner, G1)})`)
  await owner.locator(`[data-cue-id="${D}"] [data-testid="unhide-cue-eye"]`).click(); await settle(owner)
  check(!(await isHiddenRow(owner, D)) && await startOf(owner, D) === '00:10:00' && await startOf(owner, G1) === '00:11:00', 'eye icon unhides D; its hard start is back (5.1 at 00:11:00)')

  // ── Collaborator hides, owner sees it ─────────────────────────────────────
  await gear(collab, C); await collab.getByTestId('hide-cue-menu-item').click(); await settle(owner, 1500)
  check(await isHiddenRow(owner, C), 'collaborator hides C → owner sees it live')
  const dbC = await (await owner.request.get(`${SB}/rest/v1/cues?id=eq.${C}&select=hidden`, { headers: H })).json()
  check(dbC[0]?.hidden === true, 'collaborator hide is saved (collab_update_cue accepts hidden)')
  await collab.locator(`[data-cue-id="${C}"] [data-testid="hidden-cue-settings-btn"]`).click(); await collab.waitForTimeout(250)
  await collab.getByTestId('unhide-cue-menu-item').click(); await settle(owner, 1500)
  check(!(await isHiddenRow(owner, C)), '"Unhide cue" in the hidden row gear menu works (and syncs)')

  // ── Groups: a hidden group hides its cues as one unit ────────────────────
  await gear(owner, G2); await owner.getByTestId('hide-cue-menu-item').click(); await settle(owner)
  await owner.locator(`[data-cue-id="${G}"] button[title="Group options"]`).click(); await owner.waitForTimeout(250)
  await owner.getByTestId('hide-group-menu-item').click(); await settle(owner)
  check(await isHiddenRow(owner, G) && !(await present(owner, G1)) && !(await present(owner, G3)), 'hidden group folds into one row')
  check(await numOf(owner, G) === '5' && await numOf(owner, E) === '6', 'group and following numbers unchanged')
  check(await startOf(owner, E) === '00:11:00', `E starts right after D (got ${await startOf(owner, E)})`)
  await owner.locator(`[data-cue-id="${G}"] [data-testid="unhide-cue-eye"]`).click(); await settle(owner)
  check(!(await isHiddenRow(owner, G1)) && await isHiddenRow(owner, G2), 'unhiding the group restores children — 5.2 stays hidden on its own')
  check(await numOf(owner, G2) === '5.2' && await numOf(owner, G3) === '5.3', 'sub-cue numbers unchanged (5.2, 5.3)')

  // ── Multi-select + ⌥H, show-hidden toggle ────────────────────────────────
  await owner.locator(`[data-cue-id="${G3}"] button[title="Select cue"]`).click()
  await owner.locator(`[data-cue-id="${G1}"] button[title="Select cue"]`).click({ modifiers: ['Meta'] })
  await owner.getByTestId('batch-hide').click(); await settle(owner)
  check(await owner.getByTestId('group-all-hidden').isVisible(), 'group with all cues hidden renders dimmed, no timing')
  await blur(owner); await owner.keyboard.press('Control+z'); await settle(owner)
  check(!(await isHiddenRow(owner, G1)) && !(await isHiddenRow(owner, G3)), 'batch hide is undoable')
  await owner.locator(`[data-cue-id="${E}"] button[title="Select cue"]`).click()
  await owner.keyboard.press('Alt+KeyH'); await settle(owner)
  check(await isHiddenRow(owner, E), '⌥H hides the selected cue')
  await owner.keyboard.press('Alt+KeyH'); await settle(owner)
  check(!(await isHiddenRow(owner, E)), '⌥H again unhides it')
  await blur(owner)

  // ── Hidden-cues popover ───────────────────────────────────────────────────
  const openMenu = async () => { await owner.getByTestId('hidden-cues-btn').click(); await owner.getByTestId('hidden-cues-popover').waitFor(); await owner.waitForTimeout(200) }
  const sw = () => owner.getByTestId('show-hidden-switch')
  const entryIds = () => owner.locator('[data-testid="hidden-cue-entry"]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-entry-kind')}:${e.getAttribute('data-entry-id')}`))
  await openMenu()
  check(await sw().getAttribute('aria-checked') === 'true', 'switch "Show hidden cues in rundown" is on by default')
  const ents = await entryIds()
  check(ents.includes(`cue:${B}`) && ents.includes(`label:${G}`) && ents.includes(`cue:${G2}`), `list has B and 5.2 under its group label (${ents.length} rows)`)
  await sw().click(); await owner.waitForTimeout(400)
  check(await sw().getAttribute('aria-checked') === 'false', 'switch visibly flips to off')
  check(!(await present(owner, B)) && !(await present(owner, G2)), 'switch off: hidden rows collapse out of the grid')
  await owner.keyboard.press('Escape'); await owner.waitForTimeout(300)
  check(!(await owner.getByTestId('hidden-cues-popover').isVisible().catch(() => false)), 'Esc closes the popover')
  check(await owner.getByTestId('hidden-concealed-dot').isVisible(), 'button gets the highlighted state while hidden cues are concealed')
  await openMenu()
  await owner.locator(`[data-testid="hidden-cue-entry"][data-entry-id="${B}"] button`).first().click(); await settle(owner, 700)
  check(await isHiddenRow(owner, B), 'clicking a list row reveals and scrolls to that hidden row')
  await openMenu(); await sw().click(); await owner.waitForTimeout(300)
  check(await sw().getAttribute('aria-checked') === 'true', 'switch back on')
  await owner.mouse.click(5, 880); await owner.waitForTimeout(300)
  check(!(await owner.getByTestId('hidden-cues-popover').isVisible().catch(() => false)), 'outside click closes the popover')
  check(await isHiddenRow(owner, B) && !(await owner.getByTestId('hidden-concealed-dot').isVisible().catch(() => false)), 'switch on: hidden rows return, highlight gone')

  // Realtime: a collaborator's hide shows up in the owner's open list.
  await openMenu()
  await gear(collab, E); await collab.getByTestId('hide-cue-menu-item').click(); await settle(owner, 1500)
  check((await entryIds()).includes(`cue:${E}`), 'popover list updates live when another session hides a cue')
  await owner.locator(`[data-testid="hidden-cue-entry"][data-entry-id="${E}"] [data-testid="hidden-cue-unhide"]`).click(); await settle(owner)
  check(!(await isHiddenRow(owner, E)) && !(await entryIds()).includes(`cue:${E}`), 'Unhide in the list updates the grid immediately')
  await owner.keyboard.press('Escape'); await owner.waitForTimeout(200)

  // ── Exports ───────────────────────────────────────────────────────────────
  const csv = await (await owner.request.get(`${BASE}/rundown/${rundownId}/export/csv`)).text()
  const csvAll = await (await owner.request.get(`${BASE}/rundown/${rundownId}/export/csv?hidden=1`)).text()
  check(!csv.includes('Bravo') && !csv.includes('Golf two') && csv.includes('"3"'), 'CSV export leaves hidden cues out (numbers keep gaps)')
  check(csvAll.includes('Bravo') && /"Bravo".*"yes"/.test(csvAll), 'CSV with hidden=1 includes and marks them')
  const pdf = await owner.request.get(`${BASE}/rundown/${rundownId}/export/pdf?hidden=1`)
  check(pdf.status() === 200, 'PDF with hidden cues renders')

  // ── Show mode ─────────────────────────────────────────────────────────────
  if (await owner.getByTestId('batch-clear').isVisible()) await owner.getByTestId('batch-clear').click()
  // D's 00:10:00 hard start is already past on the wall clock — the live show
  // would jump straight to it, so make it soft for the show-mode checks.
  await gear(owner, D); await owner.getByRole('menuitem', { name: /make soft start/i }).click(); await settle(owner)
  const current = () => owner.evaluate(() => {
    const els = [...document.querySelectorAll('[data-cue-id]')].filter((r) => /current cue/i.test(r.textContent || ''))
    return els[0]?.getAttribute('data-cue-id') ?? null
  })
  await owner.getByTestId('run-show-btn').click(); await owner.getByRole('button', { name: /end show/i }).waitFor(); await settle(owner, 1800)
  check(!(await present(owner, B)) && !(await present(owner, G2)), 'runner: hidden cues are gone in show mode')
  check(!(await present(collab, B)) && !(await present(viewer, B)), 'collaborator + viewer: hidden cue gone during the show')
  check(await current() === A, `show starts on A (got ${await current()})`)
  await owner.keyboard.press('ArrowDown'); await settle(owner, 1500)
  check(await current() === C, `next skips hidden B: A → C (got ${await current()})`)
  await gear(owner, C)
  const hideItem = owner.getByTestId('hide-cue-menu-item')
  const dis = { d: await hideItem.getAttribute('data-disabled'), a: await hideItem.getAttribute('aria-disabled'), t: await hideItem.locator('xpath=..').getAttribute('title') }
  check((dis.d !== null || dis.a === 'true') && /running/.test(dis.t ?? ''), `running cue: "Hide cue" disabled with a reason (${JSON.stringify(dis)})`)
  await owner.keyboard.press('Escape')
  await owner.keyboard.press('ArrowUp'); await settle(owner, 1500)
  check(await current() === A, `previous skips hidden B: C → A (got ${await current()})`)
  await owner.getByRole('button', { name: /end show/i }).click(); await settle(owner)
  check(await isHiddenRow(owner, B), 'after the show the hidden row is back in the editor')

  // ── Duplicate a hidden cue → unhidden copy; reload persists ───────────────
  await owner.locator(`[data-cue-id="${B}"] button[title="Select cue"]`).click()
  await owner.getByTestId('batch-duplicate').click(); await settle(owner, 2500)
  const dups = await (await owner.request.get(`${SB}/rest/v1/cues?rundown_id=eq.${rundownId}&title=eq.${encodeURIComponent('<p>Bravo</p>')}&deleted_at=is.null&select=id,hidden`, { headers: H })).json()
  check(dups.length === 2 && dups.filter((d) => !d.hidden).length === 1, 'duplicating a hidden cue makes an unhidden copy')
  await owner.reload({ waitUntil: 'networkidle' }); await settle(owner)
  check(await isHiddenRow(owner, B), 'hidden state persists across reload')

  // ── Unhide all (one undo step) → button disappears ───────────────────────
  const hiddenBefore = await owner.locator('[data-hidden-cue]').count()
  await owner.getByTestId('hidden-cues-btn').click(); await owner.getByTestId('hidden-cues-unhide-all').click(); await settle(owner)
  check(await owner.locator('[data-hidden-cue]').count() === 0, `Unhide all clears every hidden row (${hiddenBefore} before)`)
  check(!(await owner.getByTestId('hidden-cues-btn').isVisible().catch(() => false)), 'button disappears when nothing is hidden')
  await blur(owner); await owner.keyboard.press('Control+z'); await settle(owner)
  check(await owner.locator('[data-hidden-cue]').count() === hiddenBefore && await owner.getByTestId('hidden-cues-btn').isVisible(), 'one undo restores all of them')
  await owner.keyboard.press('Control+Shift+z'); await settle(owner)
  await owner.getByTestId('hidden-cues-btn').waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
  check(!(await owner.getByTestId('hidden-cues-btn').isVisible().catch(() => false)), 'redo unhides all again; button gone')
} catch (e) {
  console.log('SCRIPT ERROR:', e.message); fail++
} finally {
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
  await browser.close()
  process.exit(fail ? 1 : 0)
}
