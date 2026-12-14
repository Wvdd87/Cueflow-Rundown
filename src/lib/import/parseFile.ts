/** Read CSV / XLSX files into a plain grid, entirely in the browser.
 *  papaparse and exceljs are loaded on demand so they only ship with /import. */
import type { SourceSheet, SrcCell, SrcRow, TextRun } from './types'

export const MAX_FILE_BYTES = 5 * 1024 * 1024
export const MAX_SOURCE_ROWS = 5000
export const MAX_SOURCE_COLS = 60

export type FileKind = 'csv' | 'xlsx'
export type Encoding = 'utf-8' | 'windows-1252' | 'utf-16le'
export type Delimiter = ',' | ';' | '\t' | '|'

export const ENCODINGS: { value: Encoding; label: string }[] = [
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'windows-1252', label: 'Windows-1252 (Excel, Western)' },
  { value: 'utf-16le', label: 'UTF-16 LE' },
]
export const DELIMITERS: { value: Delimiter; label: string }[] = [
  { value: ',', label: 'Comma ,' },
  { value: ';', label: 'Semicolon ;' },
  { value: '\t', label: 'Tab' },
  { value: '|', label: 'Pipe |' },
]

export function fileKind(name: string): FileKind | null {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (ext === 'xlsx') return 'xlsx'
  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') return 'csv'
  return null
}

// ── CSV ──────────────────────────────────────────────────────────────────────

/** UTF-16 BOM → UTF-16; UTF-8 BOM or valid UTF-8 → UTF-8; otherwise Windows-1252
 *  (what Excel writes for "CSV" on Western Windows). */
export function detectEncoding(bytes: Uint8Array): Encoding {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le'
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8'
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return 'utf-8'
  } catch {
    return 'windows-1252'
  }
}

export function decodeBytes(bytes: Uint8Array, encoding: Encoding): string {
  // TextDecoder strips a matching BOM by default.
  return new TextDecoder(encoding).decode(bytes)
}

/** Pick the delimiter that splits the first lines most consistently.
 *  Quoted sections are skipped so commas inside "Quinty, Erik" don't count. */
export function detectDelimiter(text: string): Delimiter {
  const lines = text.split(/\r\n|\n|\r/).filter((l) => l.trim()).slice(0, 30)
  let best: Delimiter = ','
  let bestScore = -1
  for (const d of [',', ';', '\t', '|'] as Delimiter[]) {
    const counts = lines.map((l) => {
      let n = 0, quoted = false
      for (const ch of l) {
        if (ch === '"') quoted = !quoted
        else if (ch === d && !quoted) n++
      }
      return n
    })
    const used = counts.filter((n) => n > 0)
    if (used.length === 0) continue
    // Most common non-zero count × how many lines share it.
    const freq = new Map<number, number>()
    for (const n of used) freq.set(n, (freq.get(n) ?? 0) + 1)
    const [mode, hits] = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]
    const score = hits * 1000 + mode
    if (score > bestScore) { bestScore = score; best = d }
  }
  return best
}

export async function parseCsv(text: string, delimiter: Delimiter): Promise<SrcRow[]> {
  const Papa = (await import('papaparse')).default
  const res = Papa.parse<string[]>(text, { delimiter, skipEmptyLines: false })
  return (res.data as string[][])
    .slice(0, MAX_SOURCE_ROWS)
    .map((r) => r.slice(0, MAX_SOURCE_COLS).map((t) => ({ text: (t ?? '').replace(/\r\n?/g, '\n') })))
}

// ── XLSX ─────────────────────────────────────────────────────────────────────

const EXCEL_EPOCH = Date.UTC(1899, 11, 30)
const pad = (n: number) => String(n).padStart(2, '0')

/** Excel stores times/durations as dates relative to 1899-12-30. A time-only
 *  value becomes "H:MM:SS" (hours can exceed 24 for long durations); a real
 *  date-time keeps only its time of day — rundowns care about the clock. */
function excelDateText(d: Date): string {
  const ms = d.getTime() - EXCEL_EPOCH
  const isTimeOnly = d.getUTCFullYear() <= 1900
  const total = Math.round((isTimeOnly ? ms : d.getUTCHours() * 3600000 + d.getUTCMinutes() * 60000 + d.getUTCSeconds() * 1000) / 1000)
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60
  return `${h}:${pad(m)}:${pad(s)}`
}

/** A number formatted as a time in Excel (e.g. [h]:mm:ss) without being a Date. */
function excelTimeNumberText(n: number, numFmt: string | undefined): string | null {
  if (!numFmt || !/(\[h+\]|h+:mm|mm:ss)/i.test(numFmt) || /y/i.test(numFmt)) return null
  const total = Math.round(n * 86400)
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60
  return `${h}:${pad(m)}:${pad(s)}`
}

// Minimal structural view of exceljs values — keeps exceljs types out of the
// main bundle's type graph.
type XRich = { richText: { text: string; font?: { bold?: boolean; italic?: boolean } }[] }
type XCell = {
  value: unknown
  numFmt?: string
  isMerged?: boolean
  address: string
  master?: { address: string }
}

function cellToSrc(cell: XCell): SrcCell {
  if (cell.isMerged && cell.master && cell.master.address !== cell.address) return { text: '' }
  const v = cell.value
  if (v === null || v === undefined) return { text: '' }
  if (typeof v === 'string') return { text: v.replace(/\r\n?/g, '\n') }
  if (typeof v === 'number') {
    return { text: excelTimeNumberText(v, cell.numFmt) ?? String(Number(v.toFixed(10))) }
  }
  if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE' }
  if (v instanceof Date) return { text: excelDateText(v) }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (Array.isArray((o as XRich).richText)) {
      const runs: TextRun[] = (o as XRich).richText.map((r) => ({
        text: (r.text ?? '').replace(/\r\n?/g, '\n'),
        bold: !!r.font?.bold || undefined,
        italic: !!r.font?.italic || undefined,
      }))
      const text = runs.map((r) => r.text).join('')
      return runs.some((r) => r.bold || r.italic) ? { text, runs } : { text }
    }
    if ('result' in o) return cellToSrc({ ...cell, value: o.result, isMerged: false })
    if ('text' in o && typeof o.text === 'string') return { text: o.text }
    if ('error' in o) return { text: '' }
  }
  return { text: String(v) }
}

export async function parseXlsx(buffer: ArrayBuffer): Promise<SourceSheet[]> {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer)
  const sheets: SourceSheet[] = []
  wb.eachSheet((ws) => {
    const rows: SrcRow[] = []
    const nRows = Math.min(ws.rowCount, MAX_SOURCE_ROWS)
    const nCols = Math.min(ws.columnCount, MAX_SOURCE_COLS)
    for (let r = 1; r <= nRows; r++) {
      const row = ws.getRow(r)
      const out: SrcRow = []
      for (let c = 1; c <= nCols; c++) out.push(cellToSrc(row.getCell(c) as unknown as XCell))
      rows.push(out)
    }
    sheets.push({ name: ws.name, rows })
  })
  return sheets
}

/** Pad every row to the same width and trim trailing all-empty columns. */
export function normalizeGrid(rows: SrcRow[]): SrcRow[] {
  let width = 0
  for (const r of rows) {
    for (let c = r.length - 1; c >= 0; c--) {
      if (r[c].text.trim()) { width = Math.max(width, c + 1); break }
    }
  }
  return rows.map((r) => Array.from({ length: width }, (_, c) => r[c] ?? { text: '' }))
}
