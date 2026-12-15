'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, ArrowLeft, Check, Download, FileSpreadsheet, Upload } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Spinner } from '@/components/feedback/feedback'
import { createClient } from '@/lib/supabase/client'
import { BTN_PRIMARY, BTN_SECONDARY, FIELD, FIELD_LABEL } from '@/components/rundown/dialogStyles'
import {
  MAX_FILE_BYTES, decodeBytes, detectDelimiter, detectEncoding, fileKind, normalizeGrid, parseCsv, parseXlsx,
  type Delimiter, type Encoding, type FileKind,
} from '@/lib/import/parseFile'
import { buildImport, MAX_CUES, MAX_PAYLOAD_BYTES, type BuildResult, type ImportPayload } from '@/lib/import/build'
import {
  applySaved, deletePreset, headerSignature, loadMapping, loadPresets, saveMapping, savePreset, templateCsv, toSaved, type Preset,
} from '@/lib/import/roles'
import { guessSettings, headersOf, initialSettings, isTemplateFile } from '@/lib/import/setup'
import type { ColumnRole, ImportSettings, ImportWarning, RoleKind, RowOverrides, SourceSheet, SrcRow, TemplateColumn } from '@/lib/import/types'
import { SettingsPanel, SourceGrid, SECTION } from './MappingPanel'
import { PreviewTable, rowDomId } from './PreviewTable'
import { ImportTargetDialog } from './ImportTargetDialog'
import { eventNameFromFile, saveLastEvent, withTarget, type ImportTarget } from '@/lib/import/target'

type Step = 'file' | 'map' | 'review' | 'done'
interface Props {
  events: { id: string; name: string }[]
  templates: { id: string; name: string; columns: TemplateColumn[] }[]
}
interface LoadedFile { name: string; kind: FileKind; bytes: Uint8Array }

const NO_OVERRIDES: RowOverrides = { excluded: [], kind: {} }
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`

export function ImportWizard({ events, templates }: Props) {
  const [step, setStep] = useState<Step>('file')
  const [targetOpen, setTargetOpen] = useState(false)
  const [templateId, setTemplateId] = useState('')
  const templateColumns = useMemo(() => templates.find((t) => t.id === templateId)?.columns ?? [], [templates, templateId])

  const [file, setFile] = useState<LoadedFile | null>(null)
  const [encoding, setEncoding] = useState<Encoding>('utf-8')
  const [detectedEncoding, setDetectedEncoding] = useState<Encoding>('utf-8')
  const [delimiter, setDelimiter] = useState<Delimiter>(',')
  const [detectedDelimiter, setDetectedDelimiter] = useState<Delimiter>(',')
  const [sheets, setSheets] = useState<SourceSheet[]>([])
  const [sheetIndex, setSheetIndex] = useState(0)

  const [rows, setRows] = useState<SrcRow[]>([])
  const [settings, setSettings] = useState<ImportSettings | null>(null)
  const [overrides, setOverrides] = useState<RowOverrides>(NO_OVERRIDES)
  const [name, setName] = useState('')

  const [busy, setBusy] = useState<null | 'reading' | 'importing'>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [remembered, setRemembered] = useState<string | null>(null)
  const [presets, setPresets] = useState<Preset[]>([])
  const [highlight, setHighlight] = useState<string | null>(null)
  const [done, setDone] = useState<{ id: string; eventName: string | null; stats: BuildResult['stats']; warnings: ImportWarning[] } | null>(null)
  /** Idempotency key = the new rundown's id. Kept across retries of the same import. */
  const importKey = useRef<string | null>(null)

  useEffect(() => { setPresets(loadPresets()) }, [])

  const headers = useMemo(() => (settings ? headersOf(rows, settings.headerRow) : []), [rows, settings])
  const result = useMemo(
    () => (settings ? buildImport(rows, settings, overrides, templateColumns) : null),
    [rows, settings, overrides, templateColumns],
  )
  const columnOf = useCallback((k: RoleKind) => settings?.roles.findIndex((r) => r.kind === k) ?? -1, [settings])

  // ── Settings helpers ───────────────────────────────────────────────────────
  /** Guess roles for a header row, then layer the last mapping used for the same columns. */
  const settingsFor = useCallback((grid: SrcRow[], base: ImportSettings, cols: TemplateColumn[]): ImportSettings => {
    const hdrs = headersOf(grid, base.headerRow)
    const saved = base.headerRow !== null ? loadMapping(headerSignature(hdrs)) : null
    if (!saved) { setRemembered(null); return base }
    setRemembered('Using the mapping you used last time for these columns.')
    return { ...base, ...saved.settings, headerRow: base.headerRow, roles: applySaved(hdrs, base.roles, saved, cols) }
  }, [])

  const setupGrid = useCallback((grid: SrcRow[], opts: { goToStep: boolean }) => {
    importKey.current = null
    setRows(grid)
    setOverrides(NO_OVERRIDES)
    const s = settingsFor(grid, initialSettings(grid, templateColumns), templateColumns)
    setSettings(s)
    if (opts.goToStep) setStep(isTemplateFile(grid, s.headerRow) ? 'review' : 'map')
  }, [settingsFor, templateColumns])

  const changeHeader = (headerRow: number | null) => {
    if (!settings) return
    const fresh = guessSettings(rows, headerRow, templateColumns)
    const { durationFormat, startFormat, deriveDurations, scriptAutoDuration } = settings
    setSettings(settingsFor(rows, { ...fresh, durationFormat, startFormat, deriveDurations: deriveDurations || fresh.deriveDurations, scriptAutoDuration }, templateColumns))
    setOverrides(NO_OVERRIDES)
  }

  const patchSettings = (patch: Partial<ImportSettings>) => {
    if ('headerRow' in patch) return changeHeader(patch.headerRow ?? null)
    setSettings((s) => (s ? { ...s, ...patch } : s))
  }

  const setRole = (col: number, role: ColumnRole) =>
    setSettings((s) => (s ? { ...s, roles: s.roles.map((r, i) => (i === col ? role : r)) } : s))

  // ── File reading ───────────────────────────────────────────────────────────
  const readCsv = async (bytes: Uint8Array, enc: Encoding, delim: Delimiter | null) => {
    const text = decodeBytes(bytes, enc)
    const d = delim ?? detectDelimiter(text)
    if (!delim) { setDelimiter(d); setDetectedDelimiter(d) }
    return normalizeGrid(await parseCsv(text, d))
  }

  const onFile = async (f: File) => {
    setFileError(null)
    setImportError(null)
    const kind = fileKind(f.name)
    if (!kind) return setFileError('Only .csv, .tsv, .txt and .xlsx files can be imported. Save older .xls files as .xlsx first.')
    if (f.size > MAX_FILE_BYTES) return setFileError(`This file is ${mb(f.size)}; the maximum is ${mb(MAX_FILE_BYTES)}. Split it or remove unused sheets.`)
    if (f.size === 0) return setFileError('This file is empty.')
    setBusy('reading')
    try {
      const bytes = new Uint8Array(await f.arrayBuffer())
      let grid: SrcRow[]
      if (kind === 'csv') {
        const enc = detectEncoding(bytes)
        setSheets([])
        setEncoding(enc); setDetectedEncoding(enc)
        grid = await readCsv(bytes, enc, null)
      } else {
        const all = (await parseXlsx(bytes.slice().buffer)).map((s) => ({ ...s, rows: normalizeGrid(s.rows) }))
        // Open the sheet with the most filled cells (a cover/notes sheet often comes first).
        const filled = all.map((s) => s.rows.reduce((n, r) => n + r.filter((c) => c.text.trim()).length, 0))
        const first = filled.indexOf(Math.max(0, ...filled))
        if (first < 0 || filled[first] === 0) throw new Error('empty')
        setSheets(all); setSheetIndex(first)
        grid = all[first].rows
      }
      if (!grid.some((r) => r.some((c) => c.text.trim()))) throw new Error('empty')
      setFile({ name: f.name, kind, bytes })
      setName(`${f.name.replace(/\.[^.]+$/, '')} (imported)`)
      setupGrid(grid, { goToStep: true })
    } catch (e) {
      setFileError(
        e instanceof Error && e.message === 'empty'
          ? 'No data found in this file.'
          : kind === 'xlsx'
            ? "Couldn't read this Excel file. It may be damaged, password-protected or not a real .xlsx file."
            : "Couldn't read this file as CSV.",
      )
    } finally {
      setBusy(null)
    }
  }

  const reparseCsv = async (enc: Encoding, delim: Delimiter) => {
    if (!file) return
    setEncoding(enc); setDelimiter(delim)
    setupGrid(await readCsv(file.bytes, enc, delim), { goToStep: false })
  }

  // ── Review actions ─────────────────────────────────────────────────────────
  const toggleInclude = (src: number) =>
    setOverrides((o) => ({ ...o, excluded: o.excluded.includes(src) ? o.excluded.filter((x) => x !== src) : [...o.excluded, src] }))
  const setKind = (src: number, kind: 'heading' | 'cue') =>
    setOverrides((o) => ({ ...o, kind: { ...o.kind, [src]: kind } }))
  const editCell = (src: number, col: number, value: string) =>
    setRows((g) => g.map((r, i) => (i === src ? r.map((c, j) => (j === col ? { text: value } : c)) : r)))

  const jumpTo = (w: ImportWarning) => {
    const row = (w.cueId ? result?.preview.find((p) => p.cueId === w.cueId) : undefined)
      ?? (w.row != null ? result?.preview.find((p) => p.src === w.row && !p.synthetic) : undefined)
    if (!row) return
    setHighlight(null)
    requestAnimationFrame(() => setHighlight(rowDomId(row.src, row.synthetic)))
  }

  // ── Import ─────────────────────────────────────────────────────────────────
  const doImport = async (target: ImportTarget) => {
    if (!result || !settings || result.errors.length > 0 || busy) return
    setBusy('importing')
    setImportError(null)
    importKey.current ??= crypto.randomUUID()
    const payload: ImportPayload = withTarget({ id: importKey.current, name: name.trim() }, result.payload, target)
    if (new Blob([JSON.stringify(payload)]).size > MAX_PAYLOAD_BYTES) {
      setBusy(null)
      return setImportError(`This import is larger than ${mb(MAX_PAYLOAD_BYTES)} of data. Untick rows or split the file.`)
    }
    const { data, error } = await createClient().rpc('import_rundown' as never, { payload } as never)
    if (error) {
      setBusy(null)
      const missing = (error as { code?: string }).code === 'PGRST202'
      return setImportError(missing
        ? "Import isn't set up on this database yet (the import_rundown function is missing)."
        : `Import failed: ${(error as { message: string }).message}. Nothing was created; you can try again.`)
    }
    const id = data as unknown as string
    let eventName = target.kind === 'new' ? target.name.trim() : events.find((e) => e.id === target.eventId)?.name ?? null
    let warnings = result.warnings
    if (target.kind === 'existing') saveLastEvent(target.eventId)
    else {
      // Remember the new event, and catch a database that still runs the phase-29
      // function (it ignores new_event and would leave the rundown without event).
      const { data: row } = await createClient().from('rundowns').select('event_id').eq('id', id).maybeSingle()
      const evId = (row as { event_id: string | null } | null)?.event_id ?? null
      if (evId) saveLastEvent(evId)
      else {
        eventName = null
        warnings = [{ row: null, message: 'The new event was not created (the database import function is outdated; apply schema_phase30.sql). The rundown was imported without an event.' }, ...warnings]
      }
    }
    if (settings.headerRow !== null) saveMapping(headerSignature(headers), toSaved(headers, settings))
    setDone({ id, eventName, stats: result.stats, warnings })
    setTargetOpen(false)
    setStep('done')
    setBusy(null)
  }

  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([templateCsv()], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'rundown-import-template.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  const reset = () => {
    setStep('file'); setFile(null); setRows([]); setSettings(null); setOverrides(NO_OVERRIDES)
    setDone(null); setImportError(null); setFileError(null); setSheets([]); setTargetOpen(false); importKey.current = null
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="h-full flex flex-col bg-[#09090d]" data-testid="import-page">
      <header className="h-14 shrink-0 flex items-center gap-3 px-4 sm:px-6 bg-[#07070a] border-b border-[#1d1d24]">
        <Link href="/dashboard" className="inline-flex items-center gap-1.5 font-cond text-[11px] font-bold uppercase tracking-[0.12em] text-[#9ba0ab] hover:text-[#eef0f3]">
          <ArrowLeft className="w-4 h-4" /> Dashboard
        </Link>
        <div className="w-px h-5 bg-[#22222a]" />
        <h1 className="text-[15px] font-semibold text-[#eef0f3]">Import rundown</h1>
        <div className="flex-1" />
        <Stepper step={step} skippedMapping={step === 'review' && !!file && !!settings && isTemplateFile(rows, settings.headerRow)} />
      </header>

      {step === 'file' && (
        <FileStep
          busy={busy === 'reading'}
          error={fileError}
          templates={templates}
          templateId={templateId}
          onTemplate={setTemplateId}
          onFile={onFile}
          onDownloadTemplate={downloadTemplate}
        />
      )}

      {step === 'map' && file && settings && result && (
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
          <SettingsPanel
            fileName={file.name}
            kind={file.kind}
            encoding={encoding}
            detectedEncoding={detectedEncoding}
            delimiter={delimiter}
            detectedDelimiter={detectedDelimiter}
            sheets={sheets.map((s) => s.name)}
            sheetIndex={sheetIndex}
            onEncoding={(e) => reparseCsv(e, delimiter)}
            onDelimiter={(d) => reparseCsv(encoding, d)}
            onSheet={(i) => { setSheetIndex(i); setupGrid(sheets[i].rows, { goToStep: false }) }}
            settings={settings}
            onSettings={patchSettings}
            presets={presets}
            onApplyPreset={(p) => setSettings((s) => (s ? { ...s, ...p.settings, roles: applySaved(headers, s.roles, p, templateColumns) } : s))}
            onSavePreset={(n) => { savePreset({ name: n, ...toSaved(headers, settings) }); setPresets(loadPresets()) }}
            onDeletePreset={(n) => { deletePreset(n); setPresets(loadPresets()) }}
            rememberedNote={remembered}
          />
          <div className="flex-1 min-w-0 min-h-0 flex flex-col">
            <div className="px-4 pt-3 pb-2 flex items-center gap-3">
              <p className={SECTION}>Source · choose a role for each column</p>
            </div>
            <div className="min-h-[220px] lg:flex-1 lg:min-h-0 border-y border-[#1d1d24]">
              <SourceGrid rows={rows} headers={headers} settings={settings} templateColumns={templateColumns} onRole={setRole} onHeaderRow={(r) => changeHeader(r)} />
            </div>
            <ResultBar result={result} />
            <div className="min-h-[220px] lg:flex-1 lg:min-h-0 border-t border-[#1d1d24]">
              <PreviewTable result={result} columnOf={columnOf} editable={false} limit={60} />
            </div>
            <footer className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-t border-[#1d1d24] bg-[#0b0b10]">
              <button type="button" onClick={reset} className={BTN_SECONDARY}>Choose another file</button>
              <button
                type="button"
                data-testid="import-continue"
                disabled={result.errors.length > 0}
                title={result.errors.length > 0 ? 'Fix the errors above first' : undefined}
                onClick={() => setStep('review')}
                className={cn(BTN_PRIMARY, 'disabled:opacity-40 disabled:cursor-default')}
              >
                Continue to review
              </button>
            </footer>
          </div>
        </div>
      )}

      {step === 'review' && file && settings && result && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-[#1d1d24] bg-[#0b0b10] flex flex-wrap items-end gap-4">
            <div className="w-full sm:w-[320px]">
              <label htmlFor="imp-name" className={FIELD_LABEL}>New rundown name</label>
              <input id="imp-name" data-testid="import-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} className={FIELD} />
            </div>
            <p className="text-[12px] text-[#9ba0ab] pb-2" data-testid="import-stats">
              <Stats stats={result.stats} warnings={result.warnings.length} />
            </p>
          </div>

          {(result.errors.length > 0 || result.warnings.length > 0) && (
            <div className="shrink-0 max-h-[30vh] overflow-y-auto px-4 sm:px-6 py-3 border-b border-[#1d1d24] space-y-1.5">
              {result.errors.map((e) => (
                <p key={e} data-testid="import-error" className="flex items-start gap-1.5 text-[12.5px] text-[#ff5a73]"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />{e}</p>
              ))}
              <WarningList warnings={result.warnings} onJump={jumpTo} />
            </div>
          )}

          <div className="flex-1 min-h-0">
            <PreviewTable
              result={result}
              columnOf={columnOf}
              editable
              highlight={highlight}
              onToggleInclude={toggleInclude}
              onSetKind={setKind}
              onEdit={editCell}
            />
          </div>

          <footer className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6 py-3 border-t border-[#1d1d24] bg-[#0b0b10]">
            <button type="button" onClick={() => setStep('map')} disabled={busy === 'importing'} className={cn(BTN_SECONDARY, 'disabled:opacity-40')}>
              <ArrowLeft className="w-3.5 h-3.5" /> Mapping
            </button>
            <button
              type="button"
              data-testid="import-submit"
              onClick={() => { setImportError(null); setTargetOpen(true) }}
              disabled={busy === 'importing' || targetOpen || result.errors.length > 0 || !name.trim()}
              className={cn(BTN_PRIMARY, 'shrink-0 disabled:opacity-40 disabled:cursor-not-allowed')}
            >
              Import as new rundown
            </button>
          </footer>
          <ImportTargetDialog
            open={targetOpen}
            onCancel={() => { setTargetOpen(false); setImportError(null) }}
            events={events}
            defaultNewName={eventNameFromFile(file.name)}
            rundownName={name.trim()}
            busy={busy === 'importing'}
            error={importError}
            onConfirm={doImport}
          />
        </div>
      )}

      {step === 'done' && done && (
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-xl mx-auto px-6 py-12" data-testid="import-done">
            <div className="flex items-center gap-2 text-[#18d986]"><Check className="w-5 h-5" /><p className={cn(SECTION, 'text-[#18d986]')}>Imported</p></div>
            <h2 className="mt-2 text-xl font-semibold text-[#eef0f3] break-words">{name}</h2>
            {done.eventName && <p className="mt-0.5 text-[13px] text-[#c8c9d0] break-words" data-testid="import-done-event">in {done.eventName}</p>}
            <p className="mt-1 text-[13px] text-[#9ba0ab]" data-testid="import-summary"><Stats stats={done.stats} warnings={done.warnings.length} /></p>
            {done.warnings.length > 0 && (
              <div className="mt-6">
                <p className={SECTION}>Warnings</p>
                <p className="mt-1 text-[12px] text-[#7c7e8a]">Cues with a problem are marked “not final yet”. Open one to fix it.</p>
                <ul className="mt-2 space-y-1">
                  {done.warnings.map((w, i) => (
                    <li key={i} className="text-[12.5px]">
                      {w.cueId ? (
                        <Link href={`/rundown/${done.id}?focus=${w.cueId}`} data-testid="import-warning-link" className="flex items-start gap-1.5 text-[#f0a838] hover:underline">
                          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />{w.row !== null && <span className="font-mono text-[#9ba0ab] shrink-0">Row {w.row + 1}</span>}<span>{w.message}</span>
                        </Link>
                      ) : (
                        <span className="flex items-start gap-1.5 text-[#c8c9d0]"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[#f0a838]" />{w.message}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="mt-8 flex gap-2">
              <Link href={`/rundown/${done.id}`} data-testid="import-open" className={BTN_PRIMARY}>Open rundown</Link>
              <button type="button" onClick={reset} className={BTN_SECONDARY}>Import another file</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Pieces ───────────────────────────────────────────────────────────────────

function Stepper({ step, skippedMapping }: { step: Step; skippedMapping: boolean }) {
  const steps: [Step, string][] = [['file', 'File'], ['map', 'Map columns'], ['review', 'Review'], ['done', 'Done']]
  const at = steps.findIndex(([s]) => s === step)
  return (
    <ol className="hidden md:flex items-center gap-3" aria-label="Import steps">
      {steps.map(([s, label], i) => (
        <li
          key={s}
          aria-current={s === step ? 'step' : undefined}
          className={cn(
            'font-cond text-[10px] font-bold uppercase tracking-[0.14em]',
            s === step ? 'text-[#f0a838]' : i < at ? 'text-[#9ba0ab]' : 'text-[#5a5c66]',
            s === 'map' && skippedMapping && 'line-through',
          )}
        >
          {i + 1} · {label}
        </li>
      ))}
    </ol>
  )
}

function Stats({ stats, warnings }: { stats: BuildResult['stats']; warnings: number }) {
  const parts = [
    `${stats.cues} cue${stats.cues === 1 ? '' : 's'}`,
    `${stats.groups} group${stats.groups === 1 ? '' : 's'}`,
    stats.headings > 0 ? `${stats.headings} heading${stats.headings === 1 ? '' : 's'}` : null,
    `${warnings} warning${warnings === 1 ? '' : 's'}`,
  ].filter(Boolean)
  return <>{parts.join(' · ')}</>
}

function ResultBar({ result }: { result: BuildResult }) {
  return (
    <div className="shrink-0 px-4 py-2 flex flex-wrap items-center gap-x-4 gap-y-1 bg-[#0b0b10]" data-testid="import-result-bar">
      <p className={SECTION}>Result</p>
      <p className="text-[12px] text-[#c8c9d0]"><Stats stats={result.stats} warnings={result.warnings.length} />{result.stats.skippedEmpty > 0 ? ` · ${result.stats.skippedEmpty} empty row${result.stats.skippedEmpty === 1 ? '' : 's'} skipped` : ''}</p>
      {result.errors.map((e) => (
        <p key={e} data-testid="import-error" className="flex items-center gap-1 text-[12px] text-[#ff5a73]"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />{e}</p>
      ))}
    </div>
  )
}

function WarningList({ warnings, onJump }: { warnings: ImportWarning[]; onJump: (w: ImportWarning) => void }) {
  if (warnings.length === 0) return null
  return (
    <ul className="space-y-1" data-testid="import-warnings">
      {warnings.map((w, i) => (
        <li key={i}>
          {w.row !== null ? (
            <button type="button" onClick={() => onJump(w)} data-testid="import-warning" className="flex items-start gap-1.5 text-left text-[12.5px] text-[#f0a838] hover:underline">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span className="font-mono text-[#9ba0ab] shrink-0">Row {w.row + 1}</span>
              <span>{w.message}</span>
            </button>
          ) : (
            <p className="flex items-start gap-1.5 text-[12.5px] text-[#c8c9d0]"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[#f0a838]" />{w.message}</p>
          )}
        </li>
      ))}
    </ul>
  )
}

function FileStep({
  busy, error, templates, templateId, onTemplate, onFile, onDownloadTemplate,
}: {
  busy: boolean
  error: string | null
  templates: Props['templates']
  templateId: string
  onTemplate: (id: string) => void
  onFile: (f: File) => void
  onDownloadTemplate: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-xl mx-auto px-6 py-10 space-y-6">
        <div
          data-testid="import-dropzone"
          onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); const f = e.dataTransfer.files[0]; if (f && !busy) onFile(f) }}
          className={cn('border border-dashed px-6 py-10 text-center transition-colors', dragging ? 'border-[#f0a838] bg-[#f0a838]/5' : 'border-[#3a3a48] bg-[#0c0c11]')}
        >
          {busy ? (
            <div className="flex flex-col items-center gap-2 text-[#9ba0ab]" role="status">
              <Spinner className="w-6 h-6 text-[#f0a838]" />
              <p className="text-[13px]">Reading file…</p>
            </div>
          ) : (
            <>
              <FileSpreadsheet className="w-8 h-8 mx-auto text-[#7c7e8a]" />
              <p className="mt-3 text-[14px] text-[#eef0f3]">Drop a CSV or Excel file here</p>
              <p className="mt-1 text-[12px] text-[#7c7e8a]">.csv, .tsv, .txt or .xlsx · up to 5 MB and {MAX_CUES} cues</p>
              <button type="button" data-testid="import-choose-file" onClick={() => inputRef.current?.click()} className={cn(BTN_PRIMARY, 'mt-4')}>
                <Upload className="w-3.5 h-3.5" /> Choose file
              </button>
              <input
                ref={inputRef}
                type="file"
                data-testid="import-file-input"
                accept=".csv,.tsv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="sr-only"
                tabIndex={-1}
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f) }}
              />
            </>
          )}
        </div>
        {error && <p role="alert" data-testid="import-file-error" className="flex items-start gap-1.5 text-[13px] text-[#ff5a73]"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />{error}</p>}

        <p className="text-[12px] text-[#7c7e8a]">The file is read in your browser. Nothing is uploaded until you click <span className="text-[#c8c9d0]">Import as new rundown</span>, and your existing rundowns are never changed.</p>

        {templates.length > 0 && (
          <div>
            <label htmlFor="imp-template" className={FIELD_LABEL}>Start from template <span className="text-[#5a5c66] normal-case tracking-normal">(optional: its columns can be filled from the file)</span></label>
            <select id="imp-template" data-testid="import-template" value={templateId} onChange={(e) => onTemplate(e.target.value)} className={FIELD}>
              <option value="">No template</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
        )}

        <div className="border-t border-[#1d1d24] pt-6">
          <p className={SECTION}>Starting from scratch?</p>
          <p className="mt-1 text-[12.5px] text-[#9ba0ab]">Fill in the template in Excel or Google Sheets. Files with exactly these columns skip the mapping step.</p>
          <button type="button" data-testid="import-download-template" onClick={onDownloadTemplate} className={cn(BTN_SECONDARY, 'mt-3')}>
            <Download className="w-3.5 h-3.5" /> Download template CSV
          </button>
        </div>
      </div>
    </div>
  )
}
