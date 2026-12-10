// Live follow in every view: while the owner runs the show, read-only share
// links and collaborator links keep the current cue pinned under the header —
// also when opened mid-show and when the viewer scrolled before the show
// started. A manual scroll pauses following (others only — the runner is
// unchanged: every advance re-pins), and "Jump to current cue" resumes it.
// Run: node tests/live-follow-shared.spec.mjs   (dev server on localhost:3000)
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
const BASE = 'http://localhost:3000'
const EMAIL = `follow.${Math.floor(Math.random() * 1e6)}@gmail.com`
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }
const env = Object.fromEntries((await readFile('.env.local', 'utf8')).split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]))
const SB = env.NEXT_PUBLIC_SUPABASE_URL, ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY

const browser = await chromium.launch({ headless: true })
const newPage = async () => { const p = await (await browser.newContext({ viewport: { width: 1400, height: 800 } })).newPage(); p.on('pageerror', (e) => console.log('  [pageerror]', e.message)); return p }
const owner = await newPage()

// Offset (px) of a cue row from the top of the view's cue scroll container;
// pinned = just under the sticky column header (headerH + 8).
const offset = (p, id) => p.evaluate((id) => {
  const c = document.querySelector('[data-cue-scroll]'); const r = c?.querySelector(`[data-cue-id="${id}"]`)
  return r ? Math.round(r.getBoundingClientRect().top - c.getBoundingClientRect().top) : null
}, id)
let PINNED = null
const pinned = async (p, id) => { const o = await offset(p, id); return o !== null && Math.abs(o - PINNED) <= 4 }
const scrollTop = (p) => p.evaluate(() => Math.round(document.querySelector('[data-cue-scroll]').scrollTop))
const wheel = async (p, dy) => { await p.mouse.move(700, 500); await p.mouse.wheel(0, dy); await p.waitForTimeout(600) }
const advance = async () => { await owner.keyboard.press('ArrowDown'); await owner.waitForTimeout(1600) }

try {
  await owner.goto(`${BASE}/signup`, { waitUntil: 'networkidle' })
  await owner.fill('input[name="full_name"]', 'F'); await owner.fill('input[name="email"]', EMAIL); await owner.fill('input[name="password"]', 'TestPass123!')
  await owner.click('button[type="submit"]'); await owner.waitForURL('**/dashboard', { timeout: 15000 })
  await owner.getByRole('button', { name: /new rundown/i }).first().click(); await owner.waitForTimeout(300)
  await owner.fill('input[name="name"]', 'Follow'); await owner.getByRole('button', { name: /^Create$/i }).click()
  await owner.waitForURL('**/rundown/**', { timeout: 15000 })
  const rundownId = owner.url().split('/rundown/')[1].split(/[/?#]/)[0]

  // Seed 4 groups × 6 cues via REST with the owner's session.
  const cookies = (await owner.context().cookies()).filter((c) => /^sb-.*-auth-token(\.\d+)?$/.test(c.name)).sort((a, b) => a.name.localeCompare(b.name))
  let raw = cookies.map((c) => decodeURIComponent(c.value)).join('')
  if (raw.startsWith('base64-')) raw = Buffer.from(raw.slice(7), 'base64').toString('utf8')
  const H = { apikey: ANON, Authorization: `Bearer ${JSON.parse(raw).access_token}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }
  const ins = async (t, rows) => { const r = await owner.request.post(`${SB}/rest/v1/${t}`, { headers: H, data: rows }); if (!r.ok()) throw new Error(await r.text()); return r.json() }
  const ids = []
  let pos = 0
  for (let g = 1; g <= 4; g++) {
    const [h] = await ins('cues', [{ rundown_id: rundownId, position: pos++, cue_type: 'heading', title: `<p>Act ${g}</p>` }])
    for (let c = 1; c <= 6; c++) ids.push((await ins('cues', [{ rundown_id: rundownId, position: pos++, group_id: h.id, title: `<p>Cue ${g}.${c}</p>`, duration_ms: 600000 }]))[0].id)
  }
  await owner.reload({ waitUntil: 'networkidle' }); await owner.waitForTimeout(800)

  // Read-only share link + collaborator link.
  await owner.getByTestId('rundown-menu').click(); await owner.getByTestId('share-menu-item').click(); await owner.waitForTimeout(800)
  await owner.getByTestId('create-share').click(); await owner.getByTestId('share-row').first().waitFor()
  const shareUrl = (await owner.getByTestId('share-url').first().innerText()).trim()
  await owner.getByTestId('new-collab-link-btn').click(); await owner.waitForTimeout(150)
  await owner.getByTestId('collab-link-label').fill('SM'); await owner.getByTestId('create-collab-link').click(); await owner.waitForTimeout(900)
  const collabUrl = (await owner.getByTestId('collab-link-url').first().textContent()).trim()
  await owner.keyboard.press('Escape'); await owner.waitForTimeout(300)

  const viewer = await newPage(), collab = await newPage()
  await viewer.goto(shareUrl, { waitUntil: 'networkidle' }); await collab.goto(collabUrl, { waitUntil: 'networkidle' })
  await viewer.waitForTimeout(1000)
  check(await collab.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), 'collaborator page: the cue list scrolls, not the window')
  // Both viewers browse around before the show starts.
  await wheel(viewer, 900); await wheel(collab, 900)

  await owner.getByTestId('run-show-btn').click(); await owner.getByRole('button', { name: /end show/i }).waitFor()
  await owner.waitForTimeout(1800)
  PINNED = await offset(owner, ids[0])
  console.log(`  (pinned offset = ${PINNED}px)`)
  check(await pinned(viewer, ids[0]), 'show start: read-only view jumps to the first cue (despite scrolling before)')
  check(await pinned(collab, ids[0]), 'show start: collaborator view jumps to the first cue (despite scrolling before)')

  for (let k = 1; k <= 7; k++) await advance()
  check(await pinned(owner, ids[7]), 'runner view follows (unchanged)')
  check(await pinned(viewer, ids[7]), 'advancing scrolls the read-only view to the current cue')
  check(await pinned(collab, ids[7]), 'advancing scrolls the collaborator view to the current cue')

  // Manual scroll pauses following for that viewer only.
  await wheel(viewer, -500); await wheel(collab, -500)
  const vBefore = await scrollTop(viewer), cBefore = await scrollTop(collab)
  await advance()
  check(await scrollTop(viewer) === vBefore, 'read-only: after a manual scroll the next advance does not yank the view')
  check(await scrollTop(collab) === cBefore, 'collaborator: after a manual scroll the next advance does not yank the view')
  check(await viewer.getByTestId('jump-to-current').isVisible() && await collab.getByTestId('jump-to-current').isVisible(), '"Jump to current cue" shows while paused')
  check(await pinned(owner, ids[8]), 'runner still pinned on its own advance')

  await viewer.getByTestId('jump-to-current').click(); await collab.getByTestId('jump-to-current').click()
  await viewer.waitForTimeout(1200)
  check(await pinned(viewer, ids[8]) && await pinned(collab, ids[8]), '"Jump to current cue" returns both views to the live cue')
  check(!(await viewer.getByTestId('jump-to-current').isVisible()), 'pill hides once following again')
  await advance()
  check(await pinned(viewer, ids[9]) && await pinned(collab, ids[9]), 'following resumes on the next advance')

  // Runner: manual scroll between advances, next advance re-pins (unchanged).
  await wheel(owner, -1200)
  check(await owner.getByTestId('jump-to-current').isVisible(), 'runner: pill appears when the live cue is scrolled out of view')
  await advance()
  check(await pinned(owner, ids[10]), 'runner: next advance re-pins after a manual scroll')

  // Opened mid-show.
  const lateViewer = await newPage(), lateCollab = await newPage()
  await lateViewer.goto(shareUrl, { waitUntil: 'networkidle' }); await lateCollab.goto(collabUrl, { waitUntil: 'networkidle' })
  await lateViewer.waitForTimeout(4500)
  check(await pinned(lateViewer, ids[10]), 'read-only link opened mid-show lands on the current cue')
  check(await pinned(lateCollab, ids[10]), 'collaborator link opened mid-show lands on the current cue')
} catch (e) {
  console.log('SCRIPT ERROR:', e.message); fail++
} finally {
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
  await browser.close()
  process.exit(fail ? 1 : 0)
}
