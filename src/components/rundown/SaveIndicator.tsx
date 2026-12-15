'use client'

import { Check, AlertTriangle, CloudOff } from 'lucide-react'
import { Spinner, useDelayedPending } from '@/components/feedback/feedback'
import type { SaveStatus } from './RundownDataContext'

/** Calm header sync indicator: Saving… / Saved / Offline, retrying / Save failed.
 *  "Saving…" only appears for writes that take longer than ~150 ms. */
export function SaveIndicator({ status }: { status: SaveStatus }) {
  const showSaving = useDelayedPending(status === 'saving')
  const shown: SaveStatus = status === 'saving' ? (showSaving ? 'saving' : 'idle') : status
  if (shown === 'idle') return <span data-testid="save-indicator" data-status={status} className="hidden" />

  const config = {
    saving: { icon: <Spinner />, label: 'Saving…', color: '#9ba0ab' },
    saved: { icon: <Check className="w-3 h-3" />, label: 'Saved', color: '#18d986' },
    offline: { icon: <CloudOff className="w-3 h-3" />, label: 'Offline, retrying', color: '#f0a838' },
    error: { icon: <AlertTriangle className="w-3 h-3" />, label: 'Save failed', color: '#ff5a73' },
  }[shown]

  return (
    <span
      data-testid="save-indicator"
      data-status={status}
      role="status"
      aria-live="polite"
      className="inline-flex items-center gap-1.5 font-cond text-[10px] font-bold uppercase tracking-[0.1em] shrink-0"
      style={{ color: config.color }}
    >
      {config.icon}
      {config.label}
    </span>
  )
}
