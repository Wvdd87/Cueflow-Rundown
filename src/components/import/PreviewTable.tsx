'use client'

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Anchor, Wand2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { BuildResult, PreviewRow } from '@/lib/import/build'
import type { RoleKind } from '@/lib/import/types'

const TH = 'sticky top-0 z-10 bg-[#0b0b10] border-b border-[#22222a] px-2 py-2 text-left font-cond text-[9px] font-bold uppercase tracking-[0.14em] text-[#7c7e8a] whitespace-nowrap'
const TD = 'px-2 py-1.5 align-top border-b border-[#1d1d24] text-[12.5px]'

export const rowDomId = (src: number, synthetic: boolean) => `import-row-${src}${synthetic ? '-sub' : ''}`

/** Field of a preview row → the role whose source column it edits. */
type Field = 'title' | 'subtitle' | 'start' | 'duration' | 'script' | 'private_note'

interface Props {
  result: BuildResult
  /** Source column index per role (−1 = not mapped). */
  columnOf: (kind: RoleKind) => number
  editable: boolean
  limit?: number
  highlight?: string | null
  onToggleInclude?: (src: number) => void
  onSetKind?: (src: number, kind: 'heading' | 'cue') => void
  onEdit?: (src: number, col: number, value: string) => void
}

export function PreviewTable({ result, columnOf, editable, limit, highlight, onToggleInclude, onSetKind, onEdit }: Props) {
  const rows = limit ? result.preview.slice(0, limit) : result.preview
  const show = (k: RoleKind) => columnOf(k) >= 0
  return (
    <div className="overflow-auto h-full" data-testid={editable ? 'review-table' : 'mapping-preview'}>
      <table className="w-full border-collapse min-w-[760px]">
        <thead>
          <tr>
            {editable && <th className={cn(TH, 'w-8')}><span className="sr-only">Include</span></th>}
            <th className={cn(TH, 'w-12')}>#</th>
            <th className={cn(TH, 'w-[112px]')}>Type</th>
            {show('start') || result.preview.some((r) => r.start) ? <th className={cn(TH, 'w-[84px]')}>Start</th> : null}
            <th className={cn(TH, 'w-[72px]')}>Dur.</th>
            <th className={cn(TH, 'min-w-[200px]')}>Title</th>
            {result.previewColumns.map((c) => (
              <th key={c.key} className={cn(TH, 'min-w-[120px]')}>{c.name}<span className="ml-1 text-[#5a5c66]">{c.type === 'dropdown' ? '▾' : ''}</span></th>
            ))}
            {show('script') && <th className={cn(TH, 'min-w-[220px]')}>Script</th>}
            {show('private_note') && <th className={cn(TH, 'min-w-[140px]')}>Private note</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Row
              key={`${r.src}${r.synthetic ? 's' : ''}`}
              r={r}
              result={result}
              columnOf={columnOf}
              editable={editable}
              showStart={show('start') || result.preview.some((x) => x.start)}
              highlighted={highlight === rowDomId(r.src, r.synthetic)}
              onToggleInclude={onToggleInclude}
              onSetKind={onSetKind}
              onEdit={onEdit}
            />
          ))}
        </tbody>
      </table>
      {limit && result.preview.length > limit && (
        <p className="px-3 py-2 text-[11px] text-[#7c7e8a]">Showing the first {limit} of {result.preview.length} rows. All rows are imported; review them all on the next step.</p>
      )}
      {result.preview.length === 0 && (
        <p className="px-3 py-6 text-center text-[12px] text-[#7c7e8a]">No rows to show yet. Check the header row and the column roles.</p>
      )}
    </div>
  )
}

function Row({
  r, result, columnOf, editable, showStart, highlighted, onToggleInclude, onSetKind, onEdit,
}: {
  r: PreviewRow
  result: BuildResult
  columnOf: (k: RoleKind) => number
  editable: boolean
  showStart: boolean
  highlighted: boolean
  onToggleInclude?: (src: number) => void
  onSetKind?: (src: number, kind: 'heading' | 'cue') => void
  onEdit?: (src: number, col: number, value: string) => void
}) {
  const ref = useRef<HTMLTableRowElement>(null)
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [highlighted])

  const heading = r.kind === 'heading' && !r.synthetic
  const dim = !r.included
  const cell = (field: Field, value: string, multiline = false) => {
    const col = columnOf(field)
    // Headings only carry a title; a heading's own content lives on its sub-cue row.
    const canEdit = editable && r.included && col >= 0 && (!heading || field === 'title') && !!onEdit
    return <EditableCell value={value} editable={canEdit} multiline={multiline} onCommit={(v) => onEdit?.(r.src, col, v)} label={field} />
  }

  return (
    <tr
      ref={ref}
      id={rowDomId(r.src, r.synthetic)}
      data-testid="import-row"
      data-src={r.src}
      data-kind={r.synthetic ? 'sub' : r.kind}
      data-included={r.included ? '1' : '0'}
      className={cn(
        heading ? 'bg-[#15151b]' : 'bg-[#0c0c11]',
        dim && 'opacity-40',
        highlighted && 'outline outline-2 -outline-offset-2 outline-[#f0a838]',
      )}
    >
      {editable && (
        <td className={TD}>
          {!r.synthetic && (
            <input
              type="checkbox"
              aria-label={`Include row ${r.src + 1}`}
              data-testid="import-row-include"
              checked={r.included}
              onChange={() => onToggleInclude?.(r.src)}
              className="accent-[#f0a838] w-3.5 h-3.5 mt-0.5 cursor-pointer"
            />
          )}
        </td>
      )}
      <td className={cn(TD, 'font-mono text-[12px] font-bold text-[#9ba0ab] whitespace-nowrap', r.inGroup && 'pl-4')}>{r.included ? r.number : ''}</td>
      <td className={TD}>
        {r.synthetic ? (
          <span className="font-cond text-[9px] font-bold uppercase tracking-[0.14em] text-[#7c7e8a]">Sub-cue</span>
        ) : editable && r.included ? (
          <div role="radiogroup" aria-label={`Row ${r.src + 1} type`} className="inline-flex border border-[#2e2e38]">
            {(['cue', 'heading'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={r.kind === k}
                data-testid={`import-kind-${k}`}
                onClick={() => onSetKind?.(r.src, k)}
                className={cn(
                  'px-1.5 h-[22px] font-cond text-[9px] font-bold uppercase tracking-[0.12em] transition-colors',
                  r.kind === k ? 'bg-[#f0a838]/15 text-[#f0a838]' : 'text-[#7c7e8a] hover:text-[#eef0f3]',
                )}
              >
                {k === 'cue' ? 'Cue' : 'Group'}
              </button>
            ))}
          </div>
        ) : (
          <span className={cn('font-cond text-[9px] font-bold uppercase tracking-[0.14em]', heading ? 'text-[#f0a838]' : 'text-[#7c7e8a]')}>
            {heading ? 'Group' : 'Cue'}
          </span>
        )}
        {r.kind !== r.autoKind && !r.synthetic && <span className="block mt-0.5 text-[10px] text-[#5a5c66]">changed</span>}
      </td>
      {showStart && (
        <td className={cn(TD, 'font-mono text-[12px] whitespace-nowrap text-[#c8c9d0]')}>
          <div className="flex items-start gap-1">
            {heading ? null : cell('start', r.start)}
            {r.hard && <span title="Hard start" className="text-[#f0a838] mt-0.5"><Anchor className="w-3 h-3" /></span>}
          </div>
        </td>
      )}
      <td className={cn(TD, 'font-mono text-[12px] whitespace-nowrap text-[#c8c9d0]')}>
        <div className="flex items-start gap-1">
          {heading ? null : cell('duration', r.duration)}
          {r.autoDuration && <span title="Auto duration from the script (150 wpm)" className="text-[#f0a838] mt-0.5"><Wand2 className="w-3 h-3" /></span>}
        </div>
      </td>
      <td className={cn(TD, heading ? 'font-semibold text-[#eef0f3]' : 'text-[#eef0f3]')}>
        {cell('title', r.title)}
        {!heading && (r.subtitle || (editable && columnOf('subtitle') >= 0)) && (
          <div className="text-[11px] text-[#9ba0ab] mt-0.5">{cell('subtitle', r.subtitle)}</div>
        )}
        {(r.warnings.length > 0 || r.notFinal) && (
          <div className="mt-1 space-y-0.5">
            {r.notFinal && <span className="inline-block font-cond text-[9px] font-bold uppercase tracking-[0.14em] text-[#ff5a73] border border-[#ff5a73]/40 px-1">Not final</span>}
            {r.warnings.map((w, i) => (
              <p key={i} className="flex items-start gap-1 text-[11px] text-[#f0a838]"><AlertTriangle className="w-3 h-3 mt-[2px] shrink-0" />{w}</p>
            ))}
          </div>
        )}
      </td>
      {result.previewColumns.map((c) => (
        <td key={c.key} className={cn(TD, 'text-[#c8c9d0]')}>
          {heading ? null : (
            <EditableCell
              value={r.custom[c.key] ?? ''}
              editable={editable && r.included && !!onEdit}
              multiline={c.type === 'richtext'}
              label={c.name}
              onCommit={(v) => onEdit?.(r.src, c.key, v)}
              render={c.type === 'dropdown' ? (v) => <Chips value={v} /> : undefined}
            />
          )}
        </td>
      ))}
      {columnOf('script') >= 0 && <td className={cn(TD, 'text-[#c8c9d0]')}>{heading ? null : cell('script', r.script, true)}</td>}
      {columnOf('private_note') >= 0 && <td className={cn(TD, 'text-[#c8c9d0]')}>{heading ? null : cell('private_note', r.note, true)}</td>}
    </tr>
  )
}

function Chips({ value }: { value: string }) {
  if (!value) return null
  return (
    <span className="flex flex-wrap gap-1">
      {value.split(',').map((v) => v.trim()).filter(Boolean).map((v, i) => (
        <span key={i} className="px-1.5 py-[1px] bg-[rgba(63,63,70,0.85)] text-white text-[11px] font-semibold">{v}</span>
      ))}
    </span>
  )
}

/** Click-to-edit text. Edits write back into the source cell, so every mapping
 *  rule re-applies to the corrected value. */
function EditableCell({
  value, editable, multiline, onCommit, label, render,
}: {
  value: string
  editable: boolean
  multiline?: boolean
  onCommit: (v: string) => void
  label: string
  render?: (v: string) => React.ReactNode
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const shown = render ? render(value) : <span className={cn(multiline && 'line-clamp-3', 'whitespace-pre-wrap break-words')}>{value}</span>
  if (!editable) return <>{shown}</>
  if (!editing) {
    return (
      <button
        type="button"
        data-testid="import-edit-cell"
        aria-label={`Edit ${label}`}
        onClick={() => { setDraft(value); setEditing(true) }}
        className="block w-full min-h-[18px] text-left hover:bg-[#1d1d24]/60 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#f0a838] cursor-text"
      >
        {value ? shown : <span className="text-[#3a3a48]">—</span>}
      </button>
    )
  }
  const commit = () => { setEditing(false); if (draft !== value) onCommit(draft) }
  const common = {
    autoFocus: true,
    value: draft,
    'aria-label': label,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setEditing(false) }
      if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); commit() }
    },
    className: 'w-full bg-[#16161c] border border-[#f0a838] px-1.5 py-1 text-[12.5px] text-[#eef0f3] outline-none',
  }
  return multiline ? <textarea rows={4} {...common} /> : <input {...common} />
}
