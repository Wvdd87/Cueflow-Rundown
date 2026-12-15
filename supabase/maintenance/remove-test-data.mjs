// One-off maintenance: delete EVERY account in the project that .env.local points
// at, except the accounts you name, plus everything the deleted accounts' teams
// own. For a project whose only real users are the kept accounts (all other
// accounts are browser-test leftovers).
//
//   node supabase/maintenance/remove-test-data.mjs --keep-email <a> --keep-email <b>            # DRY RUN
//   node supabase/maintenance/remove-test-data.mjs --keep-email <a> --keep-email <b> \
//        --execute --confirm-count <N>
//
// Options:
//   --keep-email <email>   account to keep (repeat; exact, case-insensitive). Required.
//                          Never printed or logged; pass it on the command line only.
//   --key-file <path>      secret / service-role key file (default ~/.supabase-cleanup-key)
//
// Safety:
//  * Target = NEXT_PUBLIC_SUPABASE_URL in .env.local, and that host must be in the
//    production hash list of tests/e2e/target.mjs. No other target is possible.
//  * The key is read from a file (never argv/env) and never printed. Output is
//    scrubbed of the key, the project URL and the keep emails. Only emails matching
//    the known test pattern (find-test-data.sql) are printed; other deleted
//    accounts appear as a count, a creation date range and their team names.
//  * Aborts (dry run and execute) if: a keep email matches 0 or >1 accounts; a keep
//    account owns or is a member of a team that would be deleted; a keep account
//    created events/rundowns in a team that would be deleted; a kept team holds
//    events/rundowns created by, or private notes of, a deleted account; the run
//    would leave any number of accounts other than the keep accounts.
//  * --execute repeats the dry run and requires --confirm-count to equal its total.
//  * Order: storage files (Storage API, exact paths) → teams (cascade to events,
//    rundowns and their rows) → leftover check → users (Auth admin API).
//  * Verify: only the keep accounts remain, and everything they own is unchanged.
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { envLocalHost, isProdHost } from '../../tests/e2e/target.mjs'

const ROOT = resolve(import.meta.dirname, '..', '..')
const BUCKET = 'cell-attachments'
const CHUNK = 100

// ── arguments ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2)
const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
const KEEP = argv.flatMap((a, i) => (a === '--keep-email' ? [String(argv[i + 1] ?? '').trim().toLowerCase()] : []))
const EXECUTE = argv.includes('--execute')
const CONFIRM = arg('--confirm-count')
const KEY_FILE = arg('--key-file') ?? join(homedir(), '.supabase-cleanup-key')

let SECRETS = [...KEEP]
const scrub = (s) => SECRETS.reduce((t, x) => (x ? t.split(x).join('<redacted>') : t), String(s))
const say = (m = '') => console.log(scrub(m))
const die = (m) => { console.error(scrub(`\n⛔ ${m}\n`)); process.exit(2) }
process.on('unhandledRejection', (e) => die(`Unexpected error: ${e?.message ?? e}`))

if (KEEP.length === 0 || KEEP.some((e) => !/^[^@\s]+@[^@\s]+$/.test(e))) die('Pass at least one valid --keep-email.')
if (new Set(KEEP).size !== KEEP.length) die('A --keep-email was given twice.')

// ── target + key ─────────────────────────────────────────────────────────────
const envText = readFileSync(join(ROOT, '.env.local'), 'utf8')
const URL_ = envText.match(/^NEXT_PUBLIC_SUPABASE_URL=(.*)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '')
const HOST = envLocalHost(ROOT)
if (!URL_ || !HOST) die('NEXT_PUBLIC_SUPABASE_URL is missing from .env.local.')
if (!isProdHost(HOST)) die('The .env.local project is not in the production hash list (tests/e2e/target.mjs); refusing.')
let KEY = ''
try {
  if (statSync(KEY_FILE).mode & 0o077) die('The key file is readable by other users; run: chmod 600 <key file>')
  KEY = readFileSync(KEY_FILE, 'utf8').trim()
} catch { if (!KEY) die('Could not read the key file.') }
if (!KEY) die('The key file is empty.')
SECRETS = [KEY, URL_, URL_.replace(/^https?:\/\//, ''), HOST, ...KEEP]
const sb = createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } })

// Known test pattern, used for reporting only (which deleted emails may be printed).
const pat = readFileSync(join(ROOT, 'supabase/maintenance/find-test-data.sql'), 'utf8').match(/where email ~ '([^']+)'/)?.[1]
if (!pat) die('Could not read the test email pattern from find-test-data.sql.')
const TEST_RE = new RegExp(pat)

// ── helpers ──────────────────────────────────────────────────────────────────
const chunks = (xs) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK))
const must = (r, what) => { if (r.error) die(`${what}: ${r.error.message}`); return r }
async function selectIn(table, cols, col, ids) {
  const out = []
  for (const c of chunks(ids)) out.push(...must(await sb.from(table).select(cols).in(col, c), `read ${table}`).data)
  return out
}
async function countIn(table, col, ids) {
  let n = 0
  for (const c of chunks(ids)) n += must(await sb.from(table).select('*', { count: 'exact', head: true }).in(col, c), `count ${table}`).count ?? 0
  return n
}
async function countAll(table) { return must(await sb.from(table).select('*', { count: 'exact', head: true }), `count ${table}`).count ?? 0 }
async function tableExists(table) { return !(await sb.from(table).select('*', { count: 'exact', head: true }).limit(1)).error }
async function listAllUsers() {
  const users = []
  for (let page = 1; ; page++) {
    const r = await sb.auth.admin.listUsers({ page, perPage: 1000 })
    if (r.error) die(`list users: ${r.error.message}`)
    users.push(...r.data.users)
    if (r.data.users.length < 1000) return users
  }
}
async function listFiles(prefix) {
  const files = []
  for (let offset = 0; ; offset += 1000) {
    const r = await sb.storage.from(BUCKET).list(prefix, { limit: 1000, offset })
    if (r.error) die(`list storage: ${r.error.message}`)
    for (const o of r.data) {
      if (o.id === null) files.push(...(await listFiles(`${prefix}/${o.name}`)))
      else files.push(`${prefix}/${o.name}`)
    }
    if (r.data.length < 1000) return files
  }
}

const CHILD_BY_RUNDOWN = ['columns', 'rundown_shares', 'collaboration_links', 'mentions', 'variables', 'rundown_leader']
const CHILD_BY_CUE = ['cells', 'private_notes', 'share_private_notes']
let present = null
async function presentTables() {
  if (!present) {
    present = []
    for (const t of [...CHILD_BY_RUNDOWN, ...CHILD_BY_CUE]) if (await tableExists(t)) present.push(t)
    if (!present.includes('cells') || !present.includes('columns')) die('cells/columns tables not readable.')
  }
  return present
}

/** Everything owned by `teams`: counts per table, plus ids and file paths. */
async function owned(teamIds) {
  const tables = await presentTables()
  const events = teamIds.length ? await selectIn('events', 'id,team_id,created_by', 'team_id', teamIds) : []
  const rundowns = teamIds.length ? await selectIn('rundowns', 'id,team_id,created_by', 'team_id', teamIds) : []
  const rIds = rundowns.map((r) => r.id)
  const cues = rIds.length ? await selectIn('cues', 'id', 'rundown_id', rIds) : []
  const cIds = cues.map((c) => c.id)
  const counts = { teams: teamIds.length, events: events.length, rundowns: rundowns.length, cues: cues.length }
  for (const t of CHILD_BY_RUNDOWN) if (tables.includes(t)) counts[t] = rIds.length ? await countIn(t, 'rundown_id', rIds) : 0
  for (const t of CHILD_BY_CUE) if (tables.includes(t)) counts[t] = cIds.length ? await countIn(t, 'cue_id', cIds) : 0
  const files = []
  for (const rid of rIds) files.push(...(await listFiles(rid)))
  counts['storage files'] = files.length
  return { counts, events, rundowns, rIds, cIds, files }
}

// ── scan (the dry run) ───────────────────────────────────────────────────────
async function scan() {
  const problems = []
  const users = await listAllUsers()
  const keep = []
  for (const e of KEEP) {
    const m = users.filter((u) => (u.email ?? '').toLowerCase() === e)
    if (m.length !== 1) problems.push(`a keep email matches ${m.length} accounts (must be exactly 1)`)
    keep.push(...m)
  }
  const keepIds = new Set(keep.map((u) => u.id))
  const del = users.filter((u) => !keepIds.has(u.id) && !KEEP.includes((u.email ?? '').toLowerCase()))
  const delIds = del.map((u) => u.id)
  const delSet = new Set(delIds)
  if (users.length - del.length !== KEEP.length || keep.length !== KEEP.length) problems.push(`the run would leave ${users.length - del.length} accounts, not exactly ${KEEP.length}`)

  const allTeams = must(await sb.from('teams').select('id,name,owner_id').range(0, 4999), 'read teams').data
  if (allTeams.length !== (await countAll('teams'))) die('Could not read all teams in one page; refusing.')
  const delTeams = allTeams.filter((t) => delSet.has(t.owner_id))
  const keepTeams = allTeams.filter((t) => keepIds.has(t.owner_id))
  const strayTeams = allTeams.filter((t) => !delSet.has(t.owner_id) && !keepIds.has(t.owner_id))
  if (strayTeams.length) problems.push(`${strayTeams.length} team(s) owned by neither a deleted nor a keep account`)
  const delTeamSet = new Set(delTeams.map((t) => t.id))
  const keepTeamIds = keepTeams.map((t) => t.id)

  // Keep accounts must not be in, or have created anything in, a team that goes.
  const keepProfiles = keepIds.size ? await selectIn('profiles', 'id,team_id', 'id', [...keepIds]) : []
  if (keepProfiles.some((p) => p.team_id && delTeamSet.has(p.team_id))) problems.push('a keep account is a member of a team that would be deleted')
  const keepEv = keepIds.size ? await selectIn('events', 'id,team_id', 'created_by', [...keepIds]) : []
  const keepRd = keepIds.size ? await selectIn('rundowns', 'id,team_id', 'created_by', [...keepIds]) : []
  if (keepEv.some((e) => delTeamSet.has(e.team_id)) || keepRd.some((r) => delTeamSet.has(r.team_id))) problems.push('a keep account created events/rundowns in a team that would be deleted')

  const D = await owned([...delTeamSet])
  const K = await owned(keepTeamIds)

  // Kept teams must not depend on deleted accounts (created_by does not cascade;
  // private notes would cascade away and change the keep counts).
  if (K.events.some((e) => delSet.has(e.created_by)) || K.rundowns.some((r) => delSet.has(r.created_by))) problems.push('a kept team holds events/rundowns created by an account that would be deleted')
  const kNotes = K.cIds.length && (await presentTables()).includes('private_notes') ? await selectIn('private_notes', 'user_id', 'cue_id', K.cIds) : []
  if (kNotes.some((n) => delSet.has(n.user_id))) problems.push('a kept team holds private notes of an account that would be deleted')
  const keepMembersDeleted = (keepTeamIds.length ? await selectIn('profiles', 'id', 'team_id', keepTeamIds) : []).filter((p) => delSet.has(p.id)).length

  const counts = { 'auth users': del.length, ...D.counts }
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  return { users, keep, keepIds, del, delIds, delTeams, keepTeams, D, K, counts, total, problems, keepMembersDeleted }
}

function report(s) {
  say(`Target: production project from .env.local (host matches the production hash). Mode: ${EXECUTE ? 'EXECUTE' : 'DRY RUN'}`)
  say(`\nAccounts: ${s.users.length} in total, ${s.keep.length} keep account(s) found, ${s.del.length} to delete`)
  const tp = s.del.filter((u) => TEST_RE.test(u.email ?? ''))
  const other = s.del.filter((u) => !TEST_RE.test(u.email ?? ''))
  say(`  ${tp.length} match the known test patterns, ${other.length} do not`)
  const range = (us) => (us.length ? `${us.map((u) => u.created_at.slice(0, 10)).sort()[0]} .. ${us.map((u) => u.created_at.slice(0, 10)).sort().at(-1)}` : '-')
  say(`\nDeleted accounts matching the test patterns (${tp.length}, created ${range(tp)}):`)
  for (const u of [...tp].sort((a, b) => a.created_at.localeCompare(b.created_at))) say(`  ${u.email}   created ${u.created_at.slice(0, 10)}`)
  const otherIds = new Set(other.map((u) => u.id))
  const otherTeams = s.delTeams.filter((t) => otherIds.has(t.owner_id))
  say(`\nDeleted accounts NOT matching the test patterns: ${other.length}, created ${range(other)}`)
  say(`  their teams (${otherTeams.length}): ${[...new Map(otherTeams.map((t) => [t.name, 0])).keys()].map((n) => `${n} ×${otherTeams.filter((t) => t.name === n).length}`).join('; ') || '-'}`)
  say('\nRows that would be deleted:')
  for (const [k, v] of Object.entries(s.counts)) say(`  ${k.padEnd(24)} ${v}`)
  say(`  ${'TOTAL'.padEnd(24)} ${s.total}`)
  say('\nOwned by the keep accounts (must be identical afterwards):')
  for (const [k, v] of Object.entries(s.K.counts)) say(`  ${k.padEnd(24)} ${v}`)
  if (s.keepMembersDeleted) say(`  note: ${s.keepMembersDeleted} deleted account(s) are members of a kept team (their profiles go)`)
  say('\nSafety checks:')
  if (s.problems.length === 0) {
    say(`  ✅ each keep email matches exactly 1 account`)
    say('  ✅ no keep account owns or belongs to a team that would be deleted')
    say('  ✅ no keep account created events/rundowns in a team that would be deleted')
    say('  ✅ no kept team holds events/rundowns/private notes of a deleted account')
    say(`  ✅ exactly ${KEEP.length} account(s) would remain`)
  }
  for (const p of s.problems) say(`  ❌ ${p}`)
}

const before = await scan()
report(before)
if (before.problems.length) die('Safety checks failed; nothing was changed.')
if (!EXECUTE) { say(`\nDRY RUN only; nothing was changed. To delete: --execute --confirm-count ${before.total}`); process.exit(0) }
if (String(before.total) !== CONFIRM) die(`--confirm-count must equal the current total (${before.total}); nothing was changed.`)
if (before.del.length === 0) { say('\nNothing to delete.'); process.exit(0) }

// ── execute ──────────────────────────────────────────────────────────────────
const delRundowns = new Set(before.D.rIds)
say('\n1/4 Storage files (exact paths in the deleted teams’ rundown folders)…')
let filesDeleted = 0
for (const c of chunks(before.D.files)) {
  if (!c.every((p) => delRundowns.has(p.split('/')[0]))) die('A storage path outside the deleted rundowns was selected; stopping.')
  const r = await sb.storage.from(BUCKET).remove(c)
  if (r.error) die(`storage remove: ${r.error.message}`)
  filesDeleted += r.data.length
}
say(`    deleted ${filesDeleted} file(s)`)

say('2/4 Teams of the deleted accounts (cascades to events, rundowns, cues, columns, cells, notes, links)…')
let teamsDeleted = 0
for (const c of chunks(before.delTeams)) {
  if (c.some((t) => before.keepIds.has(t.owner_id))) die('A keep team was selected; stopping.')
  const r = await sb.from('teams').delete({ count: 'exact' }).in('id', c.map((t) => t.id)).in('owner_id', [...new Set(c.map((t) => t.owner_id))])
  if (r.error) die(`delete teams: ${r.error.message}`)
  teamsDeleted += r.count ?? 0
}
say(`    deleted ${teamsDeleted} team(s)`)

say('3/4 Leftover check before deleting users…')
const leftTeams = await countIn('teams', 'owner_id', before.delIds)
const leftEv = await countIn('events', 'created_by', before.delIds)
const leftRd = await countIn('rundowns', 'created_by', before.delIds)
if (leftTeams || leftEv || leftRd) die(`Leftovers block the user delete (teams ${leftTeams}, events ${leftEv}, rundowns ${leftRd}); users were NOT deleted.`)
say('    none')

say('4/4 Accounts (Auth admin API; cascades to profiles and private notes)…')
let usersDeleted = 0
for (const u of before.del) {
  if (before.keepIds.has(u.id) || KEEP.includes((u.email ?? '').toLowerCase())) die('A keep account was selected; stopping.')
  const r = await sb.auth.admin.deleteUser(u.id)
  if (r.error) die(`delete user: ${r.error.message}`)
  usersDeleted++
}
say(`    deleted ${usersDeleted} account(s)`)

// ── verify ───────────────────────────────────────────────────────────────────
say('\nVerify:')
let ok = true
const check = (cond, msg) => { say(`  ${cond ? '✅' : '❌'} ${msg}`); if (!cond) ok = false }
const usersAfter = await listAllUsers()
check(usersAfter.length === KEEP.length && usersAfter.every((u) => before.keepIds.has(u.id)), `accounts left: ${usersAfter.length} (expected exactly the ${KEEP.length} keep accounts)`)
check((await countAll('teams')) === before.keepTeams.length, 'only the keep accounts’ teams remain')
let filesLeft = 0
for (const rid of before.D.rIds) filesLeft += (await listFiles(rid)).length
check(filesLeft === 0, `storage files left in deleted rundowns’ folders: ${filesLeft}`)
const K2 = await owned(before.keepTeams.map((t) => t.id))
for (const [k, v] of Object.entries(before.K.counts)) check(K2.counts[k] === v, `keep ${k}: before ${v}, after ${K2.counts[k]}`)
if (!ok) die('VERIFICATION FOUND A DIFFERENCE — see ❌ above.')
say('\nDone: only the keep accounts remain, and everything they own is unchanged.')
