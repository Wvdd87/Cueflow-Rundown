'use client'

import { useEffect, useState } from 'react'
import { Download, EyeOff, FileDown, FileSpreadsheet, ScrollText } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DIALOG_CONTENT, DIALOG_HEADER, BTN_PRIMARY, FIELD_LABEL } from './dialogStyles'
import { cn } from '@/lib/utils'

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

  function handleExport() {
    try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)) } catch {}
    const query = new URLSearchParams()
    if (prefs.includeScripts) query.set('scripts', '1')
    if (prefs.includeHidden) query.set('hidden', '1')
    const qs = query.toString()
    const url = `${baseUrl}/${prefs.format}${qs ? `?${qs}` : ''}`
    // PDF opens in a new tab (as before); CSV downloads in place.
    if (prefs.format === 'pdf') window.open(url, '_blank', 'noopener,noreferrer')
    else window.location.href = url
    onOpenChange(false)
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

          <label className="flex items-start gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="export-include-scripts"
              checked={prefs.includeScripts}
              onChange={(e) => setPrefs((p) => ({ ...p, includeScripts: e.target.checked }))}
              className="mt-0.5 accent-[#f0a838]"
            />
            <span className="flex flex-col">
              <span className="flex items-center gap-1.5 text-sm text-[#eef0f3]">
                <ScrollText className="w-3.5 h-3.5 text-[#9ba0ab]" /> Include script text
              </span>
              <span className="text-[11px] text-[#7c7e8a]">
                {prefs.format === 'pdf' ? 'Printed under each cue.' : 'Added as a "Script" column.'}
              </span>
            </span>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="export-include-hidden"
              checked={prefs.includeHidden}
              onChange={(e) => setPrefs((p) => ({ ...p, includeHidden: e.target.checked }))}
              className="mt-0.5 accent-[#f0a838]"
            />
            <span className="flex flex-col">
              <span className="flex items-center gap-1.5 text-sm text-[#eef0f3]">
                <EyeOff className="w-3.5 h-3.5 text-[#9ba0ab]" /> Include hidden cues
              </span>
              <span className="text-[11px] text-[#7c7e8a]">
                {prefs.format === 'pdf' ? 'Printed dimmed and marked "Hidden".' : 'Marked in a "Hidden" column.'} Off: left out, numbers keep their gaps.
              </span>
            </span>
          </label>

          <div className="flex justify-end">
            <button type="button" data-testid="export-submit" onClick={handleExport} className={BTN_PRIMARY}>
              <Download className="w-3.5 h-3.5" /> Export {prefs.format.toUpperCase()}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
