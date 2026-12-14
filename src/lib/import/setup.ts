/** First-guess settings for a freshly read file. Everything here is a
 *  suggestion the user confirms on the mapping screen. */
import { guessHeaderRow, guessRoles, templateRoles } from './roles'
import type { ImportSettings, SrcRow, TemplateColumn } from './types'

export function headersOf(rows: SrcRow[], headerRow: number | null): string[] {
  const width = rows[0]?.length ?? 0
  if (headerRow === null) return Array.from({ length: width }, (_, i) => `Column ${i + 1}`)
  return Array.from({ length: width }, (_, i) => (rows[headerRow]?.[i]?.text ?? '').replace(/\s+/g, ' ').trim())
}

export function dataRowsOf(rows: SrcRow[], headerRow: number | null): SrcRow[] {
  return headerRow === null ? rows : rows.slice(headerRow + 1)
}

/** Roles + time settings for a given header row. */
export function guessSettings(rows: SrcRow[], headerRow: number | null, templateColumns: TemplateColumn[]): ImportSettings {
  const headers = headersOf(rows, headerRow)
  const data = dataRowsOf(rows, headerRow)
  const roles = (headerRow !== null && templateRoles(headers)) || guessRoles(headerRow === null ? headers.map(() => '') : headers, data, templateColumns)
  const startIdx = roles.findIndex((r) => r.kind === 'start')
  const hasDuration = roles.some((r) => r.kind === 'duration')
  const startValues = startIdx >= 0 ? data.map((r) => r[startIdx]?.text ?? '') : []
  return {
    headerRow,
    roles,
    durationFormat: 'auto',
    startFormat: startValues.some((v) => /\d\s*[ap]\.?m\.?\b/i.test(v)) ? '12h' : '24h',
    deriveDurations: startIdx >= 0 && !hasDuration,
    scriptAutoDuration: false,
  }
}

export function initialSettings(rows: SrcRow[], templateColumns: TemplateColumn[]): ImportSettings {
  return guessSettings(rows, guessHeaderRow(rows), templateColumns)
}

/** True when the file is our own template CSV (skip the mapping step). */
export function isTemplateFile(rows: SrcRow[], headerRow: number | null): boolean {
  return headerRow !== null && !!templateRoles(headersOf(rows, headerRow))
}
