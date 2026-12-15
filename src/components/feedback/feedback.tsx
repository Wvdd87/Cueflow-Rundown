'use client'

/**
 * The shared feedback pieces used by every action (see src/lib/actionFeedback.ts
 * for the rules): a reduced-motion-aware spinner, a loading button for
 * actions that cannot be optimistic, and hooks for optimistic row actions.
 */

import { forwardRef, useCallback, useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import {
  createDelayedFlag,
  createLockSet,
  runOptimistic,
  LONG_ACTION_MS,
  type ActionResult,
  type OptimisticSpec,
} from '@/lib/actionFeedback'

/** Small spinner; turns into a static ring when the user prefers reduced motion. */
export function Spinner({ className }: { className?: string }) {
  return <Loader2 aria-hidden className={cn('w-3 h-3 motion-safe:animate-spin motion-reduce:opacity-70', className)} />
}

/** `pending` → whether to show the spinner now (after 150 ms, at least 300 ms). */
export function useDelayedPending(pending: boolean): boolean {
  const [visible, setVisible] = useState(false)
  const flag = useMemo(() => createDelayedFlag(setVisible), [])
  useEffect(() => {
    if (pending) flag.start()
    else flag.stop()
  }, [pending, flag])
  useEffect(() => () => flag.dispose(), [flag])
  return visible
}

/** True once `pending` has lasted longer than LONG_ACTION_MS. */
export function useIsLong(pending: boolean, ms = LONG_ACTION_MS): boolean {
  const [long, setLong] = useState(false)
  useEffect(() => {
    if (!pending) { setLong(false); return }
    const t = setTimeout(() => setLong(true), ms)
    return () => clearTimeout(t)
  }, [pending, ms])
  return long
}

export function reportActionError(message: string, retry?: () => void) {
  toast.error(message, retry ? { action: { label: 'Retry', onClick: retry } } : undefined)
}

type ActionButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  /** The action is running: the button is disabled at once. */
  pending: boolean
  /** Label while running, e.g. "Starting…". Shown together with the spinner. */
  pendingLabel: ReactNode
  /** Icon shown when idle (replaced by the spinner while running). */
  icon?: ReactNode
  children: ReactNode
  spinnerClassName?: string
}

/**
 * The one loading button. Disabled + aria-busy from the click (the instant
 * feedback, < 100 ms); after 150 ms the spinner and pending label replace the
 * icon and label and stay at least 300 ms, so fast actions never flicker.
 * The caller keeps `pending` true until the result is ready.
 */
export const ActionButton = forwardRef<HTMLButtonElement, ActionButtonProps>(function ActionButton(
  { pending, pendingLabel, icon, children, className, disabled, spinnerClassName, ...rest },
  ref
) {
  const showSpinner = useDelayedPending(pending)
  const busy = pending || showSpinner
  return (
    <button
      ref={ref}
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      data-pending={busy ? 'true' : undefined}
      className={cn(className, busy && 'cursor-wait')}
    >
      {showSpinner ? <Spinner className={spinnerClassName} /> : icon}
      {showSpinner ? pendingLabel : children}
    </button>
  )
})

/** One in-flight action at a time per key, with a pending flag for the UI. */
export function useActionLock() {
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set())
  const locks = useMemo(() => createLockSet((h) => setHeld(new Set(h))), [])
  return { run: locks.run, isHeld: locks.isHeld, held }
}

/**
 * Optimistic row actions: pending ids (to dim rows + spinner), the runner
 * (apply → commit → rollback + Retry toast on failure) and a per-key lock.
 */
export function useOptimisticActions() {
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set())
  const pendingRef = useRef<Set<string>>(new Set())
  const counts = useRef(new Map<string, number>())
  const markPending = useCallback((ids: string[], on: boolean) => {
    for (const id of ids) {
      const n = (counts.current.get(id) ?? 0) + (on ? 1 : -1)
      if (n > 0) counts.current.set(id, n)
      else counts.current.delete(id)
    }
    pendingRef.current = new Set(counts.current.keys())
    setPendingIds(pendingRef.current)
  }, [])
  const env = useMemo(() => ({ markPending, reportError: reportActionError }), [markPending])
  const run = useCallback(<R extends ActionResult>(spec: OptimisticSpec<R>) => runOptimistic(spec, env), [env])
  const lock = useActionLock()
  return { pendingIds, pendingRef, markPending, run, lock }
}

/** One progress message for a bulk action ("Duplicating 12 cues…"): shown
 *  only if it takes longer than 150 ms, kept at least 300 ms. Call the
 *  returned function when the action is done. */
export function useBulkProgress() {
  return useCallback((label: string) => {
    let id: string | number | null = null
    const flag = createDelayedFlag((visible) => {
      if (visible) id = toast.loading(label)
      else if (id !== null) toast.dismiss(id)
    })
    flag.start()
    return () => flag.stop()
  }, [])
}
