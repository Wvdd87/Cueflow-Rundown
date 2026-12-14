'use client'

import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Switch, SwitchRow } from '@/components/ui/switch'
import { FIELD, FIELD_LABEL, BTN_SECONDARY } from '@/components/rundown/dialogStyles'
import { DELIMITERS, ENCODINGS, type Delimiter, type Encoding } from '@/lib/import/parseFile'
import { DURATION_FORMATS, START_FORMATS } from '@/lib/import/time'
import { ROLE_LABELS, SINGLE_ROLES, type Preset } from '@/lib/import/roles'
import type { ColumnRole, ImportSettings, RoleKind, SrcRow, TemplateColumn } from '@/lib/import/types'

export const SECTION = 'font-cond text-[10px] font-bold uppercase tracking-[0.14em] text-[#9ba0ab]'
const CARD = 'border-b border-[#1d1d24] px-4 py-4 space-y-3'
const SELECT = cn(FIELD, 'py-1.5 text-[13px]')

// ── Settings sidebar ─────────────────────────────────────────────────────────

export function SettingsPanel({
  fileName, kind, encoding, detectedEncoding, delimiter, detectedDelimiter, sheets, sheetIndex,
  onEncoding, onDelimiter, onSheet, settings, onSettings, presets, onApplyPreset, onSavePreset, onDeletePreset, rememberedNote,
}: {
  fileName: string
  kind: 'csv' | 'xlsx'
  encoding: Encoding
  detectedEncoding: Encoding
  delimiter: Delimiter
  detectedDelimiter: Delimiter
  sheets: string[]
  sheetIndex: number
  onEncoding: (e: Encoding) => void
  onDelimiter: (d: Delimiter) => void
  onSheet: (i: number) => void
  settings: ImportSettings
  onSettings: (patch: Partial<ImportSettings>) => void
  presets: Preset[]
  onApplyPreset: (p: Preset) => void
  onSavePreset: (name: string) => void
  onDeletePreset: (name: string) => void
  rememberedNote: string | null
}) {
  const [presetName, setPresetName] = useState('')
  return (
    <aside className="w-full lg:w-[300px] shrink-0 lg:border-r border-b lg:border-b-0 border-[#1d1d24] bg-[#0b0b10] lg:overflow-y-auto" data-testid="import-settings">
      <section className={CARD}>
        <p className={SECTION}>File</p>
        <p className="text-[13px] text-[#eef0f3] break-all" data-testid="import-file-name">{fileName}</p>
        {kind === 'csv' ? (
          <>
            <div>
              <label htmlFor="imp-encoding" className={FIELD_LABEL}>Encoding</label>
              <select id="imp-encoding" data-testid="import-encoding" value={encoding} onChange={(e) => onEncoding(e.target.value as Encoding)} className={SELECT}>
                {ENCODINGS.map((o) => <option key={o.value} value={o.value}>{o.label}{o.value === detectedEncoding ? ' · detected' : ''}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="imp-delimiter" className={FIELD_LABEL}>Delimiter</label>
              <select id="imp-delimiter" data-testid="import-delimiter" value={delimiter} onChange={(e) => onDelimiter(e.target.value as Delimiter)} className={SELECT}>
                {DELIMITERS.map((o) => <option key={o.value} value={o.value}>{o.label}{o.value === detectedDelimiter ? ' · detected' : ''}</option>)}
              </select>
            </div>
          </>
        ) : (
          <div>
            <label htmlFor="imp-sheet" className={FIELD_LABEL}>Sheet</label>
            <select id="imp-sheet" data-testid="import-sheet" value={sheetIndex} onChange={(e) => onSheet(Number(e.target.value))} className={SELECT}>
              {sheets.map((s, i) => <option key={i} value={i}>{s}</option>)}
            </select>
          </div>
        )}
      </section>

      <section className={CARD}>
        <p className={SECTION}>Header row</p>
        <p className="text-[12px] text-[#9ba0ab]" data-testid="import-header-info">
          {settings.headerRow === null
            ? 'No header row: every row is a cue. Columns are named Column 1, 2, …'
            : <>Row {settings.headerRow + 1} holds the column names. Rows above it are ignored. Click a row number in the source to change it.</>}
        </p>
        <SwitchRow
          data-testid="import-no-header"
          label="No header row"
          checked={settings.headerRow === null}
          onCheckedChange={(v) => onSettings({ headerRow: v ? null : 0 })}
        />
      </section>

      <section className={CARD}>
        <p className={SECTION}>Times</p>
        <div>
          <label htmlFor="imp-dur" className={FIELD_LABEL}>Duration format</label>
          <select id="imp-dur" data-testid="import-duration-format" value={settings.durationFormat} onChange={(e) => onSettings({ durationFormat: e.target.value as ImportSettings['durationFormat'] })} className={SELECT}>
            {DURATION_FORMATS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="imp-start" className={FIELD_LABEL}>Start time format</label>
          <select id="imp-start" data-testid="import-start-format" value={settings.startFormat} onChange={(e) => onSettings({ startFormat: e.target.value as ImportSettings['startFormat'] })} className={SELECT}>
            {START_FORMATS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        <ToggleLine
          testid="import-derive"
          label="Only start times given: derive durations from the next cue's start"
          checked={settings.deriveDurations}
          onChange={(v) => onSettings({ deriveDurations: v })}
        />
        <ToggleLine
          testid="import-script-auto"
          label="Cues with a script but no duration: use the 150 wpm auto-duration"
          checked={settings.scriptAutoDuration}
          onChange={(v) => onSettings({ scriptAutoDuration: v })}
        />
        <p className="text-[11px] text-[#7c7e8a]">The first start time becomes a hard start. Later start times that don&apos;t match the running time stay hard starts, with a warning.</p>
      </section>

      <section className={CARD}>
        <p className={SECTION}>Presets</p>
        {rememberedNote && <p className="text-[11px] text-[#f0a838]" data-testid="import-remembered">{rememberedNote}</p>}
        {presets.length > 0 ? (
          <ul className="space-y-1">
            {presets.map((p) => (
              <li key={p.name} className="flex items-center gap-1">
                <button type="button" onClick={() => onApplyPreset(p)} data-testid="import-apply-preset" className="flex-1 min-w-0 truncate text-left px-2 py-1.5 bg-[#16161c] border border-[#2e2e38] text-[12.5px] text-[#eef0f3] hover:border-[#3a3a48]">
                  {p.name}
                </button>
                <button type="button" onClick={() => onDeletePreset(p.name)} aria-label={`Delete preset ${p.name}`} className="p-1.5 text-[#7c7e8a] hover:text-[#ff5a73]">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[11px] text-[#7c7e8a]">Save this mapping to reuse it for files with the same column names.</p>
        )}
        <form
          className="flex gap-1.5"
          onSubmit={(e) => { e.preventDefault(); if (presetName.trim()) { onSavePreset(presetName.trim()); setPresetName('') } }}
        >
          <input
            aria-label="Preset name"
            data-testid="import-preset-name"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            placeholder="e.g. Rundown Studio export"
            className={cn(FIELD, 'py-1.5 text-[12.5px]')}
          />
          <button type="submit" disabled={!presetName.trim()} data-testid="import-save-preset" className={cn(BTN_SECONDARY, 'px-2.5 shrink-0 disabled:opacity-40 disabled:cursor-default')}>Save</button>
        </form>
      </section>
    </aside>
  )
}

function ToggleLine({ label, checked, onChange, testid }: { label: string; checked: boolean; onChange: (v: boolean) => void; testid: string }) {
  return (
    <label className="flex items-start justify-between gap-3 cursor-pointer select-none">
      <span className="text-[12.5px] text-[#c8c9d0] leading-snug">{label}</span>
      <Switch data-testid={testid} className="shrink-0 mt-0.5" checked={checked} onCheckedChange={onChange} />
    </label>
  )
}

// ── Source grid with role pickers ────────────────────────────────────────────

const ROLE_ORDER: RoleKind[] = ['ignore', 'title', 'subtitle', 'start', 'duration', 'script', 'private_note', 'source_number', 'new_text', 'new_dropdown']

const roleValue = (r: ColumnRole) => (r.kind === 'existing' ? `existing:${r.columnId ?? ''}` : r.kind)

export function SourceGrid({
  rows, headers, settings, templateColumns, onRole, onHeaderRow, limit = 80,
}: {
  rows: SrcRow[]
  headers: string[]
  settings: ImportSettings
  templateColumns: TemplateColumn[]
  onRole: (col: number, role: ColumnRole) => void
  onHeaderRow: (row: number) => void
  limit?: number
}) {
  const conflicts = new Set(
    SINGLE_ROLES.filter((k) => settings.roles.filter((r) => r?.kind === k).length > 1),
  )
  const shown = rows.slice(0, limit)
  const TH = 'sticky top-0 z-10 bg-[#0b0b10] border-b border-r border-[#22222a] px-2 py-2 align-top text-left'
  return (
    <div className="overflow-auto h-full" data-testid="import-source">
      <table className="border-collapse text-[12px]">
        <thead>
          <tr>
            <th className={cn(TH, 'w-12 sticky left-0 z-20')}><span className="font-cond text-[9px] font-bold uppercase tracking-[0.14em] text-[#7c7e8a]">Row</span></th>
            {headers.map((h, c) => {
              const role = settings.roles[c] ?? { kind: 'ignore' }
              const bad = conflicts.has(role.kind) || (role.kind === 'existing' && !templateColumns.some((t) => t.id === role.columnId))
              const tpl = role.kind === 'existing' ? templateColumns.find((t) => t.id === role.columnId) : undefined
              const isDropdown = role.kind === 'new_dropdown' || tpl?.col_type === 'dropdown'
              return (
                <th key={c} className={cn(TH, 'min-w-[170px] max-w-[260px]')}>
                  <p className="mb-1.5 font-cond text-[10px] font-bold uppercase tracking-[0.12em] text-[#c8c9d0] truncate" title={h}>{h || `Column ${c + 1}`}</p>
                  <select
                    aria-label={`Role of column ${h || c + 1}`}
                    data-testid="import-role"
                    data-col={c}
                    value={roleValue(role)}
                    onChange={(e) => {
                      const v = e.target.value
                      if (v.startsWith('existing:')) onRole(c, { kind: 'existing', columnId: v.slice(9), separator: role.separator ?? ',' })
                      else if (v === 'new_text' || v === 'new_dropdown') onRole(c, { kind: v, name: role.name ?? (h || `Column ${c + 1}`), separator: role.separator ?? ',' })
                      else onRole(c, { kind: v as RoleKind })
                    }}
                    className={cn(SELECT, 'font-normal normal-case tracking-normal', bad && 'border-[#ff5a73]', role.kind === 'ignore' && 'text-[#7c7e8a]')}
                  >
                    {ROLE_ORDER.map((k) => <option key={k} value={k}>{ROLE_LABELS[k]}</option>)}
                    {templateColumns.length > 0 && (
                      <optgroup label="Existing column (template)">
                        {templateColumns.map((t) => <option key={t.id} value={`existing:${t.id}`}>{t.name}</option>)}
                      </optgroup>
                    )}
                  </select>
                  {(role.kind === 'new_text' || role.kind === 'new_dropdown') && (
                    <input
                      aria-label="New column name"
                      data-testid="import-new-col-name"
                      value={role.name ?? ''}
                      onChange={(e) => onRole(c, { ...role, name: e.target.value })}
                      className={cn(FIELD, 'mt-1 py-1 text-[12px] font-normal normal-case tracking-normal')}
                      placeholder="Column name"
                    />
                  )}
                  {isDropdown && (
                    <label className="mt-1 flex items-center gap-1.5 font-normal normal-case tracking-normal text-[11px] text-[#9ba0ab]">
                      Split values on
                      <input
                        aria-label="Multi-value separator"
                        data-testid="import-separator"
                        value={role.separator ?? ''}
                        maxLength={3}
                        onChange={(e) => onRole(c, { ...role, separator: e.target.value })}
                        className={cn(FIELD, 'w-12 py-0.5 px-1.5 text-center font-mono text-[12px]')}
                        placeholder="none"
                      />
                    </label>
                  )}
                  {role.kind === 'source_number' && <p className="mt-1 font-normal normal-case tracking-normal text-[10.5px] text-[#7c7e8a] whitespace-normal">Used to find groups (11) and sub-cues (11.1). Cues are renumbered.</p>}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, r) => {
            const isHeader = settings.headerRow === r
            const above = settings.headerRow !== null && r < settings.headerRow
            return (
              <tr key={r} data-testid="import-source-row" className={cn(isHeader ? 'bg-[#f0a838]/10' : 'bg-[#0c0c11]', above && 'opacity-35')}>
                <td className="sticky left-0 bg-inherit border-b border-r border-[#1d1d24] p-0">
                  <button
                    type="button"
                    onClick={() => onHeaderRow(r)}
                    data-testid="import-pick-header"
                    title={isHeader ? 'Header row' : 'Use this row as the header'}
                    className={cn('w-full h-full px-2 py-1.5 text-left font-mono text-[11px] hover:text-[#f0a838]', isHeader ? 'text-[#f0a838] font-bold' : 'text-[#7c7e8a]')}
                  >
                    {r + 1}{isHeader && <span className="block font-cond text-[8px] tracking-[0.14em] uppercase">Header</span>}
                  </button>
                </td>
                {row.map((c, i) => (
                  <td key={i} className={cn('border-b border-r border-[#1d1d24] px-2 py-1.5 align-top max-w-[260px]', isHeader ? 'text-[#f0a838] font-semibold' : settings.roles[i]?.kind === 'ignore' ? 'text-[#5a5c66]' : 'text-[#c8c9d0]')}>
                    <span className="line-clamp-3 whitespace-pre-wrap break-words">{c.text}</span>
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
      {rows.length > limit && <p className="px-3 py-2 text-[11px] text-[#7c7e8a]">Showing the first {limit} of {rows.length} source rows.</p>}
    </div>
  )
}
