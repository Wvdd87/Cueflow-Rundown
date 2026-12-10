'use client'

import { Check, EyeOff, Eye, GripVertical, Settings, Trash2 } from 'lucide-react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { formatDuration } from '@/lib/timing'
import { cn, inlineHtml } from '@/lib/utils'
import { CF } from './layout'

const MI = 'gap-2.5 px-3.5 py-2.5 font-cond text-[11px] font-bold uppercase tracking-[0.1em] text-[#c8c9d0] focus:bg-[#16161c] focus:text-[#eef0f3] cursor-pointer'
const LABEL = 'font-cond text-[9px] font-bold uppercase tracking-[0.16em]'

/**
 * Collapsed stand-in for a hidden cue (or a hidden group, children included) in
 * the editor: slim, dimmed, dashed. Keeps the cue's number and shows the time
 * it would give back. Not editable and skipped by keyboard grid navigation —
 * only unhide (eye icon / gear menu), select and reorder work here.
 */
export function HiddenCueRow({
  id,
  title,
  displayNumber,
  durationMs,
  depth,
  kind = 'cue',
  childCount = 0,
  groupColor,
  rowWidth,
  selected,
  onSelect,
  onUnhide,
  onDelete,
}: {
  id: string
  title: string
  displayNumber: string
  durationMs: number
  depth: number
  kind?: 'cue' | 'group' | 'heading'
  childCount?: number
  groupColor?: string | null
  rowWidth: number
  selected: boolean
  onSelect: (id: string, mods: { shift: boolean; meta: boolean }) => void
  onUnhide: (id: string) => void
  onDelete?: (id: string) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  const what = kind
  const isGroup = kind === 'group'

  return (
    <div
      ref={setNodeRef}
      data-cue-id={id}
      data-hidden-cue="1"
      onClick={(e) => e.stopPropagation()}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
        marginBottom: CF.gap,
      }}
    >
      <div className="group flex items-stretch" style={{ gap: CF.gap, padding: `0 ${CF.rowPad}px`, width: rowWidth }}>
        {/* Control gutter */}
        <div
          className="shrink-0 flex items-center justify-center gap-1 group/col1"
          style={{ width: CF.c1, boxShadow: depth > 0 ? `inset 3px 0 0 ${groupColor ?? '#4a4a5a'}` : 'none', opacity: 0.6 }}
        >
          <button
            {...attributes}
            {...listeners}
            title="Drag to reorder"
            className="text-[#7c7e8a] hover:text-[#eef0f3] cursor-grab active:cursor-grabbing opacity-0 group-hover/col1:opacity-100 transition-opacity"
          >
            <GripVertical className="w-3 h-3" />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  title={`${what[0].toUpperCase()}${what.slice(1)} options`}
                  data-testid="hidden-cue-settings-btn"
                  className="p-[2px] text-[#7c7e8a] hover:text-[#eef0f3] data-[state=open]:bg-[#1d1d24] transition-colors"
                />
              }
            >
              <Settings className="w-3 h-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="right" className="bg-[#111116] border-[#2e2e38] text-[#c8c9d0] w-[188px] p-0">
              <DropdownMenuItem onClick={() => onUnhide(id)} data-testid="unhide-cue-menu-item" className={MI}>
                <Eye className="w-3.5 h-3.5 text-[#9ba0ab]" /> Unhide {what}
              </DropdownMenuItem>
              {onDelete && (
                <>
                  <DropdownMenuSeparator className="bg-[#1d1d24]" />
                  <DropdownMenuItem
                    onClick={() => onDelete(id)}
                    className="gap-2.5 px-3.5 py-2.5 font-cond text-[11px] font-bold uppercase tracking-[0.1em] text-[#ff5a73] focus:bg-[rgba(255,40,72,0.08)] focus:text-[#ff5a73] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete {what}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            onClick={(e) => onSelect(id, { shift: e.shiftKey, meta: true })}
            title={`Select ${what}`}
            className={cn('w-3 h-3 flex items-center justify-center transition-all', selected ? 'opacity-100' : 'opacity-0 group-hover/col1:opacity-100')}
            style={{ background: selected ? '#f0a838' : 'transparent', border: `1px solid ${selected ? '#f0a838' : '#3a3a48'}` }}
          >
            {selected && <Check className="w-2 h-2 text-[#06060a]" strokeWidth={3.5} />}
          </button>
        </div>

        {/* Slim body */}
        <div
          className="flex-1 min-w-0 flex items-center gap-3 h-[30px] px-3"
          style={{
            border: `1px dashed ${selected ? '#f0a838' : '#3a3a48'}`,
            background: 'rgba(22,22,28,0.45)',
          }}
          onClick={(e) => onSelect(id, { shift: e.shiftKey, meta: e.metaKey || e.ctrlKey })}
        >
          <span className="shrink-0 font-mono text-xs font-bold tabular-nums text-[#7c7e8a]" style={{ width: CF.num - 12 }}>
            {displayNumber}
          </span>
          <button
            onClick={(e) => { e.stopPropagation(); onUnhide(id) }}
            title={`Unhide ${what}`}
            data-testid="unhide-cue-eye"
            className="shrink-0 text-[#7c7e8a] hover:text-[#eef0f3] transition-colors"
          >
            <EyeOff className="w-3.5 h-3.5" />
          </button>
          <span className={cn(LABEL, 'shrink-0 text-[#7c7e8a]')}>
            Hidden {what}
            {isGroup && childCount > 0 ? ` · ${childCount} cue${childCount === 1 ? '' : 's'}` : ''}
          </span>
          <span
            className="min-w-0 truncate text-[12.5px] text-[#7c7e8a]"
            dangerouslySetInnerHTML={{ __html: inlineHtml(title) || `Untitled ${what}` }}
          />
          <span
            className="ml-auto shrink-0 font-mono text-xs tabular-nums text-[#7c7e8a]"
            title={`Hidden — ${formatDuration(durationMs)} not counted in the show`}
          >
            {formatDuration(durationMs)}
          </span>
        </div>
      </div>
    </div>
  )
}
