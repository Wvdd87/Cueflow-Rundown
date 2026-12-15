// Unit tests for the browser-test safety net (runs in `npm test`, no network).
import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { assertSafeTarget, envLocalHost, isProdHost, hostHash, TEST_EMAIL_RE, UnsafeTarget } from './target.mjs'

const ROOT = join(import.meta.dirname, '..', '..')
const fakeCwd = (url) => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-target-'))
  if (url) writeFileSync(join(dir, '.env.local'), `NEXT_PUBLIC_SUPABASE_URL=${url}\n`)
  return dir
}

describe('assertSafeTarget', () => {
  it('refuses a missing or invalid URL', () => {
    expect(() => assertSafeTarget(undefined, fakeCwd())).toThrow(UnsafeTarget)
    expect(() => assertSafeTarget('not a url', fakeCwd())).toThrow(UnsafeTarget)
  })

  it('refuses the project in .env.local (the app\'s normal database)', () => {
    const cwd = fakeCwd('https://appdb-example.supabase.co')
    expect(() => assertSafeTarget('https://appdb-example.supabase.co/', cwd)).toThrow(/same project as \.env\.local/)
    expect(() => assertSafeTarget('https://APPDB-EXAMPLE.supabase.co', cwd)).toThrow(UnsafeTarget)
  })

  it('refuses the production project (when this checkout has its .env.local)', () => {
    const prod = envLocalHost(ROOT)
    if (!prod) return // CI / fresh clone: no production URL available to test with
    expect(isProdHost(prod)).toBe(true)
    // Even from a directory whose .env.local points elsewhere, the hash denylist refuses it.
    expect(() => assertSafeTarget(`https://${prod}`, fakeCwd('https://other-example.supabase.co'))).toThrow(/PRODUCTION/)
  })

  it('allows a separate test project', () => {
    expect(assertSafeTarget('https://my-test-project.supabase.co', fakeCwd('https://appdb-example.supabase.co'))).toBe('my-test-project.supabase.co')
  })

  it('hashes hosts case-insensitively', () => {
    expect(hostHash('A.supabase.co')).toBe(hostHash('a.supabase.co'))
  })
})

describe('test account emails', () => {
  it('match every prefix the specs use, and nothing real-looking', () => {
    const specs = readdirSync(join(ROOT, 'tests')).filter((f) => f.endsWith('.mjs'))
    const prefixes = new Set()
    for (const f of specs) {
      for (const m of readFileSync(join(ROOT, 'tests', f), 'utf8').matchAll(/([a-z0-9]+(?:\.[a-z0-9]+)*)\.\$\{[^}]+\}@example\.com/g)) prefixes.add(m[1])
    }
    expect(prefixes.size).toBeGreaterThan(0)
    for (const p of prefixes) expect(TEST_EMAIL_RE.test(`${p}.123456@example.com`)).toBe(true)
    expect(TEST_EMAIL_RE.test('jane.doe@example.com')).toBe(false)
    expect(TEST_EMAIL_RE.test('importui.123@gmail.com')).toBe(false)
  })

  it('every prefix is in the read-only finder query', () => {
    const sql = readFileSync(join(ROOT, 'supabase/maintenance/find-test-data.sql'), 'utf8')
    for (const f of readdirSync(join(ROOT, 'tests')).filter((x) => x.endsWith('.mjs'))) {
      for (const m of readFileSync(join(ROOT, 'tests', f), 'utf8').matchAll(/([a-z0-9]+(?:\.[a-z0-9]+)*)\.\$\{[^}]+\}@example\.com/g)) {
        expect(sql, `${f}: prefix ${m[1]} missing from find-test-data.sql`).toContain(m[1].replace(/\./g, '\\.'))
      }
    }
  })
})

describe('every browser script is guarded', () => {
  it('imports tests/e2e/guard.mjs before anything else', () => {
    const files = readdirSync(join(ROOT, 'tests')).filter((f) => f.endsWith('.mjs'))
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) {
      const firstImport = readFileSync(join(ROOT, 'tests', f), 'utf8').split('\n').find((l) => /^import\b/.test(l))
      expect(firstImport, `${f} must import ./e2e/guard.mjs first`).toMatch(/['"]\.\/e2e\/guard\.mjs['"]/)
    }
  })
})
