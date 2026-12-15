'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createWriteTracker, type SyncSnapshot } from '@/lib/actionFeedback'
import type { SaveStatus } from './RundownDataContext'

const SAVED_FLASH_MS = 2000
// Re-send after ~1 s, 2 s, 4 s (or as soon as the browser is back online);
// after that the write counts as failed and the change is rolled back.
const RETRY_BACKOFF_MS = [1000, 2000, 4000]

/** Waits for the browser to report it is online (or a back-off, whichever
 *  comes first: `online` events are not fired for every kind of outage). */
function waitOnline(attempt: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { window.removeEventListener('online', done); clearTimeout(t); resolve() }
    const t = setTimeout(done, RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)])
    window.addEventListener('online', done)
  })
}

/** The header sync indicator for every write in the editor:
 *  Saving… → Saved, "Offline, retrying" while a write waits for the
 *  connection, and a leave-page warning while anything is unsaved. */
export function useSaveStatus() {
  const [snap, setSnap] = useState<SyncSnapshot>({ pending: 0, offline: false, last: null })
  const [flash, setFlash] = useState<'saved' | 'error' | null>(null)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const tracker = useMemo(
    () => createWriteTracker({ onChange: (s) => setSnap(s), waitOnline, maxRetries: RETRY_BACKOFF_MS.length }),
    []
  )

  // Flash Saved / Save failed for a moment once everything has settled.
  useEffect(() => {
    if (snap.pending > 0 || !snap.last) return
    setFlash(snap.last === 'ok' ? 'saved' : 'error')
    if (flashTimer.current) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlash(null), SAVED_FLASH_MS)
  }, [snap])
  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current) }, [])

  // Unsaved changes: ask before leaving the page.
  const pendingRef = useRef(0)
  pendingRef.current = snap.pending
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (pendingRef.current === 0) return
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  const saveStatus: SaveStatus = snap.offline
    ? 'offline'
    : snap.pending > 0
      ? 'saving'
      : flash ?? 'idle'

  /** Track a write that has already started (cannot be re-sent). */
  const trackSave = useCallback(<T,>(promise: Promise<T>): Promise<T> => tracker.track(() => promise, { retry: false }), [tracker])

  return { saveStatus, trackSave, tracker, pendingWrites: snap.pending }
}
