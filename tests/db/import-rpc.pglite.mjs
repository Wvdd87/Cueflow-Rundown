// Database tests for public.import_rundown, run in PGlite (in-process Postgres).
// Loads ALL supabase/schema*.sql in number order with a Supabase-like prelude
// (auth.uid(), anon/authenticated roles, Supabase's default grants), then calls
// the function as `authenticated` with RLS on. Prints pass/fail only.
//
//   npm i --no-save @electric-sql/pglite      # not a project dependency
//   npx vitest run --config tests/db/vitest.db.mts   # writes fixture payloads
//   node tests/db/import-rpc.pglite.mjs
import { PGlite } from '@electric-sql/pglite'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
process.on('unhandledRejection', (e) => { console.log('FATAL', e.message, e.query ?? ''); process.exit(2) })
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const REPO = process.argv[2] ?? process.cwd()
const SQL = join(REPO, 'supabase')
const payloads = JSON.parse(await readFile(process.env.PAYLOADS ?? join(tmpdir(), 'cueflow-import-payloads.json'), 'utf8'))
let pass = 0, fail = 0
const check = (c, m) => { if (c) { pass++; console.log('  ✅', m) } else { fail++; console.log('  ❌', m) } }

const db = new PGlite({ extensions: { uuid_ossp, pgcrypto } })
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth; create schema storage; create schema extensions;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb,
    raw_app_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now());
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select current_user::text $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  create table storage.buckets (id text primary key, name text, public boolean);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
  create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
  create publication supabase_realtime;
  grant usage on schema public, auth, storage, extensions to anon, authenticated, service_role;
  grant execute on all functions in schema auth to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`)

const files = (await readdir(SQL)).filter((f) => /^schema(_phase\d+)?\.sql$/.test(f))
  .sort((a, b) => (Number(a.match(/\d+/)?.[0] ?? 1)) - (Number(b.match(/\d+/)?.[0] ?? 1)))
console.log('Load schema')
for (const f of files) {
  try { await db.exec(await readFile(join(SQL, f), 'utf8')) }
  catch (e) { console.log(`  ⚠ ${f}: ${e.message.split('\n')[0]}`) }
}
// Harness-only: schema.sql's "team members can read each other" policy selects from
// profiles inside a profiles policy (infinite recursion in plain Postgres); production
// evidently differs. Swap in the standard non-recursive form.
await db.exec(`
  drop policy if exists "team members can read each other" on public.profiles;
  create function public._my_team() returns uuid language sql stable security definer set search_path = public
    as $$ select team_id from public.profiles where id = auth.uid() $$;
  create policy "team members can read each other" on public.profiles for select using (team_id = public._my_team());
`)
const has = (await db.query(`select 1 from pg_proc where proname = 'import_rundown'`)).rows.length
check(has === 1, 'schema_phase29.sql creates import_rundown(jsonb)')

console.log('Function properties and grants')
const p = (await db.query(`select prosecdef, proconfig from pg_proc where proname = 'import_rundown'`)).rows[0]
check(p.prosecdef === false, 'security invoker (prosecdef = false)')
check((p.proconfig ?? []).some((c) => c.startsWith('search_path=')), 'search_path is pinned')
const priv = async (role) => (await db.query(`select has_function_privilege('${role}', 'public.import_rundown(jsonb)', 'execute') as x`)).rows[0].x
check(!(await priv('anon')), 'anon: no EXECUTE')
check(await priv('authenticated'), 'authenticated: EXECUTE')
const pub = (await db.query(`select count(*)::int n from information_schema.routine_privileges where routine_name = 'import_rundown' and grantee = 'PUBLIC'`)).rows[0].n
check(pub === 0, 'PUBLIC: no EXECUTE')

// ── Users / teams ──
const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222'
for (const [id, email] of [[U1, 'a@example.test'], [U2, 'b@example.test']]) {
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{"full_name":"T"}')`, [id, email])
}
const team = async (u) => (await db.query(`select team_id from profiles where id = $1`, [u])).rows[0]?.team_id
let T1 = await team(U1), T2 = await team(U2)
if (!T1 || !T2) {
  console.log('  ⚠ signup trigger did not create teams; creating manually')
  const mk = async (u) => {
    const t = (await db.query(`insert into teams (name) values ('t') returning id`)).rows[0].id
    await db.query(`update profiles set team_id = $1 where id = $2`, [t, u])
    if (!(await team(u))) await db.query(`insert into profiles (id, team_id) values ($2, $1)`, [t, u])
    return t
  }
  T1 = T1 ?? await mk(U1); T2 = T2 ?? await mk(U2)
}
check(T1 && T2 && T1 !== T2, 'two users in two different teams')
const E1 = (await db.query(`insert into events (name, team_id, created_by) values ('E', $1, $2) returning id`, [T1, U1])).rows[0].id
const E2 = (await db.query(`insert into events (name, team_id, created_by) values ('E', $1, $2) returning id`, [T2, U2])).rows[0].id

// Run fn as role + uid inside a transaction-free session.
const call = async (role, uid, payload) => {
  await db.exec(`reset role`)
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ''])
  await db.exec(`set role ${role}`)
  try { return { id: (await db.query(`select public.import_rundown($1::jsonb) as id`, [JSON.stringify(payload)])).rows[0].id } }
  catch (e) { return { err: e.message.split('\n')[0] } }
  finally { await db.exec(`reset role`) }
}
const count = async (sql, args) => { await db.exec('reset role'); return (await db.query(sql, args)).rows[0].n }
const uuid = () => crypto.randomUUID()
const full = (key, name, event) => ({ rundown: { id: uuid(), name, event_id: event }, ...structuredClone(payloads[key]) })
// payloads reuse cue/column ids per key; re-id them for each insert so tests are independent
const reId = (pl) => {
  const m = new Map(); const id = (x) => (x == null ? x : (m.has(x) ? m.get(x) : (m.set(x, uuid()), m.get(x))))
  pl.columns.forEach((c) => (c.id = id(c.id)))
  pl.cues.forEach((c) => { c.id = id(c.id); c.group_id = id(c.group_id) })
  pl.cells.forEach((c) => { c.cue_id = id(c.cue_id); c.column_id = id(c.column_id) })
  pl.notes.forEach((n) => (n.cue_id = id(n.cue_id)))
  return pl
}
const mk = (key, event = E1) => reId(full(key, `${key} (imported)`, event))

console.log('Role checks')
const a = await call('anon', null, mk('nl-semicolon-cp1252.csv'))
check(/permission denied/i.test(a.err ?? ''), `anon call → permission denied (${a.err ?? 'succeeded!'})`)
const b = await call('authenticated', null, mk('nl-semicolon-cp1252.csv'))
check(/not signed in/i.test(b.err ?? ''), `authenticated without uid → "${b.err ?? 'succeeded!'}"`)

console.log('Fixture imports (as authenticated, RLS on)')
for (const key of Object.keys(payloads)) {
  const pl = mk(key)
  const r = await call('authenticated', U1, pl)
  check(r.id === pl.rundown.id, `${key}: imported (${r.err ?? 'ok'})`)
  if (!r.id) continue
  const n = async (t) => count(`select count(*)::int n from ${t} where ${t === 'cells' || t === 'private_notes' ? 'cue_id in (select id from cues where rundown_id = $1)' : 'rundown_id = $1'}`, [r.id])
  check((await n('cues')) === pl.cues.length, `${key}: ${pl.cues.length} cues written`)
  check((await n('columns')) === pl.columns.length, `${key}: ${pl.columns.length} columns written`)
  check((await n('cells')) === pl.cells.length, `${key}: ${pl.cells.length} cells written`)
  check((await n('private_notes')) === pl.notes.length, `${key}: ${pl.notes.length} private notes written`)
  const meta = (await db.query(`select team_id, event_id, created_by, name from rundowns where id = $1`, [r.id])).rows[0]
  check(meta.team_id === T1 && meta.event_id === E1 && meta.created_by === U1, `${key}: rundown owned by caller's team/event`)
  const owner = await count(`select count(*)::int n from private_notes where user_id <> $1 and cue_id in (select id from cues where rundown_id = $2)`, [U1, r.id])
  check(owner === 0, `${key}: private notes belong to the caller`)
  const badGroup = await count(`select count(*)::int n from cues c join cues h on h.id = c.group_id where c.rundown_id = $1 and h.cue_type <> 'heading'`, [r.id])
  check(badGroup === 0, `${key}: every group_id points to a heading`)
}

console.log('Idempotency')
const pl = mk('en-comma-12h.csv')
const r1 = await call('authenticated', U1, pl)
const r2 = await call('authenticated', U1, pl)
check(r1.id && r2.id === r1.id, 'same key twice by same user → same rundown id')
check((await count(`select count(*)::int n from cues where rundown_id = $1`, [r1.id])) === pl.cues.length, 'no duplicate cues on retry')
const r3 = await call('authenticated', U2, { ...pl, rundown: { ...pl.rundown, event_id: E2 } })
check(/already used/i.test(r3.err ?? ''), `same key by another user → "${r3.err ?? 'succeeded!'}"`)

console.log('Cross-team and validation')
const expectErr = async (label, mutate, uid = U1) => {
  const x = mk('nl-semicolon-cp1252.csv'); mutate(x)
  const before = await count(`select count(*)::int n from rundowns`)
  const r = await call('authenticated', uid, x)
  const after = await count(`select count(*)::int n from rundowns`)
  check(!!r.err && before === after, `${label} → rejected, nothing written (${r.err ?? 'succeeded!'})`)
}
await expectErr('event of another team', (x) => { x.rundown.event_id = E2 })
await expectErr('501 cues', (x) => { const c = x.cues.find((q) => q.cue_type === 'cue'); x.cues = Array.from({ length: 501 }, (_, i) => ({ ...c, id: uuid(), group_id: null, position: i })); x.cells = []; x.notes = [] })
await expectErr('empty name', (x) => { x.rundown.name = '   ' })
await expectErr('heading with group_id', (x) => { const h = x.cues.find((q) => q.cue_type === 'heading'); h.group_id = x.cues.find((q) => q.cue_type === 'heading' && q !== h)?.id ?? uuid() })
await expectErr('group_id to a non-heading', (x) => { const c = x.cues.filter((q) => q.cue_type === 'cue'); c[1].group_id = c[0].id })
await expectErr('group_id to unknown cue', (x) => { x.cues.find((q) => q.cue_type === 'cue').group_id = uuid() })
await expectErr('bad hard start time', (x) => { const c = x.cues.find((q) => q.start_type === 'hard'); c.start_time_override = '25:99:00' })
await expectErr('cell for a cue outside the payload', (x) => { x.cells[0].cue_id = uuid() })
await expectErr('cell for a column outside the payload', (x) => { x.cells[0].column_id = uuid() })
await expectErr('note for a cue outside the payload', (x) => { x.notes[0].cue_id = uuid() })
await expectErr('bad col_type', (x) => { x.columns[0].col_type = 'script' })
await expectErr('negative duration', (x) => { x.cues.find((q) => q.cue_type === 'cue').duration_ms = -1 })
await expectErr('cues not an array', (x) => { x.cues = {} })
await expectErr('payload over 8 MB', (x) => { x.cues[0].title = 'x'.repeat(8.5 * 1024 * 1024) })
// DB-level failure after the first inserts must roll everything back
await expectErr('duplicate cell (constraint error mid-insert)', (x) => { x.cells.push({ ...x.cells[0] }) })

console.log('New event (phase 30)')
const evCount = (name) => count(`select count(*)::int n from events where name = $1`, [name])
const withNew = (name, mutate = () => {}) => { const x = mk('nl-semicolon-cp1252.csv'); x.rundown.event_id = null; x.new_event = { name }; mutate(x); return x }
{
  const x = withNew('  Gala 2027  ')
  const r = await call('authenticated', U1, x)
  check(!!r.id, `import with new_event succeeds (${r.err ?? 'ok'})`)
  await db.exec('reset role')
  const ev = (await db.query(`select e.id, e.name, e.team_id, e.created_by from rundowns r join events e on e.id = r.event_id where r.id = $1`, [r.id])).rows[0]
  check(ev && ev.name === 'Gala 2027' && ev.team_id === T1 && ev.created_by === U1, 'new event: trimmed name, caller team, caller as creator, rundown linked')
  const again = await call('authenticated', U1, x)
  check(again.id === r.id, 'retry with same key returns the same rundown')
  check((await evCount('Gala 2027')) === 1, 'retry does not create a second event')
}
{
  const x = withNew('Other team event', (p) => { p.new_event.team_id = T1 })
  const r = await call('authenticated', U2, x)
  await db.exec('reset role')
  const ev = r.id && (await db.query(`select e.team_id from rundowns r join events e on e.id = r.event_id where r.id = $1`, [r.id])).rows[0]
  check(ev && ev.team_id === T2, 'new event always lands in the caller\'s own team (payload team_id ignored)')
}
const expectNoEvent = async (label, name, mutate) => {
  const before = await count(`select count(*)::int n from events`)
  const rb = await count(`select count(*)::int n from rundowns`)
  const r = await call('authenticated', U1, withNew(name, mutate))
  const after = await count(`select count(*)::int n from events`)
  const ra = await count(`select count(*)::int n from rundowns`)
  check(!!r.err && before === after && rb === ra, `${label} → rejected, no event and no rundown left (${r.err ?? 'succeeded!'})`)
}
await expectNoEvent('both event_id and new_event', 'Both', (x) => { x.rundown.event_id = E1 })
await expectNoEvent('empty event name', '   ')
await expectNoEvent('event name over 200 chars', 'x'.repeat(201))
await expectNoEvent('new_event not an object', 'X', (x) => { x.new_event = 'Gala' })
await expectNoEvent('invalid cue with new_event', 'Bad cue', (x) => { x.cues.find((q) => q.cue_type === 'cue').duration_ms = -1 })
await expectNoEvent('constraint error AFTER the event insert', 'Mid-insert failure', (x) => { x.cells.push({ ...x.cells[0] }) })
check((await evCount('Mid-insert failure')) === 0, 'event from the failed transaction is rolled back')
{
  const x = withNew('', (p) => { p.new_event = null; p.rundown.event_id = E1 })
  const r = await call('authenticated', U1, x)
  check(!!r.id, `new_event: null with an existing event still works (${r.err ?? 'ok'})`)
}

await db.close()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
