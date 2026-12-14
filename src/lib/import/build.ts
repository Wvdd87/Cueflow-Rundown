/** The import engine: source grid + mapping settings → preview rows, warnings and
 *  the exact payload for the import_rundown RPC. Pure and deterministic apart
 *  from fresh uuids, so the preview always shows what will be imported. */
import { autoDurationMs, wordCount } from '@/lib/scripts'
import { serializeDropdownCellValues } from '@/lib/dropdownValues'
import { blockHtml, inlineParagraphHtml } from './richText'
import { SINGLE_ROLES, ROLE_LABELS } from './roles'
import { clockToMs, formatDurationShort, parseClock, parseDuration } from './time'
import type { ColumnRole, ImportSettings, ImportWarning, RoleKind, RowOverrides, SrcCell, SrcRow, TemplateColumn } from './types'

export const MAX_CUES = 500
export const MAX_COLUMNS = 50
export const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024
const DAY = 86400000
const CAP = { inline: 2000, script: 60000, cell: 15000 }

// ── Payload (mirrors supabase/schema_phase29.sql) ────────────────────────────
export interface PayloadColumn {
  id: string; name: string; col_type: 'richtext' | 'dropdown'; position: number; width: number
  options: string[] | null; option_colors: Record<string, string> | null
}
export interface PayloadCue {
  id: string; position: number; cue_type: 'cue' | 'heading'; group_id: string | null
  title: string; subtitle: string | null; start_type: 'soft' | 'hard'; start_time_override: string | null
  duration_ms: number; duration_mode: 'manual' | 'auto'
  scripts: { id: string; content: string; collapsed: boolean }[]; not_final: boolean
}
export interface ImportPayload {
  rundown: { id: string; name: string; event_id: string | null }
  /** Create this event in the same transaction (instead of rundown.event_id). */
  new_event?: { name: string } | null
  columns: PayloadColumn[]
  cues: PayloadCue[]
  cells: { cue_id: string; column_id: string; content: string }[]
  notes: { cue_id: string; content: string }[]
}

// ── Preview ─────────────────────────────────────────────────────────────────
export interface PreviewColumn { key: number; name: string; type: 'richtext' | 'dropdown' }
export interface PreviewRow {
  /** Source row index (edits and overrides are keyed on it). */
  src: number
  /** The extra first sub-cue made from a heading row's own content. */
  synthetic: boolean
  included: boolean
  kind: 'heading' | 'cue'
  /** Automatic suggestion, before the user's per-row toggle. */
  autoKind: 'heading' | 'cue'
  inGroup: boolean
  number: string
  title: string
  subtitle: string
  start: string
  duration: string
  hard: boolean
  autoDuration: boolean
  notFinal: boolean
  script: string
  note: string
  /** Keyed by source column index of the custom-column role. */
  custom: Record<number, string>
  warnings: string[]
  cueId?: string
}

export interface BuildResult {
  preview: PreviewRow[]
  previewColumns: PreviewColumn[]
  warnings: ImportWarning[]
  /** Blocking problems — import stays disabled while any exist. */
  errors: string[]
  stats: { cues: number; groups: number; headings: number; skippedEmpty: number }
  payload: Omit<ImportPayload, 'rundown'>
}

interface Raw {
  src: number
  segs: number[] | null
  numText: string
  title: SrcCell
  subtitle: SrcCell
  start: string
  duration: string
  script: SrcCell
  note: SrcCell
  custom: Map<number, SrcCell>
}

interface Item {
  raw: Raw
  kind: 'heading' | 'cue'
  synthetic: boolean
  groupRef: Item | null
  id: string
  warnings: string[]
  notFinal: boolean
  // timing (cues only)
  durMs: number
  durMode: 'manual' | 'auto'
  startHms: string | null
  hard: boolean
  number: string
  /** heading's start time handed to its first sub-cue */
  inheritedStart?: string
}

const EMPTY: SrcCell = { text: '' }
const uuid = () => crypto.randomUUID()
const filled = (c: SrcCell | undefined) => !!c && c.text.trim().length > 0
const plainText = (c: SrcCell) => c.text.replace(/\s+/g, ' ').trim()

function parseNumber(t: string): number[] | null {
  const m = t.trim().match(/^(\d+(?:\.\d+)*)\.?$/)
  return m ? m[1].split('.').map(Number) : null
}

function capCell(c: SrcCell, max: number, label: string, warn: (m: string) => void): SrcCell {
  if (c.text.length <= max) return c
  warn(`${label} was longer than ${max.toLocaleString()} characters and was shortened`)
  return { text: c.text.slice(0, max) }
}

function splitValues(text: string, separator: string | undefined): string[] {
  const parts = separator ? text.split(separator) : [text]
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of parts.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)) {
    if (!seen.has(p.toLowerCase())) { seen.add(p.toLowerCase()); out.push(p) }
  }
  return out
}

export function buildImport(
  rows: SrcRow[],
  settings: ImportSettings,
  overrides: RowOverrides,
  templateColumns: TemplateColumn[],
): BuildResult {
  const errors: string[] = []
  const warnings: ImportWarning[] = []
  const roles = settings.roles
  const idx = (k: RoleKind) => roles.findIndex((r) => r?.kind === k)

  // ── Mapping sanity ────────────────────────────────────────────────────────
  for (const k of SINGLE_ROLES) {
    if (roles.filter((r) => r?.kind === k).length > 1) errors.push(`More than one column is set to “${ROLE_LABELS[k]}”. Pick one.`)
  }
  if (idx('title') < 0) errors.push('Choose which column holds the cue title.')
  const existingTargets = roles.filter((r) => r?.kind === 'existing').map((r) => r.columnId)
  if (new Set(existingTargets).size !== existingTargets.length) errors.push('Two source columns fill the same existing column. Pick one.')
  if (existingTargets.some((id) => !templateColumns.some((t) => t.id === id))) errors.push('An “Existing column” role has no column chosen.')

  const iNum = idx('source_number'), iTitle = idx('title'), iSub = idx('subtitle'), iStart = idx('start'), iDur = idx('duration'), iScript = idx('script'), iNote = idx('private_note')
  const customIdx = roles.map((r, i) => (r && (r.kind === 'existing' || r.kind === 'new_text' || r.kind === 'new_dropdown') ? i : -1)).filter((i) => i >= 0)
  const mappedIdx = roles.map((r, i) => (r && r.kind !== 'ignore' ? i : -1)).filter((i) => i >= 0)
  const cell = (row: SrcRow, i: number) => (i >= 0 ? row[i] ?? EMPTY : EMPTY)

  // ── Rows → raw records (empty rows skipped) ───────────────────────────────
  const excluded = new Set(overrides.excluded)
  const raws: Raw[] = []
  let skippedEmpty = 0
  const first = settings.headerRow === null ? 0 : settings.headerRow + 1
  for (let r = first; r < rows.length; r++) {
    const row = rows[r]
    if (!mappedIdx.some((i) => filled(row[i]))) { skippedEmpty++; continue }
    const numText = plainText(cell(row, iNum))
    raws.push({
      src: r,
      segs: iNum >= 0 ? parseNumber(numText) : null,
      numText,
      title: cell(row, iTitle),
      subtitle: cell(row, iSub),
      start: cell(row, iStart).text,
      duration: cell(row, iDur).text,
      script: cell(row, iScript),
      note: cell(row, iNote),
      custom: new Map(customIdx.map((i) => [i, cell(row, i)])),
    })
  }

  // ── Automatic heading suggestion ──────────────────────────────────────────
  const topsWithChildren = new Set(raws.filter((x) => x.segs && x.segs.length >= 2).map((x) => x.segs![0]))
  const contentOf = (x: Raw) =>
    filled(x.subtitle) || !!x.duration.trim() || filled(x.script) || filled(x.note) || [...x.custom.values()].some(filled)
  const autoKindOf = (x: Raw): 'heading' | 'cue' => {
    if (x.segs && x.segs.length === 1 && topsWithChildren.has(x.segs[0])) return 'heading'
    const onlyTitle = filled(x.title) && !contentOf(x) && !x.start.trim()
    if (onlyTitle && (!x.segs || x.segs.length === 1)) return 'heading'
    return 'cue'
  }

  // ── Structure: headings start groups; cues join the open group ────────────
  const items: Item[] = []
  const preview: PreviewRow[] = []
  const previewOf = new Map<Item, PreviewRow>()
  let group: Item | null = null
  let groupTop: number | null = null

  const newItem = (raw: Raw, kind: 'heading' | 'cue', synthetic = false): Item => ({
    raw, kind, synthetic, groupRef: null, id: uuid(), warnings: [], notFinal: false,
    durMs: 0, durMode: 'manual', startHms: null, hard: false, number: '',
  })

  for (const raw of raws) {
    const autoKind = autoKindOf(raw)
    const kind = overrides.kind[raw.src] ?? autoKind
    const row: PreviewRow = {
      src: raw.src, synthetic: false, included: !excluded.has(raw.src), kind, autoKind, inGroup: false,
      number: '', title: plainText(raw.title), subtitle: plainText(raw.subtitle), start: raw.start.trim(), duration: raw.duration.trim(),
      hard: false, autoDuration: false, notFinal: false, script: plainText(raw.script), note: plainText(raw.note),
      custom: Object.fromEntries([...raw.custom.entries()].map(([i, c]) => [i, plainText(c)])), warnings: [],
    }
    preview.push(row)
    if (!row.included) continue

    if (kind === 'heading') {
      const h = newItem(raw, 'heading')
      items.push(h); previewOf.set(h, row)
      group = h
      groupTop = raw.segs ? raw.segs[0] : null
      if (contentOf(raw)) {
        // A parent row with its own content → heading + first sub-cue carrying it.
        const sub = newItem(raw, 'cue', true)
        sub.groupRef = h
        items.push(sub)
        const subRow: PreviewRow = { ...row, synthetic: true, kind: 'cue', autoKind: 'cue', inGroup: true, warnings: [] }
        preview.push(subRow); previewOf.set(sub, subRow)
        h.warnings.push('Group row has its own duration, script or cells: imported as a group heading plus a first sub-cue with that content')
      }
      continue
    }

    const it = newItem(raw, 'cue')
    if (group) {
      if (groupTop !== null && raw.segs) {
        if (raw.segs.length >= 2 && raw.segs[0] === groupTop) {
          it.groupRef = group
          if (raw.segs.length > 2) it.warnings.push(`Number ${raw.numText} is nested deeper than one level: flattened into group ${groupTop}`)
        } else {
          group = null; groupTop = null
        }
      } else {
        it.groupRef = group
      }
    }
    if (!it.groupRef && raw.segs && raw.segs.length >= 2) {
      it.warnings.push(`Number ${raw.numText} looks like a sub-cue, but there is no group row ${raw.segs[0]} above it: imported as a normal cue`)
    }
    items.push(it); previewOf.set(it, row)
  }

  // A heading's start time moves to its first sub-cue (headings carry no timing).
  for (let i = 0; i < items.length; i++) {
    const h = items[i]
    if (h.kind !== 'heading' || !h.raw.start.trim()) continue
    const firstChild = items.slice(i + 1).find((x) => x.groupRef === h)
    if (firstChild && (firstChild.synthetic || !firstChild.raw.start.trim())) firstChild.inheritedStart = h.raw.start
    else if (!firstChild) h.warnings.push('Heading has a start time but no cues: the time was not used')
  }

  // ── Numbering (same rules as cueTree.buildCueLayout) ──────────────────────
  let n = 0
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.kind === 'heading') {
      const kids = items.filter((x) => x.groupRef === it)
      if (kids.length) { n++; it.number = String(n); kids.forEach((k, j) => { k.number = `${n}.${j + 1}` }) }
    } else if (!it.groupRef) {
      n++; it.number = String(n)
    }
  }

  // ── Timing ────────────────────────────────────────────────────────────────
  const cueItems = items.filter((x) => x.kind === 'cue')
  const startOf = (it: Item) => it.inheritedStart ?? it.raw.start
  for (const it of cueItems) {
    const d = parseDuration(it.raw.duration, settings.durationFormat)
    if (d === null) {
      it.warnings.push(`Could not read duration “${it.raw.duration.trim()}”`)
      it.notFinal = true
    }
    it.durMs = d ?? 0
    const s = parseClock(startOf(it), settings.startFormat)
    if (s === null) {
      it.warnings.push(`Could not read start time “${startOf(it).trim()}”`)
      it.notFinal = true
    }
    it.startHms = s ?? null
    ;(it as Item & { hasDur: boolean }).hasDur = typeof d === 'number'
  }
  const hasDur = (it: Item) => (it as Item & { hasDur?: boolean }).hasDur === true

  if (settings.deriveDurations) {
    cueItems.forEach((it, i) => {
      if (hasDur(it) || !it.startHms) return
      const next = cueItems.slice(i + 1).find((x) => x.startHms)
      if (!next) {
        it.warnings.push('Last cue with a start time: no next start to derive its duration from')
        it.notFinal = true
        return
      }
      let diff = clockToMs(next.startHms!) - clockToMs(it.startHms)
      if (diff < 0) diff += DAY
      it.durMs = diff
      ;(it as Item & { hasDur: boolean }).hasDur = true
    })
  }

  if (settings.scriptAutoDuration) {
    for (const it of cueItems) {
      if (hasDur(it) || !filled(it.raw.script)) continue
      it.durMs = autoDurationMs(wordCount(blockHtml(it.raw.script)))
      it.durMode = 'auto'
    }
  }

  // Hard starts: the first start anchors the show; later starts that disagree
  // with the running time stay as hard starts, with a warning.
  const timingKnown = iDur >= 0 || settings.deriveDurations || settings.scriptAutoDuration
  let cursor: number | null = null
  let hardWithoutTiming = 0
  for (const it of cueItems) {
    if (it.startHms) {
      const startMs = clockToMs(it.startHms)
      if (cursor === null) {
        it.hard = true
      } else if (!timingKnown) {
        it.hard = true
        hardWithoutTiming++
      } else {
        const diff = (((startMs - cursor) % DAY) + DAY) % DAY
        if (diff > 1000 && diff < DAY - 1000) {
          it.hard = true
          const expected = new Date(cursor % DAY).toISOString().slice(11, 19)
          it.warnings.push(`Start ${it.startHms} doesn't match the running time (${expected}): kept as a hard start`)
        }
      }
      cursor = startMs + it.durMs
    } else if (cursor !== null) {
      cursor += it.durMs
    }
  }
  if (hardWithoutTiming > 0) {
    warnings.push({ row: null, message: `${hardWithoutTiming} cue${hardWithoutTiming === 1 ? '' : 's'} have a start time but no duration: they become hard starts. Turn on “Derive durations from the next cue's start” to link them instead.` })
  }

  // ── Columns ───────────────────────────────────────────────────────────────
  const columns: PayloadColumn[] = []
  const colIdOfTemplate = new Map<string, string>()
  for (const t of [...templateColumns].sort((a, b) => a.position - b.position)) {
    const id = uuid()
    colIdOfTemplate.set(t.id, id)
    columns.push({ id, name: t.name, col_type: t.col_type, position: columns.length, width: Math.max(90, t.width), options: t.options ? [...t.options] : null, option_colors: t.option_colors })
  }
  const colOfRole = new Map<number, PayloadColumn>()
  const previewColumns: PreviewColumn[] = []
  for (const i of customIdx) {
    const r = roles[i] as ColumnRole
    let col: PayloadColumn | undefined
    if (r.kind === 'existing') {
      const id = r.columnId ? colIdOfTemplate.get(r.columnId) : undefined
      col = columns.find((c) => c.id === id)
    } else {
      col = {
        id: uuid(), name: (r.name ?? '').trim() || `Column ${i + 1}`, col_type: r.kind === 'new_dropdown' ? 'dropdown' : 'richtext',
        position: columns.length, width: r.kind === 'new_dropdown' ? 180 : 220, options: r.kind === 'new_dropdown' ? [] : null, option_colors: null,
      }
      columns.push(col)
    }
    if (col) {
      colOfRole.set(i, col)
      previewColumns.push({ key: i, name: col.name, type: col.col_type })
    }
  }
  if (columns.length > MAX_COLUMNS) errors.push(`Too many columns (${columns.length}); the maximum is ${MAX_COLUMNS}.`)

  // ── Cues, cells, notes ────────────────────────────────────────────────────
  const cues: PayloadCue[] = []
  const cells: ImportPayload['cells'] = []
  const notes: ImportPayload['notes'] = []
  items.forEach((it, position) => {
    const warn = (m: string) => it.warnings.push(m)
    const raw = it.raw
    const isHeading = it.kind === 'heading'
    const title = capCell(raw.title, CAP.inline, 'Title', warn)
    cues.push({
      id: it.id,
      position,
      cue_type: it.kind,
      group_id: it.groupRef?.id ?? null,
      title: inlineParagraphHtml(title),
      subtitle: !isHeading && filled(raw.subtitle) ? inlineParagraphHtml(capCell(raw.subtitle, CAP.inline, 'Subtitle', warn)) : null,
      start_type: it.hard ? 'hard' : 'soft',
      start_time_override: it.hard ? it.startHms : null,
      duration_ms: isHeading ? 0 : it.durMs,
      duration_mode: isHeading ? 'manual' : it.durMode,
      scripts: !isHeading && filled(raw.script)
        ? [{ id: uuid(), content: blockHtml(capCell(raw.script, CAP.script, 'Script', warn)), collapsed: false }]
        : [],
      not_final: it.notFinal,
    })
    if (isHeading) return
    for (const [i, src] of raw.custom) {
      const col = colOfRole.get(i)
      if (!col || !filled(src)) continue
      let content: string
      if (col.col_type === 'dropdown') {
        const values = splitValues(capCell(src, CAP.cell, col.name, warn).text, (roles[i] as ColumnRole).separator)
        for (const v of values) if (!col.options!.some((o) => o.toLowerCase() === v.toLowerCase())) col.options!.push(v)
        const canon = values.map((v) => col.options!.find((o) => o.toLowerCase() === v.toLowerCase()) ?? v)
        content = serializeDropdownCellValues(canon)
      } else {
        content = blockHtml(capCell(src, CAP.cell, col.name, warn))
      }
      if (content) cells.push({ cue_id: it.id, column_id: col.id, content })
    }
    if (filled(raw.note)) notes.push({ cue_id: it.id, content: blockHtml(capCell(raw.note, CAP.cell, 'Private note', warn)) })
  })
  for (const c of columns) if (c.options && c.options.length > 500) errors.push(`Column “${c.name}” would get ${c.options.length} dropdown options (max 500). Map it as a text column instead.`)

  // ── Preview + warnings ────────────────────────────────────────────────────
  for (const it of items) {
    const row = previewOf.get(it)
    if (!row) continue
    row.cueId = it.id
    row.number = it.number
    row.inGroup = !!it.groupRef
    row.notFinal = it.notFinal
    row.warnings = it.warnings
    if (it.kind === 'cue') {
      row.hard = it.hard
      row.autoDuration = it.durMode === 'auto'
      row.start = it.startHms ?? row.start
      row.duration = it.durMs > 0 || it.raw.duration.trim() ? (it.warnings.some((w) => w.startsWith('Could not read duration')) ? it.raw.duration.trim() : formatDurationShort(it.durMs)) : ''
      if (it.inheritedStart && !it.raw.start.trim()) row.start = it.startHms ?? it.inheritedStart.trim()
    }
    for (const m of it.warnings) warnings.push({ row: it.raw.src, message: m, cueId: it.id })
  }
  // Heading rows that also got a sub-cue: show the heading itself without timing.
  for (const row of preview) {
    if (row.kind === 'heading' && !row.synthetic) { row.start = ''; row.duration = ''; row.script = ''; row.note = ''; row.custom = {}; row.subtitle = '' }
  }

  const nCues = cues.length
  if (nCues === 0) errors.push('Nothing to import: no rows with content are selected.')
  if (nCues > MAX_CUES) errors.push(`This import has ${nCues} cues and headings; the maximum is ${MAX_CUES}. Untick rows or split the file.`)

  return {
    preview,
    previewColumns,
    warnings,
    errors,
    stats: {
      cues: items.filter((x) => x.kind === 'cue').length,
      groups: items.filter((x) => x.kind === 'heading' && items.some((k) => k.groupRef === x)).length,
      headings: items.filter((x) => x.kind === 'heading' && !items.some((k) => k.groupRef === x)).length,
      skippedEmpty,
    },
    payload: { columns, cues, cells, notes },
  }
}
