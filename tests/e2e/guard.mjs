// Imported FIRST by every browser spec. A spec only runs when launched by
// tests/e2e/run.mjs, which checks the target, builds and starts an app server
// wired to the test Supabase project, and cleans up afterwards.
// See docs/import.md → "Running the browser tests safely".
import { readFileSync } from 'node:fs'
import { assertSafeTarget, LOCK_FILE, UnsafeTarget } from './target.mjs'

function refuse(msg) {
  console.error(`\n⛔ Refusing to run this browser spec: ${msg}\n   Run it through the guarded runner instead:\n   node tests/e2e/run.mjs ${process.argv[1]?.replace(process.cwd() + '/', '') ?? '<spec>'}\n   (see docs/import.md → "Running the browser tests safely")\n`)
  process.exit(2)
}

let lockToken = ''
try { lockToken = readFileSync(LOCK_FILE, 'utf8').trim() } catch {}
if (!process.env.E2E_GUARD || process.env.E2E_GUARD !== lockToken) refuse('it was not started by tests/e2e/run.mjs.')
try { assertSafeTarget(process.env.E2E_SUPABASE_URL) } catch (e) { refuse(e instanceof UnsafeTarget ? e.message : String(e)) }
if (!process.env.BASE) refuse('BASE is not set.')

/** The app server started by the runner (wired to the test Supabase project). */
export const BASE = process.env.BASE
/** Test Supabase project, for specs that call Supabase directly. */
export const SB = process.env.E2E_SUPABASE_URL
export const ANON = process.env.E2E_SUPABASE_ANON_KEY
