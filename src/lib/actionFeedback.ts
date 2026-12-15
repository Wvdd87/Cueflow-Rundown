/**
 * One feedback pattern for every user action (pure logic, no React — the
 * hooks in src/components/feedback/ wrap this).
 *
 *  - Optimistic actions: apply locally at once, mark the affected rows
 *    pending, write to the server, then either clear the pending mark or roll
 *    back and report the error with a Retry option.
 *  - Non-optimistic actions: lock the trigger while in flight and show a
 *    spinner only after SPINNER_DELAY_MS (no flicker on fast actions), kept
 *    for at least SPINNER_MIN_MS once shown (no flash).
 *  - A lock per action key so double clicks / held keys never run twice.
 *  - Merging server rows by id so an own optimistic row and its echo from
 *    the server (refetch or realtime) never show up twice.
 */

export const SPINNER_DELAY_MS = 150
export const SPINNER_MIN_MS = 300
/** After this long an action counts as "long": show progress (and Cancel where possible). */
export const LONG_ACTION_MS = 3000

/** Server action results are `{ error?: string }`-shaped or anything else (success). */
export type ActionResult = unknown

/** Error text from a server action result or a thrown error; null on success. */
export function errorOf(result: unknown): string | null {
  if (result && typeof result === 'object' && 'error' in result) {
    const e = (result as { error?: unknown }).error
    if (e) return typeof e === 'string' ? e : String(e)
  }
  return null
}

export function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message
  return typeof err === 'string' ? err : 'Something went wrong'
}

/** A thrown fetch/server-action failure that is about connectivity rather
 *  than the request itself (safe to retry once the connection is back). */
export function isNetworkError(err: unknown, online = typeof navigator === 'undefined' ? true : navigator.onLine): boolean {
  if (!online) return true
  if (err instanceof TypeError) return true // fetch() network failure
  const m = messageOf(err).toLowerCase()
  return m.includes('failed to fetch') || m.includes('network') || m.includes('load failed')
}

// ── Locks ────────────────────────────────────────────────────────────────

export interface LockSet {
  isHeld(key: string): boolean
  /** Runs fn unless `key` is already in flight; returns undefined when skipped. */
  run<T>(key: string, fn: () => Promise<T>): Promise<T | undefined>
}

export function createLockSet(onChange?: (held: ReadonlySet<string>) => void): LockSet {
  const held = new Set<string>()
  return {
    isHeld: (key) => held.has(key),
    async run(key, fn) {
      if (held.has(key)) return undefined
      held.add(key)
      onChange?.(held)
      try {
        return await fn()
      } finally {
        held.delete(key)
        onChange?.(held)
      }
    },
  }
}

// ── Delayed spinner ──────────────────────────────────────────────────────

export interface Timers {
  now(): number
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const realTimers: Timers = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

/** Turns a raw "pending" signal into a "show the spinner" signal: on only
 *  after `delay`, and once on, stays on for at least `min`. */
export function createDelayedFlag(
  onChange: (visible: boolean) => void,
  { delay = SPINNER_DELAY_MS, min = SPINNER_MIN_MS, timers = realTimers }: { delay?: number; min?: number; timers?: Timers } = {}
) {
  let visible = false
  let shownAt = 0
  let timer: unknown = null
  const clear = () => { if (timer !== null) { timers.clear(timer); timer = null } }
  const setVisible = (v: boolean) => { if (v !== visible) { visible = v; onChange(v) } }
  return {
    start() {
      clear()
      if (visible) return // already showing: keep it
      timer = timers.set(() => { timer = null; shownAt = timers.now(); setVisible(true) }, delay)
    },
    stop() {
      clear()
      if (!visible) return
      const left = min - (timers.now() - shownAt)
      if (left <= 0) setVisible(false)
      else timer = timers.set(() => { timer = null; setVisible(false) }, left)
    },
    dispose() { clear() },
    get visible() { return visible },
  }
}

// ── Optimistic actions ───────────────────────────────────────────────────

export interface OptimisticSpec<R extends ActionResult> {
  /** Short verb shown in errors, e.g. "Duplicate cue". */
  label: string
  /** Apply the change locally (synchronous). */
  apply: () => void
  /** Undo `apply` locally. */
  rollback: () => void
  /** The server write. A result with `error` or a throw counts as failure. */
  commit: () => Promise<R>
  /** Row ids to show as pending until the write settles. */
  pendingIds?: string[]
  onSuccess?: (result: R) => void
}

export interface OptimisticEnv {
  markPending(ids: string[], pending: boolean): void
  reportError(message: string, retry: () => void): void
}

/** Runs one optimistic action. Resolves to the server result, or null when
 *  it failed (after rollback + error report). Never throws. */
export async function runOptimistic<R extends ActionResult>(spec: OptimisticSpec<R>, env: OptimisticEnv): Promise<R | null> {
  const ids = spec.pendingIds ?? []
  spec.apply()
  if (ids.length) env.markPending(ids, true)
  let failure: string | null = null
  let result: R | null = null
  try {
    result = await spec.commit()
    failure = errorOf(result)
  } catch (err) {
    failure = messageOf(err)
  }
  if (ids.length) env.markPending(ids, false)
  if (failure !== null) {
    spec.rollback()
    env.reportError(`${spec.label} failed: ${failure}`, () => { void runOptimistic(spec, env) })
    return null
  }
  spec.onSuccess?.(result as R)
  return result
}

// ── De-duplication ───────────────────────────────────────────────────────

/** Replace local rows with the server's, by id. Local rows the server doesn't
 *  have yet are kept only while `keepLocal` says so (own optimistic inserts
 *  still in flight). A row is never present twice. */
export function mergeById<T extends { id: string }>(local: T[], server: T[], keepLocal: (row: T) => boolean): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const row of server) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    out.push(row)
  }
  for (const row of local) {
    if (!seen.has(row.id) && keepLocal(row)) {
      seen.add(row.id)
      out.push(row)
    }
  }
  return out
}

/** Insert or replace one row by id (for realtime/broadcast echoes of rows we
 *  may already have added optimistically). */
export function upsertById<T extends { id: string }>(rows: T[], row: T): T[] {
  const i = rows.findIndex((r) => r.id === row.id)
  if (i < 0) return [...rows, row]
  const next = rows.slice()
  next[i] = { ...rows[i], ...row }
  return next
}

// ── Sync tracking for every write ────────────────────────────────────────

export interface WriteTracker {
  /** Track a write; `factory` is re-run after a network failure when `retry` is set. */
  track<T>(factory: () => Promise<T>, opts?: { retry?: boolean }): Promise<T>
}

/** Wrap every method of an actions object so each call is tracked (sync
 *  indicator, unsaved-changes guard, offline retry). Methods listed in
 *  `readOnly` pass through; those in `noRetry` are tracked but never
 *  re-sent (not idempotent). */
export function trackActions<A extends object>(
  actions: A,
  tracker: WriteTracker,
  { readOnly = [], noRetry = [] }: { readOnly?: (keyof A)[]; noRetry?: (keyof A)[] } = {}
): A {
  const out = {} as Record<string, unknown>
  for (const [name, fn] of Object.entries(actions)) {
    if (typeof fn !== 'function' || readOnly.includes(name as keyof A)) { out[name] = fn; continue }
    const retry = !noRetry.includes(name as keyof A)
    out[name] = (...args: unknown[]) => tracker.track(() => (fn as (...a: unknown[]) => Promise<unknown>)(...args), { retry })
  }
  return out as A
}

/** Client-generated id (lets a retried insert be idempotent). */
export function newId(): string {
  return crypto.randomUUID()
}

/** "Duplicating 12 cues…" style progress text for bulk actions. */
export function bulkLabel(verb: string, count: number, noun = 'cue'): string {
  return `${verb} ${count} ${noun}${count === 1 ? '' : 's'}…`
}

export type SyncStatus = 'idle' | 'saving' | 'saved' | 'error' | 'offline'

export interface SyncSnapshot {
  /** Writes started and not yet settled (incl. ones waiting to retry). */
  pending: number
  /** Some write is waiting for the connection to come back. */
  offline: boolean
  /** How the last settled write ended. */
  last: 'ok' | 'error' | null
}

/** Counts in-flight writes and re-sends idempotent ones after a network
 *  failure once the connection is back (up to `maxRetries`). */
export function createWriteTracker({
  onChange,
  waitOnline,
  isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine),
  maxRetries = 5,
}: {
  onChange: (s: SyncSnapshot) => void
  /** Resolves when it is worth trying again (online event or a back-off). */
  waitOnline: (attempt: number) => Promise<void>
  isOnline?: () => boolean
  maxRetries?: number
}): WriteTracker & { snapshot(): SyncSnapshot } {
  let pending = 0
  let waiting = 0
  let last: SyncSnapshot['last'] = null
  const snap = (): SyncSnapshot => ({ pending, offline: waiting > 0, last })
  const emit = () => onChange(snap())
  return {
    snapshot: snap,
    async track(factory, { retry = true } = {}) {
      pending += 1
      emit()
      for (let attempt = 0; ; attempt++) {
        try {
          const result = await factory()
          pending -= 1
          last = errorOf(result) ? 'error' : 'ok'
          emit()
          return result
        } catch (err) {
          if (retry && attempt < maxRetries && isNetworkError(err, isOnline())) {
            waiting += 1
            emit()
            try { await waitOnline(attempt) } finally { waiting -= 1 }
            emit()
            continue
          }
          pending -= 1
          last = 'error'
          emit()
          throw err
        }
      }
    },
  }
}

// ── Timing (opt-in, for measuring on a deployment) ───────────────────────

/** True when `localStorage['debug:timing'] === '1'` in this browser. */
export function timingEnabled(): boolean {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem('debug:timing') === '1' } catch { return false }
}

/** Log `[timing] <action> <ms>ms` for every call (action name and duration
 *  only: never arguments, results, ids, keys or URLs). */
/** " server: auth 12 insert 30 …" when an action returned `serverTiming`
 *  (stage → ms, measured from the action's start on the server). */
export function serverTimingOf(r: unknown): string {
  const t = r && typeof r === 'object' ? (r as { serverTiming?: unknown }).serverTiming : undefined
  if (!t || typeof t !== 'object') return ''
  const parts = Object.entries(t as Record<string, unknown>)
    .filter(([, v]) => typeof v === 'number')
    .map(([k, v]) => `${k} ${v}`)
  return parts.length ? ` (server: ${parts.join(', ')}ms)` : ''
}

export function timeActions<A extends object>(actions: A, log: (line: string) => void = (l) => console.info(l)): A {
  const out = {} as Record<string, unknown>
  for (const [name, fn] of Object.entries(actions)) {
    if (typeof fn !== 'function') { out[name] = fn; continue }
    out[name] = async (...args: unknown[]) => {
      const t0 = performance.now()
      let ok = true
      let r: unknown
      try {
        r = await (fn as (...a: unknown[]) => Promise<unknown>)(...args)
        ok = !errorOf(r)
        return r
      } catch (e) {
        ok = false
        throw e
      } finally {
        if (timingEnabled()) log(`[timing] ${name} ${Math.round(performance.now() - t0)}ms${ok ? '' : ' (failed)'}${serverTimingOf(r)}`)
      }
    }
  }
  return out as A
}

/** Time one standalone action (dashboard, dialogs) the same way. */
export async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now()
  try { return await fn() } finally {
    if (timingEnabled()) console.info(`[timing] ${name} ${Math.round(performance.now() - t0)}ms`)
  }
}
