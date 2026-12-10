'use client'

import { useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { Switch } from '@base-ui/react/switch'
import { EyeOff } from 'lucide-react'
import { formatDuration } from '@/lib/timing'
import { cn, inlineHtml } from '@/lib/utils'

/** One line in the hidden-cues list. `label` rows are a (visible) group's
 *  name, shown above its hidden cues; they can be clicked but not unhidden.
 *  `canUnhide` is false for cues hidden only because their group is. */
export interface HiddenCueEntry {
  id: string
  number: string
  title: string
  durationMs: number | null
  depth: 0 | 1
  kind: 'cue' | 'group' | 'heading' | 'label'
  canUnhide: boolean
}

const LABEL = 'font-cond text-[9.5px] font-bold uppercase tracking-[0.14em]'

/**
 * Top-bar control for hidden cues: one compact "eye-off + count" button
 * (only rendered while something is hidden) opening a popover with the
 * per-user "Show hidden cues in rundown" switch, the list of hidden cues
 * (click a row to jump to it, Unhide per row) and "Unhide all".
 * Base UI's Popover handles outside click, Esc and focus return.
 */
export function HiddenCuesMenu({
  count,
  entries,
  showHidden,
  onShowHiddenChange,
  onUnhide,
  onUnhideAll,
  onReveal,
}: {
  count: number
  entries: HiddenCueEntry[]
  showHidden: boolean
  onShowHiddenChange: (show: boolean) => void
  onUnhide: (id: string) => void
  onUnhideAll: () => void
  /** Scroll to a cue in the grid (revealing it if hidden rows are off). */
  onReveal: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  if (count === 0) return null

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        data-testid="hidden-cues-btn"
        aria-label={`${count} hidden cue${count === 1 ? '' : 's'}${showHidden ? '' : ' (not shown in the rundown)'}`}
        title={showHidden ? `${count} hidden` : `${count} hidden — not shown in the rundown`}
        className={cn(
          'relative inline-flex items-center gap-1.5 h-9 px-3 shrink-0 font-mono text-[11px] tabular-nums border transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#f0a838]/60',
          showHidden
            ? 'bg-[#111116] border-[#22222a] text-[#9ba0ab] hover:border-[#3a3a48]'
            : 'bg-[rgba(240,168,56,0.08)] border-[#f0a838]/70 text-[#f0a838]',
          open && 'border-[#3a3a48] text-[#eef0f3]'
        )}
      >
        <EyeOff className="w-3.5 h-3.5" />
        <span data-testid="hidden-count">{count}</span>
        {!showHidden && (
          <span data-testid="hidden-concealed-dot" className="absolute -top-[3px] -right-[3px] w-[7px] h-[7px] rounded-full bg-[#f0a838]" />
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-50 outline-none">
          <Popover.Popup
            data-testid="hidden-cues-popover"
            className="w-[340px] max-h-[min(70vh,var(--available-height))] flex flex-col bg-[#111116] border border-[#2e2e38] shadow-[0_16px_40px_rgba(0,0,0,0.6)] text-[#c8c9d0] outline-none"
          >
            {/* Switch — the label stays put; the switch shows the state. */}
            <label className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#1d1d24] cursor-pointer select-none">
              <span className="text-[13px] text-[#eef0f3]">Show hidden cues in rundown</span>
              <Switch.Root
                data-testid="show-hidden-switch"
                checked={showHidden}
                onCheckedChange={(v) => onShowHiddenChange(v)}
                className="relative shrink-0 w-[34px] h-[18px] rounded-full transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[#f0a838]/60 data-[checked]:bg-[#f0a838] data-[unchecked]:bg-[#2e2e38]"
              >
                <Switch.Thumb className="block w-[14px] h-[14px] rounded-full bg-[#eef0f3] transition-transform translate-x-[2px] data-[checked]:translate-x-[18px] data-[checked]:bg-[#06060a]" />
              </Switch.Root>
            </label>

            <p className={cn(LABEL, 'px-4 pt-3 pb-1.5 text-[#7c7e8a]')}>
              {count} hidden cue{count === 1 ? '' : 's'}
            </p>
            <ul className="flex-1 min-h-0 overflow-y-auto pb-1" data-testid="hidden-cues-list">
              {entries.map((e) => (
                <li
                  key={`${e.kind}:${e.id}`}
                  data-testid="hidden-cue-entry"
                  data-entry-id={e.id}
                  data-entry-kind={e.kind}
                  className="group flex items-center"
                >
                  <button
                    type="button"
                    onClick={() => { setOpen(false); onReveal(e.id) }}
                    title="Show in rundown"
                    className="flex-1 min-w-0 flex items-center gap-2.5 py-1.5 pr-2 text-left hover:bg-[#16161c] focus-visible:bg-[#16161c] outline-none"
                    style={{ paddingLeft: e.depth ? 34 : 16 }}
                  >
                    <span className="shrink-0 w-9 font-mono text-[11px] tabular-nums text-[#888b96]">{e.number}</span>
                    <span
                      className={cn('min-w-0 truncate text-[12.5px]', e.kind === 'label' ? 'text-[#7c7e8a]' : 'text-[#c8c9d0]', (e.kind === 'group' || e.kind === 'label') && 'font-semibold')}
                      dangerouslySetInnerHTML={{ __html: inlineHtml(e.title) || (e.kind === 'cue' ? 'Untitled cue' : 'Untitled group') }}
                    />
                    {e.durationMs !== null && (
                      <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-[#7c7e8a]">{formatDuration(e.durationMs)}</span>
                    )}
                  </button>
                  <span className="shrink-0 w-[74px] pr-3 flex justify-end">
                    {e.canUnhide && (
                      <button
                        type="button"
                        data-testid="hidden-cue-unhide"
                        onClick={() => onUnhide(e.id)}
                        className={cn(LABEL, 'px-2 py-1 border border-[#2e2e38] text-[#c8c9d0] hover:border-[#3a3a48] hover:text-[#eef0f3] focus-visible:border-[#f0a838] outline-none transition-colors')}
                      >
                        Unhide
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>

            <div className="px-4 py-2.5 border-t border-[#1d1d24] flex justify-end">
              <button
                type="button"
                data-testid="hidden-cues-unhide-all"
                onClick={() => { onUnhideAll(); setOpen(false) }}
                className={cn(LABEL, 'px-3 py-1.5 border border-[#2e2e38] text-[#eef0f3] hover:border-[#f0a838] hover:text-[#f0a838] focus-visible:border-[#f0a838] outline-none transition-colors')}
              >
                Unhide all
              </button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
