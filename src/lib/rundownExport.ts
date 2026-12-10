import { buildCueLayout } from '@/components/rundown/cueTree'
import {
  calculateTimings,
  formatMsToTime,
  type CueTimingOutput,
} from '@/lib/timing'
import {
  cellToPlainText,
  cellToRichLines,
  parseRichHtml,
  stripHtml,
  type RichLine,
} from '@/lib/cellHtml'
import type { Cue, Column, Cell, Variable, Mention } from '@/lib/supabase/types'

export { stripHtml }
export type { RichLine, RichSegment } from '@/lib/cellHtml'

export interface ExportRow {
  number: string
  isGroup: boolean
  /** True for cues nested under a group heading (numbered n.1, n.2, …). */
  isChild: boolean
  /** True when the row carries no content (no title, no duration, no cells). */
  isEmpty: boolean
  /** Row colour from the app's CUE_COLORS palette (hex), null = uncoloured. */
  color: string | null
  start: string
  duration: string
  title: string
  subtitle: string
  cells: string[] // one plain-text value per column, in column order
  // Styled variants used by the PDF so rich-text formatting is preserved;
  // the plain fields above stay as-is for CSV and emptiness checks.
  titleRich: RichLine[]
  subtitleRich: RichLine[]
  cellsRich: RichLine[][]
  /** Script text (all blocks, line breaks kept) — '' unless includeScripts. */
  script: string
  scriptRich: RichLine[]
  /** Hidden cue/group (only present when includeHidden). */
  isHidden: boolean
}

export interface ExportOptions {
  /** Include each cue's script/talent text (opt-in). */
  includeScripts?: boolean
  /** Include hidden cues (opt-in). Off: they're left out and the remaining
   *  numbers keep their gaps, exactly as in the show. */
  includeHidden?: boolean
}

/** Non-empty script blocks of a cue, as one HTML string (blocks in order). */
function cueScriptHtml(cue: Cue): string {
  return (cue.scripts ?? [])
    .map((b) => b.content ?? '')
    .filter((html) => stripHtml(html).trim())
    .join('')
}

/** Duration with zero-padded minutes so columns align: "09:00", "35:21", "1:02:15". */
export function formatExportDuration(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const mm = String(m).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

function rowFor(
  cue: Cue,
  number: string,
  isChild: boolean,
  timedMap: Record<string, CueTimingOutput>,
  columns: Column[],
  cellMap: Record<string, string>,
  varMap: Record<string, string>,
  mentionNameById: Record<string, string>,
  includeScripts: boolean
): ExportRow {
  const t = timedMap[cue.id]
  const scriptHtml = includeScripts ? cueScriptHtml(cue) : ''
  const script = scriptHtml ? stripHtml(scriptHtml).trim() : ''
  const title = stripHtml(cue.title) || ''
  const subtitle = stripHtml(cue.subtitle) || ''
  const cells = columns.map((col) =>
    cellToPlainText(cellMap[`${cue.id}:${col.id}`], varMap, col.col_type, mentionNameById)
  )
  return {
    number,
    isGroup: false,
    isChild,
    isEmpty:
      !title && !subtitle && !script && cue.duration_ms === 0 && cells.every((c) => !c.trim()),
    color: cue.background_color ?? null,
    start: formatMsToTime(t?.calculated_start_ms ?? 0),
    duration: formatExportDuration(cue.duration_ms),
    title,
    subtitle,
    cells,
    titleRich: parseRichHtml(cue.title),
    subtitleRich: parseRichHtml(cue.subtitle),
    cellsRich: columns.map((col) =>
      cellToRichLines(cellMap[`${cue.id}:${col.id}`], varMap, col.col_type, mentionNameById, col.option_colors)
    ),
    script,
    scriptRich: scriptHtml ? parseRichHtml(scriptHtml) : [],
    isHidden: !!t?.is_hidden,
  }
}

/** Flatten a rundown into export rows (groups become header rows, children numbered #.#). */
export function buildExportRows(
  columns: Column[],
  cues: Cue[],
  cells: Cell[],
  variables: Variable[] = [],
  mentions: Mention[] = [],
  { includeScripts = false, includeHidden = false }: ExportOptions = {}
): ExportRow[] {
  const cellMap: Record<string, string> = Object.fromEntries(
    cells.map((c) => [`${c.cue_id}:${c.column_id}`, c.content ?? ''])
  )
  const varMap: Record<string, string> = Object.fromEntries(
    variables.map((v) => [v.key, v.value])
  )
  const mentionNameById: Record<string, string> = Object.fromEntries(
    mentions.map((m) => [m.id, m.name])
  )
  const layout = buildCueLayout(cues)
  const timed = calculateTimings(layout.docOrder)
  const timedMap = Object.fromEntries(
    timed.map((t) => [t.id, t])
  ) as Record<string, CueTimingOutput>

  const rows: ExportRow[] = []
  for (const item of layout.items) {
    if (item.type === 'group') {
      const headingHidden = !!timedMap[item.heading.id]?.is_hidden
      if (headingHidden && !includeHidden) continue
      const shownChildren = includeHidden ? item.children : item.children.filter((c) => !timedMap[c.id]?.is_hidden)
      // A group whose cues are all hidden has nothing left to run.
      if (!includeHidden && item.children.length > 0 && shownChildren.length === 0) continue
      const title = stripHtml(item.heading.title) || ''
      const hasChildren = item.children.length > 0
      // A heading is a section divider — wall-clock start/duration only make
      // sense when it wraps children (section total); otherwise leave blank.
      // Hidden cues never count towards the section's time.
      const counted = item.children.filter((c) => !timedMap[c.id]?.is_hidden)
      const dur = counted.reduce((s, c) => s + c.duration_ms, 0)
      const startMs = counted.length
        ? timedMap[counted[0].id]?.calculated_start_ms ?? 0
        : hasChildren ? timedMap[item.children[0].id]?.calculated_start_ms ?? 0 : 0
      rows.push({
        number: item.number,
        isGroup: true,
        isChild: false,
        isEmpty: !title && !hasChildren,
        color: item.heading.background_color ?? null,
        start: hasChildren ? formatMsToTime(startMs) : '',
        duration: hasChildren ? formatExportDuration(dur) : '',
        title: title || (hasChildren ? 'Group' : ''),
        subtitle: '',
        cells: columns.map(() => ''),
        titleRich: [],
        subtitleRich: [],
        cellsRich: columns.map(() => []),
        script: '',
        scriptRich: [],
        isHidden: headingHidden,
      })
      for (const ch of shownChildren) {
        rows.push(rowFor(ch, layout.numberOf[ch.id] ?? '', true, timedMap, columns, cellMap, varMap, mentionNameById, includeScripts))
      }
    } else {
      if (timedMap[item.cue.id]?.is_hidden && !includeHidden) continue
      rows.push(rowFor(item.cue, item.number, false, timedMap, columns, cellMap, varMap, mentionNameById, includeScripts))
    }
  }
  return rows
}

export function rowsToCsv(columns: Column[], rows: ExportRow[], { includeScripts = false, includeHidden = false }: ExportOptions = {}): string {
  const header = ['#', 'Start', 'Duration', 'Title', 'Subtitle', ...columns.map((c) => c.name)]
  if (includeScripts) header.push('Script')
  if (includeHidden) header.push('Hidden')
  const esc = (v: string) => `"${String(v).replace(/"/g, '""')}"`
  const lines = [header.map(esc).join(',')]
  for (const r of rows) {
    const values = [r.number, r.start, r.duration, r.title, r.subtitle, ...r.cells]
    if (includeScripts) values.push(r.script) // line breaks kept inside the quoted cell
    if (includeHidden) values.push(r.isHidden ? 'yes' : '')
    lines.push(values.map(esc).join(','))
  }
  return lines.join('\r\n')
}
