// Guarded runner for the Playwright browser specs (tests/*.spec.mjs).
//
//   E2E_ALLOW_WRITES=1 \
//   E2E_SUPABASE_URL=https://<test-project>.supabase.co \
//   E2E_SUPABASE_ANON_KEY=… E2E_SUPABASE_SERVICE_ROLE_KEY=… \
//   node tests/e2e/run.mjs tests/import-ui.spec.mjs [more specs…]
//
// Safety, in order — any failure stops BEFORE a single account is created:
//  1. Explicit opt-in: E2E_ALLOW_WRITES=1.
//  2. E2E_SUPABASE_URL must not be a production project (hash denylist in
//     target.mjs) and must differ from .env.local's project.
//  3. The service-role key must work against THAT project (cleanup needs it).
//  4. The app is built and started by this runner with the test project's URL and
//     anon key injected (process env overrides .env.local), then every built
//     chunk is scanned: the only Supabase host inlined must be the test host.
//  5. Specs refuse to run unless started here (lock token in tests/e2e/.run-lock).
// Afterwards — also after a crash or Ctrl-C — every test account created during
// the run is deleted with its data (see cleanup(): storage files, then the owned
// team, then the auth user).
//
// Never prints keys, URLs or account emails.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assertSafeTarget, envLocalHost, isProdHost, LOCK_FILE, TEST_EMAIL_RE, UnsafeTarget } from './target.mjs'

const ROOT = process.cwd()
const PORT = Number(process.env.E2E_PORT ?? 3999)
const BUCKET = 'cell-attachments'
const say = (m) => console.log(`[e2e] ${m}`)
const die = (m) => { console.error(`\n⛔ [e2e] ${m}\n`); process.exit(2) }

// ── 1–3: preflight ──────────────────────────────────────────────────────────
if (process.env.E2E_ALLOW_WRITES !== '1') die('Set E2E_ALLOW_WRITES=1 to confirm this run may write to the test Supabase project.')
const SB = process.env.E2E_SUPABASE_URL?.replace(/\/+$/, '')
const ANON = process.env.E2E_SUPABASE_ANON_KEY
const SERVICE = process.env.E2E_SUPABASE_SERVICE_ROLE_KEY
let HOST
try { HOST = assertSafeTarget(SB) } catch (e) { die(e instanceof UnsafeTarget ? e.message : String(e)) }
if (!ANON || !SERVICE) die('E2E_SUPABASE_ANON_KEY and E2E_SUPABASE_SERVICE_ROLE_KEY are required (cleanup needs the service key).')
const specs = process.argv.slice(2)
if (specs.length === 0) die('Name one or more specs, e.g. node tests/e2e/run.mjs tests/import-ui.spec.mjs')

const admin = (path, init = {}) => fetch(`${SB}${path}`, {
  ...init,
  headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
})
{
  const r = await admin('/auth/v1/admin/users?page=1&per_page=1').catch(() => null)
  if (!r?.ok) die(`The service-role key was not accepted by the test project (HTTP ${r?.status ?? 'error'}).`)
}

// ── cleanup: everything created by test accounts during this run ────────────
const startedAt = Date.now() - 60_000
let cleaned = false
async function cleanup() {
  if (cleaned) return
  cleaned = true
  try { rmSync(LOCK_FILE, { force: true }) } catch {}
  const users = []
  for (let page = 1; page < 200; page++) {
    const r = await admin(`/auth/v1/admin/users?page=${page}&per_page=200`)
    if (!r.ok) { say(`cleanup: could not list users (HTTP ${r.status}); nothing deleted`); return }
    const batch = (await r.json()).users ?? []
    users.push(...batch)
    if (batch.length < 200) break
  }
  const mine = users.filter((u) => TEST_EMAIL_RE.test(u.email ?? '') && Date.parse(u.created_at) >= startedAt)
  let files = 0, failed = 0
  for (const u of mine) {
    // Storage files do not cascade from database deletes: remove them first.
    const rr = await admin(`/rest/v1/rundowns?select=id&created_by=eq.${u.id}`)
    const rundownIds = rr.ok ? (await rr.json()).map((x) => x.id) : []
    for (const rid of rundownIds) {
      const lr = await admin(`/storage/v1/object/list/${BUCKET}`, { method: 'POST', body: JSON.stringify({ prefix: `${rid}/`, limit: 1000 }) })
      const objs = lr.ok ? (await lr.json()).filter((o) => o.id) : []
      if (objs.length) {
        const dr = await admin(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', body: JSON.stringify({ prefixes: objs.map((o) => `${rid}/${o.name}`) }) })
        if (dr.ok) files += objs.length
      }
    }
    // Teams first: events.created_by / rundowns.created_by do not cascade, so deleting the
    // user while its events/rundowns exist fails. Deleting the owned team cascades
    // events → rundowns → cues/columns/cells/notes/shares; then the user (profile etc.).
    const td = await admin(`/rest/v1/teams?owner_id=eq.${u.id}`, { method: 'DELETE' })
    if (!td.ok) { failed++; continue }
    const d = await admin(`/auth/v1/admin/users/${u.id}`, { method: 'DELETE' })
    if (!d.ok) { failed++; continue }
    const left = await admin(`/rest/v1/teams?select=id&owner_id=eq.${u.id}`)
    if (left.ok && (await left.json()).length) failed++
  }
  say(`cleanup: deleted ${mine.length - failed} test account(s) with their teams, events and rundowns, and ${files} storage file(s)` + (failed ? `; ${failed} FAILED (check the test project by hand)` : ''))
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await cleanup(); process.exit(130) })

// ── 4: build + start the app against the test project, then verify ──────────
const appEnv = { ...process.env, NEXT_PUBLIC_SUPABASE_URL: SB, NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON, NEXT_TELEMETRY_DISABLED: '1' }
delete appEnv.E2E_SUPABASE_SERVICE_ROLE_KEY // the app and specs never get the service key
const run = (cmd, args, env) => new Promise((res) => {
  const p = spawn(cmd, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { out += d })
  p.on('close', (code) => res({ code, out }))
})
say('building the app against the test project (this replaces .next; run `npm run build` again before using `next start` normally)…')
const build = await run('npx', ['next', 'build'], appEnv)
if (build.code !== 0) die(`next build failed:\n${build.out.split('\n').filter((l) => /error/i.test(l)).slice(0, 10).join('\n')}`)

const walk = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [] })
const inlined = new Set()
for (const f of [...walk(join(ROOT, '.next/static')), ...walk(join(ROOT, '.next/server'))]) {
  for (const m of readFileSync(f, 'utf8').matchAll(/https?:\/\/([a-z0-9-]+\.supabase\.co|127\.0\.0\.1:\d+|localhost:\d+)/gi)) {
    const h = m[1].toLowerCase()
    if (h.endsWith('.supabase.co') || h.endsWith(':54321') || h === HOST) inlined.add(h)
  }
}
if (!inlined.has(HOST)) die('The built app does not contain the test Supabase URL; refusing (could not confirm the target).')
const local = envLocalHost()
for (const h of inlined) {
  if (h !== HOST && (isProdHost(h) || h === local || h.endsWith('.supabase.co'))) die('The built app still references another Supabase project; refusing.')
}
say('built app verified: it only talks to the test Supabase project')

const servers = []
const startServer = (port, extra) => new Promise((res, rej) => {
  const p = spawn('npx', ['next', 'start', '-p', String(port)], { cwd: ROOT, env: { ...appEnv, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
  servers.push(p)
  const t = setTimeout(() => rej(new Error('server did not start')), 60_000)
  p.stdout.on('data', (d) => { if (/ready|started|Local:/i.test(String(d))) { clearTimeout(t); res() } })
  p.on('exit', (c) => { clearTimeout(t); rej(new Error(`server exited (${c})`)) })
})
const stopServers = () => servers.forEach((p) => { try { p.kill('SIGTERM') } catch {} })
process.on('exit', stopServers)

let failures = 0
try {
  await startServer(PORT, { IMPORT_ENABLED: '1' })
  await startServer(PORT + 1, { IMPORT_ENABLED: '' }) // flag-off server for gating checks
  const token = randomBytes(24).toString('hex')
  writeFileSync(LOCK_FILE, token, { mode: 0o600 })

  // ── 5: run the specs ──────────────────────────────────────────────────────
  for (const spec of specs) {
    say(`running ${spec}`)
    const env = {
      ...process.env,
      E2E_GUARD: token,
      BASE: `http://localhost:${PORT}`,
      OFF_BASE: `http://localhost:${PORT + 1}`,
      E2E_SUPABASE_URL: SB,
      E2E_SUPABASE_ANON_KEY: ANON,
    }
    delete env.E2E_SUPABASE_SERVICE_ROLE_KEY
    const code = await new Promise((res) => spawn('node', [spec], { cwd: ROOT, env, stdio: 'inherit' }).on('close', res))
    if (code !== 0) failures++
  }
} catch (e) {
  failures++
  say(`error: ${e.message}`)
} finally {
  stopServers()
  await cleanup()
}
say(failures ? `${failures} spec(s) failed` : 'all specs passed')
process.exit(failures ? 1 : 0)
