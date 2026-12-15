import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createLockSet,
  createDelayedFlag,
  runOptimistic,
  mergeById,
  upsertById,
  trackActions,
  createWriteTracker,
  isNetworkError,
  errorOf,
  bulkLabel,
  serverTimingOf,
  type SyncSnapshot,
} from './actionFeedback'

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('optimistic apply / rollback', () => {
  function env() {
    const pending: string[][] = []
    const errors: { message: string; retry: () => void }[] = []
    return {
      pending,
      errors,
      markPending: (ids: string[], on: boolean) => pending.push([on ? '+' : '-', ...ids]),
      reportError: (message: string, retry: () => void) => errors.push({ message, retry }),
    }
  }

  it('applies at once, marks rows pending, clears them on success', async () => {
    const e = env()
    let rows = ['a']
    let resolve!: (v: { ok: true }) => void
    const p = runOptimistic(
      {
        label: 'Duplicate cue',
        apply: () => { rows = [...rows, 'b'] },
        rollback: () => { rows = rows.filter((r) => r !== 'b') },
        commit: () => new Promise<{ ok: true }>((r) => { resolve = r }),
        pendingIds: ['b'],
      },
      e
    )
    // Applied synchronously, before the server answered.
    expect(rows).toEqual(['a', 'b'])
    expect(e.pending).toEqual([['+', 'b']])
    resolve({ ok: true })
    await expect(p).resolves.toEqual({ ok: true })
    expect(rows).toEqual(['a', 'b'])
    expect(e.pending).toEqual([['+', 'b'], ['-', 'b']])
    expect(e.errors).toEqual([])
  })

  it('rolls back and reports an error result with a working retry', async () => {
    const e = env()
    let rows = ['a']
    let calls = 0
    const spec = {
      label: 'Add cue',
      apply: () => { rows = [...rows, 'n'] },
      rollback: () => { rows = rows.filter((r) => r !== 'n') },
      commit: async () => (++calls === 1 ? { error: 'boom' } : {}),
      pendingIds: ['n'],
    }
    await expect(runOptimistic(spec, e)).resolves.toBeNull()
    expect(rows).toEqual(['a'])
    expect(e.errors).toHaveLength(1)
    expect(e.errors[0].message).toBe('Add cue failed: boom')
    expect(e.pending.at(-1)).toEqual(['-', 'n'])

    e.errors[0].retry()
    await tick()
    expect(calls).toBe(2)
    expect(rows).toEqual(['a', 'n'])
    expect(e.errors).toHaveLength(1)
  })

  it('treats a thrown error like an error result', async () => {
    const e = env()
    let applied = false
    const r = await runOptimistic(
      { label: 'Delete', apply: () => { applied = true }, rollback: () => { applied = false }, commit: async () => { throw new TypeError('Failed to fetch') } },
      e
    )
    expect(r).toBeNull()
    expect(applied).toBe(false)
    expect(e.errors[0].message).toContain('Failed to fetch')
  })

  it('calls onSuccess with the result', async () => {
    const onSuccess = vi.fn()
    await runOptimistic({ label: 'x', apply() {}, rollback() {}, commit: async () => ({ newId: 'z' }), onSuccess }, env())
    expect(onSuccess).toHaveBeenCalledWith({ newId: 'z' })
  })
})

describe('de-duplication by id', () => {
  it('a confirmed optimistic row appears once after a server refetch', () => {
    const local = [{ id: 'a', v: 1 }, { id: 'new', v: 0 }]
    const server = [{ id: 'a', v: 2 }, { id: 'new', v: 9 }]
    expect(mergeById(local, server, () => true)).toEqual([{ id: 'a', v: 2 }, { id: 'new', v: 9 }])
  })

  it('keeps own pending rows the server does not have yet, drops stale ones', () => {
    const local = [{ id: 'a' }, { id: 'pending' }, { id: 'gone' }]
    const server = [{ id: 'a' }]
    expect(mergeById(local, server, (r) => r.id === 'pending')).toEqual([{ id: 'a' }, { id: 'pending' }])
  })

  it('collapses duplicate ids in the server list', () => {
    expect(mergeById([], [{ id: 'a' }, { id: 'a' }], () => false)).toEqual([{ id: 'a' }])
  })

  it('upsertById replaces an echo of an existing row instead of adding it again', () => {
    const rows = [{ id: 'a', t: 'x' }]
    expect(upsertById(rows, { id: 'a', t: 'y' })).toEqual([{ id: 'a', t: 'y' }])
    expect(upsertById(rows, { id: 'b', t: 'z' })).toHaveLength(2)
  })
})

describe('double-trigger lock', () => {
  it('runs a key once while it is in flight, again afterwards', async () => {
    const locks = createLockSet()
    let n = 0
    let release!: () => void
    const slow = () => new Promise<number>((r) => { release = () => r(++n) })
    const first = locks.run('dup:a', slow)
    const second = locks.run('dup:a', slow) // double click
    expect(locks.isHeld('dup:a')).toBe(true)
    await expect(second).resolves.toBeUndefined()
    release()
    await expect(first).resolves.toBe(1)
    expect(locks.isHeld('dup:a')).toBe(false)
    const third = locks.run('dup:a', async () => ++n)
    await expect(third).resolves.toBe(2)
  })

  it('different keys do not block each other', async () => {
    const locks = createLockSet()
    const a = locks.run('a', () => new Promise((r) => setTimeout(() => r('a'), 5)))
    const b = locks.run('b', async () => 'b')
    await expect(Promise.all([a, b])).resolves.toEqual(['a', 'b'])
  })

  it('releases the lock when the action throws', async () => {
    const locks = createLockSet()
    await expect(locks.run('k', async () => { throw new Error('x') })).rejects.toThrow('x')
    expect(locks.isHeld('k')).toBe(false)
  })
})

describe('delayed spinner', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('never shows for actions faster than the delay', () => {
    const seen: boolean[] = []
    const f = createDelayedFlag((v) => seen.push(v), { delay: 150, min: 300 })
    f.start()
    vi.advanceTimersByTime(100)
    f.stop()
    vi.advanceTimersByTime(1000)
    expect(seen).toEqual([])
  })

  it('shows after the delay and stays at least the minimum time', () => {
    const seen: boolean[] = []
    const f = createDelayedFlag((v) => seen.push(v), { delay: 150, min: 300 })
    f.start()
    vi.advanceTimersByTime(160)
    expect(seen).toEqual([true])
    f.stop() // done 10 ms after it appeared
    vi.advanceTimersByTime(200)
    expect(seen).toEqual([true])
    vi.advanceTimersByTime(100)
    expect(seen).toEqual([true, false])
  })

  it('hides at once when it has already been visible long enough', () => {
    const seen: boolean[] = []
    const f = createDelayedFlag((v) => seen.push(v), { delay: 150, min: 300 })
    f.start()
    vi.advanceTimersByTime(1000)
    f.stop()
    expect(seen).toEqual([true, false])
  })
})

describe('write tracking', () => {
  it('counts pending writes and records the outcome', async () => {
    const snaps: SyncSnapshot[] = []
    const t = createWriteTracker({ onChange: (s) => snaps.push(s), waitOnline: async () => {} })
    await t.track(async () => ({}))
    expect(snaps.map((s) => s.pending)).toEqual([1, 0])
    expect(snaps.at(-1)!.last).toBe('ok')
    await t.track(async () => ({ error: 'nope' }))
    expect(snaps.at(-1)!.last).toBe('error')
  })

  it('re-sends an idempotent write after a network failure, reporting offline meanwhile', async () => {
    const snaps: SyncSnapshot[] = []
    let online = false
    let calls = 0
    const t = createWriteTracker({
      onChange: (s) => snaps.push(s),
      isOnline: () => online,
      waitOnline: async () => { online = true },
    })
    const r = await t.track(async () => { if (++calls === 1) throw new TypeError('Failed to fetch'); return { ok: 1 } })
    expect(r).toEqual({ ok: 1 })
    expect(calls).toBe(2)
    expect(snaps.some((s) => s.offline)).toBe(true)
    expect(snaps.at(-1)).toEqual({ pending: 0, offline: false, last: 'ok' })
  })

  it('does not re-send a non-idempotent write', async () => {
    let calls = 0
    const t = createWriteTracker({ onChange() {}, isOnline: () => false, waitOnline: async () => {} })
    await expect(t.track(async () => { calls++; throw new TypeError('Failed to fetch') }, { retry: false })).rejects.toThrow()
    expect(calls).toBe(1)
  })

  it('gives up after maxRetries', async () => {
    let calls = 0
    const t = createWriteTracker({ onChange() {}, isOnline: () => false, waitOnline: async () => {}, maxRetries: 2 })
    await expect(t.track(async () => { calls++; throw new TypeError('x') })).rejects.toThrow()
    expect(calls).toBe(3)
  })

  it('trackActions wraps writes but passes reads through', async () => {
    const tracked: string[] = []
    const tracker = { track: <T,>(f: () => Promise<T>, o?: { retry?: boolean }) => { tracked.push(String(o?.retry)); return f() } }
    const wrapped = trackActions(
      { add: async (x: number) => x + 1, read: async () => 'r', dup: async () => 'd' },
      tracker,
      { readOnly: ['read'], noRetry: ['dup'] }
    )
    expect(await wrapped.add(1)).toBe(2)
    expect(await wrapped.read()).toBe('r')
    expect(await wrapped.dup()).toBe('d')
    expect(tracked).toEqual(['true', 'false'])
  })
})

describe('small helpers', () => {
  it('serverTimingOf formats numeric stage timings only', () => {
    expect(serverTimingOf({ success: true, serverTiming: { auth: 3, cells: 40, total: 61 } })).toBe(' (server: auth 3, cells 40, total 61ms)')
    expect(serverTimingOf({ success: true, serverTiming: { x: 'secret' } })).toBe('')
    expect(serverTimingOf({ success: true })).toBe('')
    expect(serverTimingOf(undefined)).toBe('')
  })
  it('errorOf / isNetworkError / bulkLabel', () => {
    expect(errorOf({ error: 'x' })).toBe('x')
    expect(errorOf({ success: true })).toBeNull()
    expect(errorOf(undefined)).toBeNull()
    expect(isNetworkError(new TypeError('Failed to fetch'), true)).toBe(true)
    expect(isNetworkError(new Error('permission denied'), true)).toBe(false)
    expect(isNetworkError(new Error('permission denied'), false)).toBe(true)
    expect(bulkLabel('Duplicating', 12)).toBe('Duplicating 12 cues…')
    expect(bulkLabel('Duplicating', 1)).toBe('Duplicating 1 cue…')
  })
})
