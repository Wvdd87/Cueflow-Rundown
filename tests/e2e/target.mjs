// Decides whether a Supabase URL is a safe (non-production) target for the
// browser specs. Shared by the runner (tests/e2e/run.mjs) and the per-spec guard.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// SHA-256 of production Supabase hostnames ("<ref>.supabase.co"). Stored as a hash
// so this public repo does not carry the URL. Add a line per production project.
const PROD_HOST_HASHES = new Set([
  '3605cd6536a867295a72753f9289522d3cc5bfdfa062f23133470fc1d6b5d82c', // Cueflow production
])

export const hostHash = (host) => createHash('sha256').update(host.toLowerCase()).digest('hex')
export const isProdHost = (host) => PROD_HOST_HASHES.has(hostHash(host))

export class UnsafeTarget extends Error {}

/** Host of the Supabase project in .env.local (what `npm run dev` talks to), or null. */
export function envLocalHost(cwd = process.cwd()) {
  try {
    const m = readFileSync(`${cwd}/.env.local`, 'utf8').match(/^NEXT_PUBLIC_SUPABASE_URL=(.*)$/m)
    return m ? new URL(m[1].trim().replace(/^["']|["']$/g, '')).host.toLowerCase() : null
  } catch { return null }
}

/**
 * Returns the host of `url` if it is an allowed test target, else throws UnsafeTarget.
 * Allowed = a valid URL that is not a known production host and not the project
 * the app normally uses (.env.local), so a test run can never share data with it.
 */
export function assertSafeTarget(url, cwd = process.cwd()) {
  if (!url) throw new UnsafeTarget('E2E_SUPABASE_URL is not set.')
  let host
  try { host = new URL(url).host.toLowerCase() } catch { throw new UnsafeTarget('E2E_SUPABASE_URL is not a valid URL.') }
  if (isProdHost(host)) throw new UnsafeTarget('E2E_SUPABASE_URL points at the PRODUCTION Supabase project.')
  if (host === envLocalHost(cwd)) {
    throw new UnsafeTarget('E2E_SUPABASE_URL is the same project as .env.local (the app\'s normal database). Use a separate test project.')
  }
  return host
}

/** Matches the throwaway accounts the specs sign up (`<prefix>.<number>@example.com`). */
export const TEST_EMAIL_RE = /^[a-z0-9]+(?:\.[a-z0-9]+)*\.\d+@example\.com$/

/** Written by run.mjs with a random token while a run is active (gitignored). */
export const LOCK_FILE = fileURLToPath(new URL('./.run-lock', import.meta.url))
