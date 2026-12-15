'use client'

import { useEffect, useRef, useState } from 'react'
import { ActionButton, reportActionError, useIsLong } from '@/components/feedback/feedback'
import { timed } from '@/lib/actionFeedback'
import { Download, EyeOff, FileDown, FileSpreadsheet, ScrollText } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DIALOG_CONTENT, DIALOG_HEADER, BTN_PRIMARY, BTN_SECONDARY, FIELD_LABEL } from './dialogStyles'
import { cn } from '@/lib/utils'
import { Switch } from '@/components/ui/switch'

type ExportFormat = 'pdf' | 'csv'

interface ExportPrefs { format: ExportFormat; includeScripts: boolean; includeHidden: boolean }

const PREFS_KEY = 'rundown-studio:export-prefs'
const DEFAULT_PREFS: ExportPrefs = { format: 'pdf', includeScripts: false, includeHidden: false }

function loadPrefs(): ExportPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY)
    const p = raw ? (JSON.parse(raw) as Partial<ExportPrefs>) : {}
    return {
      format: p.format === 'csv' ? 'csv' : 'pdf',
      includeScripts: p.includeScripts === true,
      includeHidden: p.includeHidden === true,
    }
  } catch {
    return DEFAULT_PREFS
  }
}

const FORMATS: { value: ExportFormat; label: string; hint: string; icon: React.ReactNode }[] = [
  { value: 'pdf', label: 'PDF', hint: 'Printable rundown', icon: <FileDown className="w-4 h-4" /> },
  { value: 'csv', label: 'CSV', hint: 'For Excel / Sheets', icon: <FileSpreadsheet className="w-4 h-4" /> },
]

/** Export the rundown: pick PDF or CSV and whether to include script text.
 *  The last choice is remembered per browser. */
export function ExportDialog({
  open,
  onOpenChange,
  baseUrl,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Export route prefix without the format, e.g. `/rundown/<id>/export`. */
  baseUrl: string
}) {
  const [prefs, setPrefs] = useState<ExportPrefs>(DEFAULT_PREFS)
  useEffect(() => { if (open) setPrefs(loadPrefs()) }, [open])

  // The file is generated server-side (a PDF can take a few seconds), so the
  // button shows "Exporting…" until it is ready, then the dialog closes. After
  // 3 s a Cancel button appears. PDF still opens in a new tab, CSV downloads.
  const [exporting, setExporting] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const long = useIsLong(exporting)

  async function handleExport() {
    if (abortRef.current) return // already exporting (double click)
    try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)) } catch {}
    const query = new URLSearchParams()
    if (prefs.includeScripts) query.set('scripts', '1')
    if (prefs.includeHidden) query.set('hidden', '1')
    const qs = query.toString()
    const url = `${baseUrl}/${prefs.format}${qs ? `?${qs}` : ''}`
    const format = prefs.format
    // Open the PDF tab inside the click (popup blockers), fill it when ready.
    const tab = format === 'pdf' ? window.open('', '_blank') : null
    const ac = new AbortController()
    abortRef.current = ac
    setExporting(true)
    try {
      const res = await timed(`export ${format}`, () => fetch(url, { signal: ac.signal }))
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const blob = await res.blob()
      const href = URL.createObjectURL(blob)
      if (tab) {
        tab.location.href = href
      } else {
        const name = /filename="?([^";]+)"?/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `rundown.${format}`
        const a = document.createElement('a')
        a.href = href
        a.download = name
        document.body.appendChild(a)
        a.click()
        a.remove()
      }
      setTimeout(() => URL.revokeObjectURL(href), 60_000)
      onOpenChange(false)
    } catch (err) {
      tab?.close()
      if (!ac.signal.aborted) reportActionError(`Export failed: ${err instanceof Error ? err.message : String(err)}`, () => { void handleExport() })
    } finally {
      abortRef.current = null
      setExporting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(DIALOG_CONTENT, 'sm:max-w-sm')} data-testid="export-dialog">
        <DialogHeader className={DIALOG_HEADER}>
          <DialogTitle className="flex items-center gap-2">
            <Download className="w-4 h-4 text-[#9ba0ab]" /> Export rundown
          </DialogTitle>
        </DialogHeader>

        <div className="p-5 space-y-5">
          <div>
            <p className={FIELD_LABEL}>Format</p>
            <div role="radiogroup" aria-label="Export format" className="grid grid-cols-2 gap-2">
              {FORMATS.map((f) => {
                const on = prefs.format === f.value
                return (
                  <button
                    key={f.value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    data-testid={`export-format-${f.value}`}
                    onClick={() => setPrefs((p) => ({ ...p, format: f.value }))}
                    className={cn(
                      'flex items-center gap-2.5 border px-3 py-2.5 text-left transition-colors',
                      on ? 'bg-[#16161c] border-[#f0a838]/60' : 'bg-[#16161c] border-[#2e2e38] hover:border-[#3a3a48]'
                    )}
                  >
                    <span className={on ? 'text-[#f0a838]' : 'text-[#9ba0ab]'}>{f.icon}</span>
                    <span className="flex flex-col">
                      <span className="text-sm text-[#eef0f3]">{f.label}</span>
                      <span className="text-[11px] text-[#7c7e8a]">{f.hint}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <label className="flex items-start justify-between gap-3 cursor-pointer select-none">
            <span className="flex flex-col">
              <span className="flex items-center gap-1.5 text-sm text-[#eef0f3]">
                <ScrollText className="w-3.5 h-3.5 text-[#9ba0ab]" /> Include script text
              </span>
              <span className="text-[11px] text-[#7c7e8a]">
                {prefs.format === 'pdf' ? 'Printed under each cue.' : 'Added as a "Script" column.'}
              </span>
            </span>
            <Switch
              data-testid="export-include-scripts"
              className="mt-0.5 shrink-0"
              checked={prefs.includeScripts}
              onCheckedChange={(v) => setPrefs((p) => ({ ...p, includeScripts: v }))}
            />
          </label>

          <label className="flex items-start justify-between gap-3 cursor-pointer select-none">
            <span className="flex flex-col">
              <span className="flex items-center gap-1.5 text-sm text-[#eef0f3]">
                <EyeOff className="w-3.5 h-3.5 text-[#9ba0ab]" /> Include hidden cues
              </span>
              <span className="text-[11px] text-[#7c7e8a]">
                {prefs.format === 'pdf' ? 'Printed dimmed and marked "Hidden".' : 'Marked in a "Hidden" column.'} Off: left out, numbers keep their gaps.
              </span>
            </span>
            <Switch
              data-testid="export-include-hidden"
              className="mt-0.5 shrink-0"
              checked={prefs.includeHidden}
              onCheckedChange={(v) => setPrefs((p) => ({ ...p, includeHidden: v }))}
            />
          </label>

          <div className="flex justify-end">
            {exporting && long && (
              <span className="mr-auto self-center font-cond text-[10px] font-bold uppercase tracking-[0.1em] text-[#9ba0ab]" role="status">
                Still generating…
              </span>
            )}
            {exporting && long && (
              <button type="button" data-testid="export-cancel" onClick={() => abortRef.current?.abort()} className={cn(BTN_SECONDARY, 'mr-2')}>
                Cancel
              </button>
            )}
            <ActionButton
              type="button"
              data-testid="export-submit"
              onClick={handleExport}
              pending={exporting}
              pendingLabel="Exporting…"
              icon={<Download className="w-3.5 h-3.5" />}
              spinnerClassName="w-3.5 h-3.5"
              className={BTN_PRIMARY}
            >
              Export {prefs.format.toUpperCase()}
            </ActionButton>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
