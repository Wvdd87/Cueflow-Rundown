'use client'

import { useEffect, useState } from 'react'
import { ActionButton } from '@/components/feedback/feedback'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { BTN_PRIMARY, BTN_SECONDARY, FIELD, FIELD_LABEL } from '@/components/rundown/dialogStyles'
import { MAX_EVENT_NAME, initialEventId, loadLastEvent, targetReady, type ImportTarget } from '@/lib/import/target'

const NEW = '__new__'

interface Props {
  open: boolean
  onCancel: () => void
  events: { id: string; name: string }[]
  /** Prefill for "+ New event…" (file name without extension). */
  defaultNewName: string
  rundownName: string
  busy: boolean
  error: string | null
  onConfirm: (target: ImportTarget) => void
}

/** "Where should this rundown go?" — asked when the user clicks Import on the review screen. */
export function ImportTargetDialog({ open, onCancel, events, defaultNewName, rundownName, busy, error, onConfirm }: Props) {
  const [choice, setChoice] = useState('')
  const [newName, setNewName] = useState('')

  // Fresh state each time the dialog opens: remembered event (if still offered), else nothing.
  useEffect(() => {
    if (!open) return
    const ids = events.map((e) => e.id)
    setChoice(initialEventId(ids, loadLastEvent()))
    setNewName(defaultNewName)
  }, [open, events, defaultNewName])

  const target: ImportTarget | null =
    choice === NEW ? { kind: 'new', name: newName } : choice ? { kind: 'existing', eventId: choice } : null
  const ready = targetReady(target, events.map((e) => e.id))

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onCancel() }}>
      <DialogContent
        data-testid="import-target-dialog"
        showCloseButton={!busy}
        className="bg-[#111116] border-[#2e2e38] text-white sm:max-w-md p-0 gap-0 border-t-2 border-t-[#f0a838]"
      >
        <DialogHeader className="px-5 py-4 border-b border-[#1d1d24]">
          <DialogTitle className="text-base font-semibold text-[#eef0f3]">Add to which event?</DialogTitle>
          <DialogDescription className="text-[12.5px] text-[#9ba0ab] break-words">
            “{rundownName}” is created as a new rundown in this event.
          </DialogDescription>
        </DialogHeader>
        <form
          className="p-5 space-y-4"
          onSubmit={(e) => { e.preventDefault(); if (ready && target && !busy) onConfirm(target) }}
        >
          <div>
            <label htmlFor="imp-target-event" className={FIELD_LABEL}>Event</label>
            <select
              id="imp-target-event"
              data-testid="import-target-event"
              value={choice}
              disabled={busy}
              onChange={(e) => setChoice(e.target.value)}
              className={cn(FIELD, 'disabled:opacity-60')}
            >
              <option value="" disabled>Choose an event…</option>
              {events.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              <option value={NEW}>+ New event…</option>
            </select>
          </div>

          {choice === NEW && (
            <div>
              <label htmlFor="imp-target-new" className={FIELD_LABEL}>New event name</label>
              <input
                id="imp-target-new"
                data-testid="import-target-new-name"
                value={newName}
                disabled={busy}
                autoFocus
                maxLength={MAX_EVENT_NAME}
                onChange={(e) => setNewName(e.target.value)}
                className={cn(FIELD, 'disabled:opacity-60')}
              />
              <p className="mt-1.5 text-[11.5px] text-[#7c7e8a]">The event is only created if the import succeeds.</p>
            </div>
          )}

          {error && <p role="alert" data-testid="import-failed" className="text-[12.5px] text-[#ff5a73] break-words">{error}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" data-testid="import-target-cancel" onClick={onCancel} disabled={busy} className={cn(BTN_SECONDARY, 'disabled:opacity-40')}>
              Cancel
            </button>
            <ActionButton type="submit" data-testid="import-confirm" pending={busy} pendingLabel="Importing…" disabled={!ready} spinnerClassName="w-3.5 h-3.5" className={cn(BTN_PRIMARY, 'disabled:opacity-40 disabled:cursor-not-allowed')}>
              Import
            </ActionButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
