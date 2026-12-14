/** Shared types for the CSV / XLSX import (everything runs in the browser). */

/** A formatted run inside a spreadsheet cell (XLSX rich text only). */
export interface TextRun {
  text: string
  bold?: boolean
  italic?: boolean
}

/** One source cell: plain text, plus formatting runs when the file had them. */
export interface SrcCell {
  text: string
  runs?: TextRun[]
}

export type SrcRow = SrcCell[]

export interface SourceSheet {
  name: string
  rows: SrcRow[]
}

export type RoleKind =
  | 'ignore'
  | 'title'
  | 'subtitle'
  | 'start'
  | 'duration'
  | 'script'
  | 'private_note'
  | 'source_number'
  | 'existing'
  | 'new_text'
  | 'new_dropdown'

export interface ColumnRole {
  kind: RoleKind
  /** existing: the template column it fills. */
  columnId?: string
  /** new_text / new_dropdown: the new column's name. */
  name?: string
  /** new_dropdown / existing dropdown: splits "Quinty, Erik" into two values. */
  separator?: string
}

export type DurationFormat = 'auto' | 'mmss' | 'hmmss' | 'minutes' | 'seconds' | 'quote'
export type StartFormat = '24h' | '12h'

export interface ImportSettings {
  /** Source row index used as the header; null = the file has no header row. */
  headerRow: number | null
  /** One role per source column index. */
  roles: ColumnRole[]
  durationFormat: DurationFormat
  startFormat: StartFormat
  /** Only start times given: duration = next cue's start − this start. */
  deriveDurations: boolean
  /** Cues with a script but no duration use the 150 wpm auto-duration. */
  scriptAutoDuration: boolean
}

/** Per-row choices made in the preview (keyed by source row index). */
export interface RowOverrides {
  excluded: number[]
  kind: Record<number, 'heading' | 'cue'>
}

/** A custom column already in the chosen template. */
export interface TemplateColumn {
  id: string
  name: string
  col_type: 'richtext' | 'dropdown'
  position: number
  width: number
  options: string[] | null
  option_colors: Record<string, string> | null
}

export interface ImportWarning {
  /** Source row the warning is about (null = whole file). */
  row: number | null
  message: string
  /** The cue it ended up on — used for links after import. */
  cueId?: string
}
