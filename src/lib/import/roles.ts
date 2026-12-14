/** Column roles: labels, free header-name guessing (NL + EN), the template CSV,
 *  and remembered mappings / presets (localStorage, this browser only). */
import type { ColumnRole, ImportSettings, RoleKind, SrcRow, TemplateColumn } from './types'

export const ROLE_LABELS: Record<RoleKind, string> = {
  ignore: 'Ignore',
  title: 'Title',
  subtitle: 'Subtitle',
  start: 'Start time',
  duration: 'Duration',
  script: 'Script',
  private_note: 'Private note',
  source_number: 'Source cue number',
  existing: 'Existing column',
  new_text: 'New text column',
  new_dropdown: 'New dropdown column',
}

/** Roles that fill one fixed cue field — only one source column may have each. */
export const SINGLE_ROLES: RoleKind[] = ['title', 'subtitle', 'start', 'duration', 'script', 'private_note', 'source_number']

export const normHeader = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9#]+/g, ' ')
    .trim()

const SYNONYMS: [RoleKind, string[]][] = [
  ['source_number', ['#', 'nr', 'no', 'num', 'number', 'nummer', 'cue', 'cue nr', 'cue no', 'cue #', 'cue number', 'cuenummer', 'cue nummer', 'item', 'item nr', 'id']],
  ['title', ['title', 'titel', 'naam', 'name', 'onderdeel', 'item title', 'segment', 'cue title', 'wat', 'programma onderdeel', 'act']],
  ['subtitle', ['subtitle', 'ondertitel', 'subtitel', 'description', 'omschrijving', 'beschrijving', 'details']],
  ['start', ['start', 'begin', 'tijd', 'time', 'starttijd', 'start time', 'begintijd', 'aanvang', 'clock', 'start tijd', 'tijdstip']],
  ['duration', ['duur', 'duration', 'lengte', 'length', 'dur', 'tijdsduur', 'runtime', 'run time', 'speelduur']],
  ['script', ['script', 'tekst', 'text', 'talent text', 'talenttekst', 'presentatortekst', 'presentatie tekst', 'autocue', 'prompter', 'voice over', 'vo']],
  ['private_note', ['opmerking', 'opmerkingen', 'notes', 'note', 'notitie', 'notities', 'remarks', 'comments', 'comment', 'private notes', 'private note', 'memo']],
]

const synonymOf = (header: string): RoleKind | null => {
  const h = normHeader(header)
  if (!h) return null
  for (const [kind, words] of SYNONYMS) if (words.includes(h)) return kind
  return null
}

/** Many short, repeating values (often comma-separated names) read as a dropdown. */
function looksLikeDropdown(values: string[]): boolean {
  const filled = values.map((v) => v.trim()).filter(Boolean)
  if (filled.length < 3) return false
  if (filled.some((v) => v.length > 60 || v.includes('\n'))) return false
  const parts = filled.flatMap((v) => v.split(',').map((p) => p.trim()).filter(Boolean))
  const unique = new Set(parts.map((p) => p.toLowerCase()))
  return unique.size <= Math.max(3, parts.length * 0.5)
}

/** Guess a role per column from its header and values. The user always confirms. */
export function guessRoles(headers: string[], dataRows: SrcRow[], templateColumns: TemplateColumn[]): ColumnRole[] {
  const taken = new Set<RoleKind>()
  return headers.map((header, c) => {
    const values = dataRows.map((r) => r[c]?.text ?? '')
    const hasValues = values.some((v) => v.trim())
    if (!header.trim() && !hasValues) return { kind: 'ignore' }
    const tpl = templateColumns.find((t) => normHeader(t.name) === normHeader(header))
    if (tpl) return { kind: 'existing', columnId: tpl.id, separator: ',' }
    const syn = synonymOf(header)
    if (syn && !taken.has(syn)) {
      taken.add(syn)
      return { kind: syn }
    }
    if (!hasValues) return { kind: 'ignore' }
    const name = header.trim() || `Column ${c + 1}`
    return looksLikeDropdown(values)
      ? { kind: 'new_dropdown', name, separator: ',' }
      : { kind: 'new_text', name }
  })
}

// ── Header row detection ─────────────────────────────────────────────────────

/** First row that fills most of the columns — skips title/info rows above. */
export function guessHeaderRow(rows: SrcRow[]): number | null {
  const width = rows[0]?.length ?? 0
  if (width === 0) return null
  const need = Math.max(2, Math.ceil(width * 0.6))
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const filled = rows[r].filter((c) => c.text.trim()).length
    if (filled >= need || (width <= 2 && filled === width)) return r
  }
  return 0
}

export const headerSignature = (headers: string[]) => headers.map(normHeader).join('|')

// ── Template CSV ─────────────────────────────────────────────────────────────

export const TEMPLATE_HEADERS = ['number', 'title', 'subtitle', 'start', 'duration', 'script', 'notes', 'Camera', 'Talent']

const TEMPLATE_ROLES: ColumnRole[] = [
  { kind: 'source_number' },
  { kind: 'title' },
  { kind: 'subtitle' },
  { kind: 'start' },
  { kind: 'duration' },
  { kind: 'script' },
  { kind: 'private_note' },
  { kind: 'new_text', name: 'Camera' },
  { kind: 'new_dropdown', name: 'Talent', separator: ',' },
]

const csvField = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

export function templateCsv(): string {
  const rows = [
    TEMPLATE_HEADERS,
    ['1', 'Doors open', 'Walk-in music', '19:30:00', '15:00', '', 'Check house lights', 'Wide', ''],
    ['2', 'Opening', '', '', '', '', '', '', ''],
    ['2.1', 'Welcome', 'Host on stage', '', '2:30', 'Good evening and welcome!\n\n- Thank the sponsors\n- Introduce the evening', '', 'CAM 1', 'Alex, Sam'],
    ['2.2', 'Opening act', '', '', '4:00', '', 'Confirm mic count', 'CAM 2', 'Band'],
    ['3', 'Break', '', '', '10:00', '', '', 'Wide', ''],
  ]
  return rows.map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n'
}

/** Exact template header match → its known mapping (skips the mapping step). */
export function templateRoles(headers: string[]): ColumnRole[] | null {
  if (headers.length !== TEMPLATE_HEADERS.length) return null
  const same = headers.every((h, i) => normHeader(h) === normHeader(TEMPLATE_HEADERS[i]))
  return same ? TEMPLATE_ROLES.map((r) => ({ ...r })) : null
}

// ── Remembered mappings + presets ────────────────────────────────────────────

type SavedSettings = Omit<ImportSettings, 'headerRow' | 'roles'>
export interface SavedMapping {
  /** Roles keyed by normalised header name, so a preset fits files whose column order differs. */
  roles: Record<string, ColumnRole>
  settings: SavedSettings
}
export interface Preset extends SavedMapping {
  name: string
}

const MAPPING_KEY = (sig: string) => `import:mapping:${sig}`
const PRESETS_KEY = 'import:presets'

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

export function toSaved(headers: string[], s: ImportSettings): SavedMapping {
  const roles: Record<string, ColumnRole> = {}
  headers.forEach((h, i) => { if (normHeader(h) && s.roles[i]) roles[normHeader(h)] = s.roles[i] })
  const { headerRow: _h, roles: _r, ...settings } = s
  return { roles, settings }
}

/** Apply a saved mapping by header name. Existing-column roles only survive when
 *  that column is in the currently chosen template. */
export function applySaved(headers: string[], current: ColumnRole[], saved: SavedMapping, templateColumns: TemplateColumn[]): ColumnRole[] {
  return headers.map((h, i) => {
    const r = saved.roles[normHeader(h)]
    if (!r) return current[i]
    if (r.kind === 'existing' && !templateColumns.some((t) => t.id === r.columnId)) return current[i]
    return { ...r }
  })
}

export const loadMapping = (sig: string) => read<SavedMapping>(MAPPING_KEY(sig))
export function saveMapping(sig: string, m: SavedMapping) {
  try { localStorage.setItem(MAPPING_KEY(sig), JSON.stringify(m)) } catch {}
}
export const loadPresets = () => read<Preset[]>(PRESETS_KEY) ?? []
export function savePreset(p: Preset) {
  const list = loadPresets().filter((x) => x.name !== p.name)
  try { localStorage.setItem(PRESETS_KEY, JSON.stringify([...list, p])) } catch {}
}
export function deletePreset(name: string) {
  try { localStorage.setItem(PRESETS_KEY, JSON.stringify(loadPresets().filter((x) => x.name !== name))) } catch {}
}
